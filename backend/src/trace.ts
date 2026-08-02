// ── Run trace recorder (loop observability) ────────
// A per-run JSONL log of what the agent loop actually did: LLM calls, tool
// calls, errors, usage (tokens), and the final outcome. This is the raw data
// of "loop engineering" — it makes the loop's behavior observable and lets
// tuning decisions (MAX_LOOPS, compaction thresholds, retry policy) be made
// from evidence instead of guesswork.
//
// Storage: <workspace>/.webide/traces/<runId>.jsonl  (one file per run)
// The UI (Trace panel) lists runs and renders a step timeline; the runtime
// tail injects a one-line digest of the LAST run so the model can continue
// where a previous run left off — like memory, but for loop state.
//
// The .webide/ directory is already excluded from pushes and secret scans.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from 'fs';
import { join } from 'path';

export interface TraceStep {
  /** mono-incrementing step index within the run */
  step: number;
  /** 'llm' | 'tool' | 'system' | 'done' | 'error' | 'stop' */
  kind: string;
  ts: number;               // epoch ms
  name?: string;            // tool name / event name
  detail?: string;          // short human-readable line (truncated for storage)
  tokensIn?: number;        // prompt tokens (llm)
  tokensOut?: number;       // completion tokens (llm)
  isError?: boolean;        // tool/event errored
  cachedTokens?: number;    // cache hit tokens (llm)
}

export interface TraceRun {
  id: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  model: string;
  userPrompt: string;       // first 300 chars
  status: 'running' | 'done' | 'error' | 'stopped';
  stepCount: number;
  toolCalls: number;        // count of tool steps
  totalTokens: number;      // prompt + completion
  lastError?: string;
  steps: TraceStep[];
}

const MAX_STEPS_PER_RUN = 500;   // hard cap: a runaway loop cannot balloon the file
const MAX_DETAIL_CHARS = 300;    // keep each line small (the tail reads these)
const MAX_RUNS_LISTED = 50;      // the list endpoint caps how many files it reads

export function tracesDir(ws: string): string {
  return join(ws, '.webide', 'traces');
}

function ensureDir(ws: string): string {
  const dir = tracesDir(ws);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/** Truncate a free-text field so a JSONL line stays bounded. */
function clip(s: unknown, max = MAX_DETAIL_CHARS): string {
  const text = typeof s === 'string' ? s : JSON.stringify(s) ?? '';
  return text.length <= max ? text : text.slice(0, Math.max(0, max - 1)) + '…';
}

/** Start a new run. Returns the run id; callers append steps then finishRun(). */
export function startTraceRun(ws: string, model: string, userPrompt: string): { id: string } {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = ensureDir(ws);
  const header: TraceRun = {
    id,
    startedAt: Date.now(),
    finishedAt: 0,
    durationMs: 0,
    model,
    userPrompt: clip(userPrompt, 300),
    status: 'running',
    stepCount: 0,
    toolCalls: 0,
    totalTokens: 0,
    steps: [],
  };
  // Write the summary line first so a crash still leaves a readable partial
  // trace. The `steps` array stays OUT of the file line (list endpoints read
  // the first line and must never carry steps in it).
  const { steps: _omit, ...headerLine } = header;
  writeFileSync(join(dir, `${id}.jsonl`), JSON.stringify(headerLine) + '\n', 'utf-8');
  return { id };
}

/** Append one step to a run. No-op if the run id is unknown. */
export function appendTraceStep(ws: string, runId: string, step: Omit<TraceStep, 'step' | 'ts'> & { ts?: number }): void {
  if (!runId) return;
  const file = join(tracesDir(ws), `${runId}.jsonl`);
  if (!existsSync(file)) return;
  try {
    // The header line holds stepCount; we don't rewrite it per step (cheap
    // enough) — finalization rewrites the summary.
    const line: TraceStep = { step: 0, ts: Date.now(), ...step, detail: clip(step.detail) };
    appendFileSync(file, JSON.stringify(line) + '\n', 'utf-8');
  } catch { /* non-fatal */ }
}

function readSteps(ws: string, runId: string): { header: TraceRun | null; steps: TraceStep[] } {
  const file = join(tracesDir(ws), `${runId}.jsonl`);
  if (!existsSync(file)) return { header: null, steps: [] };
  try {
    const lines = readFileSync(file, 'utf-8').split('\n').filter(l => l.trim());
    const header = lines.length > 0 ? JSON.parse(lines[0]) as TraceRun : null;
    const steps: TraceStep[] = [];
    let idx = 0;
    for (const line of lines.slice(1)) {
      try {
        const parsed = JSON.parse(line) as TraceStep;
        parsed.step = ++idx;
        steps.push(parsed);
      } catch { /* skip malformed */ }
    }
    return { header, steps: steps.slice(0, MAX_STEPS_PER_RUN) };
  } catch {
    return { header: null, steps: [] };
  }
}

/** Finalize a run: stamp status/duration, rewrite the header with the summary. */
export function finishTraceRun(
  ws: string,
  runId: string,
  outcome: { status: 'done' | 'error' | 'stopped'; error?: string },
): void {
  if (!runId) return;
  const file = join(tracesDir(ws), `${runId}.jsonl`);
  if (!existsSync(file)) return;
  try {
    const { header, steps } = readSteps(ws, runId);
    if (!header) return;
    const finishedAt = Date.now();
    header.finishedAt = finishedAt;
    header.durationMs = finishedAt - header.startedAt;
    header.status = outcome.status;
    if (outcome.error) header.lastError = clip(outcome.error, 300);
    header.stepCount = steps.length;
    header.toolCalls = steps.filter(s => s.kind === 'tool').length;
    header.totalTokens = steps.reduce((sum, s) => sum + (s.tokensIn || 0) + (s.tokensOut || 0), 0);
    // Rewrite: header (with summary) + all steps (keeps one canonical file).
    // The `steps` array stays out of the header line, same as start.
    const body = steps.map(s => JSON.stringify(s)).join('\n');
    const { steps: _omit, ...headerLine } = header;
    writeFileSync(file, JSON.stringify(headerLine) + (body ? '\n' + body + '\n' : '\n'), 'utf-8');
  } catch { /* non-fatal */ }
}

/** List runs (newest first) — summary fields only, no steps. */
export function listTraceRuns(ws: string, limit = 20): TraceRun[] {
  const dir = tracesDir(ws);
  if (!existsSync(dir)) return [];
  try {
    const files = readdirSync(dir)
      .filter(f => f.endsWith('.jsonl'))
      .sort()
      .reverse()
      .slice(0, Math.min(limit, MAX_RUNS_LISTED));
    const runs: TraceRun[] = [];
    for (const f of files) {
      try {
        const header = JSON.parse(readFileSync(join(dir, f), 'utf-8').split('\n')[0]) as TraceRun;
        delete (header as any).steps; // the list endpoint never carries steps
        runs.push(header);
      } catch { /* skip unreadable */ }
    }
    return runs;
  } catch {
    return [];
  }
}

/** Full run incl. steps, for the UI detail view. */
export function getTraceRun(ws: string, runId: string): TraceRun | null {
  const { header, steps } = readSteps(ws, runId);
  if (!header) return null;
  return { ...header, steps };
}

/**
 * A compact, token-cheap digest of the LAST run — injected into the runtime
 * tail so the model can continue from where a previous run stopped without
 * re-reading the whole conversation. Like memory, but for loop state.
 */
export function lastRunDigest(ws: string, maxLines = 8): string | null {
  const runs = listTraceRuns(ws, 1);
  if (runs.length === 0) return null;
  const run = getTraceRun(ws, runs[0].id);
  if (!run) return null;

  const lines: string[] = [];
  lines.push(`[Last run digest — ${run.status} · "${run.userPrompt}" · ${(run.durationMs / 1000).toFixed(1)}s · ${run.toolCalls} tool call(s) · ${run.totalTokens} tokens]`);
  if (run.lastError) lines.push(`- Last error: ${run.lastError}`);
  const steps = run.steps.slice(-Math.max(1, maxLines - 1));
  for (const s of steps) {
    if (s.kind === 'tool') {
      lines.push(`- ${s.name}${s.isError ? ' (ERROR)' : ''}: ${s.detail || ''}`.trim());
    } else if (s.kind === 'done') {
      lines.push(`- Finished: ${s.detail || 'ok'}`);
    }
  }
  return lines.join('\n');
}

/** True if the workspace already has trace files (so the tail can skip work). */
export function hasTraces(ws: string): boolean {
  const dir = tracesDir(ws);
  if (!existsSync(dir)) return false;
  try { return readdirSync(dir).some(f => f.endsWith('.jsonl')); } catch { return false; }
}

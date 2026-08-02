import { execSync } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

// ── Verify gate (M19 — harness layer) ──────────────
// The agent used to be its own judge: it decided when it was "done" and we
// believed it. This module makes the project itself the judge. Before a turn
// can finish, the workspace's own checks (test / build / typecheck) must pass.
//
// Why this sits in the harness and not in the model: these checks cost ZERO
// tokens. A compiler that refuses is a better reviewer than a second LLM call,
// and it is free. Tokens are only spent when a check genuinely fails, on a
// trimmed payload, capped hard. See RESEARCH.md R7.
//
// Design mirrors security.ts: every decision is a pure exported function that
// unit tests can drive; the only impure part is runChecks(), a thin execSync
// wrapper. That keeps the interesting logic testable without a real workspace.

// ── Types ──────────────────────────────────────────

export interface VerifyCheck {
  /** Stable id used in signatures and UI ("test", "build", "typecheck"). */
  id: string;
  /** Shell command, run with cwd = workspace root. */
  command: string;
  /** Per-check wall clock budget. */
  timeoutMs: number;
}

export interface VerifyProfile {
  enabled: boolean;
  checks: VerifyCheck[];
  /** How many repair attempts the agent gets before we hand back to the human. */
  maxAttempts: number;
}

export interface CheckResult {
  id: string;
  command: string;
  ok: boolean;
  /** Already trimmed and redacted — safe to put in a prompt. */
  output: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

export interface VerifyRun {
  ok: boolean;
  results: CheckResult[];
  /** Stable fingerprint of the failures — identical repeats mean no progress. */
  signature: string;
}

export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_TIMEOUT_MS = 180_000;
/** Budget for the whole failure payload we hand back to the model. */
export const MAX_FEEDBACK_BYTES = 2000;

// ── Profile detection (pure) ───────────────────────

/**
 * Derive the check list from a package.json + the presence of a tsconfig.
 *
 * Deliberately conservative: we only ever run scripts the project already
 * defines. We never invent a command, because a gate that runs something the
 * user did not sanction is a gate they will switch off.
 *
 * Order matters — cheapest and most localised failure first, so the model gets
 * the smallest useful error rather than a wall of downstream noise.
 */
export function deriveChecks(pkg: unknown, opts: { hasTsconfig?: boolean } = {}): VerifyCheck[] {
  const scripts: Record<string, unknown> =
    pkg && typeof pkg === 'object' && (pkg as any).scripts && typeof (pkg as any).scripts === 'object'
      ? (pkg as any).scripts
      : {};
  const has = (name: string) => typeof scripts[name] === 'string' && (scripts[name] as string).trim() !== '';

  const checks: VerifyCheck[] = [];

  // Typecheck: prefer an explicit script; fall back to tsc --noEmit only when a
  // tsconfig actually exists (otherwise tsc errors on "no inputs found").
  if (has('typecheck')) {
    checks.push({ id: 'typecheck', command: 'npm run typecheck', timeoutMs: DEFAULT_TIMEOUT_MS });
  } else if (opts.hasTsconfig && !has('build')) {
    // If there is a build script it will already run tsc; don't pay twice.
    checks.push({ id: 'typecheck', command: 'npx tsc --noEmit', timeoutMs: DEFAULT_TIMEOUT_MS });
  }

  if (has('test')) checks.push({ id: 'test', command: 'npm test', timeoutMs: DEFAULT_TIMEOUT_MS });
  if (has('build')) checks.push({ id: 'build', command: 'npm run build', timeoutMs: DEFAULT_TIMEOUT_MS });

  return checks;
}

/**
 * Merge a user override (.webide/verify.json) over the detected profile.
 * The user is always right: an explicit checks array replaces detection
 * entirely, so a project with an unusual toolchain is never stuck with our guess.
 */
export function mergeProfile(detected: VerifyCheck[], override: unknown): VerifyProfile {
  const o = (override && typeof override === 'object' ? override : {}) as Record<string, unknown>;

  let checks = detected;
  if (Array.isArray(o.checks)) {
    checks = (o.checks as unknown[])
      .map((raw, i) => {
        const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const command = typeof c.command === 'string' ? c.command.trim() : '';
        if (!command) return null;
        const t = typeof c.timeoutMs === 'number' && c.timeoutMs > 0 ? Math.min(c.timeoutMs, 600_000) : DEFAULT_TIMEOUT_MS;
        return { id: typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `check${i + 1}`, command, timeoutMs: t };
      })
      .filter((c): c is VerifyCheck => c !== null);
  }

  const maxAttempts =
    typeof o.maxAttempts === 'number' && o.maxAttempts >= 0
      ? Math.min(Math.floor(o.maxAttempts), 5)
      : DEFAULT_MAX_ATTEMPTS;

  // enabled defaults to true, but an empty check list means there is nothing to
  // gate on — report disabled so callers can skip the whole path cheaply.
  const enabled = (o.enabled === undefined ? true : o.enabled === true) && checks.length > 0;

  return { enabled, checks, maxAttempts };
}

/** Read the workspace and build its profile. Impure only in the fs reads. */
export function detectProfile(ws: string): VerifyProfile {
  let pkg: unknown = null;
  try {
    const p = join(ws, 'package.json');
    if (existsSync(p)) pkg = JSON.parse(readFileSync(p, 'utf-8'));
  } catch { /* malformed package.json — treat as no scripts */ }

  const hasTsconfig = existsSync(join(ws, 'tsconfig.json'));
  const detected = deriveChecks(pkg, { hasTsconfig });

  let override: unknown = null;
  try {
    const c = join(ws, '.webide', 'verify.json');
    if (existsSync(c)) override = JSON.parse(readFileSync(c, 'utf-8'));
  } catch { /* malformed config — fall back to detection */ }

  return mergeProfile(detected, override);
}

// ── Output shaping (pure) ──────────────────────────

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abps]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:Bearer|Authorization:)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b([A-Za-z0-9_]*(?:token|secret|password|passwd|api[_-]?key)[A-Za-z0-9_]*)\s*[:=]\s*["']?([^\s"',;]{8,})/gi,
];

/**
 * Strip anything that looks like a credential from tool output.
 *
 * Test output echoes fixtures and env dumps; a failing auth test is exactly the
 * kind of thing that prints a real token. §6 of MULAI.md is explicit that a
 * token must never reach a log or a prompt, and this payload goes to a remote
 * provider — so it is redacted here, not at the UI edge.
 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, (match, ...rest) => {
      // The key=value pattern captures the key; keep it, mask only the value.
      const key = typeof rest[0] === 'string' ? rest[0] : null;
      const value = typeof rest[1] === 'string' ? rest[1] : null;
      if (key && value) return match.replace(value, '[REDACTED]');
      return '[REDACTED]';
    });
  }
  return out;
}

/**
 * Squeeze a check's output down to something worth paying for.
 *
 * Three passes: collapse runs of identical lines (test runners love repeating
 * the same failure), drop obvious pass-noise, then head+tail window so we keep
 * both the first error and the summary — the middle of a failing test log is
 * almost never where the answer is.
 */
export function trimOutput(raw: string, maxBytes: number = MAX_FEEDBACK_BYTES): string {
  if (!raw) return '';
  const redacted = redactSecrets(raw);

  const lines = redacted.split(/\r?\n/);
  const kept: string[] = [];
  let lastLine: string | null = null;
  let repeats = 0;

  const flushRepeats = () => {
    if (repeats > 0) {
      kept.push(`  ... (previous line repeated ${repeats}x)`);
      repeats = 0;
    }
  };

  for (const line of lines) {
    // Passing assertions are the majority of a test log and carry no signal.
    if (/^\s*(?:✔|ok \d+|PASS\b|✓)/.test(line)) continue;
    if (line === lastLine && line.trim() !== '') { repeats++; continue; }
    flushRepeats();
    kept.push(line);
    lastLine = line;
  }
  flushRepeats();

  // Trailing blank lines add bytes and nothing else.
  while (kept.length && kept[kept.length - 1].trim() === '') kept.pop();

  const joined = kept.join('\n');
  if (Buffer.byteLength(joined, 'utf8') <= maxBytes) return joined;

  // Window: 60% head (where the first real error lives) / 40% tail (the summary).
  const headBytes = Math.floor(maxBytes * 0.6);
  const tailBytes = maxBytes - headBytes;
  const buf = Buffer.from(joined, 'utf8');
  const head = buf.subarray(0, headBytes).toString('utf8');
  const tail = buf.subarray(buf.length - tailBytes).toString('utf8');
  const omitted = buf.length - headBytes - tailBytes;
  return `${head}\n... (${omitted} bytes omitted from the middle) ...\n${tail}`;
}

/**
 * Fingerprint a failure so we can tell "still broken" from "broken the same way".
 *
 * Volatile parts — durations, timestamps, absolute paths, hex ids, ports — are
 * normalised out, because they change on every run and would make every
 * identical failure look novel. Everything else is signal.
 */
export function errorSignature(results: Array<Pick<CheckResult, 'id' | 'ok' | 'output'>>): string {
  const parts = results
    .filter(r => !r.ok)
    .map(r => {
      const normalized = r.output
        .replace(/\d+(?:\.\d+)?\s*ms\b/gi, 'Nms')
        .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[.\d]*Z?\b/g, 'TIME')
        .replace(/\b(?:[A-Za-z]:)?[\\/][\w.\-\\/]{6,}?([\w.-]+\.[a-z]{2,4})\b/gi, '$1')
        .replace(/\b0x[0-9a-f]+\b/gi, 'HEX')
        .replace(/\b[0-9a-f]{7,40}\b/gi, 'HASH')
        .replace(/:\d+:\d+\b/g, ':L:C')
        .replace(/\bport\s+\d+/gi, 'port N')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      return `${r.id}|${normalized}`;
    });
  if (parts.length === 0) return '';

  // Small non-crypto hash — this is a change detector, not a security boundary.
  const joined = parts.join('\n');
  let h1 = 0x811c9dc5;
  for (let i = 0; i < joined.length; i++) {
    h1 ^= joined.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, '0');
}

// ── Repair decision (pure) ─────────────────────────

export type RepairDecision =
  | { action: 'pass' }
  | { action: 'retry'; attempt: number }
  | { action: 'give_up'; reason: 'attempts_exhausted' | 'no_progress' };

/**
 * Decide what happens after a gate run.
 *
 * The no-progress rule is the one that saves real money: if attempt N produced
 * byte-identical failures to attempt N-1, the model is not converging, it is
 * looping. Two identical results is enough evidence to stop — a third costs the
 * same tokens to learn the same thing.
 */
export function decideRepair(
  run: Pick<VerifyRun, 'ok' | 'signature'>,
  previousSignature: string | null,
  attemptsUsed: number,
  maxAttempts: number,
): RepairDecision {
  if (run.ok) return { action: 'pass' };
  if (attemptsUsed >= maxAttempts) return { action: 'give_up', reason: 'attempts_exhausted' };
  if (previousSignature !== null && previousSignature === run.signature) {
    return { action: 'give_up', reason: 'no_progress' };
  }
  return { action: 'retry', attempt: attemptsUsed + 1 };
}

// ── Feedback rendering (pure) ──────────────────────

/**
 * Build the message handed back to the model on failure.
 *
 * Only the failing checks, only their trimmed output, and an explicit ban on the
 * shortcut every model reaches for — deleting the test instead of fixing the
 * code. The instruction is blunt on purpose; polite phrasing gets ignored.
 */
export function formatRepairFeedback(run: VerifyRun, attempt: number, maxAttempts: number): string {
  const failed = run.results.filter(r => !r.ok);
  const lines: string[] = [
    `VERIFY GATE FAILED (attempt ${attempt} of ${maxAttempts}). Your change is not finished.`,
    '',
  ];
  for (const r of failed) {
    const status = r.timedOut ? 'TIMED OUT' : `exit ${r.exitCode ?? '?'}`;
    lines.push(`### ${r.id} — \`${r.command}\` (${status})`);
    lines.push(r.output || '(no output)');
    lines.push('');
  }
  lines.push(
    'Fix the CAUSE of these failures, then stop and let the gate re-run.',
    'Do NOT delete, skip, or weaken tests to make this pass. Do NOT change the check commands.',
    'If the failure is unrelated to your change, say so explicitly instead of working around it.',
  );
  return lines.join('\n');
}

/** One-line summary for the UI notification stream. */
export function formatVerifySummary(run: VerifyRun): string {
  const failed = run.results.filter(r => !r.ok);
  if (failed.length === 0) {
    const names = run.results.map(r => r.id).join(', ');
    return `Verify passed (${names}).`;
  }
  return `Verify failed: ${failed.map(r => (r.timedOut ? `${r.id} timed out` : r.id)).join(', ')}.`;
}

// ── Execution (impure) ─────────────────────────────

export interface RunChecksDeps {
  /** Injected so tests never shell out. Returns combined stdout+stderr. */
  exec?: (command: string, cwd: string, timeoutMs: number) => { ok: boolean; output: string; exitCode: number | null; timedOut: boolean };
  now?: () => number;
}

function defaultExec(command: string, cwd: string, timeoutMs: number) {
  try {
    const output = execSync(command, {
      cwd,
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe'],
    }) as string;
    return { ok: true, output: output || '', exitCode: 0, timedOut: false };
  } catch (err: any) {
    const timedOut =
      err?.signal === 'SIGKILL' || err?.signal === 'SIGTERM' || /ETIMEDOUT|timed? ?out/i.test(err?.message || '');
    const output = `${err?.stdout || ''}\n${err?.stderr || ''}`.trim() || String(err?.message || 'unknown error');
    return { ok: false, output, exitCode: typeof err?.status === 'number' ? err.status : null, timedOut };
  }
}

/**
 * Run the profile's checks in order, stopping at the first failure.
 *
 * Fail-fast is deliberate: once typecheck is red, the test and build output is
 * downstream noise that would cost tokens to send and teach the model nothing.
 */
export function runChecks(ws: string, profile: VerifyProfile, deps: RunChecksDeps = {}): VerifyRun {
  const exec = deps.exec || defaultExec;
  const now = deps.now || Date.now;
  const results: CheckResult[] = [];

  for (const check of profile.checks) {
    const started = now();
    const r = exec(check.command, ws, check.timeoutMs);
    results.push({
      id: check.id,
      command: check.command,
      ok: r.ok,
      output: r.ok ? '' : trimOutput(r.output),
      exitCode: r.exitCode,
      timedOut: r.timedOut,
      durationMs: now() - started,
    });
    if (!r.ok) break; // fail fast
  }

  const ok = results.length > 0 && results.every(r => r.ok);
  return { ok, results, signature: errorSignature(results) };
}

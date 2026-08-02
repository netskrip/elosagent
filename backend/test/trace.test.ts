import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  startTraceRun, appendTraceStep, finishTraceRun,
  listTraceRuns, getTraceRun, lastRunDigest, hasTraces,
} from '../src/trace';

// ── Run-trace recorder (loop observability) ────────
// Pin the JSONL lifecycle: start → append steps → finish produces a readable
// summary; list/get/digest read it back. No network, no LLM.

const dirs: string[] = [];
function ws(): string {
  const d = mkdtempSync(join(tmpdir(), 'elos-trace-'));
  dirs.push(d);
  return d;
}
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('a run starts, records steps, and finalizes with a summary', () => {
  const w = ws();
  const { id } = startTraceRun(w, 'gpt-4o', 'fix the bug');
  assert.ok(id);

  appendTraceStep(w, id, { kind: 'llm', name: 'llm_call', detail: 'prompt 100 · completion 20', tokensIn: 100, tokensOut: 20 });
  appendTraceStep(w, id, { kind: 'tool', name: 'read_file', detail: '{"path":"src/a.ts"}', isError: false });
  appendTraceStep(w, id, { kind: 'done', name: 'done', detail: 'fixed' });
  finishTraceRun(w, id, { status: 'done' });

  const run = getTraceRun(w, id);
  assert.ok(run, 'run should be readable after finish');
  assert.equal(run!.status, 'done');
  assert.equal(run!.userPrompt, 'fix the bug');
  assert.equal(run!.stepCount, 3);
  assert.equal(run!.toolCalls, 1);
  assert.equal(run!.totalTokens, 120); // 100 prompt + 20 completion
  assert.ok(run!.durationMs >= 0);
  assert.equal(run!.steps.length, 3);
  assert.equal(run!.steps[1].name, 'read_file');
  // steps get 1-based sequential indices
  assert.deepEqual(run!.steps.map((s) => s.step), [1, 2, 3]);
});

test('an error run records the last error and status', () => {
  const w = ws();
  const { id } = startTraceRun(w, 'gpt-4o', 'deploy');
  appendTraceStep(w, id, { kind: 'tool', name: 'run_command', detail: 'exit 1', isError: true });
  finishTraceRun(w, id, { status: 'error', error: 'command failed with exit 1' });

  const run = getTraceRun(w, id)!;
  assert.equal(run.status, 'error');
  assert.equal(run.lastError, 'command failed with exit 1');
  assert.equal(run.toolCalls, 1);
});

test('a stopped run records stopped status', () => {
  const w = ws();
  const { id } = startTraceRun(w, 'gpt-4o', 'long task');
  appendTraceStep(w, id, { kind: 'stop', name: 'stopped', detail: 'Aborted by caller' });
  finishTraceRun(w, id, { status: 'stopped' });
  assert.equal(getTraceRun(w, id)!.status, 'stopped');
});

test('listTraceRuns returns newest first with summary fields only', () => {
  const w = ws();
  const a = startTraceRun(w, 'gpt-4o', 'first');
  finishTraceRun(w, a.id, { status: 'done' });
  const b = startTraceRun(w, 'gpt-4o', 'second');
  finishTraceRun(w, b.id, { status: 'error', error: 'boom' });

  const runs = listTraceRuns(w, 10);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].id, b.id, 'newest first');
  assert.equal(runs[0].userPrompt, 'second');
  assert.equal(runs[0].lastError, 'boom');
  assert.equal('steps' in runs[0], false, 'list endpoint must not include steps');
});

test('lastRunDigest is a compact, token-thrifty summary of the newest run', () => {
  const w = ws();
  const { id } = startTraceRun(w, 'gpt-4o', 'refactor auth');
  appendTraceStep(w, id, { kind: 'llm', name: 'llm_call', detail: 'prompt 10 · completion 5', tokensIn: 10, tokensOut: 5 });
  appendTraceStep(w, id, { kind: 'tool', name: 'edit_file', detail: '{"path":"auth.ts"}', isError: false });
  appendTraceStep(w, id, { kind: 'tool', name: 'run_command', detail: 'exit 2', isError: true });
  appendTraceStep(w, id, { kind: 'done', name: 'done', detail: 'done' });
  finishTraceRun(w, id, { status: 'done' });

  const digest = lastRunDigest(w);
  assert.ok(digest, 'digest exists after a run');
  assert.ok(digest!.includes('[Last run digest'), 'digest has its header');
  assert.ok(digest!.includes('refactor auth'), 'digest references the prompt');
  assert.ok(digest!.includes('edit_file'), 'digest shows tool names');
});

test('hasTraces is false for a fresh workspace, true after a run', () => {
  const w = ws();
  assert.equal(hasTraces(w), false);
  const { id } = startTraceRun(w, 'gpt-4o', 'hello');
  finishTraceRun(w, id, { status: 'done' });
  assert.equal(hasTraces(w), true);
});

test('steps are clipped to a bounded size so files cannot balloon', () => {
  const w = ws();
  const { id } = startTraceRun(w, 'gpt-4o', 'x');
  const longDetail = 'z'.repeat(5000);
  appendTraceStep(w, id, { kind: 'tool', name: 'read_file', detail: longDetail });
  const run = getTraceRun(w, id)!;
  assert.ok(run.steps[0].detail!.length <= 300, 'detail is clipped');
});

test('unknown run ids are ignored without throwing', () => {
  const w = ws();
  appendTraceStep(w, 'nope', { kind: 'tool', name: 'x', detail: 'y' });
  finishTraceRun(w, 'nope', { status: 'done' });
  assert.equal(getTraceRun(w, 'nope'), null);
  assert.equal(lastRunDigest(w), null);
});

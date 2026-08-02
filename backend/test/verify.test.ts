import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveChecks, mergeProfile, redactSecrets, trimOutput, errorSignature,
  decideRepair, formatRepairFeedback, formatVerifySummary, runChecks,
  DEFAULT_MAX_ATTEMPTS, DEFAULT_TIMEOUT_MS, MAX_FEEDBACK_BYTES,
  type VerifyProfile, type CheckResult,
} from '../src/verify';

// ── Profile detection ──────────────────────────────

test('deriveChecks picks up the scripts a project actually defines', () => {
  const checks = deriveChecks({ scripts: { test: 'vitest', build: 'tsc' } });
  assert.deepEqual(checks.map(c => c.id), ['test', 'build']);
  assert.equal(checks[0].command, 'npm test');
  assert.equal(checks[1].command, 'npm run build');
  assert.equal(checks[0].timeoutMs, DEFAULT_TIMEOUT_MS);
});

test('deriveChecks never invents a command for a project without scripts', () => {
  assert.deepEqual(deriveChecks({}), []);
  assert.deepEqual(deriveChecks(null), []);
  assert.deepEqual(deriveChecks('not an object'), []);
  assert.deepEqual(deriveChecks({ scripts: null }), []);
  // Empty string scripts are not runnable checks.
  assert.deepEqual(deriveChecks({ scripts: { test: '   ' } }), []);
});

test('deriveChecks prefers an explicit typecheck script and puts it first', () => {
  const checks = deriveChecks({ scripts: { typecheck: 'tsc --noEmit', test: 'node --test', build: 'tsc' } });
  assert.deepEqual(checks.map(c => c.id), ['typecheck', 'test', 'build']);
  assert.equal(checks[0].command, 'npm run typecheck');
});

test('deriveChecks falls back to tsc --noEmit only when a tsconfig exists and no build would do it', () => {
  assert.deepEqual(
    deriveChecks({ scripts: { test: 'node --test' } }, { hasTsconfig: true }).map(c => c.command),
    ['npx tsc --noEmit', 'npm test'],
  );
  // No tsconfig — tsc would fail with "no inputs found", so we don't add it.
  assert.deepEqual(
    deriveChecks({ scripts: { test: 'node --test' } }, { hasTsconfig: false }).map(c => c.id),
    ['test'],
  );
  // A build script already runs tsc — don't pay for the same check twice.
  assert.deepEqual(
    deriveChecks({ scripts: { test: 'node --test', build: 'tsc' } }, { hasTsconfig: true }).map(c => c.id),
    ['test', 'build'],
  );
});

test('mergeProfile defaults to enabled with the detected checks', () => {
  const detected = deriveChecks({ scripts: { test: 'node --test' } });
  const p = mergeProfile(detected, null);
  assert.equal(p.enabled, true);
  assert.equal(p.maxAttempts, DEFAULT_MAX_ATTEMPTS);
  assert.deepEqual(p.checks.map(c => c.id), ['test']);
});

test('mergeProfile reports disabled when there is nothing to check', () => {
  // Nothing to gate on is not the same as a gate that passes — callers must be
  // able to skip the whole path.
  assert.equal(mergeProfile([], null).enabled, false);
  assert.equal(mergeProfile([], { enabled: true }).enabled, false);
});

test('mergeProfile lets the user switch the gate off', () => {
  const detected = deriveChecks({ scripts: { test: 'node --test' } });
  assert.equal(mergeProfile(detected, { enabled: false }).enabled, false);
  // Only an explicit false disables — a junk value must not silently disable.
  assert.equal(mergeProfile(detected, { enabled: 'nope' }).enabled, false);
  assert.equal(mergeProfile(detected, { enabled: undefined }).enabled, true);
});

test('mergeProfile lets an explicit checks array replace detection entirely', () => {
  const detected = deriveChecks({ scripts: { test: 'node --test' } });
  const p = mergeProfile(detected, {
    checks: [
      { id: 'lint', command: 'make lint', timeoutMs: 5000 },
      { command: 'make test' },
      { id: 'bad', command: '   ' },
      'garbage',
    ],
  });
  assert.deepEqual(p.checks.map(c => c.id), ['lint', 'check2']);
  assert.equal(p.checks[0].timeoutMs, 5000);
  assert.equal(p.checks[1].command, 'make test');
  assert.equal(p.checks[1].timeoutMs, DEFAULT_TIMEOUT_MS);
});

test('mergeProfile clamps attempts and timeouts to sane bounds', () => {
  const detected = deriveChecks({ scripts: { test: 'node --test' } });
  assert.equal(mergeProfile(detected, { maxAttempts: 99 }).maxAttempts, 5);
  assert.equal(mergeProfile(detected, { maxAttempts: 0 }).maxAttempts, 0);
  assert.equal(mergeProfile(detected, { maxAttempts: -3 }).maxAttempts, DEFAULT_MAX_ATTEMPTS);
  assert.equal(mergeProfile(detected, { maxAttempts: 2.7 }).maxAttempts, 2);
  const p = mergeProfile(detected, { checks: [{ id: 'x', command: 'sleep 1', timeoutMs: 9_999_999 }] });
  assert.equal(p.checks[0].timeoutMs, 600_000);
});

// ── Secret redaction (MULAI.md §6: no credential may reach a prompt) ──

test('redactSecrets masks the token shapes that show up in failing auth tests', () => {
  const samples = [
    'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    'github_pat_11ABCDE0000aaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbb',
    'sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'xoxb-123456789012-abcdefghijklmno',
    'AKIAIOSFODNN7EXAMPLE',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ];
  for (const s of samples) {
    const out = redactSecrets(`expected token ${s} in header`);
    assert.equal(out.includes(s), false, `leaked: ${s}`);
    assert.equal(out.includes('[REDACTED]'), true);
  }
});

test('redactSecrets keeps the key but masks the value for key=value pairs', () => {
  const out = redactSecrets('ELOS_BOOTSTRAP_TOKEN=s3cretValue123456\napi_key: "abcdef1234567890"');
  assert.equal(out.includes('s3cretValue123456'), false);
  assert.equal(out.includes('abcdef1234567890'), false);
  // The key name is diagnostic information the model needs.
  assert.equal(out.includes('ELOS_BOOTSTRAP_TOKEN'), true);
  assert.equal(out.includes('api_key'), true);
});

test('redactSecrets leaves ordinary failure text alone', () => {
  const text = "AssertionError: expected 'foo' to equal 'bar'\n  at test/app.test.ts:12:3";
  assert.equal(redactSecrets(text), text);
});

// ── Output trimming ────────────────────────────────

test('trimOutput drops passing noise and keeps the failure', () => {
  const raw = [
    '✔ does a thing (1.2ms)',
    'ok 1 - another thing',
    'PASS src/a.test.ts',
    '✗ breaks badly',
    'AssertionError: nope',
  ].join('\n');
  const out = trimOutput(raw);
  assert.equal(out.includes('does a thing'), false);
  assert.equal(out.includes('another thing'), false);
  assert.equal(out.includes('PASS src/a.test.ts'), false);
  assert.equal(out.includes('✗ breaks badly'), true);
  assert.equal(out.includes('AssertionError: nope'), true);
});

test('trimOutput collapses repeated identical lines', () => {
  const raw = ['Error: boom', 'Error: boom', 'Error: boom', 'Error: boom', 'done'].join('\n');
  const out = trimOutput(raw);
  assert.equal(out.includes('repeated 3x'), true);
  assert.equal((out.match(/Error: boom/g) || []).length, 1);
});

test('trimOutput respects the byte budget and keeps both head and tail', () => {
  const raw = ['HEAD-MARKER', ...Array.from({ length: 4000 }, (_, i) => `line ${i} of filler content`), 'TAIL-MARKER'].join('\n');
  const out = trimOutput(raw);
  assert.ok(Buffer.byteLength(out, 'utf8') <= MAX_FEEDBACK_BYTES + 200, 'stayed within budget');
  assert.equal(out.includes('HEAD-MARKER'), true);
  assert.equal(out.includes('TAIL-MARKER'), true);
  assert.equal(out.includes('omitted from the middle'), true);
});

test('trimOutput redacts before trimming so a secret cannot survive in the window', () => {
  const out = trimOutput('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 failed');
  assert.equal(out.includes('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'), false);
});

test('trimOutput handles empty input', () => {
  assert.equal(trimOutput(''), '');
  assert.equal(trimOutput('\n\n\n'), '');
});

// ── Error signatures ───────────────────────────────

const failing = (id: string, output: string): Pick<CheckResult, 'id' | 'ok' | 'output'> => ({ id, ok: false, output });

test('errorSignature is empty when nothing failed', () => {
  assert.equal(errorSignature([{ id: 'test', ok: true, output: '' }]), '');
  assert.equal(errorSignature([]), '');
});

test('errorSignature ignores volatile noise that changes every run', () => {
  const a = errorSignature([failing('test', 'FAIL app.test.ts (13.4ms) at 2026-08-02T10:00:00Z pid 0xAF3 port 3105')]);
  const b = errorSignature([failing('test', 'FAIL app.test.ts (902.1ms) at 2026-08-02T11:22:33Z pid 0xBB1 port 4200')]);
  assert.equal(a, b, 'same failure should fingerprint identically across runs');
});

test('errorSignature separates genuinely different failures', () => {
  const a = errorSignature([failing('test', 'AssertionError: expected 1 to equal 2')]);
  const b = errorSignature([failing('test', 'TypeError: x is not a function')]);
  assert.notEqual(a, b);
  // Same text, different check, is also a different failure.
  const c = errorSignature([failing('build', 'AssertionError: expected 1 to equal 2')]);
  assert.notEqual(a, c);
});

test('errorSignature is a short stable hex string', () => {
  const sig = errorSignature([failing('test', 'boom')]);
  assert.match(sig, /^[0-9a-f]{8}$/);
  assert.equal(sig, errorSignature([failing('test', 'boom')]));
});

// ── Repair decisions ───────────────────────────────

test('decideRepair passes a green run straight through', () => {
  assert.deepEqual(decideRepair({ ok: true, signature: '' }, null, 0, 3), { action: 'pass' });
  // Green wins even if attempts are exhausted.
  assert.deepEqual(decideRepair({ ok: true, signature: '' }, 'abc', 3, 3), { action: 'pass' });
});

test('decideRepair grants attempts up to the cap, then stops', () => {
  assert.deepEqual(decideRepair({ ok: false, signature: 'a1' }, null, 0, 3), { action: 'retry', attempt: 1 });
  assert.deepEqual(decideRepair({ ok: false, signature: 'a2' }, 'a1', 1, 3), { action: 'retry', attempt: 2 });
  assert.deepEqual(decideRepair({ ok: false, signature: 'a3' }, 'a2', 2, 3), { action: 'retry', attempt: 3 });
  assert.deepEqual(
    decideRepair({ ok: false, signature: 'a4' }, 'a3', 3, 3),
    { action: 'give_up', reason: 'attempts_exhausted' },
  );
});

test('decideRepair aborts early when the model stops making progress', () => {
  // Identical signature two runs running means the repair changed nothing.
  assert.deepEqual(
    decideRepair({ ok: false, signature: 'same' }, 'same', 1, 3),
    { action: 'give_up', reason: 'no_progress' },
  );
});

test('decideRepair treats maxAttempts of 0 as a report-only gate', () => {
  assert.deepEqual(
    decideRepair({ ok: false, signature: 'x' }, null, 0, 0),
    { action: 'give_up', reason: 'attempts_exhausted' },
  );
});

// ── Feedback rendering ─────────────────────────────

const run = (results: CheckResult[]) => ({
  ok: results.every(r => r.ok),
  results,
  signature: errorSignature(results),
});

const res = (over: Partial<CheckResult>): CheckResult => ({
  id: 'test', command: 'npm test', ok: false, output: 'AssertionError: nope',
  exitCode: 1, timedOut: false, durationMs: 10, ...over,
});

test('formatRepairFeedback shows only the failing checks and forbids the shortcut', () => {
  const r = run([res({ id: 'typecheck', command: 'npm run typecheck', ok: true, output: '' }), res({})]);
  const text = formatRepairFeedback(r, 1, 3);
  assert.equal(text.includes('attempt 1 of 3'), true);
  assert.equal(text.includes('npm test'), true);
  assert.equal(text.includes('AssertionError: nope'), true);
  // The passing check is not worth a single token.
  assert.equal(text.includes('npm run typecheck'), false);
  assert.match(text, /Do NOT delete, skip, or weaken tests/);
});

test('formatRepairFeedback labels a timeout as a timeout, not an exit code', () => {
  const text = formatRepairFeedback(run([res({ timedOut: true, exitCode: null, output: 'hung' })]), 2, 3);
  assert.equal(text.includes('TIMED OUT'), true);
  assert.equal(text.includes('exit null'), false);
});

test('formatVerifySummary reads clearly in both directions', () => {
  const green = run([res({ id: 'test', ok: true, output: '' }), res({ id: 'build', ok: true, output: '' })]);
  assert.equal(formatVerifySummary(green), 'Verify passed (test, build).');
  assert.equal(formatVerifySummary(run([res({ id: 'build' })])), 'Verify failed: build.');
  assert.equal(formatVerifySummary(run([res({ id: 'test', timedOut: true })])), 'Verify failed: test timed out.');
});

// ── Runner ─────────────────────────────────────────

const profile = (checks: Array<[string, string]>): VerifyProfile => ({
  enabled: true,
  maxAttempts: 3,
  checks: checks.map(([id, command]) => ({ id, command, timeoutMs: 1000 })),
});

test('runChecks runs every check in order when all pass', () => {
  const seen: string[] = [];
  const out = runChecks('/ws', profile([['typecheck', 'tsc'], ['test', 'npm test']]), {
    exec: (command, cwd) => {
      assert.equal(cwd, '/ws');
      seen.push(command);
      return { ok: true, output: 'fine', exitCode: 0, timedOut: false };
    },
  });
  assert.deepEqual(seen, ['tsc', 'npm test']);
  assert.equal(out.ok, true);
  assert.equal(out.signature, '');
  // Passing output is discarded — it is pure cost with no signal.
  assert.deepEqual(out.results.map(r => r.output), ['', '']);
});

test('runChecks fails fast so downstream noise is never paid for', () => {
  const seen: string[] = [];
  const out = runChecks('/ws', profile([['typecheck', 'tsc'], ['test', 'npm test'], ['build', 'npm run build']]), {
    exec: (command) => {
      seen.push(command);
      return command === 'tsc'
        ? { ok: false, output: 'TS2322: nope', exitCode: 2, timedOut: false }
        : { ok: true, output: '', exitCode: 0, timedOut: false };
    },
  });
  assert.deepEqual(seen, ['tsc'], 'stopped at the first red check');
  assert.equal(out.ok, false);
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].output.includes('TS2322'), true);
  assert.match(out.signature, /^[0-9a-f]{8}$/);
});

test('runChecks trims and redacts the output it stores', () => {
  const out = runChecks('/ws', profile([['test', 'npm test']]), {
    exec: () => ({
      ok: false,
      output: `✔ passing thing\nleaked ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n${'x'.repeat(50_000)}`,
      exitCode: 1,
      timedOut: false,
    }),
  });
  const stored = out.results[0].output;
  assert.equal(stored.includes('ghp_ABCDEFG'), false);
  assert.equal(stored.includes('passing thing'), false);
  assert.ok(Buffer.byteLength(stored, 'utf8') <= MAX_FEEDBACK_BYTES + 200);
});

test('runChecks records timeouts and duration', () => {
  let t = 1000;
  const out = runChecks('/ws', profile([['test', 'npm test']]), {
    exec: () => { t += 250; return { ok: false, output: 'killed', exitCode: null, timedOut: true }; },
    now: () => t,
  });
  assert.equal(out.results[0].timedOut, true);
  assert.equal(out.results[0].exitCode, null);
  assert.equal(out.results[0].durationMs, 250);
});

test('runChecks on an empty profile is not a pass', () => {
  // A gate with nothing to run must never report green — that would launder an
  // unverified change as verified.
  const out = runChecks('/ws', { enabled: true, maxAttempts: 3, checks: [] }, {
    exec: () => { throw new Error('should not run'); },
  });
  assert.equal(out.ok, false);
  assert.deepEqual(out.results, []);
});

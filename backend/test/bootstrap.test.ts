import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOTSTRAP_BASE_DELAY_MS,
  BOOTSTRAP_MAX_DELAY_MS,
  BOOTSTRAP_QUIET_ATTEMPTS,
  bootstrapDelayMs,
  classifyBootstrap,
  isStaleTokenError,
  runBootstrapLoop,
  shouldRefreshToken,
  type BootstrapOutcome,
} from '../../frontend/src/lib/bootstrap';

// These guard the bug that made a 1-second startup race look like an auth
// failure: Vite came up before the backend, the single bootstrap attempt hit a
// closed port, and nothing ever tried again — so every later request was
// answered "Unauthorized — missing/invalid session token".

// ── classifyBootstrap ──────────────────────────────

test('classifyBootstrap: a refused connection is transient, not fatal', () => {
  // The exact startup-race case. If this ever returns anything but 'retry',
  // the tab goes permanently dead whenever the backend is a second late.
  assert.equal(classifyBootstrap('network'), 'retry');
});

test('classifyBootstrap: 403 is fatal and must never be retried', () => {
  // The backend has considered this origin and refused it. Retrying cannot
  // change the answer; it just hammers the port.
  assert.equal(classifyBootstrap(403), 'forbidden');
});

test('classifyBootstrap: 200 succeeds', () => {
  assert.equal(classifyBootstrap(200), 'ok');
});

test('classifyBootstrap: dev-proxy and server errors are transient', () => {
  for (const status of [500, 502, 503, 504]) {
    assert.equal(classifyBootstrap(status), 'retry', `status ${status}`);
  }
});

test('classifyBootstrap: 401 on bootstrap itself is transient, not fatal', () => {
  // Bootstrap is the unauthenticated route; a 401 here means something odd and
  // probably temporary (a proxy interposing), so recovering beats giving up.
  assert.equal(classifyBootstrap(401), 'retry');
});

// ── bootstrapDelayMs ───────────────────────────────

test('bootstrapDelayMs: doubles from the base delay', () => {
  const mid = () => 0.5; // no jitter offset
  assert.equal(bootstrapDelayMs(0, mid), BOOTSTRAP_BASE_DELAY_MS);
  assert.equal(bootstrapDelayMs(1, mid), 500);
  assert.equal(bootstrapDelayMs(2, mid), 1000);
  assert.equal(bootstrapDelayMs(3, mid), 2000);
  assert.equal(bootstrapDelayMs(4, mid), 4000);
});

test('bootstrapDelayMs: never exceeds the ceiling, however many attempts', () => {
  for (const attempt of [5, 10, 50, 1000, 100000]) {
    const delay = bootstrapDelayMs(attempt, () => 1);
    assert.ok(
      Number.isFinite(delay) && delay <= BOOTSTRAP_MAX_DELAY_MS * 1.2,
      `attempt ${attempt} produced ${delay}`,
    );
  }
});

test('bootstrapDelayMs: huge attempt counts stay finite (no 2**1024 overflow)', () => {
  // A tab left open against a dead backend keeps counting. Infinity here would
  // become NaN after the jitter maths and hang the loop forever.
  const delay = bootstrapDelayMs(5000, () => 0.5);
  assert.equal(delay, BOOTSTRAP_MAX_DELAY_MS);
});

test('bootstrapDelayMs: jitter stays within ±20%', () => {
  const low = bootstrapDelayMs(2, () => 0);
  const high = bootstrapDelayMs(2, () => 1);
  assert.equal(low, 800);
  assert.equal(high, 1200);
});

test('bootstrapDelayMs: the first retry is fast enough to hide the race', () => {
  // The whole point of starting at 250ms: the user should never see a banner
  // for a backend that is merely a second behind the dev server.
  const first = bootstrapDelayMs(0, () => 1);
  assert.ok(first <= 300, `first retry waited ${first}ms`);
});

test('bootstrapDelayMs: quiet window outlasts a typical backend boot', () => {
  const mid = () => 0.5;
  let total = 0;
  for (let i = 0; i < BOOTSTRAP_QUIET_ATTEMPTS; i++) total += bootstrapDelayMs(i, mid);
  // ~1.75s of silent retrying before the UI claims anything is wrong.
  assert.ok(total >= 1500, `quiet window only ${total}ms`);
});

// ── runBootstrapLoop ───────────────────────────────

const noSleep = async () => {};

test('runBootstrapLoop: retries until it succeeds', async () => {
  const outcomes: BootstrapOutcome[] = ['retry', 'retry', 'retry', 'ok'];
  let calls = 0;
  const result = await runBootstrapLoop({
    attempt: async () => outcomes[calls++],
    sleep: noSleep,
  });
  assert.equal(result, 'ok');
  assert.equal(calls, 4);
});

test('runBootstrapLoop: stops dead on forbidden after exactly one attempt', async () => {
  // The load-bearing assertion: a 403 must not turn into an infinite poll.
  let calls = 0;
  const result = await runBootstrapLoop({
    attempt: async () => { calls++; return 'forbidden'; },
    sleep: noSleep,
    maxAttempts: 50,
  });
  assert.equal(result, 'forbidden');
  assert.equal(calls, 1);
});

test('runBootstrapLoop: honours maxAttempts and reports giving up', async () => {
  let calls = 0;
  const result = await runBootstrapLoop({
    attempt: async () => { calls++; return 'retry'; },
    sleep: noSleep,
    maxAttempts: 3,
  });
  assert.equal(result, 'gave-up');
  assert.equal(calls, 3);
});

test('runBootstrapLoop: does not sleep after the final attempt', async () => {
  const sleeps: number[] = [];
  await runBootstrapLoop({
    attempt: async () => 'retry',
    sleep: async ms => { sleeps.push(ms); },
    maxAttempts: 3,
  });
  // Three attempts, two gaps between them.
  assert.equal(sleeps.length, 2);
});

test('runBootstrapLoop: waits with growing delays', async () => {
  const sleeps: number[] = [];
  await runBootstrapLoop({
    attempt: async () => 'retry',
    sleep: async ms => { sleeps.push(ms); },
    maxAttempts: 4,
    jitter: () => 0.5,
  });
  assert.deepEqual(sleeps, [250, 500, 1000]);
});

test('runBootstrapLoop: reports retries so the UI can stay quiet at first', async () => {
  const seen: number[] = [];
  await runBootstrapLoop({
    attempt: async () => 'retry',
    sleep: noSleep,
    maxAttempts: 5,
    onRetry: attempt => seen.push(attempt),
  });
  assert.deepEqual(seen, [0, 1, 2, 3]);
});

test('runBootstrapLoop: succeeding first time never sleeps', async () => {
  let slept = false;
  const result = await runBootstrapLoop({
    attempt: async () => 'ok',
    sleep: async () => { slept = true; },
  });
  assert.equal(result, 'ok');
  assert.equal(slept, false, 'a healthy backend must not delay startup');
});

test('runBootstrapLoop: recovers when the backend appears late', async () => {
  // Simulates the real log: the port is closed for the first second, then the
  // backend binds and bootstrap succeeds — with no user action at all.
  let elapsed = 0;
  let calls = 0;
  const backendUpAt = 1300;
  const result = await runBootstrapLoop({
    attempt: async () => { calls++; return elapsed >= backendUpAt ? 'ok' : 'retry'; },
    sleep: async ms => { elapsed += ms; },
    jitter: () => 0.5,
    maxAttempts: 20,
  });
  assert.equal(result, 'ok');
  assert.ok(calls <= 5, `took ${calls} attempts to notice the backend`);
});

// ── isStaleTokenError ──────────────────────────────

test('isStaleTokenError: the backend\u2019s token rejection is recoverable', () => {
  assert.equal(isStaleTokenError('Invalid session token'), true);
});

test('isStaleTokenError: an origin rejection is not', () => {
  // Re-bootstrapping cannot fix an untrusted origin, and looping on it would
  // spin forever against a backend that has already made up its mind.
  assert.equal(isStaleTokenError('Origin not allowed'), false);
});

test('isStaleTokenError: transport noise is not a token problem', () => {
  for (const message of ['xhr poll error', 'timeout', 'websocket error', '', undefined]) {
    assert.equal(isStaleTokenError(message), false, String(message));
  }
});

// ── shouldRefreshToken ─────────────────────────────

test('shouldRefreshToken: 401 triggers exactly one refresh and replay', () => {
  assert.equal(shouldRefreshToken(401, false), true);
  assert.equal(shouldRefreshToken(401, true), false, 'must not loop on repeated 401s');
});

test('shouldRefreshToken: other statuses are left alone', () => {
  for (const status of [200, 400, 403, 404, 500]) {
    assert.equal(shouldRefreshToken(status, false), false, `status ${status}`);
  }
});

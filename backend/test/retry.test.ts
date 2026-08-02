import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStreamWithRetry,
  computeRetryDelay,
  statusOf,
  sleep,
  RETRYABLE_STATUS,
  MAX_RETRIES,
  isExhaustedError,
} from '../src/agent';

// ── LLM retry / abort back-off ─────────────────────
// The retry loop sits between the user pressing Stop and a provider having a
// bad afternoon. Two things must hold: a transient failure is retried with
// growing back-off, and an abort wins immediately — including while we are
// asleep between attempts, which is exactly where a 2s wait makes a cancelled
// turn feel broken. All timing is injected, so the suite runs in milliseconds.

type Step = 'ok' | number | Error;

function fakeClient(script: Step[]) {
  const calls: Array<{ body: any; opts: any }> = [];
  const client = {
    chat: {
      completions: {
        create: async (body: any, opts: any) => {
          calls.push({ body, opts });
          const step = script[calls.length - 1] ?? script[script.length - 1] ?? 'ok';
          if (step === 'ok') return { stream: true, attempt: calls.length };
          if (typeof step === 'number') {
            const err: any = new Error(`HTTP ${step}`);
            err.status = step;
            throw err;
          }
          throw step;
        },
      },
    },
  };
  return { client, calls };
}

function abortError(): Error {
  return new DOMException('Aborted', 'AbortError') as unknown as Error;
}

/** Records the requested delays and never actually waits. */
function recordingSleep() {
  const delays: number[] = [];
  const fn = async (ms: number) => { delays.push(ms); };
  return { delays, fn };
}

const quiet = () => {};
const noJitter = () => 0;

// ── Happy path ─────────────────────────────────────

test('a call that succeeds first time is not retried and never sleeps', async () => {
  const { client, calls } = fakeClient(['ok']);
  const { delays, fn } = recordingSleep();
  const result = await createStreamWithRetry(client, { model: 'm' }, undefined, { sleepFn: fn, warn: quiet });
  assert.deepEqual(result, { stream: true, attempt: 1 });
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, []);
});

test('the signal is handed to the provider SDK, and omitted when there is none', async () => {
  const ac = new AbortController();
  const withSignal = fakeClient(['ok']);
  await createStreamWithRetry(withSignal.client, {}, ac.signal, { sleepFn: recordingSleep().fn, warn: quiet });
  assert.equal(withSignal.calls[0].opts.signal, ac.signal);

  const without = fakeClient(['ok']);
  await createStreamWithRetry(without.client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet });
  assert.equal(without.calls[0].opts, undefined);
});

// ── Which failures are retried ─────────────────────

for (const status of [403, 408, 429, 500, 502, 503, 504]) {
  test(`status ${status} is retried and can still succeed`, async () => {
    const { client, calls } = fakeClient([status, 'ok']);
    const { delays, fn } = recordingSleep();
    const result = await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
    assert.equal(result.attempt, 2);
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [500]);
  });
}

for (const status of [400, 401, 404, 409, 422]) {
  test(`status ${status} is permanent — one attempt, error surfaced as-is`, async () => {
    const { client, calls } = fakeClient([status, 'ok']);
    const { delays, fn } = recordingSleep();
    await assert.rejects(
      () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet }),
      (err: any) => err.status === status,
    );
    assert.equal(calls.length, 1, 'a permanent failure must not be retried');
    assert.deepEqual(delays, []);
  });
}

test('RETRYABLE_STATUS holds exactly the transient codes', () => {
  assert.deepEqual([...RETRYABLE_STATUS].sort((a, b) => a - b), [403, 408, 429, 500, 502, 503, 504]);
});

test('a status carried on err.response is read too, not just err.status', async () => {
  const wrapped: any = new Error('gateway');
  wrapped.response = { status: 503 };
  const { client, calls } = fakeClient([wrapped, 'ok']);
  const result = await createStreamWithRetry(client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet });
  assert.equal(result.attempt, 2);
  assert.equal(calls.length, 2);
});

test('statusOf prefers err.status, falls back to err.response.status, else undefined', () => {
  assert.equal(statusOf({ status: 429 }), 429);
  assert.equal(statusOf({ response: { status: 500 } }), 500);
  assert.equal(statusOf({ status: 429, response: { status: 500 } }), 429);
  assert.equal(statusOf(new Error('plain')), undefined);
  assert.equal(statusOf(undefined), undefined);
});

// ── Exhaustion ─────────────────────────────────────

test('a persistent transient failure stops after MAX_RETRIES and sleeps between each', async () => {
  const { client, calls } = fakeClient([500]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter }),
    (err: any) => err.status === 500,
  );
  assert.equal(calls.length, MAX_RETRIES + 1, 'first attempt plus MAX_RETRIES retries');
  assert.equal(delays.length, MAX_RETRIES, 'no sleep after the final attempt');
});

test('an exhausted 403 is translated into an explanation, not a bare status', async () => {
  const { client } = fakeClient([403]);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet }),
    (err: any) => {
      assert.match(err.message, /403/);
      assert.match(err.message, /provider/i);
      assert.doesNotMatch(err.message, /HTTP 403$/, 'the raw SDK message must not be what the user reads');
      return true;
    },
  );
});

test('an exhausted non-403 rethrows the original error object', async () => {
  const original: any = new Error('upstream exploded');
  original.status = 502;
  const { client } = fakeClient([original]);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet }),
    (err: any) => err === original,
  );
});

test('each retry is announced once so a stalled turn is explainable from the log', async () => {
  const warnings: string[] = [];
  const { client } = fakeClient([429]);
  await assert.rejects(() => createStreamWithRetry(client, {}, undefined, {
    sleepFn: recordingSleep().fn, warn: (m) => warnings.push(m), randomFn: noJitter,
  }));
  assert.equal(warnings.length, MAX_RETRIES);
  assert.match(warnings[0], /429/);
  assert.match(warnings[0], /Retry 1\/3/);
});

// ── Back-off schedule ──────────────────────────────

test('back-off doubles: 0.5s, 1s, 2s before jitter', async () => {
  const { client } = fakeClient([503]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(() => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter }));
  assert.deepEqual(delays, [500, 1000, 2000]);
});

test('jitter is added on top and never exceeds 299ms', () => {
  assert.equal(computeRetryDelay(0, () => 0), 500);
  assert.equal(computeRetryDelay(0, () => 0.999), 799);
  assert.equal(computeRetryDelay(1, () => 0.999), 1299);
  assert.equal(computeRetryDelay(2, () => 0.999), 2299);
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const base = 500 * Math.pow(2, attempt);
    for (const r of [0, 0.25, 0.5, 0.75, 0.9999]) {
      const d = computeRetryDelay(attempt, () => r);
      assert.ok(d >= base && d < base + 300, `delay ${d} out of band for attempt ${attempt}`);
    }
  }
});

test('the real jitter source keeps every delay inside its band', () => {
  for (let i = 0; i < 200; i++) {
    const d = computeRetryDelay(1);
    assert.ok(d >= 1000 && d < 1300, `delay ${d} escaped the band`);
  }
});

test('back-off grows strictly — a later retry always waits longer', () => {
  const worst = (a: number) => computeRetryDelay(a, () => 0.9999);
  const best = (a: number) => computeRetryDelay(a, () => 0);
  for (let a = 0; a < MAX_RETRIES; a++) {
    assert.ok(best(a + 1) > worst(a), 'jitter must never let attempt n+1 undercut attempt n');
  }
});

// ── Abort beats everything ─────────────────────────

test('an already-aborted signal short-circuits before the provider is called', async () => {
  const ac = new AbortController();
  ac.abort();
  const { client, calls } = fakeClient(['ok']);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, ac.signal, { sleepFn: recordingSleep().fn, warn: quiet }),
    (err: any) => err?.name === 'AbortError',
  );
  assert.equal(calls.length, 0, 'no request may leave after Stop');
});

test('aborting during the back-off sleep ends the run there and then', async () => {
  const ac = new AbortController();
  const { client, calls } = fakeClient([500]);
  const sleepFn = async () => { ac.abort(); throw abortError(); };
  await assert.rejects(
    () => createStreamWithRetry(client, {}, ac.signal, { sleepFn, warn: quiet }),
    (err: any) => err?.name === 'AbortError',
  );
  assert.equal(calls.length, 1, 'the retry after the abort must never be issued');
});

test('an abort that lands while sleeping is caught by the next loop guard', async () => {
  // The sleep resolves normally (a timer that already fired), but the signal
  // tripped meanwhile — the top-of-loop check is the last line of defence.
  const ac = new AbortController();
  const { client, calls } = fakeClient([500]);
  const sleepFn = async () => { ac.abort(); };
  await assert.rejects(
    () => createStreamWithRetry(client, {}, ac.signal, { sleepFn, warn: quiet }),
    (err: any) => err?.name === 'AbortError',
  );
  assert.equal(calls.length, 1);
});

test('an AbortError from the SDK is never mistaken for a retryable failure', async () => {
  const { client, calls } = fakeClient([abortError()]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet }),
    (err: any) => err?.name === 'AbortError',
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, [], 'a cancelled turn must not wait out a back-off');
});

test('a retryable status still aborts if the signal tripped during the request', async () => {
  const ac = new AbortController();
  const client = {
    chat: { completions: { create: async () => { ac.abort(); const e: any = new Error('503'); e.status = 503; throw e; } } },
  };
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, ac.signal, { sleepFn: fn, warn: quiet }),
    (err: any) => err.status === 503,
  );
  assert.deepEqual(delays, [], 'abort outranks the retry policy');
});

// ── sleep() itself ─────────────────────────────────

test('sleep resolves after its delay when nothing interrupts it', async () => {
  const started = Date.now();
  await sleep(20);
  assert.ok(Date.now() - started >= 18, 'sleep returned early');
});

test('sleep rejects immediately when the signal is already aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  const started = Date.now();
  await assert.rejects(() => sleep(5000, ac.signal), (err: any) => err?.name === 'AbortError');
  assert.ok(Date.now() - started < 500, 'a pre-aborted sleep must not wait');
});

test('sleep rejects mid-wait when the signal trips, without waiting out the timer', async () => {
  const ac = new AbortController();
  const started = Date.now();
  const pending = sleep(5000, ac.signal);
  setTimeout(() => ac.abort(), 10);
  await assert.rejects(() => pending, (err: any) => err?.name === 'AbortError');
  assert.ok(Date.now() - started < 1000, 'abort must cut the timer short');
});

test('sleep carries the caller reason when one was supplied', async () => {
  const ac = new AbortController();
  const reason = new Error('user pressed Stop');
  ac.abort(reason);
  await assert.rejects(() => sleep(50, ac.signal), (err: any) => err === reason);
});

test('aborting after a sleep already resolved is harmless', async () => {
  const ac = new AbortController();
  await sleep(5, ac.signal);
  ac.abort(); // the listener must already be detached — no late rejection, no leak
  await sleep(5);
});

// ── Exhausted / billing detection ──────────────────
// A quota/billing error must NOT be retried — it will never succeed and the
// user needs a clear message instead of a wall of identical retries.

test('isExhaustedError recognizes quota and billing messages in many shapes', () => {
  for (const msg of [
    'insufficient_quota',
    'You exceeded your current quota, please check your plan and billing details.',
    'Insufficient quota. Contact support.',
    'billing_not_active',
    'Billing has not been set up on your account.',
    'out of credits',
    'No credits left on this account.',
    'Payment required.',
    'error: insufficient quota for the model',
  ]) {
    assert.equal(isExhaustedError(new Error(msg)), true, `should detect: ${msg}`);
  }
});

test('isExhaustedError is false for transient and unrelated errors', () => {
  for (const msg of [
    'HTTP 429',
    'rate limit exceeded for requests per minute',
    'upstream request timeout',
    'Your request was blocked',
    'internal server error',
    '',
  ]) {
    assert.equal(isExhaustedError(new Error(msg)), false, `should NOT detect: ${msg}`);
  }
});

test('isExhaustedError reads nested SDK-style error bodies', () => {
  const err: any = new Error('API call failed');
  err.error = { message: 'You exceeded your current quota, please check your plan and billing details.' };
  assert.equal(isExhaustedError(err), true);
});

test('createStreamWithRetry surfaces an exhausted error immediately, without retrying', async () => {
  const quotaError: any = new Error('You exceeded your current quota, please check your plan and billing details.');
  quotaError.status = 429;
  const { client, calls } = fakeClient([quotaError]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, randomFn: noJitter, warn: quiet }),
    /credits \/ quota|billing/i,
  );
  assert.equal(calls.length, 1, 'must not retry a quota error');
  assert.deepEqual(delays, [], 'must not sleep before surfacing a quota error');
});

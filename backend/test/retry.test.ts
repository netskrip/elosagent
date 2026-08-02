import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreamWithRetry, sleep, ProviderFailure } from '../src/agent';
import { MAX_ATTEMPTS, statusOf } from '../src/llmerror';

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
// Jitter is +/-12% around the base, so the *centre* of the band is rand() = 0.5.
// Pinning it there makes the schedule readable in assertions.
const noJitter = () => 0.5;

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
// The policy is not "which status code": it is "will trying again ever work".
// See llmerror.test.ts for the classification table itself; these tests cover
// what the orchestration does with the verdict.

for (const status of [408, 429, 500, 502, 503, 504, 529]) {
  test(`status ${status} is retried and can still succeed`, async () => {
    const { client, calls } = fakeClient([status, 'ok']);
    const { delays, fn } = recordingSleep();
    const result = await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
    assert.equal(result.attempt, 2);
    assert.equal(calls.length, 2);
    assert.equal(delays.length, 1);
  });
}

for (const status of [400, 401, 402, 404, 422]) {
  test(`status ${status} is permanent — one attempt, no sleeping`, async () => {
    const { client, calls } = fakeClient([status, 'ok']);
    const { delays, fn } = recordingSleep();
    await assert.rejects(
      () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet }),
      (err: any) => err instanceof ProviderFailure,
    );
    assert.equal(calls.length, 1, 'a permanent failure must not be retried');
    assert.deepEqual(delays, []);
  });
}

test('an out-of-credit 429 is NOT retried, even though 429 usually is', async () => {
  // The whole point of classification: this arrives looking like a rate limit.
  const err: any = new Error('You exceeded your current quota, please check your plan and billing details.');
  err.status = 429;
  err.error = { code: 'insufficient_quota' };
  const { client, calls } = fakeClient([err, 'ok']);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet }),
    (e: any) => {
      assert.equal(e.classification.kind, 'quota');
      assert.equal(e.userCanRetry, false);
      assert.match(e.message, /credit|billing/i);
      return true;
    },
  );
  assert.equal(calls.length, 1, 'a dry account must not be asked four times');
  assert.deepEqual(delays, [], 'and must not cost the user any waiting');
});

test('a plain 429 IS retried — the rate-limit case still works', async () => {
  const err: any = new Error('Rate limit reached for requests');
  err.status = 429;
  const { client, calls } = fakeClient([err, 'ok']);
  const { delays, fn } = recordingSleep();
  const result = await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
  assert.equal(result.attempt, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(delays, [4000], 'rate limits get a patient first back-off, not 0.5s');
});

test('a Retry-After header is honoured instead of the default schedule', async () => {
  const err: any = new Error('slow down');
  err.status = 429;
  err.headers = { 'retry-after': '11' };
  const { client } = fakeClient([err, 'ok']);
  const { delays, fn } = recordingSleep();
  await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
  assert.deepEqual(delays, [11000]);
});

test('a Retry-After shorter than our back-off does not shorten it', async () => {
  const err: any = new Error('slow down');
  err.status = 429;
  err.headers = { 'retry-after': '1' };
  const { client } = fakeClient([err, 'ok']);
  const { delays, fn } = recordingSleep();
  await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
  assert.deepEqual(delays, [4000], 'hammering a throttled endpoint on its own advice keeps you throttled');
});

test('an impossible wait is refused rather than held open', async () => {
  const err: any = new Error('slow down');
  err.status = 429;
  err.headers = { 'retry-after': '600' }; // ten minutes
  const { client, calls } = fakeClient([err]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet }),
    (e: any) => e instanceof ProviderFailure && e.userCanRetry === true,
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(delays, [], 'a turn must never silently sit on a ten-minute sleep');
});

test('a connection failure with no HTTP status is retried', async () => {
  // Previously invisible to a status-code policy: the most common failure for
  // a locally hosted model is the server going away, and it has no status.
  const err: any = new Error('fetch failed');
  err.code = 'ECONNRESET';
  const { client, calls } = fakeClient([err, 'ok']);
  const { delays, fn } = recordingSleep();
  const result = await createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter });
  assert.equal(result.attempt, 2);
  assert.equal(calls.length, 2);
  assert.deepEqual(delays, [1000]);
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

test('a persistent failure stops at the budget for its kind and sleeps between each', async () => {
  const { client, calls } = fakeClient([500]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: noJitter }),
    (err: any) => err instanceof ProviderFailure && err.classification.kind === 'overloaded',
  );
  assert.equal(calls.length, MAX_ATTEMPTS.overloaded + 1, 'first attempt plus its retries');
  assert.equal(delays.length, MAX_ATTEMPTS.overloaded, 'no sleep after the final attempt');
});

test('total waiting stays inside the budget however unlucky the schedule', async () => {
  const { client } = fakeClient([429]);
  const { delays, fn } = recordingSleep();
  await assert.rejects(() => createStreamWithRetry(client, {}, undefined, { sleepFn: fn, warn: quiet, randomFn: () => 1 }));
  const total = delays.reduce((a, b) => a + b, 0);
  assert.ok(total <= 75_000, `total wait ${total}ms exceeded the budget`);
});

test('an exhausted failure is explained, not surfaced as a bare status', async () => {
  const { client } = fakeClient([503]);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet }),
    (err: any) => {
      assert.ok(err instanceof ProviderFailure);
      assert.match(err.message, /overloaded|outage/i);
      assert.doesNotMatch(err.message, /^HTTP 503$/, 'the raw SDK message must not be what the user reads');
      return true;
    },
  );
});

test('the failure carries its classification so callers can react to the cause', async () => {
  const err: any = new Error('This model does not exist');
  err.status = 404;
  const { client } = fakeClient([err]);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, { sleepFn: recordingSleep().fn, warn: quiet }),
    (e: any) => e.classification.kind === 'not_found' && e.attempts === 0,
  );
});

test('the active provider and model are named in the message when known', async () => {
  const err: any = new Error('nope');
  err.status = 401;
  const { client } = fakeClient([err]);
  await assert.rejects(
    () => createStreamWithRetry(client, {}, undefined, {
      sleepFn: recordingSleep().fn, warn: quiet,
      context: { providerName: 'Groq', model: 'llama-3.3', otherProviders: 2 },
    }),
    (e: any) => {
      assert.match(e.message, /Groq/);
      return true;
    },
  );
});

// ── Telling the user ───────────────────────────────

test('each retry is announced once so a stalled turn is explainable from the log', async () => {
  const warnings: string[] = [];
  const { client } = fakeClient([503]);
  await assert.rejects(() => createStreamWithRetry(client, {}, undefined, {
    sleepFn: recordingSleep().fn, warn: (m) => warnings.push(m), randomFn: noJitter,
  }));
  // one line per retry, plus the final give-up line
  assert.equal(warnings.length, MAX_ATTEMPTS.overloaded + 1);
  assert.match(warnings[0], /503/);
  assert.match(warnings[0], /attempt 1 of/);
});

test('the user is told about the wait, not left with a silent spinner', async () => {
  const notices: string[] = [];
  const err: any = new Error('slow down');
  err.status = 429;
  err.headers = { 'retry-after': '30' };
  const { client } = fakeClient([err, 'ok']);
  await createStreamWithRetry(client, {}, undefined, {
    sleepFn: recordingSleep().fn, warn: quiet, randomFn: noJitter,
    onNotice: (t) => notices.push(t),
  });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /Rate limited/i);
  assert.match(notices[0], /30s/);
  assert.match(notices[0], /requested wait/);
});

test('a fatal failure produces no retry notices at all', async () => {
  const notices: string[] = [];
  const err: any = new Error('Your credit balance is too low to access the API');
  err.status = 400;
  const { client } = fakeClient([err]);
  await assert.rejects(() => createStreamWithRetry(client, {}, undefined, {
    sleepFn: recordingSleep().fn, warn: quiet, onNotice: (t) => notices.push(t),
  }));
  assert.deepEqual(notices, []);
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
  assert.ok(true);
});

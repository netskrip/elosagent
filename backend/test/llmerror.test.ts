import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyProviderError,
  decideRetry,
  describeFailure,
  formatRetryNotice,
  parseRetryAfter,
  parseDuration,
  providerMessageOf,
  MAX_ATTEMPTS,
  RETRY_BUDGET_MS,
  MAX_SINGLE_DELAY_MS,
  type FailureKind,
} from '../src/llmerror';

// ── Provider failure classification ────────────────
//
// This table is the safety net between "the provider said no" and what the user
// is told to do about it. Getting a kind wrong has real consequences in both
// directions: retrying a fatal error wastes the user's time and then confuses
// them, while giving up on a transient one loses work that would have succeeded
// a second later. Every branch below is a real message shape seen in the wild.

function err(init: Record<string, any>): any {
  const e: any = new Error(init.message ?? 'boom');
  Object.assign(e, init);
  return e;
}

// ── Out of money: the case blind retry insults ─────

const QUOTA_CASES: Array<[string, any]> = [
  ['OpenAI insufficient_quota on a 429', err({ status: 429, message: 'You exceeded your current quota, please check your plan and billing details.', error: { code: 'insufficient_quota' } })],
  ['OpenAI hard billing limit', err({ status: 429, message: 'Billing hard limit has been reached', error: { code: 'billing_hard_limit_reached' } })],
  ['Anthropic low balance on a 400', err({ status: 400, message: 'Your credit balance is too low to access the Anthropic API' })],
  ['OpenRouter 402', err({ status: 402, message: 'Payment Required' })],
  ['DeepSeek insufficient balance', err({ status: 402, message: 'Insufficient Balance' })],
  ['generic out of credit', err({ status: 429, message: 'Account has no credits remaining' })],
  ['free tier exhausted', err({ status: 429, message: 'You have hit the free tier limit for this model' })],
  ['nested error body only', err({ status: 429, response: { data: { error: { message: 'insufficient quota for this org' } } } })],
];

for (const [name, e] of QUOTA_CASES) {
  test(`quota: ${name}`, () => {
    const c = classifyProviderError(e);
    assert.equal(c.kind, 'quota');
    assert.equal(c.retryable, false, 'waiting cannot create credit');
  });
}

test('a rate limit that is NOT about money stays retryable', () => {
  const c = classifyProviderError(err({ status: 429, message: 'Rate limit reached for gpt-4o in organization org-x on requests per min' }));
  assert.equal(c.kind, 'rate_limit');
  assert.equal(c.retryable, true);
});

test('the money check beats the status code, not the other way round', () => {
  // 429 normally means rate_limit; the body overrules it.
  const rate = classifyProviderError(err({ status: 429, message: 'slow down' }));
  const money = classifyProviderError(err({ status: 429, message: 'slow down: insufficient_quota' }));
  assert.equal(rate.kind, 'rate_limit');
  assert.equal(money.kind, 'quota');
});

// ── Credentials and permissions ────────────────────

test('auth: a 401 is never retried', () => {
  const c = classifyProviderError(err({ status: 401, message: 'Incorrect API key provided: sk-abc***' }));
  assert.equal(c.kind, 'auth');
  assert.equal(c.retryable, false);
});

test('auth: an invalid key message is caught even on an odd status', () => {
  assert.equal(classifyProviderError(err({ status: 403, message: 'Invalid API key' })).kind, 'auth');
});

test('permission: a 403 that names a region or access wall is fatal', () => {
  assert.equal(classifyProviderError(err({ status: 403, message: 'Country, region, or territory not supported' })).kind, 'permission');
  assert.equal(classifyProviderError(err({ status: 403, message: 'You do not have access to model o3' })).kind, 'permission');
});

test('transient: a 403 from an edge WAF is retried, because that one clears', () => {
  const c = classifyProviderError(err({ status: 403, message: 'Your request was blocked. Cloudflare Ray ID: abc' }));
  assert.equal(c.kind, 'transient');
  assert.equal(c.retryable, true);
});

test('a WAF 403 that also reads like a permission wall is still treated as a blip', () => {
  // The case that makes the WAF check load-bearing: Cloudflare's own copy uses
  // the word "denied", which would otherwise sentence a recoverable blip to
  // "fatal, change your account settings".
  const c = classifyProviderError(err({ status: 403, message: 'Access denied | Cloudflare Ray ID: 8f2c' }));
  assert.equal(c.kind, 'transient');
  assert.equal(c.retryable, true);
});

test('an unexplained 403 leans transient — gateway blips are the common case', () => {
  assert.equal(classifyProviderError(err({ status: 403, message: 'Forbidden' })).kind, 'transient');
});

// ── Wrong model, wrong request ─────────────────────

test('not_found: an unknown model is fatal and named as such', () => {
  assert.equal(classifyProviderError(err({ status: 404, message: 'The model `gpt-5` does not exist' })).kind, 'not_found');
  assert.equal(classifyProviderError(err({ status: 400, message: 'model_not_found' })).kind, 'not_found');
  assert.equal(classifyProviderError(err({ status: 404, message: 'No endpoints found for qwen/qwen3' })).kind, 'not_found');
});

test('context_length: an oversized prompt is its own kind, whatever the status', () => {
  for (const e of [
    err({ status: 400, message: "This model's maximum context length is 128000 tokens", error: { code: 'context_length_exceeded' } }),
    err({ status: 413, message: 'Request too large' }),
    err({ status: 400, message: 'input length and `max_tokens` exceed context limit' }),
  ]) {
    assert.equal(classifyProviderError(e).kind, 'context_length');
  }
});

test('bad_request: an unsupported parameter is fatal, not a hiccup', () => {
  const c = classifyProviderError(err({ status: 400, message: "Unsupported parameter: 'stream_options'" }));
  assert.equal(c.kind, 'bad_request');
  assert.equal(c.retryable, false);
});

// ── Transport failures, which have no status at all ─

test('network: node connection errors are retryable', () => {
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_SOCKET']) {
    const c = classifyProviderError(err({ code, message: 'request failed' }));
    assert.equal(c.kind, 'network', `${code} should be a network failure`);
    assert.equal(c.retryable, true);
  }
});

test('network: a bare "fetch failed" with no status is retryable', () => {
  assert.equal(classifyProviderError(err({ message: 'fetch failed' })).kind, 'network');
});

test('network: the cause chain is read, since undici hides the code there', () => {
  const c = classifyProviderError(err({ message: 'fetch failed', cause: { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:11434' } }));
  assert.equal(c.kind, 'network');
});

test('timeout: a stalled request is retried, but fewer times', () => {
  const c = classifyProviderError(err({ name: 'APIConnectionTimeoutError', message: 'Request timed out.' }));
  assert.equal(c.kind, 'timeout');
  assert.ok(MAX_ATTEMPTS.timeout < MAX_ATTEMPTS.network, 'a slow provider should not be waited on forever');
});

test('overloaded: 5xx and Anthropic 529 are retried patiently', () => {
  for (const status of [500, 502, 503, 504, 529]) {
    assert.equal(classifyProviderError(err({ status, message: 'upstream error' })).kind, 'overloaded');
  }
});

test('an unrecognised shape is retried conservatively rather than trusted', () => {
  const c = classifyProviderError({});
  assert.equal(c.kind, 'unknown');
  assert.equal(c.retryable, true);
  assert.ok(MAX_ATTEMPTS.unknown <= 2, 'an unknown failure gets the benefit of the doubt only briefly');
});

// ── Never leak a key while explaining a failure ────

test('a provider message that echoes a key is redacted before anyone sees it', () => {
  const c = classifyProviderError(err({ status: 401, message: 'Incorrect API key provided: sk-proj-abcdefghijklmnopqrstuvwxyz123456' }));
  assert.doesNotMatch(c.providerMessage, /abcdefghijklmnop/);
  assert.match(c.providerMessage, /REDACTED/);
});

test('a very long provider message is truncated, not pasted whole', () => {
  const c = classifyProviderError(err({ status: 500, message: 'x'.repeat(5000) }));
  assert.ok(c.providerMessage.length <= 300, `message was ${c.providerMessage.length} chars`);
});

test('providerMessageOf survives junk input without throwing', () => {
  assert.equal(typeof providerMessageOf(undefined), 'string');
  assert.equal(typeof providerMessageOf(null), 'string');
  assert.equal(typeof providerMessageOf('plain string'), 'string');
});

// ── Retry-After parsing ────────────────────────────

test('parseRetryAfter reads seconds, milliseconds and HTTP dates', () => {
  const now = Date.parse('2026-08-02T12:00:00Z');
  assert.equal(parseRetryAfter({ 'retry-after': '30' }, now), 30_000);
  assert.equal(parseRetryAfter({ 'retry-after-ms': '1500' }, now), 1500);
  assert.equal(parseRetryAfter({ 'Retry-After': 'Sun, 02 Aug 2026 12:00:20 GMT' }, now), 20_000);
});

test('parseRetryAfter reads a Headers-like object too', () => {
  const headers = new Map([['retry-after', '5']]);
  const asHeaders = { get: (k: string) => headers.get(k) ?? null };
  assert.equal(parseRetryAfter(asHeaders), 5000);
});

test('parseRetryAfter falls back to OpenAI reset hints', () => {
  assert.equal(parseRetryAfter({ 'x-ratelimit-reset-requests': '6m0s' }), 360_000);
  assert.equal(parseRetryAfter({ 'x-ratelimit-reset-tokens': '1.5s' }), 1500);
});

test('parseRetryAfter returns undefined rather than NaN for junk', () => {
  assert.equal(parseRetryAfter(undefined), undefined);
  assert.equal(parseRetryAfter({}), undefined);
  assert.equal(parseRetryAfter({ 'retry-after': 'soon' }), undefined);
  assert.equal(parseRetryAfter({ 'retry-after': '' }), undefined);
});

test('a Retry-After date already in the past becomes zero, never negative', () => {
  const now = Date.parse('2026-08-02T12:00:00Z');
  assert.equal(parseRetryAfter({ 'retry-after': 'Sun, 02 Aug 2026 11:59:00 GMT' }, now), 0);
});

test('parseDuration handles the duration strings providers actually send', () => {
  assert.equal(parseDuration('6m0s'), 360_000);
  assert.equal(parseDuration('200ms'), 200);
  assert.equal(parseDuration('1h30m'), 5_400_000);
  assert.equal(parseDuration('2'), 2000);
  assert.equal(parseDuration('later'), undefined);
  assert.equal(parseDuration(''), undefined);
});

// ── Back-off decisions ─────────────────────────────

const fatalKinds: FailureKind[] = ['quota', 'auth', 'permission', 'not_found', 'context_length', 'bad_request'];

test('every fatal kind refuses immediately with reason "fatal"', () => {
  for (const kind of fatalKinds) {
    const d = decideRetry({ kind, retryable: false, providerMessage: '' }, 0, 0);
    assert.equal(d.retry, false, kind);
    assert.equal(d.reason, 'fatal', kind);
    assert.equal(d.delayMs, 0, kind);
  }
});

test('rate limits back off far more patiently than gateway hiccups', () => {
  const rl = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '' }, 0, 0, () => 0.5);
  const tr = decideRetry({ kind: 'transient', retryable: true, providerMessage: '' }, 0, 0, () => 0.5);
  assert.ok(rl.delayMs > tr.delayMs * 4, `rate limit ${rl.delayMs}ms vs transient ${tr.delayMs}ms`);
});

test('back-off grows with each attempt', () => {
  const at = (n: number) => decideRetry({ kind: 'overloaded', retryable: true, providerMessage: '' }, n, 0, () => 0.5).delayMs;
  assert.ok(at(1) > at(0));
  assert.ok(at(2) > at(1));
});

test('a stated Retry-After wins when it is longer, and loses when it is shorter', () => {
  const longer = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '', retryAfterMs: 20_000 }, 0, 0, () => 0.5);
  assert.equal(longer.delayMs, 20_000);
  const shorter = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '', retryAfterMs: 100 }, 0, 0, () => 0.5);
  assert.equal(shorter.delayMs, 4000, 'our floor still applies');
});

test('a wait longer than a turn should hold is refused, not truncated', () => {
  const d = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '', retryAfterMs: MAX_SINGLE_DELAY_MS + 1 }, 0, 0);
  assert.equal(d.retry, false);
  assert.equal(d.reason, 'wait_too_long');
});

test('attempts stop at the budget for the kind', () => {
  const c = { kind: 'transient' as const, retryable: true, providerMessage: '' };
  assert.equal(decideRetry(c, MAX_ATTEMPTS.transient - 1, 0).retry, true);
  const stop = decideRetry(c, MAX_ATTEMPTS.transient, 0);
  assert.equal(stop.retry, false);
  assert.equal(stop.reason, 'attempts_exhausted');
});

test('the total wait budget stops a schedule that would otherwise keep going', () => {
  const d = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '' }, 1, RETRY_BUDGET_MS - 500);
  assert.equal(d.retry, false);
  assert.equal(d.reason, 'budget_exhausted');
});

test('jitter never produces a delay below a sane floor', () => {
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const d = decideRetry({ kind: 'transient', retryable: true, providerMessage: '' }, 0, 0, () => r);
    assert.ok(d.delayMs >= 250, `delay ${d.delayMs} too small`);
  }
});

test('jitter stays within ±12% of the base', () => {
  const base = 4000; // rate_limit attempt 0
  for (let i = 0; i < 100; i++) {
    const d = decideRetry({ kind: 'rate_limit', retryable: true, providerMessage: '' }, 0, 0);
    assert.ok(d.delayMs >= base * 0.87 && d.delayMs <= base * 1.13, `delay ${d.delayMs} escaped the band`);
  }
});

test('the worst-case full schedule fits inside the advertised budget', () => {
  for (const kind of ['rate_limit', 'overloaded', 'network', 'transient', 'timeout', 'unknown'] as FailureKind[]) {
    let waited = 0;
    for (let a = 0; a < MAX_ATTEMPTS[kind]; a++) {
      const d = decideRetry({ kind, retryable: true, providerMessage: '' }, a, waited, () => 1);
      if (!d.retry) break;
      waited += d.delayMs;
    }
    assert.ok(waited <= RETRY_BUDGET_MS, `${kind} waited ${waited}ms`);
  }
});

// ── What the user is told ──────────────────────────

test('the out-of-credit message says top up, and does not suggest waiting', () => {
  const c = classifyProviderError(err({ status: 429, error: { code: 'insufficient_quota' }, message: 'quota' }));
  const advice = describeFailure(c, { providerName: 'OpenAI', otherProviders: 1 });
  assert.match(advice.message, /top up|billing limit/i);
  assert.match(advice.message, /will not fix/i);
  assert.equal(advice.userCanRetry, false);
  assert.match(advice.message, /1 other provider/);
});

test('with no second provider configured, the advice suggests adding one', () => {
  const c = classifyProviderError(err({ status: 402, message: 'Payment Required' }));
  const advice = describeFailure(c, { providerName: 'OpenRouter', otherProviders: 0 });
  assert.match(advice.message, /Add a second provider/i);
});

test('every kind produces a non-empty, actionable message', () => {
  const kinds: FailureKind[] = ['rate_limit', 'overloaded', 'transient', 'network', 'timeout', 'quota', 'auth', 'permission', 'not_found', 'context_length', 'bad_request', 'unknown'];
  for (const kind of kinds) {
    const advice = describeFailure({ kind, retryable: MAX_ATTEMPTS[kind] > 0, providerMessage: 'detail here' });
    assert.ok(advice.message.length > 30, `${kind} message too thin: ${advice.message}`);
    assert.ok(/\.$/.test(advice.message.trim()), `${kind} message should read as a sentence`);
  }
});

test('the message names the model when the model is the problem', () => {
  const c = classifyProviderError(err({ status: 404, message: 'model not found' }));
  const advice = describeFailure(c, { model: 'qwen3-coder' });
  assert.match(advice.message, /qwen3-coder/);
});

test('a local-model connection failure points at the local server', () => {
  const c = classifyProviderError(err({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:11434' }));
  const advice = describeFailure(c, { providerName: 'Ollama' });
  assert.match(advice.message, /local model|server is still running/i);
});

test('the retry notice states cause, wait and progress in one line', () => {
  const c = classifyProviderError(err({ status: 429, message: 'rate limited' }));
  const notice = formatRetryNotice(c, 0, 4000);
  assert.match(notice, /Rate limited/);
  assert.match(notice, /429/);
  assert.match(notice, /4\.0s/);
  assert.match(notice, /attempt 1 of 4/);
});

test('the notice says when the wait came from the provider rather than us', () => {
  const c = classifyProviderError(err({ status: 429, message: 'rate limited', headers: { 'retry-after': '30' } }));
  assert.match(formatRetryNotice(c, 1, 30_000), /requested wait/);
  const ours = classifyProviderError(err({ status: 503, message: 'overloaded' }));
  assert.doesNotMatch(formatRetryNotice(ours, 1, 6000), /requested wait/);
});

test('sub-second waits are not rendered as "0s"', () => {
  const c = classifyProviderError(err({ status: 503, message: 'x' }));
  assert.match(formatRetryNotice(c, 0, 400), /400ms/);
});

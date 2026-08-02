import { redactSecrets } from './verify';

// ── Provider failure classification (M20) ──────────
//
// A provider can fail for reasons that look identical on the wire and could not
// be more different in what the user should do about them. HTTP 429 is the worst
// offender: it means "slow down" (wait, it will work) and it also means "your
// account is out of credit" (waiting is pointless — nothing will change until
// someone pays). Retrying the second one is not resilience, it is four requests,
// several seconds of dead air, and then a raw provider string dumped in the chat.
//
// So the policy is driven by a *classification*, not by the status code alone:
// the status narrows it down, and the provider's error code / message decides.
// Everything here is pure and injectable so the whole table is testable without
// a network, a clock, or a paid account.

export type FailureKind =
  | 'rate_limit'     // slow down — retry, honour Retry-After
  | 'overloaded'     // provider is saturated — retry, patient back-off
  | 'transient'      // gateway hiccup / WAF blip / 5xx — retry, fast back-off
  | 'network'        // never reached the provider — retry, fast back-off
  | 'timeout'        // took too long — retry once or twice
  | 'quota'          // out of credit / hard billing limit — FATAL, do not retry
  | 'auth'           // bad or missing key — FATAL
  | 'permission'     // key valid, not allowed (model, region, org) — FATAL
  | 'not_found'      // model name wrong / route missing — FATAL
  | 'context_length' // prompt too big — FATAL for this shape, but recoverable by compacting
  | 'bad_request'    // malformed / unsupported parameter — FATAL
  | 'unknown';       // unclassified — retry conservatively

export interface Classification {
  kind: FailureKind;
  retryable: boolean;
  status?: number;
  /** Provider-supplied machine code, e.g. `insufficient_quota`. */
  code?: string;
  /** Provider's own message, redacted and trimmed. Never shown raw to the model. */
  providerMessage: string;
  /** Honour-this-first delay, in ms, when the provider told us how long to wait. */
  retryAfterMs?: number;
}

/** Attempt budget per kind. A fatal kind gets 0 — the point is to fail fast. */
export const MAX_ATTEMPTS: Record<FailureKind, number> = {
  rate_limit: 4,
  overloaded: 4,
  transient: 3,
  network: 4,
  timeout: 2,
  unknown: 2,
  quota: 0,
  auth: 0,
  permission: 0,
  not_found: 0,
  context_length: 0,
  bad_request: 0,
};

/**
 * Total wall-clock a single LLM call may spend waiting between retries.
 * A user staring at a spinner is the real budget being spent here, so the whole
 * schedule is bounded rather than each sleep being bounded individually.
 */
export const RETRY_BUDGET_MS = 75_000;

/** Longest single sleep we will accept, even if the provider asks for more. */
export const MAX_SINGLE_DELAY_MS = 45_000;

// ── Header parsing ─────────────────────────────────

/**
 * Read a wait instruction from the response headers. Providers disagree about
 * everything here: seconds, milliseconds, HTTP dates, and OpenAI's duration
 * strings (`6m0s`, `1.5s`, `200ms`). Returns undefined when nothing is usable —
 * an unparseable header must never become `NaN` sleep or a negative delay.
 */
export function parseRetryAfter(headers: unknown, now: number = Date.now()): number | undefined {
  const get = (name: string): string | undefined => {
    if (!headers) return undefined;
    const h = headers as any;
    if (typeof h.get === 'function') {
      const v = h.get(name);
      return typeof v === 'string' ? v : undefined;
    }
    // Plain objects: header names are case-insensitive on the wire.
    for (const key of Object.keys(h)) {
      if (key.toLowerCase() === name) {
        const v = h[key];
        return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
      }
    }
    return undefined;
  };

  const ms = get('retry-after-ms');
  if (ms) {
    const n = parseFloat(ms);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }

  const ra = get('retry-after');
  if (ra) {
    const secs = parseFloat(ra);
    if (Number.isFinite(secs) && /^\s*[\d.]+\s*$/.test(ra)) return Math.max(0, Math.round(secs * 1000));
    const date = Date.parse(ra);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }

  // OpenAI-style reset hints: `x-ratelimit-reset-requests: 6m0s`.
  for (const name of ['x-ratelimit-reset-requests', 'x-ratelimit-reset-tokens']) {
    const v = get(name);
    if (!v) continue;
    const parsed = parseDuration(v);
    if (parsed !== undefined) return parsed;
  }

  return undefined;
}

/** `6m0s` → 360000, `1.5s` → 1500, `200ms` → 200. Undefined when not a duration. */
export function parseDuration(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  if (/^[\d.]+$/.test(s)) {
    const n = parseFloat(s);
    return Number.isFinite(n) ? Math.round(n * 1000) : undefined;
  }
  const re = /([\d.]+)\s*(ms|s|m|h)/g;
  let total = 0;
  let matched = false;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const n = parseFloat(m[1]);
    if (!Number.isFinite(n)) continue;
    matched = true;
    total += n * (m[2] === 'ms' ? 1 : m[2] === 's' ? 1000 : m[2] === 'm' ? 60_000 : 3_600_000);
  }
  return matched ? Math.round(total) : undefined;
}

// ── Classification ─────────────────────────────────

/** Phrases that mean "this account cannot pay", whatever status they arrive with. */
const QUOTA_PATTERNS = [
  'insufficient_quota',
  'insufficient quota',
  'exceeded your current quota',
  'billing_hard_limit_reached',
  'billing hard limit',
  'credit balance is too low',
  'credit balance too low',
  'not enough credit',
  'insufficient credit',
  'insufficient_balance',
  'insufficient balance',
  'out of credit',
  'no credits',
  'requires more credits',
  'payment required',
  'quota exceeded',
  'exceeded your monthly',
  'spending limit',
  'account balance',
  'top up',
  'upgrade your plan',
  'free tier limit',
  'trial has expired',
  'subscription',
];

const AUTH_PATTERNS = [
  'invalid api key',
  'incorrect api key',
  'invalid_api_key',
  'no api key',
  'missing api key',
  'api key not found',
  'unauthorized',
  'authentication_error',
  'invalid authentication',
  'invalid token',
  'expired token',
  'revoked',
];

const PERMISSION_PATTERNS = [
  'not allowed',
  'do not have access',
  "don't have access",
  'does not have access',
  'permission_error',
  'permission denied',
  'unsupported_country',
  'unsupported country',
  'region',
  'not available in your',
  'organization must be verified',
  'model_not_allowed',
  'access denied',
];

const CONTEXT_PATTERNS = [
  'context_length_exceeded',
  'context length',
  'maximum context',
  'too many tokens',
  'reduce the length',
  'prompt is too long',
  'input length and `max_tokens`',
  'string too long',
  'request_too_large',
];

const NOT_FOUND_PATTERNS = [
  'model_not_found',
  'does not exist',
  'unknown model',
  'no such model',
  'model not found',
  'no endpoints found',
];

/** WAF / edge blips that arrive as 403 but have nothing to do with permissions. */
const WAF_PATTERNS = [
  'your request was blocked',
  'cloudflare',
  'attention required',
  'access to this page has been denied',
  'just a moment',
  'ddos',
  'captcha',
  'request blocked',
  'error code: 10',
];

const NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH',
  'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNABORTED', 'EPROTO',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
]);

const NETWORK_PATTERNS = [
  'socket hang up',
  'network error',
  'fetch failed',
  'connection error',
  'connection closed',
  'premature close',
  'terminated',
  'other side closed',
  'econnreset',
  'enotfound',
  'econnrefused',
  'getaddrinfo',
];

function includesAny(haystack: string, needles: string[]): boolean {
  return needles.some((n) => haystack.includes(n));
}

/** Everything a provider might hide the real reason inside, flattened to one string. */
function errorHaystack(err: any): string {
  const parts: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === 'string' && v) parts.push(v);
  };
  push(err?.message);
  push(err?.code);
  push(err?.type);
  push(err?.error?.message);
  push(err?.error?.code);
  push(err?.error?.type);
  push(err?.response?.data?.error?.message);
  push(err?.response?.data?.error?.code);
  push(err?.cause?.message);
  push(err?.cause?.code);
  // Some gateways return the useful part only in a raw body.
  const body = err?.response?.data ?? err?.body;
  if (typeof body === 'string') push(body.slice(0, 2000));
  return parts.join(' | ').toLowerCase();
}

export function statusOf(err: any): number | undefined {
  const s = err?.status ?? err?.response?.status ?? err?.statusCode;
  return typeof s === 'number' ? s : undefined;
}

function codeOf(err: any): string | undefined {
  const c = err?.error?.code ?? err?.code ?? err?.error?.type ?? err?.type;
  return typeof c === 'string' ? c : undefined;
}

/** Best human-readable sentence the provider gave us, redacted and short. */
export function providerMessageOf(err: any, maxLen = 300): string {
  const raw =
    err?.error?.message ??
    err?.response?.data?.error?.message ??
    err?.message ??
    String(err ?? 'unknown error');
  const clean = redactSecrets(String(raw)).replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
}

/**
 * Decide what a provider failure actually is.
 *
 * Order matters. Content beats status, because the status codes overlap and the
 * content does not: a 429 that says `insufficient_quota` is a billing problem
 * wearing a rate-limit costume, and retrying it burns time to reach the same wall.
 */
export function classifyProviderError(err: any, now: number = Date.now()): Classification {
  const status = statusOf(err);
  const code = codeOf(err);
  const hay = errorHaystack(err);
  const providerMessage = providerMessageOf(err);
  const retryAfterMs = parseRetryAfter(err?.headers ?? err?.response?.headers, now);

  const decide = (kind: FailureKind): Classification => ({
    kind,
    retryable: MAX_ATTEMPTS[kind] > 0,
    status,
    code,
    providerMessage,
    retryAfterMs,
  });

  // 1. Money first. This is the one users hit and the one blind retry insults.
  if (status === 402 || includesAny(hay, QUOTA_PATTERNS)) return decide('quota');

  // 2. Prompt too big — worth its own kind because it is fixable by compacting,
  //    not by waiting, and definitely not by sending the same prompt again.
  if (includesAny(hay, CONTEXT_PATTERNS)) return decide('context_length');

  // 3. Credentials.
  if (status === 401 || includesAny(hay, AUTH_PATTERNS)) return decide('auth');

  // 4. No transport at all — classify before status, since there is no status.
  const errCode = typeof err?.code === 'string' ? err.code : typeof err?.cause?.code === 'string' ? err.cause.code : undefined;
  if ((errCode && NETWORK_CODES.has(errCode)) || (status === undefined && includesAny(hay, NETWORK_PATTERNS))) {
    return decide('network');
  }
  if (status === undefined && (err?.name === 'APIConnectionTimeoutError' || hay.includes('timeout') || hay.includes('timed out'))) {
    return decide('timeout');
  }
  if (status === undefined && err?.name === 'APIConnectionError') return decide('network');

  switch (status) {
    case 400:
      if (includesAny(hay, NOT_FOUND_PATTERNS)) return decide('not_found');
      return decide('bad_request');
    case 403:
      // 403 is genuinely ambiguous: an edge WAF blip (retry works) or a hard
      // permission wall (retry never works). Only the body can tell them apart.
      if (includesAny(hay, WAF_PATTERNS)) return decide('transient');
      if (includesAny(hay, PERMISSION_PATTERNS)) return decide('permission');
      return decide('transient'); // WAF blips are the common case behind gateways
    case 404:
      return decide('not_found');
    case 408:
      return decide('timeout');
    case 413:
      return decide('context_length');
    case 422:
      return decide('bad_request');
    case 429:
      return decide('rate_limit');
    case 500:
    case 502:
    case 503:
    case 504:
      return decide('overloaded');
    case 529: // Anthropic-style "overloaded"
      return decide('overloaded');
  }

  if (status !== undefined && status >= 500) return decide('overloaded');
  if (status !== undefined && status >= 400) return decide('bad_request');
  return decide('unknown');
}

// ── Back-off policy ────────────────────────────────

/** Base schedules in ms, before jitter. Indexed by attempt (0-based). */
const SCHEDULES: Record<string, number[]> = {
  rate_limit: [4_000, 12_000, 30_000, 45_000],
  overloaded: [2_000, 6_000, 15_000, 30_000],
  transient: [500, 1_500, 4_000],
  network: [1_000, 3_000, 8_000, 15_000],
  timeout: [2_000, 6_000],
  unknown: [1_000, 4_000],
};

export interface RetryDecision {
  retry: boolean;
  delayMs: number;
  /** Why we stopped, when `retry` is false. Feeds the message the user reads. */
  reason?: 'fatal' | 'attempts_exhausted' | 'budget_exhausted' | 'wait_too_long';
}

/**
 * Should we try again, and how long should we wait first?
 *
 * `elapsedWaitMs` is the time already spent sleeping in this call, so a provider
 * asking for four consecutive 30-second waits cannot quietly hold a turn hostage
 * for two minutes. A wait we cannot afford is reported, not silently truncated —
 * being told "the provider wants 6 minutes" is far more useful than a spinner.
 */
export function decideRetry(
  c: Classification,
  attempt: number,
  elapsedWaitMs: number,
  rand: () => number = Math.random,
): RetryDecision {
  if (!c.retryable) return { retry: false, delayMs: 0, reason: 'fatal' };

  const max = MAX_ATTEMPTS[c.kind];
  if (attempt >= max) return { retry: false, delayMs: 0, reason: 'attempts_exhausted' };

  const schedule = SCHEDULES[c.kind] ?? SCHEDULES.unknown;
  const base = schedule[Math.min(attempt, schedule.length - 1)];

  // A provider that states a wait knows better than our schedule — but only
  // upward. If it asks for less than our back-off we still back off, because
  // hammering a saturated endpoint on its own advice is how you stay throttled.
  let delay = c.retryAfterMs !== undefined ? Math.max(c.retryAfterMs, base) : base;

  if (delay > MAX_SINGLE_DELAY_MS) return { retry: false, delayMs: 0, reason: 'wait_too_long' };

  // Jitter (±12%) so several windows retrying together do not resynchronise.
  const jitter = Math.floor(delay * 0.12 * (rand() * 2 - 1));
  delay = Math.max(250, delay + jitter);

  if (elapsedWaitMs + delay > RETRY_BUDGET_MS) return { retry: false, delayMs: 0, reason: 'budget_exhausted' };

  return { retry: true, delayMs: delay };
}

// ── User-facing copy ───────────────────────────────

export interface FailureAdvice {
  /** One line, shown in chat. Says what happened and what to do about it. */
  message: string;
  /** True when trying the same thing again is the sensible next user action. */
  userCanRetry: boolean;
}

/**
 * Turn a classification into something a human can act on.
 *
 * The rule: name the cause, then name the fix. "Provider returned 429" tells a
 * user nothing they can use; "out of credit — top up or switch provider" tells
 * them exactly which of the two doors to walk through.
 */
export function describeFailure(
  c: Classification,
  ctx: { providerName?: string; model?: string; otherProviders?: number; attempts?: number; reason?: RetryDecision['reason'] } = {},
): FailureAdvice {
  const who = ctx.providerName ? `${ctx.providerName}` : 'The provider';
  const alt =
    ctx.otherProviders && ctx.otherProviders > 0
      ? ` You have ${ctx.otherProviders} other provider${ctx.otherProviders > 1 ? 's' : ''} configured — switch in Settings to keep working.`
      : ' Add a second provider in Settings so a dry account cannot stop a session.';
  const detail = c.providerMessage ? ` (${c.providerMessage})` : '';

  switch (c.kind) {
    case 'quota':
      return {
        message: `${who} rejected the request: the account is out of credit or has hit its billing limit${detail}. Waiting will not fix this — top up or raise the limit on the provider's dashboard.${alt}`,
        userCanRetry: false,
      };
    case 'auth':
      return {
        message: `${who} rejected the API key${detail}. Check the key in Settings — it may be mistyped, revoked, or from a different account.`,
        userCanRetry: false,
      };
    case 'permission':
      return {
        message: `${who} accepted the key but refused this request${detail}. Usually the model is not enabled for your account, or your region is not supported.${ctx.model ? ` Model: ${ctx.model}.` : ''}`,
        userCanRetry: false,
      };
    case 'not_found':
      return {
        message: `${who} does not know${ctx.model ? ` the model "${ctx.model}"` : ' that model'}${detail}. Pick a different model in Settings — the name may have changed or been retired.`,
        userCanRetry: false,
      };
    case 'context_length':
      return {
        message: `The conversation grew past what ${ctx.model || 'this model'} can accept${detail}. It was compacted automatically; if this repeats, start a new chat or choose a model with a larger context window.`,
        userCanRetry: true,
      };
    case 'bad_request':
      return {
        message: `${who} rejected the request as invalid${detail}. This usually means the model does not support something ElosAgent sent (tools or streaming options) — try another model.`,
        userCanRetry: false,
      };
    case 'rate_limit': {
      const waited = ctx.attempts ? ` after ${ctx.attempts} attempt${ctx.attempts > 1 ? 's' : ''}` : '';
      if (ctx.reason === 'wait_too_long') {
        return {
          message: `${who} is rate limiting this key and asked for a longer wait than a turn should hold${detail}. Try again shortly, or switch provider in Settings.`,
          userCanRetry: true,
        };
      }
      return {
        message: `${who} is still rate limiting this key${waited}${detail}. Wait a moment and continue, or switch to another provider in Settings.`,
        userCanRetry: true,
      };
    }
    case 'overloaded':
      return {
        message: `${who} is overloaded or having an outage${detail}. Retried automatically without luck — this is on their side, so try again in a minute.`,
        userCanRetry: true,
      };
    case 'network':
      return {
        message: `Could not reach ${ctx.providerName || 'the provider'}${detail}. Check your connection${ctx.providerName ? ' and that the base URL is correct' : ''} — for a local model, check the server is still running.`,
        userCanRetry: true,
      };
    case 'timeout':
      return {
        message: `${who} did not respond in time${detail}. Retried automatically. A local model may simply be slow — a smaller model or shorter prompt will help.`,
        userCanRetry: true,
      };
    case 'transient':
      return {
        message: `${who} blocked or dropped the request repeatedly${detail}. This is usually a temporary gateway issue on their side, not your workspace — try again in a moment.`,
        userCanRetry: true,
      };
    default:
      return {
        message: `${who} returned an unexpected error${detail}. Try again; if it persists, switch provider or model in Settings.`,
        userCanRetry: true,
      };
  }
}

/** Short status line shown while a retry is pending, e.g. in the chat log. */
export function formatRetryNotice(c: Classification, attempt: number, delayMs: number): string {
  const label: Record<string, string> = {
    rate_limit: 'Rate limited',
    overloaded: 'Provider overloaded',
    transient: 'Provider hiccup',
    network: 'Connection problem',
    timeout: 'Provider timed out',
    unknown: 'Provider error',
  };
  const what = label[c.kind] ?? 'Provider error';
  const secs = delayMs >= 1000 ? `${(delayMs / 1000).toFixed(delayMs < 10_000 ? 1 : 0)}s` : `${delayMs}ms`;
  const asked = c.retryAfterMs !== undefined ? ' (their requested wait)' : '';
  return `${what}${c.status ? ` (${c.status})` : ''} — retrying in ${secs}${asked}, attempt ${attempt + 1} of ${MAX_ATTEMPTS[c.kind]}.`;
}

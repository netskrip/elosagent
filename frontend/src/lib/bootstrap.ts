/**
 * Policy for acquiring the backend's per-boot session token.
 *
 * Why this module exists
 * ──────────────────────
 * `npm run dev` starts Vite and the backend in parallel. Vite is ready in ~2s;
 * the backend needs longer (provider load, Git detection, port bind). The very
 * first `/api/health/bootstrap` therefore lands on a closed port and fails with
 * ECONNREFUSED — visible in the dev log as a proxy error.
 *
 * With a one-shot bootstrap that 1-second race became a *permanently* broken
 * tab: no token was ever obtained, and because nothing retried, every later
 * request was answered `401 Unauthorized — missing/invalid session token`. The
 * failure looked like an auth bug; it was a startup ordering bug.
 *
 * The rule here is the same one the backend applies to provider failures:
 *   • a failure with nothing behind it (connection refused, 5xx, dev-proxy 502)
 *     is TRANSIENT — waiting is exactly the right response;
 *   • a considered refusal (403: this origin is not trusted) is FATAL —
 *     retrying cannot change the answer and only hammers the backend.
 *
 * Keeping the decision here, as pure functions, is what lets it be tested
 * without a browser, a server, or a clock.
 */

export type BootstrapOutcome = 'ok' | 'forbidden' | 'retry';

/**
 * Map a bootstrap attempt's result onto the retry decision.
 * `'network'` means the request never reached a server at all.
 */
export function classifyBootstrap(status: number | 'network'): BootstrapOutcome {
  // No response: the backend is not listening yet. This is the startup race,
  // and it is the single most common reason bootstrap fails on a dev machine.
  if (status === 'network') return 'retry';
  // The backend is up and has decided it does not trust this page's origin.
  // A thousand more attempts get a thousand more 403s.
  if (status === 403) return 'forbidden';
  if (status >= 200 && status < 300) return 'ok';
  // Everything else (500, 502/503 from the Vite proxy, a 404 during a version
  // skew) is treated as transient. Retrying against localhost is nearly free,
  // so the bias is deliberately toward recovering rather than giving up.
  return 'retry';
}

/** Ceiling for the retry delay. Polling localhost every 5s is negligible. */
export const BOOTSTRAP_MAX_DELAY_MS = 5000;

/** First delay, doubling each attempt up to the ceiling. */
export const BOOTSTRAP_BASE_DELAY_MS = 250;

/**
 * Exponential backoff with ±20% jitter: 250ms, 500, 1s, 2s, 4s, then 5s.
 *
 * Fast at the start because the common case is a backend that is ~1s behind
 * Vite — a slow first retry would show the user a scary "cannot reach backend"
 * banner for a problem that resolves itself. Jitter keeps several open tabs
 * from lining up into a synchronised burst against the same port.
 */
export function bootstrapDelayMs(attempt: number, jitter: () => number = Math.random): number {
  const exponent = Math.max(0, attempt);
  // Guard the shift itself: 2 ** 1024 is Infinity, and Infinity * 0.2 is NaN.
  const uncapped = exponent > 32
    ? BOOTSTRAP_MAX_DELAY_MS
    : BOOTSTRAP_BASE_DELAY_MS * 2 ** exponent;
  const base = Math.min(uncapped, BOOTSTRAP_MAX_DELAY_MS);
  const spread = base * 0.2;
  return Math.round(base - spread + jitter() * spread * 2);
}

/**
 * Does this socket.io handshake error mean our token is stale?
 *
 * The backend rejects handshakes with either "Origin not allowed" (fatal — the
 * page is served from an address the backend does not trust) or "Invalid
 * session token" (recoverable — the backend restarted and minted a new token).
 * Only the second is worth re-bootstrapping for.
 */
export function isStaleTokenError(message: string | undefined): boolean {
  if (!message) return false;
  const m = message.toLowerCase();
  if (m.includes('origin')) return false;
  return m.includes('token');
}

/**
 * Should a failed API response trigger a token refresh and one replay?
 *
 * Only 401. A 403 from a normal endpoint is an authorisation decision about the
 * request, not a statement about the freshness of the token, so replaying it
 * with a new token would just be a second denial.
 */
export function shouldRefreshToken(status: number, alreadyRetried: boolean): boolean {
  return status === 401 && !alreadyRetried;
}

export interface BootstrapLoopOptions {
  /** Performs one bootstrap attempt. */
  attempt: () => Promise<BootstrapOutcome>;
  /** Injected so tests do not wait in real time. */
  sleep: (ms: number) => Promise<void>;
  /** Called before each wait, with the zero-based attempt index just completed. */
  onRetry?: (attempt: number, delayMs: number) => void;
  /** Omit to retry indefinitely — the app should heal whenever the backend appears. */
  maxAttempts?: number;
  jitter?: () => number;
}

/**
 * Retry `attempt` until it succeeds or refuses.
 *
 * Deliberately unbounded by default: a developer may start the backend a minute
 * after the browser tab, and the app healing on its own is much better than a
 * tab that is silently dead until someone thinks to press reload.
 */
export async function runBootstrapLoop(
  opts: BootstrapLoopOptions,
): Promise<'ok' | 'forbidden' | 'gave-up'> {
  const { attempt, sleep, onRetry, maxAttempts, jitter } = opts;
  for (let i = 0; maxAttempts === undefined || i < maxAttempts; i++) {
    const outcome = await attempt();
    if (outcome === 'ok') return 'ok';
    if (outcome === 'forbidden') return 'forbidden';
    // Don't sleep after the final permitted attempt.
    if (maxAttempts !== undefined && i === maxAttempts - 1) break;
    const delay = bootstrapDelayMs(i, jitter);
    onRetry?.(i, delay);
    await sleep(delay);
  }
  return 'gave-up';
}

/**
 * How many failed attempts before the UI admits something is wrong.
 *
 * Attempts 0–2 span ~1.75s, which covers the ordinary "backend is a second
 * behind Vite" race. Warning earlier would mean flashing an alarming banner
 * during a perfectly normal startup.
 */
export const BOOTSTRAP_QUIET_ATTEMPTS = 3;

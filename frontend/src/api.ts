/** Browser-side companion to the backend's per-process REST/session token. */
import {
  BOOTSTRAP_QUIET_ATTEMPTS,
  classifyBootstrap,
  runBootstrapLoop,
  shouldRefreshToken,
  type BootstrapOutcome,
} from './lib/bootstrap';

let sessionToken = '';
let initialized = false;
const nativeFetch = window.fetch.bind(window);

/**
 * 'pending' until initializeApi() has run.
 * 'forbidden' means the backend refused to hand out a token for this page's
 * origin — the app will render but every API call would 401, so the UI says so.
 * 'unreachable' means we are still retrying in the background; it is a
 * "not yet" rather than a "never".
 */
export type BootstrapStatus = 'pending' | 'ok' | 'forbidden' | 'unreachable';

let bootstrapStatus: BootstrapStatus = 'pending';

export function getToken(): string {
  return sessionToken;
}

export function getBootstrapStatus(): BootstrapStatus {
  return bootstrapStatus;
}

// ── Status subscription ────────────────────────────
// The status now changes *after* first paint (we retry in the background), so
// components can no longer just read it during render — React would never know
// to re-render. Cheap external store instead of pulling in state management.
const listeners = new Set<() => void>();

export function subscribeBootstrap(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setStatus(next: BootstrapStatus): void {
  if (next === bootstrapStatus) return;
  bootstrapStatus = next;
  // One broken subscriber must not abort the bootstrap loop.
  listeners.forEach(fn => { try { fn(); } catch { /* ignore */ } });
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function isLocalApi(input: RequestInfo | URL): boolean {
  const raw = input instanceof Request ? input.url : input instanceof URL ? input.href : input;
  try {
    const url = new URL(raw, window.location.href);
    return url.origin === window.location.origin && url.pathname.startsWith('/api/') &&
      url.pathname !== '/api/health/bootstrap';
  } catch {
    return false;
  }
}

/** One bootstrap request. Never throws; a thrown fetch is just 'network'. */
async function attemptBootstrap(): Promise<BootstrapOutcome> {
  let status: number | 'network';
  let payload: unknown = null;
  try {
    // no-store: a cached token would survive a backend restart and be wrong.
    const response = await nativeFetch('/api/health/bootstrap', { cache: 'no-store' });
    status = response.status;
    if (classifyBootstrap(status) === 'ok') {
      try {
        payload = await response.json();
      } catch {
        return 'retry'; // 200 with an unreadable body — a truncated dev-proxy reply
      }
    }
  } catch {
    status = 'network';
  }
  const outcome = classifyBootstrap(status);
  if (outcome !== 'ok') return outcome;
  const token = (payload as { token?: unknown } | null)?.token;
  if (typeof token === 'string' && token) {
    sessionToken = token;
    return 'ok';
  }
  return 'retry';
}

// Single-flight: a burst of 401s must trigger one bootstrap, not one each.
let acquiring: Promise<void> | null = null;

function startAcquire(): Promise<void> {
  if (acquiring) return acquiring;
  acquiring = runBootstrapLoop({
    attempt: attemptBootstrap,
    sleep,
    onRetry: attempt => {
      // Stay quiet through the ordinary startup race; only speak up once the
      // delay has stopped looking like a backend that is merely slow to boot.
      if (attempt + 1 >= BOOTSTRAP_QUIET_ATTEMPTS) setStatus('unreachable');
    },
  })
    .then(result => {
      if (result === 'ok') setStatus('ok');
      else if (result === 'forbidden') setStatus('forbidden');
      else setStatus('unreachable');
    })
    .finally(() => { acquiring = null; });
  return acquiring;
}

/** Start (or join) a bootstrap unless we already have a definitive answer. */
function ensureToken(): Promise<void> {
  if (bootstrapStatus === 'ok' || bootstrapStatus === 'forbidden') return Promise.resolve();
  return startAcquire();
}

/**
 * Force a fresh token. Used when the backend tells us ours is no good.
 *
 * The backend mints a new SESSION_TOKEN at every boot, so restarting it — which
 * happens constantly under a watching dev server — invalidates every open tab.
 * Recovering automatically is the difference between "the IDE reconnected" and
 * "the IDE is broken until you reload".
 */
export function refreshSessionToken(): Promise<void> {
  if (bootstrapStatus === 'forbidden') return Promise.resolve(); // a new token is not the problem
  sessionToken = '';
  return startAcquire();
}

function installFetchWrapper(): void {
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!isLocalApi(input)) return nativeFetch(input, init);
    // Clone up front: a Request whose body has been consumed cannot be replayed.
    const replayable = input instanceof Request ? input.clone() : input;

    const send = (target: RequestInfo | URL, token: string) => {
      if (!token) return nativeFetch(target, init);
      const headers = new Headers(target instanceof Request ? target.headers : undefined);
      new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
      headers.set('x-elos-token', token);
      // Passing a Request plus an init preserves its URL/method/body while safely
      // overriding headers. Non-API URLs (including Vite/HMR) remain untouched.
      return nativeFetch(target, { ...init, headers });
    };

    const response = await send(input, sessionToken);
    if (!shouldRefreshToken(response.status, false)) return response;

    // 401: our token is missing (bootstrap lost the startup race) or stale (the
    // backend restarted). Both are recoverable, so re-bootstrap and replay once.
    // Bounded: if the backend is genuinely gone, return the original 401 rather
    // than leaving the caller hanging on a promise that may never settle.
    const refreshed = await Promise.race([
      refreshSessionToken().then(() => true),
      sleep(5000).then(() => false),
    ]);
    if (!refreshed || !sessionToken) return response;
    return send(replayable, sessionToken);
  }) as typeof window.fetch;
}

export interface InitializeApiOptions {
  /**
   * How long to hold first paint waiting for a token. Retries continue in the
   * background afterwards, so this is a UX knob, not a deadline.
   */
  waitMs?: number;
}

export async function initializeApi(options: InitializeApiOptions = {}): Promise<void> {
  const { waitMs = 2500 } = options;
  if (!initialized) {
    initialized = true;
    installFetchWrapper();
  }
  const acquired = ensureToken();
  if (bootstrapStatus === 'ok') return;
  // Race, don't await: a backend that never starts must not block the UI from
  // rendering the banner that explains the situation.
  await Promise.race([acquired, sleep(waitMs)]);
}

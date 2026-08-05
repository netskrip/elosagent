/** Browser-side companion to the backend's per-process REST/session token. */
let sessionToken = '';
let initialized = false;
const nativeFetch = window.fetch.bind(window);

/**
 * 'pending' until initializeApi() has run.
 * 'forbidden' means the backend refused to hand out a token for this page's
 * origin — the app will render but every API call would 401, so the UI says so.
 */
export type BootstrapStatus = 'pending' | 'ok' | 'forbidden' | 'unreachable';

let bootstrapStatus: BootstrapStatus = 'pending';

export function getToken(): string {
  return sessionToken;
}

export function getBootstrapStatus(): BootstrapStatus {
  return bootstrapStatus;
}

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

/** One bootstrap attempt; returns 'ok' | 'forbidden' | 'unreachable'. */
async function fetchBootstrap(): Promise<BootstrapStatus> {
  try {
    const response = await nativeFetch('/api/health/bootstrap');
    // 403 = the backend is up but does not trust this origin. Recording it
    // separately is what lets the UI explain the failure instead of silently
    // rendering an app whose every request 401s.
    if (response.status === 403) return 'forbidden';
    if (!response.ok) return 'unreachable';
    const data = await response.json();
    if (data && typeof data.token === 'string') {
      sessionToken = data.token;
      bootstrapStatus = 'ok';
      bootstrapSet?.();
      return 'ok';
    }
    return 'unreachable';
  } catch {
    return 'unreachable';
  }
}

// `npm run dev` boots Vite and the backend in parallel, so the backend often
// isn't listening yet when the very first bootstrap fetch fires — landing on
// ECONNREFUSED. main.tsx calls initializeApi() and only then renders <App>; if
// that single call failed there was no second chance, leaving getToken() empty
// and the socket permanently stuck on "Invalid session token". Retry briefly
// (bounded, backoff) so a merely-slow backend is not mistaken for a dead one.
// 'forbidden' is terminal and not retried — retrying cannot change the origin.
const BOOTSTRAP_ATTEMPTS = 10;
const BOOTSTRAP_BASE_DELAY_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Fired each time bootstrap succeeds, so code that must not run until the
// session token exists can wait on it (e.g. the socket, which needs the token).
let bootstrapSet: (() => void) | null = null;
export function onBootstrapReady(fn: () => void): void {
  if (bootstrapStatus === 'ok') { fn(); return; }
  bootstrapSet = fn;
}

// Re-fetch a fresh session token. Used when the backend restarts: the socket's
// old token no longer matches, and instead of forcing the user to reload, we
// grab the new token and reconnect automatically.
export async function refreshBootstrapToken(): Promise<boolean> {
  // Reset state so a failed attempt drops us back to 'unreachable' honestly.
  bootstrapSet = null;
  const status = await fetchBootstrap();
  return status === 'ok';
}

function installFetchWrapper(): void {
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!sessionToken || !isLocalApi(input)) return nativeFetch(input, init);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
    headers.set('x-elos-token', sessionToken);
    // Passing a Request plus an init preserves its URL/method/body while safely
    // overriding headers. Non-API URLs (including Vite/HMR) remain untouched.
    return nativeFetch(input, { ...init, headers });
  }) as typeof window.fetch;
}

export async function initializeApi(): Promise<void> {
  if (initialized) return;
  initialized = true;
  installFetchWrapper();
  for (let attempt = 1; attempt <= BOOTSTRAP_ATTEMPTS; attempt++) {
    const status = await fetchBootstrap();
    if (status === 'ok') return;
    if (status === 'forbidden') { bootstrapStatus = status; return; }
    // 'unreachable' — backend not up yet. Keep retrying until the window closes.
    bootstrapStatus = status;
    if (attempt === BOOTSTRAP_ATTEMPTS) return;
    const backoff = Math.min(BOOTSTRAP_BASE_DELAY_MS * 2 ** (attempt - 1), 3000);
    await sleep(backoff);
  }
}

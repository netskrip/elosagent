/** Browser-side companion to the backend's per-process REST/session token. */
let sessionToken = '';
let initialized = false;
const nativeFetch = window.fetch.bind(window);

export function getToken(): string {
  return sessionToken;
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
  try {
    const response = await nativeFetch('/api/health/bootstrap');
    if (!response.ok) return;
    const data = await response.json();
    if (data && typeof data.token === 'string') sessionToken = data.token;
  } catch {
    // The UI must still render while the local backend is unavailable.
  }
}

// ── Security primitives: origin trust, loopback peers, bootstrap gate ──
// Pure and synchronous on purpose: no Express, no Socket.IO, no I/O. That keeps
// every rule here directly unit-testable (see backend/test/security.test.ts) and
// keeps index.ts from growing another slab of inline policy.
import { timingSafeEqual } from 'crypto';

/** The one port the dev server and the backend allow-list agree on. */
export const FRONTEND_PORT = 3105;

export type BootstrapDecision = { allowed: true } | { allowed: false; reason: string };

export interface BootstrapRequestInput {
  /** `req.socket.remoteAddress` — may be IPv4, IPv6, or IPv4-mapped IPv6. */
  remoteAddress?: string;
  /** `Origin` header, absent for same-origin XHR and non-browser callers. */
  origin?: string;
  /** `Sec-Fetch-Site` header, absent on curl and pre-2020 browsers. */
  secFetchSite?: string;
  allowedOrigins: string[];
  /** ELOS_TRUST_REMOTE_BOOTSTRAP — skips the loopback-peer requirement. */
  trustRemote?: boolean;
}

/**
 * Normalise one origin string to its canonical `scheme://host[:port]` form.
 * Returns null when the value is not a well-formed origin (has a path, query,
 * fragment, credentials, or a non-http(s) scheme), so callers can warn+ignore.
 */
export function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  if (url.search || url.hash) return null;
  // After stripping the trailing slash the only pathname URL can produce is '/'.
  if (url.pathname !== '/' && url.pathname !== '') return null;
  if (!url.hostname) return null;
  return url.origin;
}

/**
 * Build the exact origin allow-list. Base entries are derived from the single
 * FRONTEND_PORT constant so the dev server and the backend can never drift.
 * ELOS_FRONTEND_ORIGIN accepts a comma-separated list; malformed entries are
 * ignored with a warning rather than silently widening (or breaking) trust.
 */
export function parseAllowedOrigins(
  env: Record<string, string | undefined>,
  onWarn: (message: string) => void = () => {},
): string[] {
  const origins = [
    `http://localhost:${FRONTEND_PORT}`,
    `http://127.0.0.1:${FRONTEND_PORT}`,
    `http://[::1]:${FRONTEND_PORT}`, // parity: some browsers resolve localhost to ::1
  ];
  for (const entry of (env.ELOS_FRONTEND_ORIGIN || '').split(',')) {
    if (!entry.trim()) continue; // blanks from "a,,b" or a trailing comma
    const normalized = normalizeOrigin(entry);
    if (!normalized) {
      onWarn(`[security] ignoring malformed ELOS_FRONTEND_ORIGIN entry: ${entry.trim()}`);
      continue;
    }
    origins.push(normalized);
  }
  return [...new Set(origins)];
}

/**
 * Exact allow-list match. Deliberately NO "any loopback port" rule: a page on
 * http://localhost:9999 is a different origin and must not be able to ask for
 * the session token.
 *
 * `undefined` (no Origin header) is allowed. That is not a hole: browsers omit
 * Origin on same-origin XHR — which is how the frontend talks to /api through
 * the Vite proxy, and how socket.io's initial polling transport connects.
 * Rejecting it left every handshake dead with a bare "Disconnected" badge. A
 * cross-origin browser request ALWAYS carries Origin and is rejected below, and
 * the session token is still required for everything except bootstrap (which
 * has its own, stricter gate — see evaluateBootstrapRequest).
 */
export function isOriginAllowed(origin: string | undefined, allowed: string[]): boolean {
  if (origin === undefined || origin === '') return true;
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false; // includes the literal "null" origin
  return allowed.includes(normalized);
}

/**
 * True for addresses that reach this machine only: 127.0.0.0/8, ::1, and the
 * IPv4-mapped form Node reports on dual-stack sockets (::ffff:127.0.0.1).
 * Handles brackets and an IPv6 zone suffix (`::1%lo0`).
 */
export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  let value = addr.trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length);
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(value);
  if (!octets) return false;
  const parts = octets.slice(1).map(Number);
  if (parts.some(part => part > 255)) return false;
  return parts[0] === 127; // the whole /8 is routed to the local host
}

/** Env flags are strings; treat the usual "off" spellings as false. */
export function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized !== '' && normalized !== '0' && normalized !== 'false' &&
    normalized !== 'no' && normalized !== 'off';
}

/**
 * The bootstrap gate. /api/health/bootstrap is the one unauthenticated route —
 * it is what hands out the session token — so it is defended in layers:
 *
 *   1. Loopback peer   — nothing off-box may ask (unless explicitly trusted).
 *   2. Sec-Fetch-Site  — if present, must be same-origin or none. This is what
 *      stops localhost:9999 → localhost:7676: different ports on one host are
 *      same-SITE but cross-ORIGIN, so the browser sends `same-site`. Absent
 *      (curl, old browsers) passes here and is caught by the other layers.
 *   3. Origin          — if present, must be in the exact allow-list. Any
 *      cross-origin browser fetch sends it, so this is the primary gate;
 *      layer 2 is defence in depth for when the list is widened by env.
 *
 * Reasons are for the server log only — never echo them to the caller.
 */
export function evaluateBootstrapRequest(input: BootstrapRequestInput): BootstrapDecision {
  if (!input.trustRemote && !isLoopbackAddress(input.remoteAddress)) {
    return { allowed: false, reason: 'non-loopback peer' };
  }
  const site = input.secFetchSite?.trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    return { allowed: false, reason: `sec-fetch-site ${site}` };
  }
  if (input.origin !== undefined && input.origin !== '' &&
    !isOriginAllowed(input.origin, input.allowedOrigins)) {
    return { allowed: false, reason: 'origin not allow-listed' };
  }
  return { allowed: true };
}

/**
 * Constant-time token comparison. `!==` on strings leaks how many leading
 * characters matched; the length check is safe to do early because the token
 * length is fixed and not secret.
 */
export function tokensMatch(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0 || expected.length === 0) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * A rejection logger that fires once per distinct reason+origin pair, so a real
 * misconfiguration is debuggable without a hostile page flooding the console.
 */
export function createBootstrapRejectionLogger(log: (message: string) => void) {
  const seen = new Set<string>();
  return (reason: string, origin?: string): void => {
    const key = `${reason}|${origin || '-'}`;
    if (seen.has(key)) return;
    seen.add(key);
    log(`[security] bootstrap refused (${reason}) for origin ${origin || '(none)'}`);
  };
}

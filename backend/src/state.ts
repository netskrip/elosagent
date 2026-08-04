// Shared mutable state for the HTTP + socket layer.
// Extracted from the old monolithic index.ts so route modules and the socket
// handler can share one source of truth without circular imports.

import { randomUUID } from 'crypto';
import { parseAllowedOrigins, isOriginAllowed } from './security';

// ── Security: origin allow-list + per-session token ──
// The app is single-user and local, but ANY website the user visits could
// otherwise connect to ws://localhost:7676 / call the REST API cross-origin
// (socket.io CORS '*' + no auth) → full RCE from a drive-by page (STRESS_REPORT
// #1, #6, #7). Mitigation:
//   • REST + socket.io only accept requests from the EXACT frontend origin(s).
//   • A per-session token (generated at boot, handed out by bootstrap) must be
//     presented by the frontend on socket connect and as a REST header.
// All the rules live in ./security so they can be unit-tested without a server.
export const ALLOWED_ORIGINS = parseAllowedOrigins(process.env, message => console.warn(message));

// Session token: random at boot. Frontend fetches /api/health/bootstrap to get
// it, then sends it on every socket connect + REST request. Simpler & more
// robust than a static env secret for a local single-user app.
export const SESSION_TOKEN = randomUUID().replace(/-/g, '').slice(0, 32);

export function originAllowed(origin: string | undefined): boolean {
  return isOriginAllowed(origin, ALLOWED_ORIGINS);
}

// ── Runtime state ───────────────────────────────────
export const state = {
  workspacePath: null as string | null, // current active workspace (for REST endpoints)
  socketWorkspaces: new Map<string, string>(), // socketId → workspacePath
  conversations: new Map<string, any[]>(),
  terminals: new Map<string, any>(),
  runningAgents: new Map<string, AbortController>(), // socketId → abort controller for in-flight agent
};

export function getSocketWorkspace(socketId: string): string | null {
  return state.socketWorkspaces.get(socketId) || state.workspacePath;
}

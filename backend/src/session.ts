import { homedir } from 'os';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';

// ── Session persistence ────────────────────────────
// Stores which workspace tabs were open, so they restore even after
// closing the browser or switching browsers. Stored at ~/.elosagent/session.json

interface SessionState {
  openWorkspaces: string[]; // paths of open workspace tabs
  activeWorkspace: string;  // path of the active tab
}

const CONFIG_DIR = join(homedir(), '.elosagent');
const SESSION_FILE = join(CONFIG_DIR, 'session.json');

let session: SessionState = { openWorkspaces: [], activeWorkspace: '' };

export function loadSession(): SessionState {
  try {
    if (existsSync(SESSION_FILE)) {
      const data = JSON.parse(readFileSync(SESSION_FILE, 'utf-8'));
      if (data && Array.isArray(data.openWorkspaces)) {
        // Filter out paths that no longer exist on disk
        const valid = data.openWorkspaces.filter((p: string) => existsSync(p));
        const active = valid.includes(data.activeWorkspace) ? data.activeWorkspace : (valid[0] || '');
        session = { openWorkspaces: valid, activeWorkspace: active };
      }
    }
  } catch { /* ignore */ }
  return session;
}

export function saveSession(openWorkspaces: string[], activeWorkspace: string): void {
  session = { openWorkspaces, activeWorkspace };
  try {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(SESSION_FILE, JSON.stringify(session, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

export function getSession(): SessionState {
  return session;
}

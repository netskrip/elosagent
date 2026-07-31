import { homedir } from 'os';
import { join, basename } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';

// ── Recent Workspaces ──────────────────────────────
// Persisted list of recently opened workspace folders.
// Stored at ~/.elosagent/recent.json (consistent with providers.json, NO DB).

export interface RecentWorkspace {
  path: string;
  name: string;
  openedAt: number; // epoch ms — most recent first
}

const CONFIG_DIR = join(homedir(), '.elosagent');
const RECENT_FILE = join(CONFIG_DIR, 'recent.json');
const MAX_RECENT = 50; // keep a healthy history; UI paginates (5 per page)

let recents: RecentWorkspace[] = [];

/** Load persisted recent list at startup. */
export function loadRecent(): void {
  try {
    if (!existsSync(RECENT_FILE)) return;
    const data = JSON.parse(readFileSync(RECENT_FILE, 'utf-8')) as RecentWorkspace[];
    if (Array.isArray(data)) recents = data;
  } catch (err) {
    console.error('[recent] load failed:', err);
  }
}

function persist(): void {
  try {
    if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(RECENT_FILE, JSON.stringify(recents, null, 2), 'utf-8');
  } catch (err) {
    console.error('[recent] persist failed:', err);
  }
}

/** Record a workspace as opened (moves it to the top, dedupes by path). */
export function addRecent(path: string): void {
  const clean = path.trim();
  if (!clean) return;
  recents = recents.filter((r) => r.path !== clean);
  recents.unshift({ path: clean, name: basename(clean) || clean, openedAt: Date.now() });
  if (recents.length > MAX_RECENT) recents = recents.slice(0, MAX_RECENT);
  persist();
}

/** Remove a workspace from the recent list. */
export function removeRecent(path: string): void {
  const before = recents.length;
  recents = recents.filter((r) => r.path !== path);
  if (recents.length !== before) persist();
}

/** List recent workspaces, filtering out folders that no longer exist. */
export function listRecent(): RecentWorkspace[] {
  const existing = recents.filter((r) => existsSync(r.path));
  if (existing.length !== recents.length) {
    recents = existing;
    persist();
  }
  return recents;
}

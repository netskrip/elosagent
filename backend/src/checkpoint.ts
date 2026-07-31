import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

// ── Checkpoint / rollback (M16 — safety net) ───────
// Agents edit many files; a bad turn can wreck the code with no undo. We keep
// an ISOLATED git repo (not the user's) that snapshots the workspace, so we
// can roll back to any checkpoint without touching the user's own VCS.
//
// Isolation: a bare-ish git dir at .webide/.checkpoints.git with work-tree =
// workspace. We never create a .git in the project root, never touch the
// user's commits/branches.

function gitDir(ws: string): string {
  return join(ws, '.webide', '.checkpoints.git');
}

function git(ws: string, args: string[]): string {
  return execFileSync('git', ['--git-dir', gitDir(ws), '--work-tree', ws, ...args], {
    cwd: ws, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 10 * 1024 * 1024,
  });
}

let gitAvailable: boolean | null = null;
function hasGit(): boolean {
  if (gitAvailable !== null) return gitAvailable;
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); gitAvailable = true; }
  catch { gitAvailable = false; }
  return gitAvailable;
}

/** Initialize the isolated checkpoint repo once. No-op if already there. */
export function ensureCheckpointRepo(ws: string): { ok: boolean; error?: string } {
  if (!hasGit()) return { ok: false, error: 'git not installed — checkpoints unavailable' };
  const dir = gitDir(ws);
  if (existsSync(dir)) return { ok: true };
  try {
    mkdirSync(join(ws, '.webide'), { recursive: true });
    git(ws, ['init', '-q']);
    // Don't snapshot heavy/irrelevant dirs.
    const exclude = join(dir, 'info', 'exclude');
    try { writeFileSync(exclude, 'node_modules/\n.git/\ndist/\nbuild/\n.next/\n.webide/.checkpoints.git/\n'); } catch { /* ok */ }
    git(ws, ['config', 'user.email', 'agent@elosagent.local']);
    git(ws, ['config', 'user.name', 'ElosAgent']);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

/** Create a checkpoint (commit current workspace state). Returns short hash. */
export function createCheckpoint(ws: string, label: string): { ok: boolean; hash?: string; error?: string } {
  const init = ensureCheckpointRepo(ws);
  if (!init.ok) return { ok: false, error: init.error };
  try {
    git(ws, ['add', '-A']);
    // Allow empty so we always have a marker even if nothing changed.
    git(ws, ['commit', '-q', '--allow-empty', '-m', label]);
    const hash = git(ws, ['rev-parse', '--short', 'HEAD']).trim();
    return { ok: true, hash };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

export interface CheckpointEntry { hash: string; label: string; when: string; }

export function listCheckpoints(ws: string): CheckpointEntry[] {
  if (!existsSync(gitDir(ws))) return [];
  try {
    const out = git(ws, ['log', '--pretty=format:%h\u0001%s\u0001%cr', '-n', '30']);
    if (!out.trim()) return [];
    return out.split('\n').map((line) => {
      const [hash, label, when] = line.split('\u0001');
      return { hash, label, when };
    });
  } catch { return []; }
}

/** Roll the workspace back to a checkpoint (destructive: discards later changes). */
export function rollbackTo(ws: string, hash: string): { ok: boolean; error?: string } {
  if (!existsSync(gitDir(ws))) return { ok: false, error: 'no checkpoints exist yet' };
  try {
    // Snapshot current state first so the rollback itself is undoable.
    createCheckpoint(ws, 'pre-rollback safety snapshot');
    // Reset tracked files to the checkpoint (also deletes files added since).
    git(ws, ['read-tree', hash]);          // stage = checkpoint tree
    git(ws, ['checkout-index', '-a', '-f']); // write staged files to work-tree
    git(ws, ['clean', '-fdq', '-e', 'node_modules', '-e', '.webide']); // remove untracked extras
    // Move HEAD marker so subsequent checkpoints branch from here.
    git(ws, ['reset', '--soft', hash]);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

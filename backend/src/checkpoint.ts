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

// ── Pure input validation (M18) ────────────────────
// Hash and label now arrive from REST (a human clicking Restore), not just from
// trusted internal calls. They reach git through execFile argv with no shell, so
// classic command injection is impossible — but argv still accepts *flags*. A
// "hash" of "--upload-pack=..." or a label starting with "-" would be parsed as
// an option instead of a value. These keep untrusted input in the value space.
// Pure and exported so they are unit-testable (the security.ts pattern).

/** A checkpoint hash is a short or full hex git object id — nothing else. */
export function isValidCheckpointHash(hash: unknown): hash is string {
  return typeof hash === 'string' && /^[0-9a-f]{4,40}$/i.test(hash);
}

/** Make any label safe as a single-line, non-flag commit subject. */
export function sanitizeCheckpointLabel(label: unknown): string {
  if (typeof label !== 'string') return '';
  return label
    .replace(/[\u0000-\u001f\u007f]/g, ' ') // control chars incl. newline (would split the subject)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^-+/, '')                      // never let it look like a flag
    .trim()
    .slice(0, 72);
}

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
    git(ws, ['commit', '-q', '--allow-empty', '-m', sanitizeCheckpointLabel(label) || 'checkpoint']);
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
  if (!isValidCheckpointHash(hash)) return { ok: false, error: 'invalid checkpoint hash' };
  if (!existsSync(gitDir(ws))) return { ok: false, error: 'no checkpoints exist yet' };
  try {
    // Snapshot current state first so the rollback itself is undoable.
    const safety = createCheckpoint(ws, 'pre-rollback safety snapshot');
    if (!safety.ok) return { ok: false, error: `could not take safety snapshot: ${safety.error}` };
    // Reset tracked files to the checkpoint (also deletes files added since).
    git(ws, ['read-tree', hash]);          // stage = checkpoint tree
    git(ws, ['checkout-index', '-a', '-f']); // write staged files to work-tree
    git(ws, ['clean', '-fdq', '-e', 'node_modules', '-e', '.webide']); // remove untracked extras
    // History stays APPEND-ONLY: record the restored state as a new checkpoint on
    // top of the safety snapshot. The previous `reset --soft <hash>` moved HEAD
    // *below* the safety snapshot, which orphaned it — listCheckpoints walks HEAD,
    // so the snapshot vanished from the list and "a rollback is undoable" was only
    // true via reflog surgery. Now every state the user has seen stays reachable.
    const restored = createCheckpoint(ws, `restored to ${hash}`);
    if (!restored.ok) return { ok: false, error: restored.error };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || String(e) };
  }
}

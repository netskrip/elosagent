import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, truncateSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import ignore from 'ignore';
import {
  collectPushFiles,
  isIgnoredEntry,
  ALWAYS_EXCLUDED_PATHS,
  MAX_PUSH_FILE_BYTES,
} from '../src/github';

// ── Push-file collection (U16–U20) ─────────────────
// This decides which bytes leave the user's machine for a brand-new — possibly
// public — repository. Getting it wrong does not throw; it silently publishes
// something. So the rules are pinned here against a real temp tree: no network,
// no token, no repo.

// ── Symlink availability ───────────────────────────
// Windows only allows symlink creation with Developer Mode or an elevated
// shell, so the symlink tests below cannot run on every Windows machine. Probe
// once and skip them cleanly where the OS refuses (EPERM), instead of failing.
const symlinkSupported = (() => {
  try {
    const probe = mkdtempSync(join(tmpdir(), 'elos-symlink-probe-'));
    try {
      symlinkSync(join(probe, 'target'), join(probe, 'link'));
      return true;
    } catch {
      return false;
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  } catch {
    return false;
  }
})();

const made: string[] = [];
function ws(): string {
  const dir = mkdtempSync(join(tmpdir(), 'elos-push-'));
  made.push(dir);
  return dir;
}
test.after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function write(root: string, rel: string, content = 'x') {
  const full = join(root, rel);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content);
  return full;
}

const paths = (root: string, opts = {}) => collectPushFiles(root, opts).map((f) => f.path).sort();

// ── Basic walk ─────────────────────────────────────

test('collects files at the root and in nested folders, with POSIX relative paths', () => {
  const root = ws();
  write(root, 'index.ts');
  write(root, 'src/app/main.ts');
  write(root, 'src/util.ts');
  assert.deepEqual(paths(root), ['index.ts', 'src/app/main.ts', 'src/util.ts']);
});

test('an empty folder yields nothing rather than throwing', () => {
  assert.deepEqual(collectPushFiles(ws()), []);
});

test('a folder that does not exist yields nothing rather than throwing', () => {
  assert.deepEqual(collectPushFiles(join(ws(), 'nope')), []);
});

test('file contents are carried through verbatim as utf-8', () => {
  const root = ws();
  write(root, 'a.txt', 'héllo — ünicode\nline two\n');
  const [file] = collectPushFiles(root);
  assert.equal(file.encoding, 'utf-8');
  assert.equal(file.content, 'héllo — ünicode\nline two\n');
});

test('a binary file is base64 encoded, not mangled into utf-8', () => {
  const root = ws();
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0xff, 0xfe]);
  writeFileSync(join(root, 'logo.png'), bytes);
  const [file] = collectPushFiles(root);
  assert.equal(file.encoding, 'base64');
  assert.deepEqual(Buffer.from(file.content, 'base64'), bytes);
});

// ── Always-excluded ────────────────────────────────

test('build output, .git and .env never ship, even with no .gitignore present', () => {
  const root = ws();
  write(root, 'keep.ts');
  write(root, '.env', 'OPENAI_API_KEY=sk-live-xxxx');
  write(root, 'node_modules/left-pad/index.js');
  write(root, '.git/config');
  write(root, 'dist/bundle.js');
  write(root, 'build/out.js');
  write(root, '.next/cache/x');
  write(root, '.webide/state.json');
  assert.deepEqual(paths(root), ['keep.ts']);
});

test('the always-excluded list is the one the walk actually applies', () => {
  assert.deepEqual(ALWAYS_EXCLUDED_PATHS, ['node_modules/', '.git/', 'dist/', 'build/', '.next/', '.webide/', '.env']);
});

test('a nested node_modules is excluded too, not just the one at the root', () => {
  const root = ws();
  write(root, 'packages/api/src/index.ts');
  write(root, 'packages/api/node_modules/dep/index.js');
  assert.deepEqual(paths(root), ['packages/api/src/index.ts']);
});

test('.env is excluded but a file merely starting with .env is not', () => {
  const root = ws();
  write(root, '.env', 'SECRET=1');
  write(root, '.env.example', 'SECRET=');
  write(root, '.envrc');
  assert.deepEqual(paths(root), ['.env.example', '.envrc']);
});

// ── Directory pruning (the reason node_modules was walked at all) ──

test('an ignored directory is matched in its "dir/" form, so the walk prunes it', () => {
  const ig = ignore().add(ALWAYS_EXCLUDED_PATHS);
  // The bug: a "node_modules/" pattern does not match bare "node_modules", so
  // testing only the file form said "not ignored" and the walk descended into
  // the whole tree, discarding it one file at a time.
  assert.equal(ig.ignores('node_modules'), false, 'documents the trap');
  assert.equal(isIgnoredEntry(ig, 'node_modules', true), true, 'directories must be pruned');
  assert.equal(isIgnoredEntry(ig, 'dist', true), true);
  assert.equal(isIgnoredEntry(ig, 'src', true), false);
});

test('the predicate keeps file and directory questions apart', () => {
  const ig = ignore().add(['logs/', 'notes.md']);
  assert.equal(isIgnoredEntry(ig, 'logs', true), true);
  assert.equal(isIgnoredEntry(ig, 'notes.md', false), true);
  assert.equal(isIgnoredEntry(ig, 'src/main.ts', false), false);
  assert.equal(isIgnoredEntry(ig, '', true), false, 'the root itself is never ignored');
  assert.equal(isIgnoredEntry(ig, '', false), false);
});

// ── .gitignore handling ────────────────────────────

test('the root .gitignore is honoured', () => {
  const root = ws();
  write(root, '.gitignore', 'secret.txt\ntmp/\n*.log\n');
  write(root, 'app.ts');
  write(root, 'secret.txt', 'nope');
  write(root, 'tmp/scratch.txt');
  write(root, 'debug.log');
  assert.deepEqual(paths(root), ['.gitignore', 'app.ts']);
});

test('includeGitignore:false ignores the file, but the built-in exclusions stand', () => {
  const root = ws();
  write(root, '.gitignore', 'secret.txt\n');
  write(root, 'secret.txt', 'now included');
  write(root, '.env', 'still secret');
  write(root, 'node_modules/dep/i.js');
  assert.deepEqual(paths(root, { includeGitignore: false }), ['.gitignore', 'secret.txt']);
});

test('a .gitignore that is a directory rather than a file does not break the walk', () => {
  const root = ws();
  mkdirSync(join(root, '.gitignore'));
  write(root, 'app.ts');
  assert.deepEqual(paths(root), ['app.ts']);
});

test('explicit excludePaths are applied on top of .gitignore', () => {
  const root = ws();
  write(root, 'keep.ts');
  write(root, 'private/notes.md');
  write(root, 'big.bin', 'data');
  assert.deepEqual(paths(root, { excludePaths: ['private/', 'big.bin'] }), ['keep.ts']);
});

test('excludePaths can exclude everything, leaving an empty collection for the caller to reject', () => {
  const root = ws();
  write(root, 'only.ts');
  assert.deepEqual(collectPushFiles(root, { excludePaths: ['*'] }), []);
});

// ── Generated .gitignore ───────────────────────────

test('addGitignore is included when the workspace has none', () => {
  const root = ws();
  write(root, 'app.ts');
  const files = collectPushFiles(root, { addGitignore: 'node_modules/\n' });
  const generated = files.find((f) => f.path === '.gitignore');
  assert.ok(generated, 'the generated ignore file should be in the first commit');
  assert.equal(generated!.content, 'node_modules/\n');
  assert.equal(generated!.encoding, 'utf-8');
});

test('addGitignore never overwrites or duplicates an existing .gitignore', () => {
  const root = ws();
  write(root, '.gitignore', 'mine\n');
  write(root, 'app.ts');
  const files = collectPushFiles(root, { addGitignore: 'generated\n' });
  const found = files.filter((f) => f.path === '.gitignore');
  assert.equal(found.length, 1);
  assert.equal(found[0].content, 'mine\n', "the user's own file wins");
});

test('a blank addGitignore adds nothing', () => {
  const root = ws();
  write(root, 'app.ts');
  assert.deepEqual(paths(root, { addGitignore: '   \n' }), ['app.ts']);
});

// ── Symlinks: containment, loops, breakage ─────────
// These need the OS to let us create symlinks; skip cleanly where it can't.

test('a symlink to a directory outside the workspace is not followed', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  const outside = ws();
  write(outside, 'private.key', 'PRIVATE');
  write(root, 'app.ts');
  symlinkSync(outside, join(root, 'linked'), 'dir');
  // Following it would copy someone else's directory into a new public repo.
  assert.deepEqual(paths(root), ['app.ts']);
});

test('a symlink to a file outside the workspace is not collected', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  const outside = ws();
  const secret = join(outside, 'id_rsa');
  writeFileSync(secret, 'PRIVATE KEY');
  write(root, 'app.ts');
  symlinkSync(secret, join(root, 'innocent.txt'));
  assert.deepEqual(paths(root), ['app.ts']);
});

test('a symlink loop terminates instead of recursing until the stack dies', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  write(root, 'sub/b.txt');
  symlinkSync(join(root, 'sub'), join(root, 'sub/loop'), 'dir'); // sub/loop -> sub
  symlinkSync(root, join(root, 'up'), 'dir');                    // up -> root
  assert.deepEqual(paths(root), ['sub/b.txt']);
});

test('a symlinked file inside the workspace is collected once, at its link path', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  write(root, 'real.txt', 'shared');
  symlinkSync(join(root, 'real.txt'), join(root, 'alias.txt'));
  const files = collectPushFiles(root);
  assert.deepEqual(files.map((f) => f.path).sort(), ['alias.txt', 'real.txt']);
  assert.equal(files.find((f) => f.path === 'alias.txt')!.content, 'shared');
});

test('a symlinked directory inside the workspace is not walked twice', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  write(root, 'pkg/a.txt');
  symlinkSync(join(root, 'pkg'), join(root, 'mirror'), 'dir');
  assert.deepEqual(paths(root), ['pkg/a.txt'], 'the real location is the one that counts');
});

test('a broken symlink is skipped rather than crashing the push', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  write(root, 'app.ts');
  symlinkSync(join(root, 'does-not-exist'), join(root, 'dangling.txt'));
  assert.deepEqual(paths(root), ['app.ts']);
});

test('an ignored symlink is still ignored', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const root = ws();
  write(root, '.gitignore', 'alias.txt\n');
  write(root, 'real.txt', 'shared');
  symlinkSync(join(root, 'real.txt'), join(root, 'alias.txt'));
  assert.deepEqual(paths(root), ['.gitignore', 'real.txt']);
});

// ── Size ceiling ───────────────────────────────────

test('a file above the GitHub blob ceiling is skipped, the rest still ship', () => {
  const root = ws();
  write(root, 'small.ts', 'ok');
  const huge = join(root, 'huge.bin');
  writeFileSync(huge, '');
  truncateSync(huge, MAX_PUSH_FILE_BYTES + 1); // sparse: costs no real disk
  assert.deepEqual(paths(root), ['small.ts']);
});

test('the ceiling is GitHub\'s documented 100MB', () => {
  assert.equal(MAX_PUSH_FILE_BYTES, 100 * 1024 * 1024);
});

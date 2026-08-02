import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isValidCheckpointHash,
  sanitizeCheckpointLabel,
  ensureCheckpointRepo,
  createCheckpoint,
  listCheckpoints,
  rollbackTo,
} from '../src/checkpoint';

// ── Checkpoints (M18) ──────────────────────────────
// The engine existed since M16 but was only reachable as an agent tool. Exposing
// it over REST means `hash` and `label` are now attacker-shaped input, so the
// validators are load-bearing, not decoration. The round-trip tests use a real
// temp workspace — no network, no credentials.

function tempWs(): string {
  return mkdtempSync(join(tmpdir(), 'elos-cp-'));
}

// ── Hash validation ────────────────────────────────

test('isValidCheckpointHash accepts short and full hex ids', () => {
  assert.equal(isValidCheckpointHash('a1b2c3d'), true);
  assert.equal(isValidCheckpointHash('abcd'), true);
  assert.equal(isValidCheckpointHash('0123456789abcdef0123456789abcdef01234567'), true);
  assert.equal(isValidCheckpointHash('A1B2C3D'), true); // case-insensitive
});

test('isValidCheckpointHash rejects non-hex, wrong length and non-strings', () => {
  assert.equal(isValidCheckpointHash('abc'), false);        // too short
  assert.equal(isValidCheckpointHash('g1b2c3d'), false);     // 'g' is not hex
  assert.equal(isValidCheckpointHash(''), false);
  assert.equal(isValidCheckpointHash('0'.repeat(41)), false); // too long
  assert.equal(isValidCheckpointHash(undefined), false);
  assert.equal(isValidCheckpointHash(null), false);
  assert.equal(isValidCheckpointHash(42), false);
  assert.equal(isValidCheckpointHash({ toString: () => 'abcdef' }), false);
});

test('isValidCheckpointHash rejects argv-flag injection', () => {
  // git runs via execFile (no shell), so there is no command injection — but
  // argv still parses leading dashes as OPTIONS. These must never reach git.
  assert.equal(isValidCheckpointHash('--upload-pack=touch /tmp/pwned'), false);
  assert.equal(isValidCheckpointHash('-abcdef'), false);
  assert.equal(isValidCheckpointHash('HEAD'), false);
  assert.equal(isValidCheckpointHash('abcdef; rm -rf /'), false);
  assert.equal(isValidCheckpointHash('../../etc/passwd'), false);
});

// ── Label sanitisation ─────────────────────────────

test('sanitizeCheckpointLabel keeps ordinary labels intact', () => {
  assert.equal(sanitizeCheckpointLabel('before refactor'), 'before refactor');
});

test('sanitizeCheckpointLabel flattens newlines so the commit subject cannot be split', () => {
  assert.equal(sanitizeCheckpointLabel('subject\n\nfake body'), 'subject fake body');
  assert.equal(sanitizeCheckpointLabel('a\r\nb\tc'), 'a b c');
  assert.equal(sanitizeCheckpointLabel('a\u0000b'), 'a b');
});

test('sanitizeCheckpointLabel strips leading dashes so it cannot look like a flag', () => {
  assert.equal(sanitizeCheckpointLabel('--amend'), 'amend');
  assert.equal(sanitizeCheckpointLabel('-m evil'), 'm evil');
});

test('sanitizeCheckpointLabel caps length and handles non-strings', () => {
  assert.equal(sanitizeCheckpointLabel('x'.repeat(200)).length, 72);
  assert.equal(sanitizeCheckpointLabel(undefined), '');
  assert.equal(sanitizeCheckpointLabel(null), '');
  assert.equal(sanitizeCheckpointLabel(123), '');
  assert.equal(sanitizeCheckpointLabel('   '), '');
});

// ── Round-trip against real git ────────────────────

test('checkpoint repo is isolated — never creates .git in the workspace root', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), 'one');
    const init = ensureCheckpointRepo(ws);
    assert.equal(init.ok, true, init.error);
    assert.equal(existsSync(join(ws, '.webide', '.checkpoints.git')), true);
    // The core promise of the module: the user's own VCS is untouched.
    assert.equal(existsSync(join(ws, '.git')), false);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('rollback restores an edited file to its checkpointed content', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), 'original');
    const cp = createCheckpoint(ws, 'before edit');
    assert.equal(cp.ok, true, cp.error);
    assert.ok(cp.hash);

    writeFileSync(join(ws, 'a.txt'), 'agent wrecked this');
    assert.equal(readFileSync(join(ws, 'a.txt'), 'utf-8'), 'agent wrecked this');

    const rb = rollbackTo(ws, cp.hash!);
    assert.equal(rb.ok, true, rb.error);
    assert.equal(readFileSync(join(ws, 'a.txt'), 'utf-8'), 'original');
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('rollback removes files created after the checkpoint', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'keep.txt'), 'keep');
    const cp = createCheckpoint(ws, 'baseline');
    assert.equal(cp.ok, true, cp.error);

    writeFileSync(join(ws, 'junk.txt'), 'added later');
    const rb = rollbackTo(ws, cp.hash!);
    assert.equal(rb.ok, true, rb.error);

    assert.equal(existsSync(join(ws, 'junk.txt')), false);
    assert.equal(existsSync(join(ws, 'keep.txt')), true);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('rollback takes a safety snapshot first, so the rollback is itself undoable', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), 'v1');
    const first = createCheckpoint(ws, 'v1');
    writeFileSync(join(ws, 'a.txt'), 'v2');

    const before = listCheckpoints(ws).length;
    const rb = rollbackTo(ws, first.hash!);
    assert.equal(rb.ok, true, rb.error);

    const after = listCheckpoints(ws);
    assert.ok(after.length > before, 'expected a pre-rollback snapshot to be recorded');
    assert.ok(
      after.some((c) => c.label.includes('pre-rollback')),
      'the safety snapshot should be labelled so the user can find it',
    );
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('the pre-rollback snapshot stays listable, so a rollback can really be undone', () => {
  // Regression: rollback used to end with `reset --soft <hash>`, moving HEAD below
  // the safety snapshot and orphaning it. listCheckpoints walks HEAD, so the
  // snapshot disappeared and the only route back was reflog surgery — while the
  // UI told the user a restore was undoable.
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), 'good');
    const good = createCheckpoint(ws, 'good state');

    writeFileSync(join(ws, 'a.txt'), 'wrecked');
    const rb = rollbackTo(ws, good.hash!);
    assert.equal(rb.ok, true, rb.error);
    assert.equal(readFileSync(join(ws, 'a.txt'), 'utf-8'), 'good');

    const snapshot = listCheckpoints(ws).find((c) => c.label.includes('pre-rollback'));
    assert.ok(snapshot, 'the safety snapshot must remain visible in the list');

    // Undo the undo: the wrecked state is genuinely recoverable through the UI.
    const back = rollbackTo(ws, snapshot!.hash);
    assert.equal(back.ok, true, back.error);
    assert.equal(readFileSync(join(ws, 'a.txt'), 'utf-8'), 'wrecked');
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('listCheckpoints returns newest first with hash, label and relative time', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), '1');
    createCheckpoint(ws, 'first');
    writeFileSync(join(ws, 'a.txt'), '2');
    createCheckpoint(ws, 'second');

    const list = listCheckpoints(ws);
    assert.ok(list.length >= 2);
    assert.equal(list[0].label, 'second');
    assert.equal(list[1].label, 'first');
    assert.equal(isValidCheckpointHash(list[0].hash), true);
    assert.ok(list[0].when.length > 0);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('listCheckpoints is empty (not throwing) for a workspace with no checkpoints', () => {
  const ws = tempWs();
  try {
    assert.deepEqual(listCheckpoints(ws), []);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('rollback refuses an invalid hash before touching the workspace', () => {
  const ws = tempWs();
  try {
    writeFileSync(join(ws, 'a.txt'), 'untouched');
    createCheckpoint(ws, 'baseline');
    writeFileSync(join(ws, 'a.txt'), 'current work');

    const rb = rollbackTo(ws, '--upload-pack=touch /tmp/pwned');
    assert.equal(rb.ok, false);
    assert.match(rb.error || '', /invalid checkpoint hash/);
    // Crucially the workspace is left exactly as it was.
    assert.equal(readFileSync(join(ws, 'a.txt'), 'utf-8'), 'current work');
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('rollback reports a clear error when no checkpoints exist', () => {
  const ws = tempWs();
  try {
    const rb = rollbackTo(ws, 'abcdef');
    assert.equal(rb.ok, false);
    assert.match(rb.error || '', /no checkpoints exist/);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test('a label that tries to forge a commit subject is stored flattened', () => {
  const ws = tempWs();
  try {
    mkdirSync(join(ws, 'sub'), { recursive: true });
    writeFileSync(join(ws, 'sub', 'a.txt'), 'x');
    const cp = createCheckpoint(ws, '--amend\nnot a real subject');
    assert.equal(cp.ok, true, cp.error);
    const list = listCheckpoints(ws);
    assert.equal(list[0].label, 'amend not a real subject');
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

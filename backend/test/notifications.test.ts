import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYSTEM_NOTIFICATION_TYPES,
  detectSystemNotification,
  splitMessageSegments,
  systemNotificationIcon,
  NOTIFICATION_MAX_TOTAL_LENGTH,
} from '../../frontend/src/lib/notifications';

// ── System notification rendering (M19) ────────────
// Extracted out of ChatPanel.tsx so it can be tested at all. The bug that
// motivated the extraction: the backend gained a new notification type
// (`verify`) while two hand-written regexes in the component still listed the
// old eight, so the gate's status lines rendered as raw "[Verify] ..." text in
// a chat bubble. These tests pin the contract that the parser must recognise
// exactly the types the app declares — no more hand-maintained duplicates.

// ── the drift guard ────────────────────────────────

test('every declared notification type is recognised', () => {
  // This is the test that would have caught the shipped bug.
  for (const type of SYSTEM_NOTIFICATION_TYPES) {
    const label = type.charAt(0).toUpperCase() + type.slice(1);
    const info = detectSystemNotification(`[${label}] something happened`);
    assert.ok(info, `type "${type}" was not detected`);
    assert.equal(info.type, type);
  }
});

test('every declared notification type has its own icon', () => {
  const icons = SYSTEM_NOTIFICATION_TYPES.map(systemNotificationIcon);
  for (const [i, icon] of icons.entries()) {
    assert.notEqual(icon, 'ℹ️', `${SYSTEM_NOTIFICATION_TYPES[i]} fell through to the default icon`);
  }
});

test('verify notifications are recognised', () => {
  // The specific regression.
  assert.equal(detectSystemNotification('[Verify] tests + build passed')?.type, 'verify');
  assert.equal(systemNotificationIcon('verify'), '🧪');
});

// ── detection ──────────────────────────────────────

test('an unknown prefix is left alone as chat text', () => {
  // A model writing "[Note] ..." must not be mistaken for a system line.
  assert.equal(detectSystemNotification('[Note] just talking'), null);
  assert.equal(detectSystemNotification('no prefix at all'), null);
  assert.equal(detectSystemNotification(null), null);
  assert.equal(detectSystemNotification(''), null);
});

test('detection is case-insensitive and tolerates leading space', () => {
  assert.equal(detectSystemNotification('[verify] x')?.type, 'verify');
  assert.equal(detectSystemNotification('  [VERIFY] x')?.type, 'verify');
});

test('a long notification is not "pure" so it keeps a readable bubble', () => {
  const short = detectSystemNotification('[Verify] tests passed');
  assert.equal(short?.isPure, true);

  const long = detectSystemNotification('[Verify] ' + 'x'.repeat(NOTIFICATION_MAX_TOTAL_LENGTH));
  assert.equal(long?.type, 'verify');
  assert.equal(long?.isPure, false);
});

// ── splitting ──────────────────────────────────────

test('a verify line and the reply below it split into separate segments', () => {
  const segs = splitMessageSegments('[Verify] typecheck → test → build\nAll green, shipping it.');
  assert.deepEqual(segs, [
    { kind: 'notif', notifType: 'verify', text: 'typecheck → test → build' },
    { kind: 'chat', text: 'All green, shipping it.' },
  ]);
});

test('chat glued onto the end of a notification line is split off', () => {
  const segs = splitMessageSegments('[Verify] tests passed.Baik, lanjut ke langkah berikutnya');
  assert.deepEqual(segs, [
    { kind: 'notif', notifType: 'verify', text: 'tests passed.' },
    { kind: 'chat', text: 'Baik, lanjut ke langkah berikutnya' },
  ]);
});

test('a red gate summary appended to a reply keeps both parts', () => {
  // What the user sees when the gate gives up: prose, then the verdict line.
  const segs = splitMessageSegments('I changed the parser.\n[Verify] test failed (1 check red)');
  assert.deepEqual(segs, [
    { kind: 'chat', text: 'I changed the parser.' },
    { kind: 'notif', notifType: 'verify', text: 'test failed (1 check red)' },
  ]);
});

test('plain prose survives untouched', () => {
  const segs = splitMessageSegments('Just a normal answer.\nWith two lines.');
  assert.deepEqual(segs, [{ kind: 'chat', text: 'Just a normal answer.\nWith two lines.' }]);
});

test('consecutive notifications stay as separate log lines', () => {
  const segs = splitMessageSegments('[Verify] running\n[Checkpoint] a1b2c3 saved');
  assert.equal(segs.length, 2);
  assert.equal(segs[0].kind, 'notif');
  assert.equal(segs[1].kind, 'notif');
  assert.equal((segs[1] as { notifType: string }).notifType, 'checkpoint');
});

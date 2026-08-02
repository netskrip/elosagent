import test from 'node:test';
import assert from 'node:assert/strict';
import { findLiveAssistant, shouldApplyHistory } from '../../frontend/src/lib/chatState';

// ── Chat transcript rules (M18) ────────────────────
// These pure helpers decide when the visible transcript is rewritten. They are
// the fix for two reported "blank chat / blank loading" symptoms, so they are
// worth pinning down. Imported straight from the frontend source: the module is
// dependency-free on purpose, and the frontend has no runner of its own yet.

const user = (done = true) => ({ role: 'user' as const, done });
const bot = (done: boolean) => ({ role: 'assistant' as const, done });

// ── findLiveAssistant ──────────────────────────────

test('findLiveAssistant finds the streaming bubble', () => {
  assert.equal(findLiveAssistant([user(), bot(false)]), 1);
});

test('findLiveAssistant returns -1 when every message is finished', () => {
  assert.equal(findLiveAssistant([user(), bot(true)]), -1);
  assert.equal(findLiveAssistant([]), -1);
});

test('findLiveAssistant skips a trailing done notification to reach the live bubble', () => {
  // Errors and system notices are appended as done:true assistant messages.
  // Taking the LAST assistant blindly would append tokens to the notice and
  // orphan the real streaming bubble.
  const msgs = [user(), bot(false), bot(true)];
  assert.equal(findLiveAssistant(msgs), 1);
});

test('findLiveAssistant never returns a user message', () => {
  assert.equal(findLiveAssistant([bot(true), user(false)]), -1);
});

test('findLiveAssistant picks the most recent live bubble when several exist', () => {
  assert.equal(findLiveAssistant([bot(false), user(), bot(false)]), 2);
});

// ── shouldApplyHistory ─────────────────────────────

test('an empty snapshot never wipes a non-empty transcript', () => {
  // THE blank-chat bug: the backend keys conversations by socket.id, so after a
  // reconnect the lookup misses and it replies with []. Applying that erased a
  // full conversation from the screen over nothing but a new socket id.
  assert.equal(shouldApplyHistory([], [user(), bot(true)], false), false);
});

test('an empty snapshot is fine when there is nothing to lose', () => {
  assert.equal(shouldApplyHistory([], [], false), true);
});

test('a real snapshot is applied when idle', () => {
  assert.equal(shouldApplyHistory([user(), bot(true)], [], false), true);
  assert.equal(shouldApplyHistory([user()], [user(), bot(true)], false), true);
});

test('no snapshot is applied mid-turn, however full', () => {
  // A snapshot landing while tokens stream would clobber the live bubble.
  assert.equal(shouldApplyHistory([user(), bot(true)], [user(), bot(false)], true), false);
  assert.equal(shouldApplyHistory([], [], true), false);
});

test('the waiting guard takes precedence over the empty-snapshot guard', () => {
  assert.equal(shouldApplyHistory([], [user()], true), false);
});

import { describe, it, expect } from 'vitest';
import { findLiveAssistant, shouldApplyHistory } from '../lib/chatState';

// ── Chat transcript rules (M18) ────────────────────
// These pure helpers decide when the visible transcript is rewritten. They are
// the fix for two reported "blank chat / blank loading" symptoms, so they are
// worth pinning down. Moved from backend/test (node:test) to frontend Vitest
// when the frontend finally got its own runner.

const user = (done = true) => ({ role: 'user' as const, done });
const bot = (done: boolean) => ({ role: 'assistant' as const, done });

// ── findLiveAssistant ──────────────────────────────

describe('findLiveAssistant', () => {
  it('finds the streaming bubble', () => {
    expect(findLiveAssistant([user(), bot(false)])).toBe(1);
  });

  it('returns -1 when every message is finished', () => {
    expect(findLiveAssistant([user(), bot(true)])).toBe(-1);
    expect(findLiveAssistant([])).toBe(-1);
  });

  it('skips a trailing done notification to reach the live bubble', () => {
    // Errors and system notices are appended as done:true assistant messages.
    // Taking the LAST assistant blindly would append tokens to the notice and
    // orphan the real streaming bubble.
    const msgs = [user(), bot(false), bot(true)];
    expect(findLiveAssistant(msgs)).toBe(1);
  });

  it('never returns a user message', () => {
    expect(findLiveAssistant([bot(true), user(false)])).toBe(-1);
  });

  it('picks the most recent live bubble when several exist', () => {
    expect(findLiveAssistant([bot(false), user(), bot(false)])).toBe(2);
  });
});

// ── shouldApplyHistory ─────────────────────────────

describe('shouldApplyHistory', () => {
  it('an empty snapshot never wipes a non-empty transcript', () => {
    // THE blank-chat bug: the backend keys conversations by socket.id, so after a
    // reconnect the lookup misses and it replies with []. Applying that erased a
    // full conversation from the screen over nothing but a new socket id.
    expect(shouldApplyHistory([], [user(), bot(true)], false)).toBe(false);
  });

  it('an empty snapshot is fine when there is nothing to lose', () => {
    expect(shouldApplyHistory([], [], false)).toBe(true);
  });

  it('a real snapshot is applied when idle', () => {
    expect(shouldApplyHistory([user(), bot(true)], [], false)).toBe(true);
    expect(shouldApplyHistory([user()], [user(), bot(true)], false)).toBe(true);
  });

  it('no snapshot is applied mid-turn, however full', () => {
    // A snapshot landing while tokens stream would clobber the live bubble.
    expect(shouldApplyHistory([user(), bot(true)], [user(), bot(false)], true)).toBe(false);
    expect(shouldApplyHistory([], [], true)).toBe(false);
  });

  it('the waiting guard takes precedence over the empty-snapshot guard', () => {
    expect(shouldApplyHistory([], [user()], true)).toBe(false);
  });
});

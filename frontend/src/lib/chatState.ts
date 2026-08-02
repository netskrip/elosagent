// ── Pure chat-state rules ──────────────────────────
// Extracted from ChatPanel so the rules that decide when the visible transcript
// is rewritten can be unit-tested. Deliberately free of React and DOM imports
// so the backend test runner can import it directly.

export interface LiveMessageLike {
  role: 'user' | 'assistant';
  done: boolean;
}

/**
 * Index of the LAST assistant message still streaming (done:false).
 * System notifications and errors are appended as done:true assistant messages;
 * appending to those would orphan the real streaming bubble.
 * Returns -1 when there is no live bubble — callers must treat that as
 * "drop this event", which is why the guards below matter.
 */
export function findLiveAssistant(prev: LiveMessageLike[]): number {
  for (let i = prev.length - 1; i >= 0; i--) {
    if (prev[i].role === 'assistant' && !prev[i].done) return i;
  }
  return -1;
}

/**
 * Should an incoming 'chat:history' snapshot replace the visible transcript?
 *
 * Two ways this used to blank the chat:
 *  1. A snapshot arriving mid-turn clobbers live streaming state.
 *  2. The backend keys conversations by socket.id, so after ANY reconnect the
 *     lookup misses and it answers with an EMPTY history. Applying that wiped a
 *     full transcript off the screen for what is really just a new socket id.
 *
 * An empty snapshot is therefore never allowed to destroy a non-empty
 * transcript; it is only accepted when there is nothing to lose.
 */
export function shouldApplyHistory(
  incoming: unknown[],
  current: unknown[],
  isWaiting: boolean,
): boolean {
  if (isWaiting) return false;
  if (incoming.length === 0 && current.length > 0) return false;
  return true;
}

// ── System notification parsing (M19) ───────────────
//
// The backend streams internal status lines (`onSystemNotification(type, text)`)
// which arrive as assistant messages prefixed `[Type] ...`. The UI renders a
// recognised prefix as a compact log line with a badge; anything unrecognised
// falls through and is shown as ordinary chat text.
//
// This module is pure and dependency-free on purpose (same contract as
// chatState.ts) so the backend test runner can import it directly — the
// frontend has no runner of its own yet.
//
// IMPORTANT: the matching pattern is DERIVED from SYSTEM_NOTIFICATION_TYPES.
// It used to be a hand-written alternation duplicated in two places, which is
// how the M19 `verify` notifications first shipped: the backend emitted them,
// no list knew the word, and they leaked into the transcript as raw
// "[Verify] ..." text. Adding a type is now a one-line edit here.

export const SYSTEM_NOTIFICATION_TYPES = [
  'harness',
  'context',
  'memory',
  'system',
  'tool',
  'browser',
  'checkpoint',
  'verify',
  'provider',
  'error',
] as const;

export type SystemNotificationType = typeof SYSTEM_NOTIFICATION_TYPES[number];

export const NOTIFICATION_MAX_TOTAL_LENGTH = 500;
export const NOTIFICATION_MAX_TAIL_LENGTH = 400;

/** `^\s*\[(harness|context|...)\]\s*`, case-insensitive, built from the list above. */
function notificationPrefixPattern(): RegExp {
  return new RegExp(`^\\s*\\[(${SYSTEM_NOTIFICATION_TYPES.join('|')})\\]\\s*`, 'i');
}

export interface NotificationInfo {
  type: SystemNotificationType;
  isPure: boolean;
}

/**
 * Identify a whole message that is a system notification.
 * `isPure` marks a short one — long payloads keep their bubble so the text
 * stays readable and selectable instead of being squeezed into a log line.
 */
export function detectSystemNotification(text: string | null): NotificationInfo | null {
  if (!text) return null;
  const match = text.match(notificationPrefixPattern());
  if (!match) return null;
  const type = match[1].toLowerCase() as SystemNotificationType;
  const tail = text.slice(match[0].length).trim();
  const isPure =
    text.length < NOTIFICATION_MAX_TOTAL_LENGTH && tail.length < NOTIFICATION_MAX_TAIL_LENGTH;
  return { type, isPure };
}

export interface NotifSegment { kind: 'notif'; notifType: SystemNotificationType; text: string }
export interface ChatSegment { kind: 'chat'; text: string }
export type MessageSegment = NotifSegment | ChatSegment;

/**
 * Split a message into notification lines and chat prose.
 *
 * A model sometimes writes a notification and its reply on the same line
 * ("...saved.Baik, saya akan..."), so a prefixed line is cut at the first
 * sentence boundary that is followed by more text; the remainder becomes chat
 * rather than being swallowed by the badge.
 */
export function splitMessageSegments(text: string): MessageSegment[] {
  const pattern = notificationPrefixPattern();
  const lines = text.split('\n');
  const segments: MessageSegment[] = [];
  let chatBuffer: string[] = [];
  const flushChat = () => {
    if (chatBuffer.length > 0) {
      const joined = chatBuffer.join('\n').trim();
      if (joined) segments.push({ kind: 'chat', text: joined });
      chatBuffer = [];
    }
  };
  for (const line of lines) {
    const match = line.match(pattern);
    if (match) {
      flushChat();
      const type = match[1].toLowerCase() as SystemNotificationType;
      const rest = line.slice(match[0].length).trim();
      const notifEnd = rest.search(/[.!?]\s*\S/);
      if (notifEnd > 0) {
        const notifText = rest.slice(0, notifEnd + 1).trim();
        const chatRest = rest.slice(notifEnd + 1).trim();
        segments.push({ kind: 'notif', notifType: type, text: notifText || line.trim() });
        if (chatRest) chatBuffer.push(chatRest);
      } else {
        segments.push({ kind: 'notif', notifType: type, text: rest || line.trim() });
      }
    } else {
      chatBuffer.push(line);
    }
  }
  flushChat();
  return segments;
}

const NOTIFICATION_ICONS: Record<SystemNotificationType, string> = {
  harness: '🛠️',
  context: '📎',
  memory: '🧠',
  system: '⚙️',
  tool: '🔧',
  browser: '🌐',
  checkpoint: '📍',
  verify: '🧪',
  provider: '📡',
  error: '❌',
};

export function systemNotificationIcon(type: SystemNotificationType): string {
  return NOTIFICATION_ICONS[type] ?? 'ℹ️';
}

// Pure notification parsing helpers for the chat transcript.
// Extracted from ChatPanel.tsx so the segment-splitting rules can be unit-tested
// without rendering React. These decide how "[Harness] …" lines render: as a
// compact system badge, or as a normal bubble with an inline badge.

export const SYSTEM_NOTIFICATION_TYPES = ['harness', 'context', 'memory', 'system', 'tool', 'browser', 'checkpoint', 'error'] as const;
export type SystemNotificationType = typeof SYSTEM_NOTIFICATION_TYPES[number];

export const NOTIFICATION_MAX_TOTAL_LENGTH = 500;
export const NOTIFICATION_MAX_TAIL_LENGTH = 400;

export interface NotificationInfo {
  type: SystemNotificationType;
  isPure: boolean;
}

export function detectSystemNotification(text: string | null): NotificationInfo | null {
  if (!text) return null;
  const match = text.match(/^\s*\[(Harness|Context|Memory|System|Tool|Browser|Checkpoint|Error)\]/i);
  if (!match) return null;
  const type = match[1].toLowerCase() as SystemNotificationType;
  if (!SYSTEM_NOTIFICATION_TYPES.includes(type)) return null;
  const tail = text.slice(match[0].length).trim();
  const isPure = text.length < NOTIFICATION_MAX_TOTAL_LENGTH && tail.length < NOTIFICATION_MAX_TAIL_LENGTH;
  return { type, isPure };
}

export interface NotifSegment { kind: 'notif'; notifType: SystemNotificationType; text: string }
export interface ChatSegment { kind: 'chat'; text: string }
export type MessageSegment = NotifSegment | ChatSegment;

export function splitMessageSegments(text: string): MessageSegment[] {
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
    // Match a notification prefix: "[Harness] ..." possibly followed by chat
    // text on the SAME line (the model sometimes writes "…saved.Baik, saya
    // akan…"). Split the line: notification = prefix + until sentence-ish end;
    // the remainder becomes chat so it doesn't get swallowed by the badge.
    const match = line.match(/^\s*\[(Harness|Context|Memory|System|Tool|Browser|Checkpoint|Error)\]\s*/i);
    if (match) {
      flushChat();
      const type = match[1].toLowerCase() as SystemNotificationType;
      const rest = line.slice(match[0].length).trim();
      // Notification text ends at the first sentence boundary followed by
      // non-whitespace chat (e.g. "…saved.Baik" → notif "…saved.", chat "Baik").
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

export function systemNotificationIcon(type: SystemNotificationType): string {
  switch (type) {
    case 'harness': return '🛠️';
    case 'context': return '📎';
    case 'memory': return '🧠';
    case 'system': return '⚙️';
    case 'tool': return '🔧';
    case 'browser': return '🌐';
    case 'checkpoint': return '📍';
    case 'error': return '❌';
    default: return 'ℹ️';
  }
}
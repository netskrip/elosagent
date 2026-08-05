// Small pure formatting helpers extracted from ChatPanel.tsx.

export function formatTime(ts?: number | string): string {
  if (!ts) return '';
  try {
    const d = typeof ts === 'string' ? new Date(ts) : new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  } catch { return ''; }
}

let sessionCounter = 0;
export function newSessionId(): string { return `session-${++sessionCounter}`; }
export function newSessionName(count: number): string {
  return `Chat ${count + 1}`;
}

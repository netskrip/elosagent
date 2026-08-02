import { useEffect, useMemo, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import { useT, t as tr } from '../i18n';
import { findLiveAssistant, shouldApplyHistory } from '../lib/chatState';

// ── Types ──────────────────────────────────────────
export interface ToolCallDisplay {
  id: string;
  name: string;
  input: string;
  output?: string;
  /** Untruncated output kept for the "show full output" toggle (UX_REPORT C5). */
  fullOutput?: string;
  isError?: boolean;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  text: string | null;
  toolCalls: ToolCallDisplay[];
  done: boolean;
  error?: string;
  stopped?: boolean;
  timestamp?: number;
  model?: string;
  provider?: string;
  /** Files the agent wrote/edited during this turn — drives the result card. */
  filesChanged?: string[];
}

interface ChatSession {
  id: string;
  name: string;
  messages: ChatMessage[];
  allToolCalls: ToolCallDisplay[]; // accumulated across all messages in this session
}

const SYSTEM_NOTIFICATION_TYPES = ['harness', 'context', 'memory', 'system', 'tool', 'browser', 'checkpoint', 'error'] as const;
type SystemNotificationType = typeof SYSTEM_NOTIFICATION_TYPES[number];

const NOTIFICATION_MAX_TOTAL_LENGTH = 500;
const NOTIFICATION_MAX_TAIL_LENGTH = 400;

interface NotificationInfo {
  type: SystemNotificationType;
  isPure: boolean;
}

function detectSystemNotification(text: string | null): NotificationInfo | null {
  if (!text) return null;
  const match = text.match(/^\s*\[(Harness|Context|Memory|System|Tool|Browser|Checkpoint|Error)\]/i);
  if (!match) return null;
  const type = match[1].toLowerCase() as SystemNotificationType;
  if (!SYSTEM_NOTIFICATION_TYPES.includes(type)) return null;
  const tail = text.slice(match[0].length).trim();
  const isPure = text.length < NOTIFICATION_MAX_TOTAL_LENGTH && tail.length < NOTIFICATION_MAX_TAIL_LENGTH;
  return { type, isPure };
}

interface NotifSegment { kind: 'notif'; notifType: SystemNotificationType; text: string }
interface ChatSegment { kind: 'chat'; text: string }
type MessageSegment = NotifSegment | ChatSegment;

function splitMessageSegments(text: string): MessageSegment[] {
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

function systemNotificationIcon(type: SystemNotificationType): string {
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

function formatTime(ts?: number | string): string {
  if (!ts) return '';
  try {
    const d = typeof ts === 'string' ? new Date(ts) : new Date(ts);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  } catch { return ''; }
}

export interface FileChange {
  path: string;
  action: 'write' | 'edit';
}

interface Props {
  socket: Socket | null;
  workspaceOpen: boolean;
  /** Live socket connection state. Emits are silently dropped without it. */
  connected?: boolean;
  providerVersion?: number;
  onToolCallsChange?: (calls: ToolCallDisplay[]) => void;
  onToolsRunning?: () => void;
  onFileChanged?: (change: FileChange) => void;
  onFileAboutToChange?: (path: string) => void;
  /** UX_REPORT R2: clicking a file chip opens it in the Code tab. */
  onOpenFile?: (path: string) => void;
  /** UX_REPORT R3: the result card's primary action — no "go start a server". */
  onOpenPreview?: () => void;
}

let sessionCounter = 0;
function newSessionId(): string { return `session-${++sessionCounter}`; }
function newSessionName(sessions: ChatSession[]): string {
  return `Chat ${sessions.length + 1}`;
}

const MAX_TEXTAREA_LINES = 5;

// findLiveAssistant / shouldApplyHistory live in ../lib/chatState so they can be
// unit-tested (they decide when the transcript is rewritten).

export default function ChatPanel({ socket, workspaceOpen, connected = true, providerVersion = 0, onToolCallsChange, onToolsRunning, onFileChanged, onFileAboutToChange, onOpenFile, onOpenPreview }: Props) {
  const t = useT();
  const [sessions, setSessions] = useState<ChatSession[]>([{ id: newSessionId(), name: 'Chat 1', messages: [], allToolCalls: [] }]);
  const [activeSessionId, setActiveSessionId] = useState(sessions[0].id);
  const activeSessionRef = useRef(activeSessionId);
  activeSessionRef.current = activeSessionId;
  const [input, setInput] = useState('');
  const [waiting, setWaiting] = useState(false);
  const waitingRef = useRef(false);
  waitingRef.current = waiting;
  const [status, setStatus] = useState(tr('chat.thinking'));
  const [elapsed, setElapsed] = useState(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState('');

  const [usage, setUsage] = useState<{ prompt: number; completion: number; cacheHit: number; sessionTotal: number } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [providerName, setProviderName] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [currentModel, setCurrentModel] = useState('');

  const [modalMsgIndex, setModalMsgIndex] = useState<number | null>(null);

  const [autoScroll, setAutoScroll] = useState(true);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const isAutoScrolling = useRef(false);
  const stopFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resumeOffer, setResumeOffer] = useState(false); // interrupted turn can be resumed

  // Derive active session messages
  const activeSession = sessions.find(s => s.id === activeSessionId);
  const messages = activeSession?.messages || [];

  const updateMessages = (updater: (prev: ChatMessage[]) => ChatMessage[]) => {
    const sid = activeSessionRef.current;
    setSessions(prev => prev.map(s => s.id === sid ? { ...s, messages: updater(s.messages) } : s));
  };

  const accumulateToolCall = (tc: ToolCallDisplay) => {
    const sid = activeSessionRef.current;
    setSessions(prev => prev.map(s => s.id === sid ? { ...s, allToolCalls: [...s.allToolCalls, tc] } : s));
  };
  const updateToolCall = (id: string, output: string, isError: boolean, fullOutput?: string) => {
    const sid = activeSessionRef.current;
    setSessions(prev => prev.map(s => s.id === sid ? {
      ...s,
      allToolCalls: s.allToolCalls.map(tc => tc.id === id ? { ...tc, output, fullOutput: fullOutput ?? output, isError } : tc)
    } : s));
  };

  // Notify parent of tool calls
  const activeToolCalls = useMemo(() => activeSession?.allToolCalls || [], [activeSession?.allToolCalls]);
  const prevToolCountRef = useRef(0);
  useEffect(() => {
    onToolCallsChange?.(activeToolCalls);
    if (socket && activeToolCalls.length > 0 && activeToolCalls.length !== prevToolCountRef.current) {
      prevToolCountRef.current = activeToolCalls.length;
      socket.emit('tools:save', activeToolCalls);
    }
  }, [activeToolCalls, onToolCallsChange]);

  // Auto-scroll
  const handleScroll = () => {
    const el = chatScrollRef.current;
    if (!el || isAutoScrolling.current) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    setAutoScroll(atBottom);
  };

  useEffect(() => {
    if (autoScroll) {
      isAutoScrolling.current = true;
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
      setTimeout(() => { isAutoScrolling.current = false; }, 400);
    }
  }, [messages, autoScroll]);

  // Model + provider fetching
  useEffect(() => {
    fetch('/api/providers').then(r => r.json()).then(data => {
      const active = (data.providers || []).find((p: any) => p.id === data.active);
      if (active) { setActiveId(active.id); setProviderName(active.name || ''); setModels(active.models || []); setCurrentModel(active.selectedModel || ''); }
      else { setActiveId(null); setProviderName(''); setModels([]); setCurrentModel(''); }
    }).catch(() => {});
  }, [providerVersion]);

  const handleModelChange = async (model: string) => {
    setCurrentModel(model);
    if (!activeId) return;
    await fetch(`/api/providers/${activeId}/model`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
  };

  // Timer
  useEffect(() => {
    if (waiting) { const start = Date.now(); setElapsed(0); timerRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000); }
    else if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [waiting]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '20') || 20;
    const maxHeight = lineHeight * MAX_TEXTAREA_LINES;
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [input]);

  // ── Socket events ──────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onToken = (token: string) => {
      setStatus(tr('chat.responding'));
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        return [...prev.slice(0, idx), { ...last, text: (last.text ?? '') + token }, ...prev.slice(idx + 1)];
      });
    };

    const onToolStart = (data: { id: string; name: string; input: Record<string, unknown> }) => {
      setStatus(`${toolStatusLabel(data.name, data.input)} ⟳`);
      const tc: ToolCallDisplay = { id: data.id, name: data.name, input: JSON.stringify(data.input, null, 2) };
      accumulateToolCall(tc);
      onToolsRunning?.();
      // Snapshot file before write/edit for diff
      if ((data.name === 'write_file' || data.name === 'edit_file') && data.input.path) {
        onFileAboutToChange?.(String(data.input.path));
      }
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        return [...prev.slice(0, idx), { ...last, toolCalls: [...last.toolCalls, tc] }, ...prev.slice(idx + 1)];
      });
    };

    const onToolResult = (data: { id: string; content: string; isError: boolean }) => {
      const truncated = data.content.length > 500 ? data.content.slice(0, 500) + `\n... (${data.content.length - 500} more chars)` : data.content;
      updateToolCall(data.id, truncated, data.isError, data.content);
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        const updated: ChatMessage = { ...last, toolCalls: last.toolCalls.map(tc => tc.id === data.id ? { ...tc, output: truncated, fullOutput: data.content, isError: data.isError } : tc) };
        // Detect file changes for the diff view AND the end-of-turn result card
        const tc = last.toolCalls.find(t => t.id === data.id);
        if (tc && !data.isError && (tc.name === 'write_file' || tc.name === 'edit_file')) {
          try {
            const inp = JSON.parse(tc.input);
            if (inp.path) {
              const prevFiles = updated.filesChanged || [];
              if (!prevFiles.includes(inp.path)) updated.filesChanged = [...prevFiles, inp.path];
            }
            onFileChanged?.({ path: inp.path, action: tc.name === 'write_file' ? 'write' : 'edit' });
          } catch { /* ignore */ }
        }
        return [...prev.slice(0, idx), updated, ...prev.slice(idx + 1)];
      });
    };

    const onDone = () => {
      if (stopFallbackRef.current) { clearTimeout(stopFallbackRef.current); stopFallbackRef.current = null; }
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        return [...prev.slice(0, idx), { ...last, done: true }, ...prev.slice(idx + 1)];
      });
      setWaiting(false);
    };

    // Backend confirmed the agent loop was aborted → safe to accept new input.
    // (A prior 'chat:done'/'chat:error' may already have cleared waiting.)
    const onStopped = () => {
      if (stopFallbackRef.current) { clearTimeout(stopFallbackRef.current); stopFallbackRef.current = null; }
      setWaiting(false);
    };

    const onError = (msg: string) => {
      if (stopFallbackRef.current) { clearTimeout(stopFallbackRef.current); stopFallbackRef.current = null; }
      // Close any in-flight assistant message
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        return [...prev.slice(0, idx), { ...last, done: true, stopped: true }, ...prev.slice(idx + 1)];
      });
      // Render error as system notification (same style as harness)
      updateMessages((prev) => [...prev, {
        role: 'assistant' as const,
        text: `[Error] ${msg}`,
        toolCalls: [], done: true, timestamp: Date.now(),
      }]);
      setWaiting(false);
    };

    const onUsage = (u: any) => setUsage(u);
    const onResumeState = (data: { hasResume: boolean }) => {
      setResumeOffer(!!data?.hasResume);
    };
    const onHistory = (msgs: ChatMessage[]) => {
      // See shouldApplyHistory: guards both a mid-turn snapshot AND the empty
      // snapshot the backend returns after a reconnect (conversations are keyed
      // by socket.id), which used to blank the whole chat.
      const sid = activeSessionRef.current;
      setSessions(prev => prev.map(s => {
        if (s.id !== sid) return s;
        if (!shouldApplyHistory(msgs, s.messages, waitingRef.current)) return s;
        return { ...s, messages: msgs };
      }));
    };
    const onToolsHistory = (tools: ToolCallDisplay[]) => {
      if (tools.length > 0) {
        const sid = activeSessionRef.current;
        setSessions(prev => prev.map(s => s.id === sid ? { ...s, allToolCalls: tools } : s));
      }
    };
    const onSystemNotification = (data: { type: string; text: string }) => {
      updateMessages((prev) => [...prev, {
        role: 'assistant' as const,
        text: `[${data.type.charAt(0).toUpperCase() + data.type.slice(1)}] ${data.text}`,
        toolCalls: [], done: true, timestamp: Date.now(),
      }]);
    };

    // Sub-agent executed a tool — reflect it on the open spawn_subagent entry
    // so the user sees the delegated work (opencode-style), instead of raw
    // "\n ↳ read_file" noise dumped into the chat text.
    const onSubagentProgress = (toolName: string) => {
      setStatus(`🤖 subagent: ${toolName.replace('subagent: ', '')} ⟳`);
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        const updated = {
          ...last,
          toolCalls: last.toolCalls.map(tc => tc.name === 'spawn_subagent'
            ? { ...tc, output: `🤖 Delegated: ${tc.input.slice(0, 120)}...\n→ running ${toolName.replace('subagent: ', '')}...` }
            : tc),
        };
        return [...prev.slice(0, idx), updated, ...prev.slice(idx + 1)];
      });
    };

    socket.emit('chat:get-history');
    socket.emit('tools:get-history');
    socket.on('chat:token', onToken);
    socket.on('chat:tool-start', onToolStart);
    socket.on('chat:tool-result', onToolResult);
    socket.on('chat:done', onDone);
    socket.on('chat:error', onError);
    socket.on('chat:stopped', onStopped);
    socket.on('chat:usage', onUsage);
    socket.on('chat:history', onHistory);
    socket.on('chat:resume-state', onResumeState);
    socket.on('chat:system-notification', onSystemNotification);
    socket.on('chat:subagent-progress', onSubagentProgress);
    socket.on('tools:history', onToolsHistory);
    return () => { socket.off('chat:token', onToken); socket.off('chat:tool-start', onToolStart); socket.off('chat:tool-result', onToolResult); socket.off('chat:done', onDone); socket.off('chat:error', onError); socket.off('chat:stopped', onStopped); socket.off('chat:usage', onUsage); socket.off('chat:history', onHistory); socket.off('chat:resume-state', onResumeState); socket.off('chat:system-notification', onSystemNotification); socket.off('chat:subagent-progress', onSubagentProgress); socket.off('tools:history', onToolsHistory); };
  }, [socket]);

  // A socket that drops mid-turn used to leave the composer disabled forever:
  // the backend keys the running agent by socket.id, so after a reconnect the
  // interrupted turn can never deliver 'chat:done' and the thinking dots spin
  // for good. Close the turn locally so the user gets their input back.
  const wasConnectedRef = useRef(connected);
  useEffect(() => {
    if (wasConnectedRef.current && !connected && waitingRef.current) {
      updateMessages((prev) => {
        const idx = findLiveAssistant(prev);
        if (idx < 0) return prev;
        const last = prev[idx];
        return [...prev.slice(0, idx), { ...last, done: true, stopped: true }, ...prev.slice(idx + 1)];
      });
      updateMessages((prev) => [...prev, {
        role: 'assistant' as const,
        text: `[Error] ${tr('chat.lostMidTurn')}`,
        toolCalls: [], done: true, timestamp: Date.now(),
      }]);
      setWaiting(false);
    }
    wasConnectedRef.current = connected;
  }, [connected]);

  // ── Send ───────────────────────────────────────────
  const sendText = (text: string) => {
    if (!text || !socket || waiting) return;
    // Belt and braces: without a live socket the emit below is swallowed and
    // the user is left staring at a spinner that never resolves.
    if (!connected) {
      updateMessages((prev) => [...prev, { role: 'assistant', text: `[Error] ${tr('conn.reasonDown')}`, toolCalls: [], done: true, timestamp: Date.now() }]);
      return;
    }
    if (!workspaceOpen) {
      updateMessages((prev) => [...prev, { role: 'assistant', text: `[Error] ${tr('chat.openWorkspaceFirst')}`, toolCalls: [], done: true, timestamp: Date.now() }]);
      return;
    }
    const now = Date.now();
    updateMessages((prev) => [...prev,
      { role: 'user', text, toolCalls: [], done: true, timestamp: now, model: currentModel, provider: providerName },
      { role: 'assistant', text: null, toolCalls: [], done: false, timestamp: now, model: currentModel, provider: providerName },
    ]);
    socket.emit('chat:message', text);
    setStatus(tr('chat.thinking'));
    setWaiting(true);
  };

  // UX_REPORT #5: guards Enter-to-send and the send button with the same rule.
  const canSend = input.trim().length > 0 && !!socket && connected && !waiting;

  const handleSend = () => { const text = input.trim(); if (!text || !socket || waiting) return; sendText(text); setInput(''); };

  const handleStop = () => {
    if (!socket || !waiting) return;
    // Mark the message as stopping (optimistic UI). The input stays disabled
    // until the backend confirms via 'chat:stopped' — otherwise the user could
    // send a new message while the agent loop is still tearing down.
    socket.emit('chat:stop');
    setStatus(tr('chat.stopping'));
    updateMessages((prev) => {
      const idx = findLiveAssistant(prev);
      if (idx < 0) return prev;
      const last = prev[idx];
      return [...prev.slice(0, idx), { ...last, done: true, stopped: true }, ...prev.slice(idx + 1)];
    });
    // Safety net: if the confirmation never arrives (socket hiccup), force the
    // UI back to idle so the user isn't stuck waiting forever.
    if (stopFallbackRef.current) clearTimeout(stopFallbackRef.current);
    stopFallbackRef.current = setTimeout(() => setWaiting(false), 3000);
  };

  // ── Continue after stop ── send "continue" as new message
  // Backend conversation still has the partial assistant response,
  // so sending "continue" makes the agent pick up where it left off.
  const handleContinue = (msgIndex: number) => {
    if (!socket || waiting) return;
    if (!workspaceOpen) return;
    const stoppedMsg = messages[msgIndex];
    const partialText = stoppedMsg?.text || '';
    const continuePrompt = partialText
      ? `Continue from where you left off. Your last partial response was: "${partialText.slice(-200)}"`
      : 'Continue from where you left off.';
    // Show the last tool the agent was working on, so the user has context
    // about what "continue" will resume.
    const lastTool = activeToolCalls[activeToolCalls.length - 1];
    const lastToolDesc = lastTool ? `${lastTool.name}${lastTool.input ? `(${String(safeParse(lastTool.input)?.path || String(safeParse(lastTool.input)?.command || '').slice(0, 40) || '').slice(0, 40)})` : ''}` : '';
    updateMessages((prev) => [...prev, {
      role: 'assistant' as const,
      text: lastToolDesc ? `[Harness] ${tr('chat.resumingFromTool', { tool: lastToolDesc })}` : `[Harness] ${tr('chat.resuming')}`,
      toolCalls: [], done: true, timestamp: Date.now(),
    }]);
    sendText(continuePrompt);
  };

  // ── Resume interrupted turn (after disconnect/reconnect) ──
  // The backend kept the full conversation (with the interrupted request still
  // attached); chat:resume makes the agent continue it in place — no re-typing.
  const handleResume = () => {
    if (!socket || waiting) return;
    if (!workspaceOpen) return;
    setResumeOffer(false);
    setStatus(tr('chat.resuming'));
    setWaiting(true);
    const lastTool = activeToolCalls[activeToolCalls.length - 1];
    const lastToolDesc = lastTool ? `${lastTool.name}(${String(safeParse(lastTool.input)?.path || String(safeParse(lastTool.input)?.command || '').slice(0, 40) || '').slice(0, 40)})` : '';
    updateMessages((prev) => [...prev,
      { role: 'assistant', text: lastToolDesc ? `[Harness] ${tr('chat.resumingFromTool', { tool: lastToolDesc })}` : `[Harness] ${tr('chat.resuming')}`, toolCalls: [], done: true, timestamp: Date.now() },
      { role: 'assistant', text: null, toolCalls: [], done: false, timestamp: Date.now() },
    ]);
    socket.emit('chat:resume');
  };

  const handleResumeDismiss = () => {
    if (!socket) return;
    setResumeOffer(false);
    socket.emit('chat:resume-dismiss');
  };

  // ── Session management ─────────────────────────────
  const addSession = () => {
    const id = newSessionId();
    setSessions(prev => [...prev, { id, name: newSessionName(prev), messages: [], allToolCalls: [] }]);
    setActiveSessionId(id);
  };

  const switchSession = (id: string) => {
    if (waiting) return; // prevent session switch while agent is running
    if (id !== activeSessionId) setActiveSessionId(id);
  };

  const removeSession = (id: string) => {
    setSessions(prev => {
      const filtered = prev.filter(s => s.id !== id);
      if (filtered.length === 0) {
        const newId = newSessionId();
        setActiveSessionId(newId);
        return [{ id: newId, name: 'Chat 1', messages: [], allToolCalls: [] }];
      }
      if (id === activeSessionRef.current) {
        setActiveSessionId(filtered[0].id);
      }
      return filtered;
    });
  };

  // ── Edit message ───────────────────────────────────
  const startEdit = (msgIndex: number, current: string) => { if (waiting) return; setEditingIndex(msgIndex); setEditText(current); };
  const cancelEdit = () => { setEditingIndex(null); setEditText(''); };
  const submitEdit = (msgIndex: number) => {
    const text = editText.trim();
    if (!text || !socket || waiting) return;
    let userIndex = -1;
    for (let i = 0; i <= msgIndex; i++) { if (messages[i].role === 'user') userIndex++; }
    const editNow = Date.now();
    updateMessages((prev) => [...prev.slice(0, msgIndex), { role: 'user', text, toolCalls: [], done: true, timestamp: editNow }, { role: 'assistant', text: null, toolCalls: [], done: false, timestamp: editNow }]);
    socket.emit('chat:edit', { userIndex, text });
    setEditingIndex(null); setEditText(''); setStatus(tr('chat.thinking')); setWaiting(true);
  };

  // ── Clear chat ──────────────────────────────────────
  const clearCurrentChat = () => {
    if (messages.length === 0) return;
    updateMessages(() => []);
    setSessions(prev => prev.map(s => s.id === activeSessionId ? { ...s, allToolCalls: [] } : s));
    if (socket) socket.emit('chat:clear');
  };

  const clearAllSessions = () => {
    if (sessions.length === 0) return;
    const id = newSessionId();
    setSessions([{ id, name: 'Chat 1', messages: [], allToolCalls: [] }]);
    setActiveSessionId(id);
    if (socket) socket.emit('chat:clear');
  };

  const modalMessage = modalMsgIndex !== null ? messages[modalMsgIndex] : null;

  // ── Render ─────────────────────────────────────────
  return (
    <div className="chat-panel">
      {/* Session tabs */}
      <div className="chat-session-tabs">
        {sessions.map(s => (
          <div key={s.id} className={`chat-session-tab ${s.id === activeSessionId ? 'active' : ''}`} onClick={() => switchSession(s.id)}>
            <span>{s.name}</span>
            {sessions.length > 1 && (
              <button type="button" className="chat-session-close" onClick={(e) => { e.stopPropagation(); removeSession(s.id); }} title={t('chat.closeChat')} aria-label={`${t('chat.closeChat')}: ${s.name}`}><span aria-hidden="true">✕</span></button>
            )}
          </div>
        ))}
        <button type="button" className="chat-session-add" onClick={addSession} title={t('chat.newChat')} aria-label={t('chat.newChat')}>+</button>
        {messages.length > 0 && (
          <button type="button" className="chat-session-clear" onClick={clearCurrentChat} title={t('chat.clearChat')} aria-label={t('chat.clearChat')}><span aria-hidden="true">🗑</span></button>
        )}
        {sessions.length > 1 && (
          <button type="button" className="chat-session-clear" onClick={clearAllSessions} title={t('chat.clearAll')} aria-label={t('chat.clearAll')}><span aria-hidden="true">✕✕</span></button>
        )}
        {/* Provider + model badge */}
        {currentModel && (
          <span className="chat-provider-badge" title={`${providerName} — ${currentModel}`}>
            {providerName && <span className="chat-provider-name">{providerName}</span>}
            <span className="chat-provider-model">{currentModel}</span>
          </span>
        )}
      </div>

      <div className="chat-messages" ref={chatScrollRef} onScroll={handleScroll}>
        {resumeOffer && !waiting && (
          <div className="chat-resume-banner">
            <span className="chat-resume-icon" aria-hidden="true">⏸️</span>
            <span className="chat-resume-text">{t('chat.resumeText')}</span>
            <button type="button" className="btn-resend chat-resume-btn" onClick={handleResume}><span aria-hidden="true">▶</span> {t('chat.resume')}</button>
            <button type="button" className="btn btn-sm btn-ghost chat-resume-dismiss" onClick={handleResumeDismiss}>{t('chat.dismiss')}</button>
          </div>
        )}
        {messages.length === 0 && (
          <div className="chat-empty-state">
            <div className="chat-empty-logo" aria-hidden="true">⚡</div>
            <h2 className="chat-empty-title">{t('app.name')}</h2>
            <p className="chat-empty-hint">{t('chat.emptyHint')}</p>
          </div>
        )}
        {messages.map((msg, i) => {
          const isUser = msg.role === 'user';

          // System notification detection (assistant messages only)
          if (!isUser && msg.text) {
            const segments = splitMessageSegments(msg.text);
            const hasNotifs = segments.some(s => s.kind === 'notif');
            const hasChatContent = segments.some(s => s.kind === 'chat');

            // ALL notification — render as flat log lines only (no bubble)
            if (hasNotifs && !hasChatContent && !msg.toolCalls.length) {
              return (
                <div key={i}>
                  {segments.map((seg, si) => {
                    if (seg.kind !== 'notif') return null;
                    return (
                      <div key={`${i}-${si}`} className={`system-notification system-notification-${seg.notifType}`}>
                        <span className={`system-notification-badge system-notification-badge-${seg.notifType}`}>
                          {systemNotificationIcon(seg.notifType)} {seg.notifType}
                        </span>
                        <span className="system-notification-text">{seg.text}</span>
                        <span className="system-notification-time">{formatTime(msg.timestamp)}</span>
                      </div>
                    );
                  })}
                </div>
              );
            }

            // Mixed notifs + chat content → notif lines on top, chat bubble below
            if (hasNotifs && hasChatContent) {
              const chatText = segments.filter(s => s.kind === 'chat').map(s => s.text).join('\n\n');
              return (
                <div key={i}>
                  {segments.map((seg, si) => {
                    if (seg.kind === 'notif') {
                      return (
                        <div key={`${i}-notif-${si}`} className={`system-notification system-notification-${seg.notifType}`}>
                          <span className={`system-notification-badge system-notification-badge-${seg.notifType}`}>
                            {systemNotificationIcon(seg.notifType)} {seg.notifType}
                          </span>
                          <span className="system-notification-text">{seg.text}</span>
                        </div>
                      );
                    }
                    return null;
                  })}
                  <div className="chat-row chat-row-assistant">
                    <div className="chat-avatar chat-avatar-assistant" title={t('chat.agent')} aria-hidden="true">⚡</div>
                    <div className="chat-msg assistant">
                      <div className="chat-role">
                        <span className="chat-role-label">{t('chat.agent')}</span>
                        {msg.model && <span className="chat-model-tag">{msg.provider && <span className="chat-model-provider">{msg.provider}</span>}{msg.model}</span>}
                        {msg.timestamp && <span className="chat-role-time">{formatTime(msg.timestamp)}</span>}
                      </div>
                      <div className="chat-text">{renderMarkdown(chatText)}</div>
                      <ResultCard msg={msg} onOpenFile={onOpenFile} onOpenPreview={onOpenPreview} />
                      {!msg.done && <div className="chat-thinking"><span className="thinking-dot">.</span><span className="thinking-dot">.</span><span className="thinking-dot">.</span></div>}
                      {/* UX_REPORT R1–R3: the answer ends in a tangible artifact, not homework. */}
                    <ResultCard msg={msg} onOpenFile={onOpenFile} onOpenPreview={onOpenPreview} />

                    {msg.stopped && <div className="chat-stopped-note"><span aria-hidden="true">⚠️</span> {t('chat.stoppedByUser')}<button type="button" className="btn-resend" onClick={() => handleContinue(i)} style={{ marginLeft: 8 }}><span aria-hidden="true">▶</span> {t('chat.continue')}</button></div>}
                      {msg.error && <div className="chat-error-wrap"><div className="chat-error">{msg.error}</div><button type="button" className="btn-resend" onClick={() => handleContinue(i)}><span aria-hidden="true">🔄</span> {t('chat.continue')}</button></div>}
                    </div>
                  </div>
                </div>
              );
            }
          }

          // Normal messages (user or assistant without notification tags)
          // Skip orphaned empty bubbles: assistant messages that are done,
          // have no text and no tool calls are rendering artifacts from past
          // races (e.g. a notification appended mid-stream) — hide them.
          if (!isUser && msg.done && !msg.text && msg.toolCalls.length === 0 && !msg.error && !msg.stopped) {
            return null;
          }
          return (
            <div key={i} className={`chat-row ${isUser ? 'chat-row-user' : 'chat-row-assistant'}`}>
              {!isUser && <div className="chat-avatar chat-avatar-assistant" title={t('chat.agent')} aria-hidden="true">⚡</div>}
              <div className={`chat-msg ${msg.role}${msg.stopped ? ' stopped' : ''}`}>
                <div className="chat-role">
                  <span className="chat-role-label">{isUser ? t('chat.you') : t('chat.agent')}</span>
                  {msg.model && <span className="chat-model-tag">{msg.provider && <span className="chat-model-provider">{msg.provider}</span>}{msg.model}</span>}
                  {msg.timestamp && <span className="chat-role-time">{formatTime(msg.timestamp)}</span>}
                  {isUser && editingIndex !== i && !waiting && <button type="button" className="chat-edit-btn" onClick={() => startEdit(i, msg.text || '')} title={t('chat.editMessage')}><span aria-hidden="true">✎</span> {t('chat.edit')}</button>}
                </div>
                {isUser && editingIndex === i ? (
                  <div className="chat-edit">
                    <textarea className="chat-edit-input" value={editText} onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submitEdit(i); if (e.key === 'Escape') cancelEdit(); }}
                      autoFocus rows={3} aria-label={t('chat.editMessage')} />
                    <div className="chat-edit-actions">
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => submitEdit(i)} disabled={!editText.trim()}>{t('chat.saveResend')}</button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={cancelEdit}>{t('chat.cancel')}</button>
                      <span className="chat-edit-hint">{t('chat.editHint')}</span>
                    </div>
                  </div>
                ) : (
                  <>
                    {msg.text !== null && <div className="chat-text">{isUser ? msg.text : renderMarkdown(msg.text)}</div>}
                    {msg.text === null && msg.role === 'assistant' && !msg.done && <div className="chat-thinking"><span className="thinking-dot">.</span><span className="thinking-dot">.</span><span className="thinking-dot">.</span></div>}

                    {/* Choice buttons: deteksi pilihan di teks AI */}
                    {!isUser && msg.done && msg.text && (() => {
                      const choices = extractChoices(msg.text);
                      if (choices.length === 0 || waiting) return null;
                      return (
                        <div className="chat-choices">
                          {choices.map((choice, ci) => (
                            <button type="button" key={ci} className="chat-choice-btn" onClick={() => sendText(choice)} title={choice}>
                              {choice}
                            </button>
                          ))}
                        </div>
                      );
                    })()}

                    {msg.stopped && <div className="chat-stopped-note"><span aria-hidden="true">⚠️</span> {t('chat.stoppedByUser')}<button type="button" className="btn-resend" onClick={() => handleContinue(i)} style={{ marginLeft: 8 }}><span aria-hidden="true">▶</span> {t('chat.continue')}</button></div>}
                    {msg.error && <div className="chat-error-wrap"><div className="chat-error">{msg.error}</div><button type="button" className="btn-resend" onClick={() => handleContinue(i)}><span aria-hidden="true">🔄</span> {t('chat.continue')}</button></div>}
                  </>
                )}
              </div>
              {isUser && <div className="chat-avatar chat-avatar-user" title={t('chat.you')} aria-hidden="true">U</div>}
            </div>
          );
        })}
        <div ref={bottomRef} />
        {!autoScroll && (
          <button type="button" className="btn-autoscroll" onClick={() => setAutoScroll(true)}><span aria-hidden="true">↓</span> {t('chat.autoscroll')}</button>
        )}
      </div>

      {waiting && (
        <div className="working-bar" title={t('chat.workingTip')} role="status" aria-live="polite">
          <span className="working-spinner" />
          <span className="working-icon" aria-hidden="true">⚡</span>
          <span className="working-text">{status}</span>
          <span className="working-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>
          <span className="working-progress"><span className="working-progress-fill" /></span>
          <span className="working-time">{elapsed}s</span>
          <button type="button" className="working-peek" onClick={() => onToolsRunning?.()}><span aria-hidden="true">▸</span> {t('chat.seeTools')}</button>
        </div>
      )}

      {usage && <div className="chat-usage"><span>last turn: <b>{(usage.prompt + usage.completion).toLocaleString()}</b> tok</span><span className="chat-usage-sep">·</span><span>in {usage.prompt.toLocaleString()} / out {usage.completion.toLocaleString()}</span>{usage.cacheHit > 0 && <><span className="chat-usage-sep">·</span><span>cache {usage.cacheHit.toLocaleString()}</span></>}<span className="chat-usage-sep">·</span><span>session <b>{usage.sessionTotal.toLocaleString()}</b></span></div>}

      <div className="chat-input-wrap">
        <div className="chat-input-bar">
          {/* UX_REPORT #8: a real (visually hidden) label, not placeholder-as-label. */}
          <label className="sr-only" htmlFor="elos-chat-input">{t('chat.label')}</label>
          <textarea id="elos-chat-input" ref={textareaRef} className="chat-input" placeholder={!connected ? t('chat.placeholderDisconnected') : !workspaceOpen ? t('chat.placeholderNoWorkspace') : waiting ? t('chat.placeholderWorking') : t('chat.placeholder')} value={input} rows={1}
            onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key !== 'Enter' || e.shiftKey) return; e.preventDefault(); if (waiting) return; handleSend(); }}
            disabled={!workspaceOpen} />
          {models.length > 0 && (
            <>
              <label className="sr-only" htmlFor="elos-model-select">{t('chat.model')}</label>
              <select id="elos-model-select" className="chat-model-select" value={currentModel} onChange={(e) => handleModelChange(e.target.value)} title={t('chat.model')}>{models.map(m => <option key={m} value={m}>{m}</option>)}</select>
            </>
          )}
          {waiting
            ? <button type="button" className="btn-stop" onClick={handleStop} title={t('chat.stop')} aria-label={t('chat.stop')}><span className="btn-stop-icon" /></button>
            /* UX_REPORT #5: send stays disabled (and dimmed) until there's real content. */
            : <button type="button" className="btn-send" onClick={handleSend} disabled={!workspaceOpen || !canSend} title={t('chat.send')} aria-label={t('chat.send')}><span className="btn-send-icon" aria-hidden="true">➤</span></button>}
        </div>
        <p className="input-hint">{t('chat.hint')}</p>
      </div>
    </div>
  );
}

// ── Result card (UX_REPORT.md Part 3) ───────────────
// When a turn finishes having touched files, show them as clickable chips plus
// a one-click route to the running app — instead of a paragraph telling the
// user to go start a dev server themselves.
function ResultCard({ msg, onOpenFile, onOpenPreview }: {
  msg: ChatMessage;
  onOpenFile?: (path: string) => void;
  onOpenPreview?: () => void;
}) {
  const t = useT();
  const files = msg.filesChanged || [];
  if (!msg.done || files.length === 0) return null;
  const hasWeb = files.some(f => /\.html?$/i.test(f));
  return (
    <div className="result-card">
      <div className="result-card-head">
        <span className="result-card-title">
          <span aria-hidden="true">✅</span> {t('result.title')}
        </span>
        <span className="result-card-count">{t('result.filesChanged', { n: files.length })}</span>
      </div>
      <div className="result-files">
        {files.map(f => {
          const name = f.split(/[\\/]/).pop() || f;
          return (
            <button
              type="button"
              key={f}
              className="file-chip"
              onClick={() => onOpenFile?.(f)}
              title={t('result.openFile', { file: name })}
            >
              <span aria-hidden="true">📄</span> {name}
            </button>
          );
        })}
      </div>
      {hasWeb && onOpenPreview && (
        <button type="button" className="btn btn-primary btn-sm result-preview-btn" onClick={onOpenPreview}>
          <span aria-hidden="true">▶</span> {t('result.openPreview')}
        </button>
      )}
    </div>
  );
}

// ── Choice detection ────────────────────────────────
function safeParse(jsonStr: string): Record<string, unknown> {
  try { return JSON.parse(jsonStr); }
  catch { return {}; }
}

function stripMarkdown(s: string): string {
  return s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/_([^_]+)_/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/~~([^~]+)~~/g, '$1').trim();
}

function extractChoices(text: string): string[] {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const choices: string[] = [];

  for (const line of lines) {
    const numMatch = line.match(/^(?:\d+[.)]\s*|#\d+\s+)(.+)/);
    if (numMatch) {
      const choice = stripMarkdown(numMatch[1]);
      if (choice.length > 3 && choice.length < 200) {
        choices.push(choice);
      }
    }
  }

  if (choices.length >= 2 && text.includes('?')) {
    return choices.slice(0, 6);
  }
  return [];
}

// ── Helpers ─────────────────────────────────────────
function toolStatusLabel(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'read_file': return `📄 Reading ${input.path || 'file'}`;
    case 'write_file': return `📄 Writing ${input.path || 'file'}`;
    case 'edit_file': return `📄 Editing ${input.path || 'file'}`;
    case 'glob': return '🔍 Listing files';
    case 'grep': return `🔍 Searching "${input.pattern || ''}"`;
    case 'list_dir': return `📁 Listing ${input.path || 'directory'}`;
    case 'run_command': return `▶ Running: ${String(input.command || '').slice(0, 40)}`;
    case 'save_memory': return '🧠 Saving to memory';
    case 'search_memory': return '🧠 Searching memory';
    case 'read_memory': return '🧠 Reading memory';
    case 'browser_open': return `🌐 Opening ${input.url || 'browser'}`;
    case 'browser_find': return '🌐 Finding elements';
    case 'browser_click': return '🌐 Clicking';
    case 'browser_type': return '🌐 Typing';
    case 'browser_console': return '🌐 Reading console';
    case 'browser_network': return '🌐 Checking network';
    case 'browser_cookies': return '🌐 Reading cookies';
    case 'browser_get_text': return '🌐 Reading page text';
    case 'browser_eval': return '🌐 Running script';
    case 'browser_close': return '🌐 Closing browser';
    case 'spawn_subagent': return '🤖 Delegating to sub-agent';
    default: return `🔧 Running ${name}`;
  }
}

function renderMarkdown(text: string): React.ReactNode {
  // Split by code blocks first
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map((part, i) => {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inner = part.slice(3, -3).trim();
      const lang = inner.split('\n')[0];
      const code = inner.includes('\n') ? inner.slice(inner.indexOf('\n') + 1) : '';
      return <pre key={i} className="code-block"><code>{code || inner}</code></pre>;
    }
    return <span key={i}>{renderInlineMarkdown(part)}</span>;
  });
}

function renderInlineMarkdown(text: string): React.ReactNode {
  const lines = text.split('\n');
  const elements: React.ReactNode[] = [];
  let inTable = false;
  let tableRows: React.ReactNode[] = [];

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const trimmed = line.trim();

    // ── Horizontal rule ──
    if (/^[-*_]{3,}\s*$/.test(trimmed)) {
      elements.push(<hr key={`hr-${li}`} className="chat-hr" />);
      continue;
    }

    // ── Table detection ──
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.includes('|', 2)) {
      // Skip separator row (| --- | --- |)
      if (/^\|[\s:-]+\|[\s:-]+\|/.test(trimmed) && !inTable) continue;
      if (/^\|[\s:-]+\|[\s:-]+\|/.test(trimmed) && inTable) continue;

      if (!inTable) {
        inTable = true;
        tableRows = [];
      }

      const cells = trimmed.split('|').map(c => c.trim()).filter(c => c !== '');
      const isHeader = lines[li + 1]?.trim().startsWith('|') && /^\|[\s:-]+\|/.test(lines[li + 1]?.trim() || '');

      tableRows.push(
        <tr key={`tr-${li}`}>
          {cells.map((cell, ci) =>
            isHeader
              ? <th key={ci} className="chat-table-th">{renderFormattedText(cell)}</th>
              : <td key={ci} className="chat-table-td">{renderFormattedText(cell)}</td>
          )}
        </tr>
      );

      // If next line isn't a table row, flush
      const nextLine = lines[li + 1]?.trim() || '';
      if (!nextLine.startsWith('|') || li === lines.length - 1) {
        elements.push(
          <table key={`table-${li}`} className="chat-table">
            <tbody>{tableRows}</tbody>
          </table>
        );
        inTable = false;
      }
      continue;
    }

    // ── Empty line ──
    if (trimmed === '') {
      elements.push(<br key={`br-${li}`} />);
      continue;
    }

    // ── Headers ──
    const headerMatch = trimmed.match(/^(#{1,4})\s+(.+)/);
    if (headerMatch) {
      const level = headerMatch[1].length;
      const text = renderFormattedText(headerMatch[2]);
      elements.push(
        <p key={`h-${li}`} className={`chat-h chat-h${level}`}><strong>{text}</strong></p>
      );
      continue;
    }

    // ── Unordered list ──
    if (/^[-*+]\s/.test(trimmed)) {
      const itemText = renderFormattedText(trimmed.replace(/^[-*+]\s/, ''));
      elements.push(<li key={`li-${li}`} className="chat-li">{itemText}</li>);
      continue;
    }

    // ── Ordered list ──
    if (/^\d+[.)]\s/.test(trimmed)) {
      const itemText = renderFormattedText(trimmed.replace(/^\d+[.)]\s/, ''));
      elements.push(<li key={`ol-${li}`} className="chat-li">{itemText}</li>);
      continue;
    }

    // ── Regular paragraph ──
    elements.push(
      <p key={`p-${li}`} className="chat-para">{renderFormattedText(line)}</p>
    );
  }

  return elements;
}

function renderFormattedText(text: string): React.ReactNode {
  // Bold: **text** or __text__
  // Italic: *text* or _text_
  // Inline code: `text`
  // Strikethrough: ~~text~~
  const parts = text.split(/(`[^`]+`|~~[\s\S]*?~~|\*\*[\s\S]*?\*\*|__[\s\S]*?__|\*[^\*]*\*|_[^_]*_)/g);
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="inline-code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('~~') && part.endsWith('~~')) {
      return <del key={i}>{part.slice(2, -2)}</del>;
    }
    if ((part.startsWith('**') && part.endsWith('**')) || (part.startsWith('__') && part.endsWith('__'))) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if ((part.startsWith('*') && part.endsWith('*') && part.length > 2) || (part.startsWith('_') && part.endsWith('_') && part.length > 2)) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

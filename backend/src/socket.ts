// Socket.IO handler: chat streaming, terminal, explore, tools persistence.
// Extracted from the old monolithic index.ts. Receives the shared state + io.

import type { Server, Socket } from 'socket.io';
import * as pty from 'node-pty';
import { runAgent } from './agent';
import { getActiveProvider, isConfigured } from './provider';
import { recordEvidence } from './learning';
import { stopAllServers } from './servers';
import { exploreWorkspace } from './explore';
import {
  saveConversation, saveToolsHistory, loadToolsHistory, loadConversationFor,
  saveResumeState, loadResumeState, clearResumeState,
} from './chat-store';
import { readDirectoryTree } from './tree';
import {
  state, getSocketWorkspace,
} from './state';

interface SocketDeps {
  getSocketWorkspace: (socketId: string) => string | null;
}

export function attachSocketHandlers(io: Server, deps: SocketDeps): void {
  io.on('connection', (socket) => {
    console.log(`[io] connected: ${socket.id}`);
    const workspacePath = state.workspacePath;
    const saved = loadConversationFor(workspacePath);
    state.conversations.set(socket.id, saved.length > 0 ? saved : []);
    if (workspacePath) state.socketWorkspaces.set(socket.id, workspacePath);

    // Switch workspace for this socket
    socket.on('chat:set-workspace', (path: string) => {
      if (!path) return;
      // Abort any in-flight agent before switching context (prevents the agent
      // from mutating a conversation that belongs to a different workspace).
      const prev = state.runningAgents.get(socket.id);
      if (prev) prev.abort();
      state.socketWorkspaces.set(socket.id, path);
      state.workspacePath = path;
      const conv = loadConversationFor(path);
      state.conversations.set(socket.id, conv.length > 0 ? conv : []);
      // Auto-emit history + tools so frontend doesn't need separate request
      const displayMsgs = conv
        .filter((m: any) => m.role === 'user' || m.role === 'assistant')
        .map((m: any) => ({ role: m.role, text: m.content || null, toolCalls: [], done: true, timestamp: m.timestamp || Date.now() }));
      socket.emit('chat:history', displayMsgs);
      socket.emit('tools:history', loadToolsHistory(path));
      socket.emit('chat:workspace-set', { path });
      // Tell the frontend whether there's an interrupted turn it can resume.
      socket.emit('chat:resume-state', { hasResume: loadResumeState(path).hasResume });
    });

    socket.on('chat:get-history', () => {
      const conv = state.conversations.get(socket.id) || [];
      const displayMsgs = conv
        .filter((m: any) => m.role === 'user' || m.role === 'assistant')
        .map((m: any) => ({
          role: m.role,
          text: m.role === 'assistant' && m.content ? m.content : (m.content || null),
          toolCalls: [],
          done: true,
          timestamp: m.timestamp || Date.now(),
        }));
      socket.emit('chat:history', displayMsgs);
    });

    // ── Chat helper ────────────────────────────────────
    const runChat = async (text: string, conv: any[]) => {
      const ws = deps.getSocketWorkspace(socket.id);
      if (!ws) { socket.emit('chat:error', 'Open a workspace first'); return; }
      if (!isConfigured()) { socket.emit('chat:error', 'Configure a provider first'); return; }
      // Guard: only one agent run per socket at a time. If a previous run is
      // still alive (e.g. stop wasn't confirmed), refuse the new message instead
      // of spawning a parallel loop that corrupts the conversation.
      if (state.runningAgents.has(socket.id)) {
        socket.emit('chat:error', 'Agent is still running — wait for it to stop or hit stop first.');
        return;
      }
      const active = getActiveProvider();
      const model = active?.selectedModel || 'gpt-4o';
      const ac = new AbortController();
      state.runningAgents.set(socket.id, ac);
      let stopped = false; // set when the run was aborted (vs completed/errored)
      let completed = false; // set when the agent finished naturally (onDone)
      try {
        await runAgent(text, conv, ws, {
          onToken: (t) => socket.emit('chat:token', t),
          onToolStart: (id, name, input) => socket.emit('chat:tool-start', { id, name, input }),
          onToolResult: (id, c, e) => socket.emit('chat:tool-result', { id, content: c, isError: e }),
          onDone: (t) => { completed = true; socket.emit('chat:done', { text: t }); },
          onError: (m) => socket.emit('chat:error', m),
          onStopped: () => { stopped = true; },
          onSubagentProgress: (toolName) => socket.emit('chat:subagent-progress', toolName),
          onUsage: (u) => socket.emit('chat:usage', u),
          onSystemNotification: (type, text) => socket.emit('chat:system-notification', { type, text }),
        }, model, ac.signal);
      } catch (err: any) {
        if (err?.name === 'AbortError') { stopped = true; }
        else { socket.emit('chat:error', err.message || String(err)); }
      } finally {
        // CRITICAL: delete from runningAgents BEFORE emitting chat:stopped, so a
        // client that receives the confirmation can immediately send the next
        // message without tripping the concurrency guard.
        state.runningAgents.delete(socket.id);
        if (stopped) socket.emit('chat:stopped');
        // A turn that completed NATURALLY means there is no interrupted work left
        // — clear any stale resume marker. (Do NOT clear when stopped: the
        // disconnect handler may have just written a fresh resume point, and this
        // finally would otherwise race it and delete it.)
        else if (completed) clearResumeState(deps.getSocketWorkspace(socket.id));
      }
    };

    // ── Chat ───────────────────────────────────────────
    socket.on('chat:message', async (text: string) => {
      const conv = state.conversations.get(socket.id);
      if (!conv) return;
      await runChat(text, conv);
      saveConversation(conv, deps.getSocketWorkspace(socket.id));
    });

    // ── Edit a previous user message → truncate history + regenerate ──
    socket.on('chat:edit', async (payload: { userIndex: number; text: string }) => {
      const conv = state.conversations.get(socket.id);
      if (!conv) return;
      const { userIndex, text } = payload || ({} as any);
      if (typeof userIndex !== 'number' || typeof text !== 'string') {
        socket.emit('chat:error', 'Invalid edit payload'); return;
      }

      // Find the conv position of the Nth user message.
      let seen = -1;
      let cutAt = -1;
      for (let i = 0; i < conv.length; i++) {
        if (conv[i].role === 'user') {
          seen++;
          if (seen === userIndex) { cutAt = i; break; }
        }
      }

      // Learning (M11, online loop): an edited user message is a correction
      // signal. Record it as evidence — never acted on live, only aggregated
      // later by analyze_learning and gated by the user before becoming active.
      const ws = deps.getSocketWorkspace(socket.id);
      if (cutAt >= 0 && ws) {
        const oldText = conv[cutAt]?.content;
        if (typeof oldText === 'string' && oldText.trim() && oldText.trim() !== text.trim()) {
          try {
            recordEvidence(ws, {
              kind: 'user_edit',
              summary: 'User edited a prompt and regenerated (correction signal).',
              before: oldText.slice(0, 1000),
              after: text.slice(0, 1000),
            });
          } catch { /* non-fatal */ }
        }
      }

      // Truncate history: drop the target user message and everything after it.
      if (cutAt >= 0) conv.length = cutAt;

      socket.emit('chat:edit-accepted', { userIndex });
      await runChat(text, conv);
      saveConversation(conv, deps.getSocketWorkspace(socket.id));
    });

    // ── Stop the in-flight agent ───────────────────────
    socket.on('chat:stop', () => {
      const ac = state.runningAgents.get(socket.id);
      if (ac) {
        ac.abort();
        console.log(`[io] chat:stop for ${socket.id} — aborting agent`);
      }
    });

    // ── Resume an interrupted turn (reconnect flow) ────
    socket.on('chat:resume', async () => {
      const ws = deps.getSocketWorkspace(socket.id);
      if (!ws) { socket.emit('chat:error', 'Open a workspace first'); return; }
      const { conv, hasResume } = loadResumeState(ws);
      if (!hasResume || conv.length === 0) {
        socket.emit('chat:error', 'Tidak ada pekerjaan yang bisa dilanjutkan.');
        return;
      }
      // The last user message is the ORIGINAL request ("write a long story...").
      // We must not let the model answer it fresh — instead we end the history at
      // the last COMPLETED user turn (drop trailing user), then push an explicit
      // "continue" instruction so the model picks up mid-work.
      const lastUserIdx = (() => {
        for (let i = conv.length - 1; i >= 0; i--) {
          if (conv[i].role === 'user') return i;
        }
        return -1;
      })();
      const original = lastUserIdx >= 0 ? conv[lastUserIdx].content : '';
      if (lastUserIdx >= 0) conv.length = lastUserIdx; // drop trailing incomplete user turn
      const resumeText = original
        ? `[Melanjutkan pekerjaan yang terputus] Lanjutkan dari titik terakhir. Permintaan asli Anda: "${String(original).slice(0, 300)}". Jangan ulangi dari awal — lanjutkan dari mana Anda berhenti.`
        : 'Continue from where you left off.';
      // Load resume conv into this socket's active conversation, then run.
      state.conversations.set(socket.id, conv);
      await runChat(resumeText, conv);
      // On success, clear the resume marker so it doesn't re-offer.
      clearResumeState(ws);
      saveConversation(conv, ws);
    });

    // ── Dismiss the resume offer (user chose "abaikan") ──
    socket.on('chat:resume-dismiss', () => {
      const ws = deps.getSocketWorkspace(socket.id);
      if (ws) clearResumeState(ws);
    });

    // ── File tree ──────────────────────────────────────
    socket.on('workspace:read-tree', () => {
      const ws = state.workspacePath;
      if (!ws) { socket.emit('workspace:tree', null); return; }
      try { socket.emit('workspace:tree', readDirectoryTree(ws)); }
      catch { socket.emit('workspace:tree', null); }
    });

    // ── Clear chat ──────────────────────────────────────
    socket.on('chat:clear', () => {
      const conv = state.conversations.get(socket.id);
      if (conv) { conv.length = 0; saveConversation(conv, deps.getSocketWorkspace(socket.id)); }
    });

    // ── Background Explore ──────────────────────────────
    let exploreAbort: AbortController | null = null;
    socket.on('explore:start', async () => {
      const ws = deps.getSocketWorkspace(socket.id);
      if (!ws) { socket.emit('explore:error', 'No workspace open'); return; }
      if (exploreAbort) exploreAbort.abort();
      const ac = new AbortController();
      exploreAbort = ac;
      try {
        const result = await exploreWorkspace(ws, (p) => {
          if (!ac.signal.aborted) socket.emit('explore:progress', { ...p, workspace: ws });
        }, ac.signal);
        if (!ac.signal.aborted) socket.emit('explore:done', { ...result, workspace: ws });
      } catch (err: any) {
        if (err?.name !== 'AbortError' && !ac.signal.aborted) socket.emit('explore:error', err.message);
      }
      // Only null if this is still the active controller
      if (exploreAbort === ac) exploreAbort = null;
    });
    socket.on('explore:stop', () => {
      if (exploreAbort) { exploreAbort.abort(); exploreAbort = null; }
    });

    // ── Tools history persistence ──────────────────────
    socket.on('tools:save', (tools: any[]) => {
      saveToolsHistory(tools, deps.getSocketWorkspace(socket.id));
    });
    socket.on('tools:get-history', () => {
      const tools = loadToolsHistory(deps.getSocketWorkspace(socket.id));
      socket.emit('tools:history', tools);
    });

    // ── Terminal ───────────────────────────────────────
    socket.on('terminal:start', () => {
      try {
        // STRESS_REPORT #9: kill any existing PTY for this socket first — otherwise
        // repeated starts leak orphaned shell processes.
        const prev = state.terminals.get(socket.id);
        if (prev) { try { prev.kill(); } catch { /* ok */ } state.terminals.delete(socket.id); }

        const shell = process.platform === 'win32' ? 'powershell.exe' : 'bash';
        const cwd = state.workspacePath || process.cwd();
        const term = pty.spawn(shell, [], {
          name: 'xterm-color',
          cols: 80,
          rows: 24,
          cwd,
          env: { ...process.env as any, TERM: 'xterm-color' },
        });

        state.terminals.set(socket.id, term);
        console.log(`[pty] started for ${socket.id} (${shell})`);

        term.onData((data) => {
          socket.emit('terminal:output', data);
        });

        term.onExit(({ exitCode }) => {
          console.log(`[pty] exited for ${socket.id}: ${exitCode}`);
          state.terminals.delete(socket.id);
          socket.emit('terminal:exit', exitCode);
        });
      } catch (err: any) {
        socket.emit('chat:error', `Terminal error: ${err.message}`);
      }
    });

    socket.on('terminal:input', (data: string) => {
      const term = state.terminals.get(socket.id);
      if (term) term.write(data);
    });

    socket.on('terminal:resize', (dims: { cols: number; rows: number }) => {
      const term = state.terminals.get(socket.id);
      if (term) term.resize(dims.cols, dims.rows);
    });

    // ── Disconnect ─────────────────────────────────────
    socket.on('disconnect', () => {
      console.log(`[io] disconnected: ${socket.id}`);
      // Pause any in-flight agent. Unlike a hard abort, we KEEP the conversation
      // (repair + save as resume state) so a reconnect can continue the turn
      // instead of the user having to re-explain (opencode-style "continue").
      const ac = state.runningAgents.get(socket.id);
      if (ac) ac.abort();
      state.runningAgents.delete(socket.id);
      const conv = state.conversations.get(socket.id);
      const ws = deps.getSocketWorkspace(socket.id);
      // If an agent was running when the connection dropped, save a resume point.
      const wasRunning = !!ac;
      if (conv && conv.length > 0) {
        if (wasRunning) saveResumeState(ws, conv); // interrupted → resumeable
        else saveConversation(conv, ws);           // idle → normal save
      }
      state.conversations.delete(socket.id);
      state.socketWorkspaces.delete(socket.id);
      const term = state.terminals.get(socket.id);
      if (term) { term.kill(); state.terminals.delete(socket.id); }
      // Auto-cleanup: kill any dev servers the agent left running (no more leaks).
      const killed = stopAllServers();
      if (killed) console.log(`[servers] stopped ${killed} managed server(s) on disconnect`);
    });
  });
}
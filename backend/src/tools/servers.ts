// Server-lifecycle tool executors (M15): start_server / check_server /
// stop_server. Extracted from the old monolithic tools.ts.

import { startServer, stopServer, listServers, getServerLog } from '../servers';
import type { ToolResult } from './types';

export function execStartServer(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  const command = String(input.command || '').trim();
  if (!name || !command) return { tool_use_id: id, content: 'Error: name and command required', is_error: true };
  const r = startServer(ws, name, command);
  if (!r.ok) return { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
  return { tool_use_id: id, content: `Started server "${name}" (PID ${r.pid}). Give it a moment, then check_server "${name}" to read startup logs. Remember to stop_server "${name}" when done.` };
}

export function execCheckServer(id: string, input: Record<string, unknown>): ToolResult {
  const name = input.name ? String(input.name).trim() : '';
  if (name) {
    const log = getServerLog(name);
    if (log === null) return { tool_use_id: id, content: `No running server named "${name}". Running: ${listServers().map((s) => s.name).join(', ') || '(none)'}`, is_error: true };
    return { tool_use_id: id, content: `Server "${name}" log (recent):\n${log.join('\n') || '(no output yet)'}` };
  }
  const all = listServers();
  if (all.length === 0) return { tool_use_id: id, content: 'No servers running.' };
  const lines = all.map((s) => `- ${s.name} (PID ${s.pid}, up ${Math.round(s.uptimeMs / 1000)}s): ${s.command}`);
  return { tool_use_id: id, content: `Running servers:\n${lines.join('\n')}` };
}

export function execStopServer(id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  if (!name) return { tool_use_id: id, content: 'Error: name required', is_error: true };
  const r = stopServer(name);
  return r.ok
    ? { tool_use_id: id, content: `Stopped server "${name}".` }
    : { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
}
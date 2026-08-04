// Checkpoint tool executors (M16): checkpoint / rollback / list_checkpoints.
// Extracted from the old monolithic tools.ts.

import { createCheckpoint, listCheckpoints, rollbackTo } from '../checkpoint';
import type { ToolResult } from './types';

export function execCheckpoint(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const label = String(input.label || 'checkpoint').trim();
  const r = createCheckpoint(ws, label);
  return r.ok
    ? { tool_use_id: id, content: `Checkpoint saved: ${r.hash} "${label}". Roll back with rollback("${r.hash}").` }
    : { tool_use_id: id, content: `Checkpoint failed: ${r.error}`, is_error: true };
}

export function execRollback(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const hash = String(input.hash || '').trim();
  if (!hash) return { tool_use_id: id, content: 'Error: hash required', is_error: true };
  const r = rollbackTo(ws, hash);
  return r.ok
    ? { tool_use_id: id, content: `Rolled back to ${hash}. Workspace restored (a safety snapshot of the prior state was taken first).` }
    : { tool_use_id: id, content: `Rollback failed: ${r.error}`, is_error: true };
}

export function execListCheckpoints(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const list = listCheckpoints(ws);
  if (list.length === 0) return { tool_use_id: id, content: 'No checkpoints yet.' };
  return { tool_use_id: id, content: 'Checkpoints:\n' + list.map((c) => `- ${c.hash}  ${c.label}  (${c.when})`).join('\n') };
}
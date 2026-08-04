import { toolDefinitions } from './definitions';
import type { ToolDefinition } from './types';

// ── Tool gating (M14 / P2 — lazy-load tools) ────────
// Sending all 30+ tool definitions every turn costs ~3.3k tokens (77% of the
// prompt overhead). We keep a small CORE always-on and load heavier groups on
// demand via `enable_tools`. This is lazy-load (P2) applied to tools, mirroring
// how skills are lazy-loaded (M8).
export const TOOL_GROUPS: Record<string, string[]> = {
  core: ['read_file', 'write_file', 'edit_file', 'glob', 'grep', 'run_command', 'list_dir', 'load_skill', 'start_server', 'check_server', 'stop_server', 'checkpoint', 'rollback', 'list_checkpoints'],
  memory: ['save_memory', 'search_memory', 'read_memory'],
  browser: ['browser_open', 'browser_find', 'browser_click', 'browser_type', 'browser_console', 'browser_network', 'browser_cookies', 'browser_get_text', 'browser_eval', 'browser_close'],
  repomap: ['repo_map', 'blast_radius'],
  learning: ['record_correction', 'analyze_learning', 'propose_instinct', 'retire_instinct', 'consolidate_instincts', 'update_context'],
  agents: ['spawn_subagent'],
};
const LAZY_GROUPS = ['memory', 'browser', 'repomap', 'learning', 'agents'];

// The meta-tool that lets the agent pull in a group when a task needs it.
const enableToolsDef: ToolDefinition = {
  type: 'function',
  function: {
    name: 'enable_tools',
    description: `Enable a group of tools you don't have yet. Groups: memory (persist/recall context), browser (test running web apps), repomap (structural map + blast_radius for large codebases), learning (record corrections, propose instincts), agents (spawn_subagent for isolated exploration). Call this FIRST when a task needs those capabilities, then use the tools.`,
    parameters: {
      type: 'object',
      properties: { group: { type: 'string', description: `One of: ${LAZY_GROUPS.join(', ')}` } },
      required: ['group'],
    },
  },
};

const defByName = new Map(toolDefinitions.map((d) => [d.function.name, d]));

/** Build the tool list for a turn: core + enable_tools + any enabled groups. */
export function getActiveToolDefinitions(enabledGroups: Set<string>): ToolDefinition[] {
  const names = new Set<string>(TOOL_GROUPS.core);
  for (const g of enabledGroups) for (const n of (TOOL_GROUPS[g] || [])) names.add(n);
  const out: ToolDefinition[] = [];
  for (const d of toolDefinitions) if (names.has(d.function.name)) out.push(d);
  out.push(enableToolsDef); // always offer the group loader
  return out;
}

/** A one-line hint for the runtime tail listing lazy groups still available. */
export function toolGroupsHint(enabledGroups: Set<string>): string {
  const available = LAZY_GROUPS.filter((g) => !enabledGroups.has(g));
  if (available.length === 0) return '';
  return `[Tool groups available on demand via enable_tools: ${available.join(', ')}]`;
}

/** Resolve which group a tool name belongs to (for auto-enable). */
export function groupForTool(name: string): string | null {
  for (const [g, names] of Object.entries(TOOL_GROUPS)) if (names.includes(name)) return g;
  return null;
}

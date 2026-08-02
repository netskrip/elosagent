import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync, readdirSync, statSync, readFileSync } from 'fs';
import { join, relative, dirname } from 'path';
import { execSync, execFileSync } from 'child_process';
import { mkdirSync, writeFileSync, openSync, closeSync, unlinkSync } from 'fs';
import { homedir } from 'os';
import OpenAI from 'openai';

// ── Windows shell: detect Git Bash for Unix command compat ──
let winShell: string | null = null;
if (process.platform === 'win32') {
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) { winShell = p; break; }
  }
  if (!winShell) {
    try { execSync('where bash', { encoding: 'utf-8', windowsHide: true }); winShell = 'bash'; } catch { /* no bash */ }
  }
  if (winShell) console.log(`[tools] Git Bash detected: ${winShell} — Unix commands available`);
  else console.log('[tools] Git Bash not found — using PowerShell (Unix commands may fail)');
}

export function hasUnixShell(): boolean { return !!winShell || process.platform !== 'win32'; }
import {
  browserOpen, browserFind, browserClick, browserType, browserConsole,
  browserNetwork, browserCookies, browserGetText, browserEval, browserClose,
} from './browser';
import { getSkillBody, listSkillNames } from './skills';
import { transform } from 'esbuild';
import { buildRepoMap, listCodeFiles, renderOverview, blastRadius, RepoMap } from './repomap';
import { recordEvidence, listEvidence, saveCandidate, listCandidates, listRejected, listInstincts, retireInstinct, consolidateInstincts } from './learning';
import { startServer, stopServer, listServers, getServerLog } from './servers';
import { createCheckpoint, listCheckpoints, rollbackTo } from './checkpoint';
import { writeBlock, buildPreview, shouldOffload, readBlock } from './blockstore';
import {
  isGithubWorkspace, parseGithubWorkspace,
  githubToolReadFile, githubToolWriteFile, githubToolEditFile,
  githubToolGlob, githubToolGrep, githubToolListDir,
} from './github';

// ── Types ──────────────────────────────────────────
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description: string }>;
      required: string[];
    };
  };
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

// ── Tool Definitions (OpenAI format) ────────────────
export const toolDefinitions: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file. Small files return whole. LARGE files return only a head + a nudge to grep first — use offset/limit to read a specific line range instead of the whole file (saves tokens). Path is relative to workspace root.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from workspace root (e.g. "src/index.ts")' },
          offset: { type: 'number', description: 'Optional: 1-indexed line to start reading from (for large files)' },
          limit: { type: 'number', description: 'Optional: number of lines to read from offset' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_block',
      description: 'Re-open the FULL output of an earlier tool call. Large tool results are stored on disk and shown to you only as a short preview with a block id (b_…). Nothing is lost — use this to pull back any part of the full payload: a line range, the tail, or every line matching a pattern. Much cheaper than re-running the tool.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Block id from a tool result header, e.g. "b_k3f9a01"' },
          grep: { type: 'string', description: 'Optional: return only lines matching this pattern (case-insensitive regex). Best way to find an error in a long log.' },
          context: { type: 'number', description: 'Optional: lines of context around each grep match (0-10, default 0)' },
          start: { type: 'number', description: 'Optional: 1-indexed first line. Negative counts from the end (e.g. -50 = last 50 lines).' },
          end: { type: 'number', description: 'Optional: 1-indexed last line' },
          max_lines: { type: 'number', description: 'Optional: max lines to return (default 200)' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_script',
      description: 'Run a self-contained JavaScript (ESM) script in the workspace and get back what it prints. Use this INSTEAD of a long chain of individual tool calls whenever you need to inspect or transform MANY files at once — scanning a tree, collecting stats, applying a mechanical edit across dozens of files, joining data from several places. One call replaces N round trips, and the intermediate data never enters the conversation: only what you print comes back. Top-level await, fetch and all Node builtins (fs, path, os, child_process) are available; cwd is the workspace root. Cross-platform, so prefer it over shell pipelines, which behave differently on Windows. For one quick command, use run_command instead.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'JavaScript (ESM) source. console.log your findings — print a SUMMARY, never a raw dump of everything you read.' },
          timeout: { type: 'number', description: 'Milliseconds before the script is killed (default 60000, max 300000)' },
          confirmed: { type: 'boolean', description: 'Set true only after the USER approved a script flagged as destructive' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write content to a file. Overwrites existing. Creates parent directories if needed.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from workspace root' },
          content: { type: 'string', description: 'Full file content to write' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Search-and-replace edit. The `old` string must exactly match the file content (including whitespace).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from workspace root' },
          old: { type: 'string', description: 'Text to search for (must match exactly)' },
          new: { type: 'string', description: 'Text to replace it with' },
        },
        required: ['path', 'old', 'new'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'glob',
      description: 'List all files in the workspace matching an optional extension filter.',
      parameters: {
        type: 'object',
        properties: {
          filter: { type: 'string', description: 'Optional extension filter (e.g. "ts", "css"). Leave empty for all.' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search for a string pattern in workspace files. Returns file:line:content matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'String to search for' },
          include: { type: 'string', description: 'Optional file extension filter (e.g. "ts")' },
        },
        required: ['pattern'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Execute a short-lived shell command and wait for it (build, test, install, one-off scripts). Returns stdout+stderr. For a long-running dev server or watcher, DO NOT use this — use start_server instead. Destructive commands (rm -rf, force push, etc.) are blocked until you explain them to the user and retry with confirmed:true.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' },
          timeout: { type: 'number', description: 'Timeout in ms (default: 30000)' },
          confirmed: { type: 'boolean', description: 'Set true ONLY after the user explicitly approved a destructive command' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'checkpoint',
      description: 'Save a restorable checkpoint of the whole workspace before a risky change (uses an isolated snapshot repo — does NOT touch the user\'s git). Returns a hash you can rollback to.',
      parameters: {
        type: 'object',
        properties: { label: { type: 'string', description: 'Short description of this checkpoint' } },
        required: ['label'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rollback',
      description: 'Restore the workspace to a previous checkpoint (discards later changes). Use when a change broke things and you want to undo. A safety snapshot of the current state is taken first.',
      parameters: {
        type: 'object',
        properties: { hash: { type: 'string', description: 'Checkpoint hash from checkpoint/list_checkpoints' } },
        required: ['hash'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_checkpoints',
      description: 'List recent workspace checkpoints (hash, label, when) to pick one to rollback to.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'start_server',
      description: 'Start a long-running process (dev server, watcher) in the background, TRACKED so it can be stopped and auto-cleaned. Use this instead of run_command for anything that does not exit on its own (e.g. `npm run dev`, `node server.js`). Returns immediately; use check_server to read its logs.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short label to reference this server later (e.g. "api", "web")' },
          command: { type: 'string', description: 'Command to run (e.g. "npx tsx src/server.ts")' },
        },
        required: ['name', 'command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_server',
      description: 'List running tracked servers, or read recent log output of one (pass name). Use to confirm a server started and to read its startup logs/errors.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Optional: server name to get its log tail' } },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_server',
      description: 'Stop a tracked background server by name (kills the process tree). Always stop servers when done testing.',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Server name to stop' } },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and directories in a given path. Shows names with type indicators.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from workspace root (default: ".")' },
        },
        required: [],
      },
    },
  },
  // ── Memory Vault Tools ──────────────────────────────
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description: 'Save an important piece of context to the Memory Vault (persistent storage). Use this when you finish a milestone, make an important decision, learn something about the project, or when the user asks you to remember something. Memories persist across sessions.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: 'Type of memory: "progress" (current state/task progress), "decision" (architectural/code decision), "lesson" (something learned/fixed), "handoff" (session summary for next session)' },
          title: { type: 'string', description: 'Short title describing this memory' },
          content: { type: 'string', description: 'Detailed content. For handoff: include objective, current state, files changed, blockers, and next action.' },
          tags: { type: 'string', description: 'Comma-separated tags for searchability (e.g. "auth,migration,jwt")' },
        },
        required: ['kind', 'title', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_memory',
      description: 'Search the Memory Vault for relevant context from current or previous sessions. Use this at the START of a session, or when the user asks about something you might have learned before.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search keywords (matches titles, tags, and content)' },
          kind: { type: 'string', description: 'Optional filter: "progress", "decision", "lesson", "handoff"' },
          limit: { type: 'number', description: 'Max results (default: 5)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_memory',
      description: 'Read the full content of a specific memory entry by path.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path from .webide/memory/ (e.g. "2024-01-01-auth-decision.md")' },
        },
        required: ['path'],
      },
    },
  },
  // ── Browser Tools (Playwright — text-based, no vision needed) ──
  {
    type: 'function',
    function: {
      name: 'browser_open',
      description: 'Open a URL in a headless browser. Returns page title, HTTP status, console errors, and failed network requests. Use this to test a running web app.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'URL to open (e.g. "http://localhost:3000")' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_find',
      description: 'Find elements on the current page by CSS selector or visible text. Returns tag, text, and visibility of matches.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector (e.g. "button.submit") or visible text to search for' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description: 'Click an element on the current page by CSS selector or visible text.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector or visible text of element to click' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description: 'Type text into an input field on the current page.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector of the input field' },
          text: { type: 'string', description: 'Text to type' },
        },
        required: ['selector', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_console',
      description: 'Get console logs/errors from the current page. Use filter="error" for errors and warnings only.',
      parameters: {
        type: 'object',
        properties: {
          filter: { type: 'string', description: 'Optional: "error" to show only errors/warnings' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_network',
      description: 'Get network requests from the current page. Use filter="failed" for failed/4xx/5xx requests only.',
      parameters: {
        type: 'object',
        properties: {
          filter: { type: 'string', description: 'Optional: "failed" to show only failed requests' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_cookies',
      description: 'Get cookies, localStorage, and sessionStorage from the current page. Useful for debugging auth/session issues.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_get_text',
      description: 'Get the visible text content of the current page (document.body.innerText).',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_eval',
      description: 'Run JavaScript in the page context and return the result. For advanced queries (e.g. check element count, read a value).',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'JavaScript expression to evaluate (e.g. "document.querySelectorAll(\'.item\').length")' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_close',
      description: 'Close the browser to free resources. Call when done testing.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  // ── Skills (2-tier lazy-load) ─────────────────────
  {
    type: 'function',
    function: {
      name: 'load_skill',
      description: 'Load the full instructions of a named skill from the [Available Skills] registry. Call this BEFORE starting a task that matches a skill\'s description, then follow the returned instructions. Only load a skill when the current task matches it — do not load speculatively.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Exact skill name from the [Available Skills] registry (e.g. "improve-ui").' },
        },
        required: ['name'],
      },
    },
  },
  // ── Repo map (structural graph — for LARGE codebases) ──
  {
    type: 'function',
    function: {
      name: 'repo_map',
      description: 'Get a structural overview of the codebase: files with their top-level functions/classes. Best for LARGE/unfamiliar projects to orient quickly without reading many files. For small projects, grep/glob is usually cheaper (the tool will tell you). Built lazily and cached.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'blast_radius',
      description: 'Given a source file, list which files directly import it (dependents / impact) and what it imports. Use BEFORE changing a shared file to understand what might break. Repo-relative path to a TS/JS file (e.g. "src/agent.ts").',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Repo-relative path to a TS/JS source file (e.g. "backend/src/agent.ts")' },
        },
        required: ['path'],
      },
    },
  },
  // ── Project context glossary (enhancement C) ──────
  {
    type: 'function',
    function: {
      name: 'update_context',
      description: 'Append durable domain vocabulary / conventions to .webide/CONTEXT.md (auto-injected into your context every turn). Use for stable facts worth remembering repo-wide: key terms, module roles, naming conventions. Keep entries concise (they cost tokens every turn).',
      parameters: {
        type: 'object',
        properties: { content: { type: 'string', description: 'Markdown to append (e.g. "- Widget = reusable UI block")' } },
        required: ['content'],
      },
    },
  },
  // ── Learning system (M11 — dual-loop, user-gated) ──
  {
    type: 'function',
    function: {
      name: 'record_correction',
      description: 'Record a correction/mistake as learning evidence when the user corrects you, points out an error, or redirects your approach. This does NOT change your behavior now — it is aggregated later (analyze_learning) and only becomes an active rule after the USER approves it. Use it whenever you notice a correction worth remembering.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Short description of what went wrong or was corrected' },
          before: { type: 'string', description: 'What you did / assumed (optional)' },
          after: { type: 'string', description: 'What the user actually wanted (optional)' },
        },
        required: ['summary'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_learning',
      description: 'OFFLINE analysis: review accumulated correction evidence, find recurring patterns, and propose CANDIDATE instincts (rules to follow in future). Candidates are NOT active — the user must approve them via the learning gate. Call this when asked to "learn from feedback" or periodically to consolidate lessons. Returns the evidence so you can propose candidates with propose_instinct.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_instinct',
      description: 'Propose a CANDIDATE instinct from analyzed evidence (falsifiable change contract). It is saved as pending and only becomes active after the USER approves it — never applied automatically. Only call after analyze_learning when a clear recurring pattern exists.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short title for the instinct' },
          pattern: { type: 'string', description: 'The recurring failure pattern observed' },
          rootCause: { type: 'string', description: 'Why it kept happening' },
          instinct: { type: 'string', description: 'The concrete rule to follow next time' },
          expectedImprovement: { type: 'string', description: 'What should improve if applied' },
          possibleRegression: { type: 'string', description: 'What could go wrong / when NOT to apply' },
        },
        required: ['title', 'pattern', 'rootCause', 'instinct'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retire_instinct',
      description: 'Remove an active instinct that is outdated, wrong, or superseded (bounded "delete" edit). To REPLACE one, retire the old instinct then propose a new one. Use the instinct id shown under [Learned Instincts].',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'The instinct id (e.g. "34841bf4") from [Learned Instincts]' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'consolidate_instincts',
      description: 'Compress all active instincts into a single deployable best_skill.md (compact ruleset). Use when instincts accumulate and you want a clean consolidated artifact.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  // ── Subagent (context isolation) ──────────────────
  {
    type: 'function',
    function: {
      name: 'spawn_subagent',
      description: 'Spawn a focused sub-agent to complete a specific, self-contained task in an ISOLATED context. Use this for exploration-heavy tasks (e.g. "analyze how auth works across the codebase", "review these 10 files"). The sub-agent explores extensively but returns only a concise summary, keeping your main context clean and saving tokens. Give it a clear, complete task description.',
      parameters: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Complete, self-contained task description for the sub-agent. Include all context it needs since it starts with a fresh context.' },
        },
        required: ['task'],
      },
    },
  },
];

// ── Tool schema stability (P2 revised — KV-cache first) ──
// The provider caches a prefix of each request, and the tool schema sits in
// that prefix, BEFORE the conversation. So any change to the schema array
// invalidates not just the schema but everything after it — the entire
// transcript gets re-priced at full rate on the very next call.
//
// The previous design gated tools into lazy groups and grew the array via
// `enable_tools`. It saved ~3.3k tokens per turn, but those were *cache-hit*
// tokens (~10% cost), while a single unlock re-priced the whole prompt at
// 100%. On a 30k-token conversation that trade loses by more than an order of
// magnitude — and it burned an extra round trip per unlock on top.
//
// So the schema is now FIXED and COMPLETE: every tool, every turn, in a stable
// order. ~5k tokens that stay warm for the entire session. Lazy loading is
// still the right instinct for *content* (skills, memories, file bodies) —
// just not for the cached prefix.
//
// Groups below are retained as documentation/UI metadata only. They no longer
// affect what the model can call.
export const TOOL_GROUPS: Record<string, string[]> = {
  core: ['read_file', 'read_block', 'write_file', 'edit_file', 'glob', 'grep', 'run_command', 'run_script', 'list_dir', 'load_skill', 'start_server', 'check_server', 'stop_server', 'checkpoint', 'rollback', 'list_checkpoints'],
  memory: ['save_memory', 'search_memory', 'read_memory'],
  browser: ['browser_open', 'browser_find', 'browser_click', 'browser_type', 'browser_console', 'browser_network', 'browser_cookies', 'browser_get_text', 'browser_eval', 'browser_close'],
  repomap: ['repo_map', 'blast_radius'],
  learning: ['record_correction', 'analyze_learning', 'propose_instinct', 'retire_instinct', 'consolidate_instincts', 'update_context'],
  agents: ['spawn_subagent'],
};
// The complete tool schema, frozen so it cannot be mutated mid-session.
// This exact array is sent on every LLM call.
export const ALL_TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([...toolDefinitions]);

/** The fixed tool schema for every call. Takes no arguments — that is the point. */
export function getToolDefinitions(): ToolDefinition[] {
  return ALL_TOOL_DEFINITIONS as ToolDefinition[];
}

/**
 * Fingerprint of the tool schema, used by the agent loop's cache-integrity
 * guard. If this ever changes within a session, the cached prefix has been
 * invalidated and someone has reintroduced a regression worth shouting about.
 */
export function toolSchemaFingerprint(): string {
  return `${ALL_TOOL_DEFINITIONS.length}:${ALL_TOOL_DEFINITIONS.map((d) => d.function.name).join(',')}`;
}

// ── Executor ────────────────────────────────────────
// Public entry point. Runs the tool, then applies the block-store offload
// layer (P1/P3): anything large is written to disk in full and replaced in
// the conversation by a compact, tool-aware preview + a block id. This is the
// single choke point — individual executors stay dumb and return full output.
export async function executeTool(
  workspacePath: string,
  call: ToolCall,
): Promise<ToolResult> {
  const raw = await executeToolRaw(workspacePath, call);
  return maybeOffload(workspacePath, call, raw);
}

/**
 * Offload a large result to the block store and swap in a preview.
 * Never throws — if anything goes wrong the original result passes through.
 */
function maybeOffload(workspacePath: string, call: ToolCall, result: ToolResult): ToolResult {
  try {
    const content = result.content || '';
    if (!shouldOffload(call.name, content)) return result;
    const ref = writeBlock(workspacePath || null, call.name, call.input, content, !!result.is_error);
    if (!ref) return result; // store unavailable → inline as before
    const preview = buildPreview(call.name, call.input, content, ref);
    // Safety valve: a preview is only worth it if it's meaningfully smaller.
    // For declaration-dense files an outline can approach the size of the file
    // itself — in that case the agent is better off with the real content for
    // roughly the same token cost.
    if (preview.length > content.length * 0.6) return result;
    return { ...result, content: preview };
  } catch {
    return result;
  }
}

async function executeToolRaw(
  workspacePath: string,
  call: ToolCall,
): Promise<ToolResult> {
  const { id, name, input } = call;

  try {
    // GitHub workspace mode: path is "owner/repo @ branch" → route file tools
    // to the GitHub API + staging buffer instead of the local filesystem.
    const gh = isGithubWorkspace(workspacePath) ? parseGithubWorkspace(workspacePath) : null;
    if (gh) {
      switch (name) {
        case 'read_file':    return await githubToolReadFile(gh, id, input);
        case 'write_file':   return await githubToolWriteFile(gh, id, input);
        case 'edit_file':    return await githubToolEditFile(gh, id, input);
        case 'glob':         return await githubToolGlob(gh, id, input);
        case 'grep':         return await githubToolGrep(gh, id, input);
        case 'list_dir':     return await githubToolListDir(gh, id, input);
        // Memory tools: route to a GLOBAL vault (~/.elosagent/memory) since
        // the GitHub workspace has no local .webide folder.
        case 'save_memory': {
          const globalWs = globalMemoryVaultPath();
          return execSaveMemory(globalWs, id, input);
        }
        case 'search_memory': {
          const globalWs = globalMemoryVaultPath();
          return execSearchMemory(globalWs, id, input);
        }
        case 'read_memory': {
          const globalWs = globalMemoryVaultPath();
          return execReadMemory(globalWs, id, input);
        }
        case 'update_context': {
          return { tool_use_id: id, content: 'update_context writes to .webide/CONTEXT.md which does not exist in a GitHub workspace. Use save_memory instead.', is_error: true };
        }
        // File ops that don't make sense remotely → clear error
        case 'run_command':
          return { tool_use_id: id, content: 'run_command is not available in a GitHub workspace (no local shell). Use read_file / write_file / edit_file to work with repo files, then commit via the UI.', is_error: true };
        case 'checkpoint':
          return { tool_use_id: id, content: 'Checkpoints are not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'rollback':
          return { tool_use_id: id, content: 'Rollback is not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'list_checkpoints':
          return { tool_use_id: id, content: 'Checkpoints are not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'start_server':
        case 'check_server':
        case 'stop_server':
          return { tool_use_id: id, content: 'Dev servers are not available in a GitHub workspace (no local shell).', is_error: true };
      }
      // Other tools (learning, browser, skills) continue with local
      // behavior — but learning/repomap write under the workspace path which
      // is invalid remotely; guard them below.
      switch (name) {
        case 'repo_map':
        case 'blast_radius':
        case 'record_correction':
        case 'analyze_learning':
        case 'propose_instinct':
        case 'retire_instinct':
        case 'consolidate_instincts':
          return { tool_use_id: id, content: `Tool "${name}" requires a local filesystem (repo map / learning). Not available in a GitHub workspace.`, is_error: true };
      }
    }

    switch (name) {
      case 'read_file':    return execReadFile(workspacePath, id, input);
      case 'read_block': {
        const r = readBlock(workspacePath || null, input);
        return { tool_use_id: id, content: r.content, is_error: r.isError };
      }
      case 'write_file':   return execWriteFile(workspacePath, id, input);
      case 'edit_file':    return execEditFile(workspacePath, id, input);
      case 'glob':         return execGlob(workspacePath, id, input);
      case 'grep':         return execGrep(workspacePath, id, input);
      case 'run_command':  return execRunCommand(workspacePath, id, input);
      case 'run_script':   return execRunScript(workspacePath, id, input);
      case 'checkpoint':       return execCheckpoint(workspacePath, id, input);
      case 'rollback':         return execRollback(workspacePath, id, input);
      case 'list_checkpoints': return execListCheckpoints(workspacePath, id);
      case 'start_server': return execStartServer(workspacePath, id, input);
      case 'check_server': return execCheckServer(id, input);
      case 'stop_server':  return execStopServer(id, input);
      case 'list_dir':     return execListDir(workspacePath, id, input);
      case 'save_memory':  return execSaveMemory(workspacePath, id, input);
      case 'search_memory': return execSearchMemory(workspacePath, id, input);
      case 'read_memory':  return execReadMemory(workspacePath, id, input);
      case 'load_skill':   return execLoadSkill(workspacePath, id, input);
      case 'repo_map':     return execRepoMap(workspacePath, id);
      case 'blast_radius': return execBlastRadius(workspacePath, id, input);
      case 'enable_tools':      return { tool_use_id: id, content: `Tool group "${input.group}" enabled.` }; // handled in agent loop
      case 'update_context':    return execUpdateContext(workspacePath, id, input);
      case 'record_correction': return execRecordCorrection(workspacePath, id, input);
      case 'analyze_learning':  return execAnalyzeLearning(workspacePath, id);
      case 'propose_instinct':  return execProposeInstinct(workspacePath, id, input);
      case 'retire_instinct':      return execRetireInstinct(workspacePath, id, input);
      case 'consolidate_instincts': return execConsolidateInstincts(workspacePath, id);
      // ── Browser tools ──────────────────────────────
      case 'browser_open':     return { tool_use_id: id, content: await browserOpen(input.url as string) };
      case 'browser_find':     return { tool_use_id: id, content: await browserFind(input.selector as string) };
      case 'browser_click':    return { tool_use_id: id, content: await browserClick(input.selector as string) };
      case 'browser_type':     return { tool_use_id: id, content: await browserType(input.selector as string, input.text as string) };
      case 'browser_console':  return { tool_use_id: id, content: await browserConsole(input.filter as string) };
      case 'browser_network':  return { tool_use_id: id, content: await browserNetwork(input.filter as string) };
      case 'browser_cookies':  return { tool_use_id: id, content: await browserCookies() };
      case 'browser_get_text': return { tool_use_id: id, content: await browserGetText() };
      case 'browser_eval':     return { tool_use_id: id, content: await browserEval(input.code as string) };
      case 'browser_close':    return { tool_use_id: id, content: await browserClose() };
      default:
        return { tool_use_id: id, content: `Unknown tool: ${name}`, is_error: true };
    }
  } catch (err: any) {
    return { tool_use_id: id, content: `Error: ${err.message || String(err)}`, is_error: true };
  }
}

// ── Skill loader (tier-2) ──────────────────────────
function execLoadSkill(workspacePath: string, id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  if (!name) return { tool_use_id: id, content: 'Error: skill name required', is_error: true };
  const body = getSkillBody(workspacePath || null, name);
  if (body === null) {
    const available = listSkillNames(workspacePath || null);
    return {
      tool_use_id: id,
      content: `Skill "${name}" not found. Available skills: ${available.join(', ') || '(none)'}`,
      is_error: true,
    };
  }
  return { tool_use_id: id, content: `[Skill: ${name}]\n\n${body}` };
}

// ── Helpers ─────────────────────────────────────────
function safePath(ws: string, p: string): string {
  const full = join(ws, p);
  if (!full.startsWith(ws)) throw new Error('Path traversal blocked');
  return full;
}

// ── Instant syntax feedback (M9 / R6-G) ────────────
// After writing a TS/JS file, do a fast parse-only check via esbuild.
// Catches syntax errors immediately (no tsconfig, no type-checking, <100ms)
// so the agent can self-correct in the same turn instead of much later.
const SYNTAX_CHECK_EXT: Record<string, 'ts' | 'tsx' | 'js' | 'jsx'> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js', '.mjs': 'js', '.cjs': 'js',
  '.jsx': 'jsx',
};

async function syntaxCheck(path: string, content: string): Promise<string | null> {
  const dot = path.lastIndexOf('.');
  const ext = dot === -1 ? '' : path.slice(dot).toLowerCase();
  const loader = SYNTAX_CHECK_EXT[ext];
  if (!loader) return null; // not a JS/TS file — skip

  try {
    await transform(content, { loader, sourcefile: path });
    return null; // parsed cleanly
  } catch (err: any) {
    const errs = err?.errors;
    if (Array.isArray(errs) && errs.length > 0) {
      const lines = errs.slice(0, 5).map((e: any) => {
        const loc = e.location ? `line ${e.location.line}:${e.location.column}` : '';
        return `  - ${e.text}${loc ? ` (${loc})` : ''}`;
      });
      return `⚠️ Syntax check failed for ${path}:\n${lines.join('\n')}\nFix the syntax error, then re-verify.`;
    }
    return `⚠️ Syntax check failed for ${path}: ${err?.message || String(err)}`;
  }
}

// ── Repo map cache + adaptive gate (M10 / R4) ──────
// Map is built lazily (on first query) and cached per-workspace, rebuilt
// incrementally on subsequent calls. ADAPTIVE: for small repos we tell the
// agent grep/glob is usually cheaper (blast_radius still works if asked).
const SMALL_REPO_THRESHOLD = 200; // code files
const repoMapCache = new Map<string, RepoMap>();

async function getOrBuildMap(ws: string): Promise<RepoMap> {
  const prev = repoMapCache.get(ws);
  const map = await buildRepoMap(ws, prev); // incremental if prev exists
  repoMapCache.set(ws, map);
  return map;
}

async function execRepoMap(ws: string, id: string): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const fileCount = listCodeFiles(ws).length;
  const map = await getOrBuildMap(ws);
  let out = renderOverview(map);
  if (fileCount < SMALL_REPO_THRESHOLD) {
    out =
      `[Adaptive note: this is a small project (${fileCount} code files). For most lookups, ` +
      `grep/glob is faster and cheaper than the repo map. Use blast_radius when you need to know ` +
      `what depends on a file.]\n\n` + out;
  }
  // Enhancement C: nudge the agent to persist durable domain vocabulary.
  out += `\n\n[Tip: if you learned durable domain terms/conventions here, save them with update_context so they persist in every future turn (CONTEXT.md glossary).]`;
  return { tool_use_id: id, content: out };
}

// Enhancement C: let the agent persist domain vocabulary it discovers into
// .webide/CONTEXT.md (which the runtime tail auto-injects). repo_map suggests it.
async function execUpdateContext(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const text = String(input.content || '').trim();
  if (!text) return { tool_use_id: id, content: 'Error: content required', is_error: true };
  const dir = join(ws, '.webide');
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  const file = join(dir, 'CONTEXT.md');
  const header = '# Project Context — glossary & conventions\n\n> Auto-injected into the agent context each turn. Keep concise.\n';
  let existing = existsSync(file) ? readFileSync(file, 'utf-8') : header;
  // Once the agent enriches the brief, drop the "auto-generated" marker so the
  // one-time onboarding directive stops firing (M17).
  existing = existing.replace(/^# Project Context — auto-generated on open[^\n]*\n?/m, '# Project Context\n')
                     .replace(/^> Starter brief from manifests[^\n]*\n?/m, '');
  const updated = existing.trimEnd() + '\n' + text + '\n';
  await writeFile(file, updated, 'utf-8');
  return { tool_use_id: id, content: `Updated .webide/CONTEXT.md (+${text.length} chars). It will be in your context next turn.` };
}

async function execBlastRadius(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const file = String(input.path || '').replace(/\\/g, '/').trim();
  if (!file) return { tool_use_id: id, content: 'Error: path required', is_error: true };
  const map = await getOrBuildMap(ws);
  if (!map.files.has(file)) {
    return { tool_use_id: id, content: `File "${file}" not in repo map. Use repo_map to see indexed files (must be a TS/JS source file, repo-relative path).`, is_error: true };
  }
  const { dependents, imports } = blastRadius(map, file);
  const lines = [`Blast radius for ${file}:`];
  lines.push(`\nDirect dependents (files that import it) — ${dependents.length}:`);
  lines.push(dependents.length ? dependents.map((d) => `  - ${d}`).join('\n') : '  (none)');
  lines.push(`\nThis file imports — ${imports.length}:`);
  lines.push(imports.length ? imports.map((d) => `  - ${d}`).join('\n') : '  (none)');
  return { tool_use_id: id, content: lines.join('\n') };
}

// ── Learning system executors (M11) ────────────────
// Bridge (enhancement B): a correction is BOTH learning evidence AND a durable
// "lesson" memory — one action, unified stores. The lesson shows up in the
// Memory panel and search; the evidence feeds analyze_learning.
async function execRecordCorrection(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const summary = String(input.summary || '').trim();
  if (!summary) return { tool_use_id: id, content: 'Error: summary required', is_error: true };
  const before = input.before ? String(input.before) : undefined;
  const after = input.after ? String(input.after) : undefined;

  const ev = recordEvidence(ws, { kind: 'correction', summary, before, after });

  // Also persist as a durable lesson memory (unified learning ↔ memory).
  try {
    const body = `${summary}${before ? `\n\nBefore: ${before}` : ''}${after ? `\n\nAfter: ${after}` : ''}\n\n(evidence id: ${ev.id})`;
    await execSaveMemory(ws, 'lesson-' + ev.id, { kind: 'lesson', title: summary.slice(0, 60), content: body, tags: 'correction learning' });
  } catch { /* non-fatal */ }

  return { tool_use_id: id, content: `Recorded correction (evidence ${ev.id}) + saved as a lesson memory. It will be aggregated by analyze_learning; a rule only becomes active after the user approves it.` };
}

function execAnalyzeLearning(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const evidence = listEvidence(ws);
  const candidates = listCandidates(ws);
  if (evidence.length === 0) {
    return { tool_use_id: id, content: 'No correction evidence recorded yet. Nothing to analyze.' };
  }
  const lines = [`Correction evidence (${evidence.length}). Look for recurring patterns, then propose candidate instincts with propose_instinct (user must approve them).`];
  for (const e of evidence) {
    lines.push(`\n- [${e.id}] (${e.kind}) ${e.summary}`);
    if (e.before) lines.push(`    before: ${e.before.slice(0, 200).replace(/\n/g, ' ')}`);
    if (e.after) lines.push(`    after:  ${e.after.slice(0, 200).replace(/\n/g, ' ')}`);
  }
  if (candidates.length) {
    lines.push(`\nExisting pending candidates: ${candidates.map((c) => `[${c.id}] ${c.title}`).join('; ')} (don't duplicate these)`);
  }
  // Unified learning ↔ memory: also surface "lesson" memories as evidence.
  const lessons = readLessonMemories(ws);
  if (lessons.length) {
    lines.push(`\nLesson memories (also consider these as evidence):`);
    for (const l of lessons) lines.push(`  - ${l}`);
  }

  const rejected = listRejected(ws);
  if (rejected.length) {
    lines.push(`\nPreviously REJECTED patterns (do NOT propose these again): ${rejected.map((r) => r.title).join('; ')}`);
  }
  return { tool_use_id: id, content: lines.join('\n') };
}

// Read titles of lesson-kind memories (bridge for analyze_learning).
function readLessonMemories(ws: string): string[] {
  const vaultDir = memoryVaultPath(ws);
  if (!existsSync(vaultDir)) return [];
  const out: string[] = [];
  for (const file of readdirSync(vaultDir).filter((f) => f.endsWith('.md'))) {
    try {
      const content = readFileSync(join(vaultDir, file), 'utf-8');
      if (!/^kind:\s*lesson\s*$/m.test(content)) continue;
      const t = content.match(/^title:\s*(.+)$/m);
      if (t) out.push(t[1]);
    } catch { /* skip */ }
  }
  return out.slice(0, 20);
}

function execRetireInstinct(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const instinctId = String(input.id || '').trim();
  if (!instinctId) return { tool_use_id: id, content: 'Error: id required', is_error: true };
  const r = retireInstinct(ws, instinctId);
  if (!r.ok) {
    const active = listInstincts(ws).map((e) => `[${e.id}] ${e.title}`).join('; ');
    return { tool_use_id: id, content: `Could not retire "${instinctId}": ${r.error}. Active instincts: ${active || '(none)'}`, is_error: true };
  }
  return { tool_use_id: id, content: `Retired instinct [${instinctId}]. It is no longer in your runtime context.` };
}

function execConsolidateInstincts(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const r = consolidateInstincts(ws);
  return { tool_use_id: id, content: `Consolidated ${r.count} instinct(s) into ${r.path} (deployable ruleset).` };
}

function execProposeInstinct(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const title = String(input.title || '').trim();
  const pattern = String(input.pattern || '').trim();
  const rootCause = String(input.rootCause || '').trim();
  const instinct = String(input.instinct || '').trim();
  if (!title || !pattern || !rootCause || !instinct) {
    return { tool_use_id: id, content: 'Error: title, pattern, rootCause, instinct required', is_error: true };
  }
  const evidenceIds = listEvidence(ws).map((e) => e.id);
  const c = saveCandidate(ws, {
    title, pattern, rootCause, instinct,
    evidenceIds,
    expectedImprovement: input.expectedImprovement ? String(input.expectedImprovement) : '',
    possibleRegression: input.possibleRegression ? String(input.possibleRegression) : '',
  });
  return { tool_use_id: id, content: `Proposed candidate instinct [${c.id}] "${title}". It is PENDING — it will NOT affect behavior until the user approves it in the learning gate.` };
}

// ── Individual executors ───────────────────────────
// NOTE: executors return their FULL output. Size management happens once,
// centrally, in the block-store offload layer inside executeTool(). Do not add
// ad-hoc truncation here — truncating at the source destroys data with no
// recall path, which is exactly what the block store exists to prevent.

async function execReadFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const fullPath = safePath(ws, path);
  if (!existsSync(fullPath)) {
    return { tool_use_id: id, content: `File not found: ${path}`, is_error: true };
  }
  const content = await readFile(fullPath, 'utf-8');
  const lines = content.split('\n');

  const offset = typeof input.offset === 'number' ? Math.max(0, input.offset as number) : undefined;
  const limit = typeof input.limit === 'number' ? (input.limit as number) : undefined;

  // Ranged read requested → return exactly that window (1-indexed offset).
  if (offset !== undefined || limit !== undefined) {
    const start = offset ? offset - 1 : 0;
    const end = limit ? start + limit : lines.length;
    const slice = lines.slice(start, end).map((l, i) => `${start + i + 1}: ${l}`).join('\n');
    return { tool_use_id: id, content: `[lines ${start + 1}-${Math.min(end, lines.length)} of ${lines.length}]\n${slice}` };
  }

  // Return the whole file. If it's large, the offload layer stores it in full
  // and hands the agent a symbol outline + block id instead of a blind head —
  // so the agent can jump straight to the range it actually needs.
  return { tool_use_id: id, content };
}

// Detect test files. Warn (not block) when the agent edits them — a common
// failure mode is "make the test green" by weakening/altering the test instead
// of fixing the code (test tampering, seen in S15). Tests are the spec.
function isTestFile(path: string): boolean {
  const p = path.replace(/\\/g, '/').toLowerCase();
  return /(\.test\.|\.spec\.|__tests__\/|(^|\/)tests?\/|(^|\/)check\.[cm]?[jt]sx?$)/.test(p);
}
const TEST_EDIT_WARNING =
  `\n\n⚠️ You edited a TEST/spec file. Tests define the expected behavior — do NOT change them to make a ` +
  `failing test pass. If the test correctly describes the intended behavior, fix the SOURCE code instead. ` +
  `Only change a test if the requirement itself changed (and say so explicitly).`;

async function execWriteFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const content = input.content as string;
  const fullPath = safePath(ws, path);
  const dir = dirname(fullPath);
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  await writeFile(fullPath, content, 'utf-8');
  const syntax = await syntaxCheck(path, content);
  let base = `Written ${content.length} chars to ${path}`;
  if (isTestFile(path)) base += TEST_EDIT_WARNING;
  return {
    tool_use_id: id,
    content: syntax ? `${base}\n\n${syntax}` : base,
    is_error: !!syntax,
  };
}

async function execEditFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const oldStr = input.old as string;
  const newStr = input.new as string;
  const fullPath = safePath(ws, path);
  if (!existsSync(fullPath)) {
    return { tool_use_id: id, content: `File not found: ${path}`, is_error: true };
  }
  const content = await readFile(fullPath, 'utf-8');
  if (!content.includes(oldStr)) {
    return { tool_use_id: id, content: 'Could not find exact match for `old` string.', is_error: true };
  }
  const updated = content.replace(oldStr, newStr);
  await writeFile(fullPath, updated, 'utf-8');
  const syntax = await syntaxCheck(path, updated);
  let base = `Edited ${path}`;
  if (isTestFile(path)) base += TEST_EDIT_WARNING;
  return {
    tool_use_id: id,
    content: syntax ? `${base}\n\n${syntax}` : base,
    is_error: !!syntax,
  };
}

async function execGlob(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const filter = (input.filter as string) || '';
  const all: string[] = [];
  function walk(dir: string) {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (e.startsWith('.') || e === 'node_modules') continue;
      const full = join(dir, e);
      try {
        const s = statSync(full);
        const rel = relative(ws, full).replace(/\\/g, '/');
        if (s.isDirectory()) { walk(full); all.push(rel + '/'); }
        else if (!filter || e.endsWith('.' + filter.replace('.', ''))) all.push(rel);
      } catch { /* ignore */ }
    }
  }
  walk(ws);
  // Full listing — the offload layer collapses it to per-directory counts.
  return { tool_use_id: id, content: all.join('\n') || '(empty)' };
}

async function execGrep(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const pattern = input.pattern as string;
  const ext = (input.include as string) || '';
  const results: { file: string; line: number; text: string }[] = [];
  function walk(dir: string) {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (e.startsWith('.') || e === 'node_modules') continue;
      const full = join(dir, e);
      try {
        const s = statSync(full);
        if (s.isDirectory()) walk(full);
        else if (s.isFile()) {
          if (ext && !e.endsWith('.' + ext.replace('.', ''))) continue;
          const lines = readFileSync(full, 'utf-8').split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes(pattern)) {
              results.push({ file: relative(ws, full).replace(/\\/g, '/'), line: i + 1, text: lines[i].trim() });
            }
          }
        }
      } catch { /* ignore */ }
    }
  }
  walk(ws);
  if (results.length === 0) return { tool_use_id: id, content: `No matches for "${pattern}"` };
  // All matches — the offload layer groups them by file when there are many.
  return { tool_use_id: id, content: results.map(r => `${r.file}:${r.line}: ${r.text}`).join('\n') };
}

// Patterns that can cause irreversible damage — require explicit confirmation.
const DANGEROUS_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, why: 'recursive force delete (rm -rf)' },
  { re: /\brmdir\s+\/s|\brd\s+\/s/i, why: 'recursive directory delete' },
  { re: /\bdel\s+\/[sq]/i, why: 'recursive/quiet delete (del /s)' },
  { re: /\bformat\b/i, why: 'disk format' },
  { re: /\bgit\s+push\b.*(--force|-f)\b/i, why: 'force push (rewrites remote history)' },
  { re: /\bgit\s+reset\s+--hard\b/i, why: 'hard reset (discards changes)' },
  { re: /\b(sudo|shutdown|reboot|mkfs|dd\s+if=)/i, why: 'privileged/system-level command' },
  { re: />\s*\/dev\/sd|:\(\)\s*\{.*\};/i, why: 'device write / fork bomb' },
  { re: /\bnpm\s+publish\b/i, why: 'publishing a package' },
];

function dangerReason(command: string): string | null {
  for (const p of DANGEROUS_PATTERNS) if (p.re.test(command)) return p.why;
  return null;
}

// Scripts are kept for post-mortem, but a long session shouldn't leave
// hundreds behind. Keep the most recent ones and drop the rest.
const MAX_KEPT_SCRIPTS = 50;
function pruneScripts(dir: string): void {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.mjs'))
      .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(MAX_KEPT_SCRIPTS)) {
      try { unlinkSync(join(dir, f)); } catch { /* ignore */ }
    }
  } catch { /* best effort */ }
}

// run_script (P5): one script instead of N tool calls. Everything the script
// reads — file bodies, parsed output, intermediate arrays — stays inside the
// child process. Only what it prints reaches the conversation, and even that
// goes through the block store. Node is guaranteed present (the backend runs
// on it); tsx is only a devDependency, so scripts are plain ESM JavaScript.
async function execRunScript(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const code = String(input.code ?? '');
  if (!code.trim()) return { tool_use_id: id, content: 'Error: `code` is empty.', is_error: true };

  const timeout = Math.min(Math.max(Number(input.timeout) || 60000, 1000), 300000);

  // A script is just another route to the shell, so it gets the same
  // destructive-action gate as run_command. It must not become a way around it.
  const danger = dangerReason(code);
  if (danger && input.confirmed !== true) {
    return {
      tool_use_id: id,
      content: `BLOCKED — this script looks destructive (${danger}).\n` +
        `Do NOT run it silently. Explain to the USER what it does and why, and only retry with "confirmed": true after they clearly approve.`,
      is_error: true,
    };
  }

  const base = ws || process.cwd();
  const dir = join(base, '.webide', 'scripts');
  const file = join(dir, `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.mjs`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, code, 'utf-8');
    pruneScripts(dir);
  } catch (e: any) {
    return { tool_use_id: id, content: `Error: could not write the script file: ${e.message}`, is_error: true };
  }

  // Kept on disk (inside gitignored .webide/) rather than deleted — when a
  // script fails, being able to point at the exact source beats guessing.
  const where = relative(base, file) || file;

  // Streams go to FILES, not pipes. Two reasons, both learned the hard way:
  //   1. Node's writes to a pipe are async, so a script ending in
  //      process.exit() loses whatever is still buffered — output vanishes
  //      silently and non-deterministically. Writes to a file descriptor are
  //      synchronous, so nothing is dropped.
  //   2. No maxBuffer ceiling, and the child never scribbles on the server's
  //      own console.
  const outPath = `${file}.out`;
  const errPath = `${file}.err`;
  let fdOut = -1, fdErr = -1;
  let failure: any = null;
  try {
    fdOut = openSync(outPath, 'w');
    fdErr = openSync(errPath, 'w');
    execFileSync(process.execPath, [file], {
      cwd: base,
      timeout,
      windowsHide: true,
      killSignal: 'SIGKILL',
      stdio: ['ignore', fdOut, fdErr], // stdin closed: a script reading it fails fast instead of hanging
    });
  } catch (err: any) {
    failure = err;
  } finally {
    try { if (fdOut >= 0) closeSync(fdOut); } catch { /* ignore */ }
    try { if (fdErr >= 0) closeSync(fdErr); } catch { /* ignore */ }
  }

  const readSafe = (p: string) => { try { return readFileSync(p, 'utf-8'); } catch { return ''; } };
  const stdout = readSafe(outPath);
  const stderr = readSafe(errPath);
  try { unlinkSync(outPath); } catch { /* ignore */ }
  try { unlinkSync(errPath); } catch { /* ignore */ }

  if (failure) {
    if (failure.signal === 'SIGKILL' || failure.signal === 'SIGTERM' || /ETIMEDOUT|timed? ?out/i.test(failure.message || '')) {
      const partial = stdout.trim() ? `\n\nOutput before it was killed:\n${stdout}` : '';
      return {
        tool_use_id: id,
        content: `Script TIMED OUT after ${timeout}ms. Source kept at ${where}.\n` +
          `Do NOT just retry — look for an unawaited promise, an infinite loop, or a process you started that never exits.${partial}`,
        is_error: true,
      };
    }
    const msg = (stdout + '\n' + stderr).trim() || failure.message;
    return {
      tool_use_id: id,
      content: `Script failed (exit ${failure.status ?? '?'}). Source kept at ${where} — read it before rewriting from scratch.\n\n${msg}`,
      is_error: true,
    };
  }

  const combined = stderr.trim() ? `${stdout}\n[stderr]\n${stderr}` : stdout;
  return {
    tool_use_id: id,
    content: combined.trim()
      ? combined
      : `(script ran fine but printed nothing — console.log the results you care about)\nSource: ${where}`,
  };
}

async function execRunCommand(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const command = input.command as string;
  const timeout = (input.timeout as number) || 30000;

  // Safety gate (M16): block destructive commands unless explicitly confirmed.
  const danger = dangerReason(command);
  if (danger && input.confirmed !== true) {
    return {
      tool_use_id: id,
      content: `BLOCKED — this command looks destructive (${danger}): \`${command}\`\n` +
        `Do NOT run it silently. Explain to the USER what it does and why, and ask them to confirm. ` +
        `Only if they clearly approve, retry with the same command plus "confirmed": true.`,
      is_error: true,
    };
  }

  // Legacy safety: if a model still passes background:true, route to start_server
  // so the process is tracked (never leak a detached process again).
  if (input.background) {
    const name = `bg-${Date.now().toString(36)}`;
    const r = startServer(ws, name, command);
    return r.ok
      ? { tool_use_id: id, content: `Started "${command}" as tracked server "${name}" (PID ${r.pid}). Use check_server/stop_server. Prefer start_server next time.` }
      : { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
  }

  try {
    // On Windows with Git Bash: run via bash for Unix command compatibility
    const shellOpts: any = { cwd: ws, encoding: 'utf-8', timeout, maxBuffer: 10 * 1024 * 1024, windowsHide: true, killSignal: 'SIGKILL' };
    if (process.platform === 'win32' && winShell) {
      shellOpts.shell = winShell;
    }
    const output = execSync(command, shellOpts) as string;
    // Full output — the offload layer keeps it on disk and previews the tail
    // (where errors live) instead of clipping the first 10k chars.
    return { tool_use_id: id, content: output || '(completed with no output)' };
  } catch (err: any) {
    // Timeout: execSync sets err.code/signal. Kill lingering children by best
    // effort (Windows execSync leaves the process tree) and tell the agent
    // clearly so it does NOT blindly retry the same hanging command.
    if (err?.signal === 'SIGKILL' || err?.signal === 'SIGTERM' || /ETIMEDOUT|timed? ?out/i.test(err?.message || '')) {
      try {
        if (process.platform === 'win32' && err.pid) execSync(`taskkill /PID ${err.pid} /T /F`, { stdio: 'ignore' });
      } catch { /* best effort */ }
      return {
        tool_use_id: id,
        content: `Command TIMED OUT after ${timeout}ms: \`${command}\`\nDo NOT just retry the same command. Either it's a long-running process (use start_server), or it's stuck — diagnose the cause first. Increase timeout only if you're sure it's legitimately slow.`,
        is_error: true,
      };
    }
    const msg = (err.stdout || '') + '\n' + (err.stderr || '');
    const errText = msg.trim() || err.message;
    
    // Detect Unix commands on Windows — nudge agent to use Windows equivalents
    let hint = '';
    if (process.platform === 'win32' && /is not recognized as an internal or external command/i.test(errText)) {
      const unixMap: Record<string, string> = {
        'cat': 'type or Get-Content', 'tail': 'Get-Content -Tail N', 'head': 'Get-Content -TotalCount N',
        'grep': 'Select-String or findstr (or use the grep tool)', 'ls': 'dir or Get-ChildItem',
        'rm': 'Remove-Item or del', 'cp': 'Copy-Item or copy', 'mv': 'Move-Item or move',
        'touch': 'New-Item', 'which': 'where', 'sed': 'use the edit_file tool instead',
        'awk': 'use the grep tool or PowerShell', 'curl': 'Invoke-WebRequest or Invoke-RestMethod',
        'wget': 'Invoke-WebRequest', 'chmod': '(not needed on Windows)', 'mkdir': 'mkdir or New-Item -ItemType Directory',
        'find': 'use the glob/grep tool instead', 'xargs': 'use ForEach-Object in PowerShell',
      };
      for (const [unix, win] of Object.entries(unixMap)) {
        if (errText.toLowerCase().includes(`'${unix}'`)) {
          hint = `\n\nHINT: "${unix}" is a Unix command. On Windows use: ${win}. Or better — use your built-in tools (read_file, grep, glob, list_dir) which work cross-platform.`;
          break;
        }
      }
    }
    
    return { tool_use_id: id, content: `Exit ${err.status}:\n${errText}${hint}`, is_error: true };
  }
}

// ── Checkpoints (safety net) ───────────────────────
function execCheckpoint(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const label = String(input.label || 'checkpoint').trim();
  const r = createCheckpoint(ws, label);
  return r.ok
    ? { tool_use_id: id, content: `Checkpoint saved: ${r.hash} "${label}". Roll back with rollback("${r.hash}").` }
    : { tool_use_id: id, content: `Checkpoint failed: ${r.error}`, is_error: true };
}

function execRollback(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const hash = String(input.hash || '').trim();
  if (!hash) return { tool_use_id: id, content: 'Error: hash required', is_error: true };
  const r = rollbackTo(ws, hash);
  return r.ok
    ? { tool_use_id: id, content: `Rolled back to ${hash}. Workspace restored (a safety snapshot of the prior state was taken first).` }
    : { tool_use_id: id, content: `Rollback failed: ${r.error}`, is_error: true };
}

function execListCheckpoints(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const list = listCheckpoints(ws);
  if (list.length === 0) return { tool_use_id: id, content: 'No checkpoints yet.' };
  return { tool_use_id: id, content: 'Checkpoints:\n' + list.map((c) => `- ${c.hash}  ${c.label}  (${c.when})`).join('\n') };
}

// ── Managed servers (process lifecycle) ────────────
function execStartServer(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  const command = String(input.command || '').trim();
  if (!name || !command) return { tool_use_id: id, content: 'Error: name and command required', is_error: true };
  const r = startServer(ws, name, command);
  if (!r.ok) return { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
  return { tool_use_id: id, content: `Started server "${name}" (PID ${r.pid}). Give it a moment, then check_server "${name}" to read startup logs. Remember to stop_server "${name}" when done.` };
}

function execCheckServer(id: string, input: Record<string, unknown>): ToolResult {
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

function execStopServer(id: string, input: Record<string, unknown>): ToolResult {
  const name = String(input.name || '').trim();
  if (!name) return { tool_use_id: id, content: 'Error: name required', is_error: true };
  const r = stopServer(name);
  return r.ok
    ? { tool_use_id: id, content: `Stopped server "${name}".` }
    : { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
}

async function execListDir(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = (input.path as string) || '.';
  const fullPath = safePath(ws, path);
  if (!existsSync(fullPath)) return { tool_use_id: id, content: `Not found: ${path}`, is_error: true };
  let entries: string[];
  try { entries = readdirSync(fullPath); } catch {
    return { tool_use_id: id, content: `Cannot read: ${path}`, is_error: true };
  }
  const listing = entries
    .filter(e => !e.startsWith('.'))
    .map(e => `${statSync(join(fullPath, e)).isDirectory() ? '📁' : '📄'} ${e}`)
    .join('\n');
  return { tool_use_id: id, content: listing || '(empty)' };
}

// ── Memory Vault directory ─────────────────────────
const MEMORY_DIR = '.webide/memory';

// For GitHub workspaces (no local filesystem), memory lives in a global vault
// under the user's home so it doesn't get lost and doesn't corrupt paths.
function globalMemoryVaultPath(): string {
  return join(homedir(), '.elosagent', 'memory');
}

function memoryVaultPath(ws: string): string {
  return join(ws, MEMORY_DIR);
}

async function ensureMemoryVault(ws: string): Promise<string> {
  const dir = memoryVaultPath(ws);
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  return dir;
}

async function execSaveMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = input.kind as string;
  const title = input.title as string;
  const content = input.content as string;
  const tags = (input.tags as string) || '';

  const vaultDir = await ensureMemoryVault(ws);
  // Sanitize title for filename
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  const now = new Date();
  const ts = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${ts}-${kind}-${safeTitle}.md`;
  const fullPath = join(vaultDir, filename);

  const frontmatter = `---
kind: ${kind}
title: ${title.replace(/"/g, "'")}
tags: ${tags}
created: ${now.toISOString()}
status: active
---\n\n`;

  const fileContent = frontmatter + content;
  await writeFile(fullPath, fileContent, 'utf-8');

  return {
    tool_use_id: id,
    content: `Saved memory to ${MEMORY_DIR}/${filename}`,
  };
}

async function execSearchMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const query = (input.query as string).toLowerCase();
  const kindFilter = (input.kind as string) || '';
  const limit = (input.limit as number) || 5;

  const vaultDir = memoryVaultPath(ws);
  if (!existsSync(vaultDir)) {
    return { tool_use_id: id, content: 'Memory Vault is empty. No memories saved yet.' };
  }

  const files = readdirSync(vaultDir).filter(f => f.endsWith('.md')).sort().reverse();
  const results: { file: string; title: string; kind: string; snippet: string }[] = [];

  for (const file of files) {
    if (results.length >= limit * 2) break; // read extra for filtering
    const fullPath = join(vaultDir, file);
    const content = readFileSync(fullPath, 'utf-8');
    const lower = content.toLowerCase();

    // Extract title from frontmatter
    const titleMatch = content.match(/^title:\s*(.+)$/m);
    const title = titleMatch ? titleMatch[1] : file;
    const kindMatch = content.match(/^kind:\s*(.+)$/m);
    const kind = kindMatch ? kindMatch[1] : '';

    // Filter by kind
    if (kindFilter && kind !== kindFilter) continue;

    // Search
    if (lower.includes(query) || title.toLowerCase().includes(query) || kind.toLowerCase().includes(query)) {
      // Get first line of content after frontmatter
      const body = content.replace(/---[\s\S]*?---\n*/, '').trim();
      const snippet = body.slice(0, 200).replace(/\n/g, ' ') + (body.length > 200 ? '...' : '');
      results.push({ file, title, kind, snippet });
    }
  }

  if (results.length === 0) {
    return { tool_use_id: id, content: `No memories found for "${query}"` };
  }

  const output = results.slice(0, limit).map(r =>
    `📌 ${r.title} [${r.kind}]\n   ${MEMORY_DIR}/${r.file}\n   ${r.snippet}`
  ).join('\n\n');

  return { tool_use_id: id, content: `Found ${results.length} memories:\n\n${output}` };
}

async function execReadMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const fullPath = safePath(ws, `${MEMORY_DIR}/${path}`);

  if (!existsSync(fullPath)) {
    return { tool_use_id: id, content: `Memory not found: ${MEMORY_DIR}/${path}`, is_error: true };
  }

  const content = readFileSync(fullPath, 'utf-8');
  return { tool_use_id: id, content };
}

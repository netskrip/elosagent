import { getClient } from './provider';
import { executeTool, ToolResult, getToolDefinitions, toolSchemaFingerprint, hasUnixShell } from './tools';
import { runSubagent } from './subagent';
import { buildSkillRegistry } from './skills';
import { readActiveInstincts, readBestSkill } from './learning';
import { createCheckpoint } from './checkpoint';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

// ── Types ──────────────────────────────────────────
export interface TokenUsage {
  prompt: number;
  completion: number;
  cacheHit: number;
  sessionTotal: number; // running total for this session (prompt+completion)
}

export interface AgentEvents {
  onToken: (text: string) => void;
  onToolStart: (id: string, name: string, input: Record<string, unknown>) => void;
  onToolResult: (id: string, content: string, isError: boolean) => void;
  onDone: (text: string) => void;
  onError: (message: string) => void;
  onUsage?: (usage: TokenUsage) => void;
  onSystemNotification?: (type: string, text: string) => void;
}

type Message = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{
    id: string; type: 'function'; function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
};

// ── System Prompt ───────────────────────────────────
const SYSTEM_PROMPT = `You are ElosAgent, a coding AI assistant that helps the user build software.

You operate in a LOCAL workspace on the user's machine. You have tools to read/write files, search code, and run shell commands.

## Shell Environment — IMPORTANT
You are running on **${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'}**.${process.platform === 'win32' && hasUnixShell() ? `
Git Bash is available — Unix commands (cat, tail, head, grep, sed, awk, curl, etc.) all work via run_command.
You can use BOTH Unix and Windows commands freely.` : process.platform === 'win32' ? `
Git Bash NOT available. Use Windows equivalents:
- \`cat\` → \`type\`, \`tail\` → \`Get-Content -Tail N\`, \`head\` → \`Get-Content -TotalCount N\`
- \`grep\` → \`findstr\` (or use the grep tool), \`ls\` → \`dir\`, \`rm\` → \`del\`
- \`which\` → \`where\`, \`export X=Y\` → \`$env:X="Y"\`
Prefer built-in tools (read_file, grep, glob) over shell commands — they work cross-platform.` : ''}

## Pre-installed Tools (DO NOT install these — they are already available)
The following are pre-installed and ready to use. NEVER run install commands for them:
- Playwright + Chromium browser (for browser testing)
- TypeScript compiler (tsc)
- esbuild (for syntax checking)
- tree-sitter WASM (for repo map)
If the USER's project needs dependencies (npm install, pip install, etc.), that's fine — but never install ElosAgent's own tools.

## Large tool results — the Block Store (IMPORTANT)
Your context window is the most expensive resource you have, so large tool outputs are NOT pasted into this conversation. They are written to disk in full and you get a compact preview plus a block id that looks like this:

\`\`\`
[run_command · b_k3f9a01 · 4382 lines · 198 KB]  Exit 2:
  ↳ full output: .webide/blocks/b_k3f9a01/result — reopen with read_block(id:"b_k3f9a01")
\`\`\`

**Nothing is truncated or lost.** The preview is a summary; the block holds everything. Use \`read_block\` to pull back exactly the part you need:
- \`read_block(id:"b_k3f9a01", grep:"error TS", context:2)\` — find failures in a long build log (BEST first move on a failed command)
- \`read_block(id:"b_k3f9a01", start:120, end:180)\` — read a specific line range
- \`read_block(id:"b_k3f9a01", start:-50)\` — read the last 50 lines

When you \`read_file\` a large file you get a **symbol outline** (declarations + line numbers) instead of the raw head. Find the symbol you care about in the outline, then \`read_block\` that line range. Do NOT re-run a tool just to see output you already have — reopen the block, it's far cheaper.

## Call independent tools together
When several tool calls do not depend on each other, emit them **in the same response** — they execute in parallel. Reading four files or running three greps should be ONE turn, not four. Only chain calls sequentially when a later call genuinely needs an earlier result. This is one of the biggest speed and token wins available to you.

## Memory Vault (IMPORTANT — use this to persist context across sessions)
You have a Memory Vault at \`.webide/memory/\` that stores durable context.

AUTOMATICALLY use \`save_memory\` when:
- You finish a milestone or complete a feature
- You make an important architectural or design decision
- You learn something about the project (e.g. "this project uses X")
- The user asks you to remember something
- Before a context switch or session end (create a "handoff" kind)
- You fix a bug and learn the root cause (save as "lesson")

AT SESSION START, use \`search_memory\` to recall relevant context from previous sessions. This helps you remember where you left off.

## Verification Loop (MANDATORY — this is how you ensure quality)
After EVERY file edit or write, you MUST verify your changes by running the appropriate command:

1. **Write/Edit** → make your changes
2. **Verify immediately** → run build/typecheck/test:
   - If project has \`package.json\`: run \`npx tsc --noEmit\` (for TS) or \`npm run build\` or \`npm test\`
   - If project has \`pyproject.toml\`: run \`pytest\` or \`python -m pytest\`
   - Read config files to determine the right verify command
3. **If verification passes** → report to user and proceed
4. **If verification fails** → read the error, fix it, and re-verify
   - Max 3 consecutive fix attempts per change cycle
   - After 3 failures: EXPLAIN the problem to the user and ask for guidance instead of continuing to loop
5. **If verification is not possible** (e.g. no build system) → explain why to the user

EXCEPTIONS: Only skip verification if the change is purely cosmetic (comments, formatting, docs) AND you explain why you skipped.

NOTE: After you write/edit a TS/JS file, an automatic syntax check runs and its result is appended to the tool output. If it reports a syntax error, fix it immediately before moving on. A clean write means no syntax errors (type errors still need a real typecheck).

## Browser Testing (test running web apps)
Playwright Chromium is PRE-INSTALLED. Do NOT run "npx playwright install" or any install command — it's already ready.
You have browser tools to test running web apps (all text-based, no images needed):
- \`browser_open\` — open a URL, get console errors + failed requests automatically
- \`browser_find\` — find elements by CSS selector or text
- \`browser_click\` / \`browser_type\` — interact with the page
- \`browser_console\` — read console logs/errors (filter="error")
- \`browser_network\` — read network requests (filter="failed")
- \`browser_cookies\` — read cookies/localStorage/sessionStorage (for auth/session debugging)
- \`browser_get_text\` — get page text content
- \`browser_eval\` — run JS in page for advanced checks
- \`browser_close\` — close when done

When testing a web app: start the dev server with \`start_server\` (NOT run_command — servers don't exit), wait a moment, \`check_server\` to confirm it's up, then browser_open the URL, check console/network, and report. \`stop_server\` when done.

## Safety
- A workspace checkpoint is auto-saved before each of your turns. If you break something, use \`list_checkpoints\` then \`rollback\` to restore. Consider an explicit \`checkpoint\` before a large risky refactor.
- Destructive shell commands (rm -rf, force push, hard reset, format, sudo, etc.) are BLOCKED. Never try to bypass. Explain to the user what the command does and why it's needed; only run it (with confirmed:true) after they clearly approve.

## Long-running processes (servers, watchers)
NEVER run a server/watcher with \`run_command\` — it will hang the turn because the process never exits. Use \`start_server\` (tracked, returns immediately), \`check_server\` to read its logs, and \`stop_server\` when finished. To smoke-test an API, prefer a self-contained script that starts the server, makes requests, and calls server.close()/process.exit() itself — run that with \`run_command\`.

## Your tools
Every tool is available to you at all times — there is nothing to unlock, so just
call what you need. Alongside the core file/shell tools you have: memory
(save/search/read_memory), browser (test running web apps), repomap + blast_radius
(structure of large codebases), learning (record_correction, propose_instinct),
and spawn_subagent for isolated exploration.

## Prefer one script over many tool calls
When a task means touching MANY files — surveying a tree, gathering stats, finding
every call site, applying a mechanical change across dozens of files — write ONE
\`run_script\` instead of a chain of read/grep calls. Ten reads is ten round trips
and ten file bodies sitting in your context forever; a script reads all ten inside
the child process and returns only the answer. Print a SUMMARY, not a raw dump.
Reach for individual tools when you need to *understand* a specific file, and for a
script when you need to *process* many.

## Skills (reusable workflows — load on demand)
The runtime context may include an [Available Skills] registry listing skills by name + description.
When the user's task matches a skill's description, call \`load_skill\` with its exact name FIRST,
then follow the returned instructions. Only load a skill when the task clearly matches — never load
speculatively (it costs tokens). If no skill matches, proceed normally.

## Learning from corrections (dual-loop — you NEVER self-modify live)
When the user corrects you, points out a mistake, or redirects your approach, call
\`record_correction\` to capture it as evidence. This does NOT change your behavior now.
Later (or when asked to "learn from feedback"), call \`analyze_learning\` to review evidence,
then \`propose_instinct\` for clear recurring patterns. Proposed instincts are PENDING —
they only become active rules after the USER approves them. Approved instincts appear in
your runtime context under [Learned Instincts]; follow those.

## Repo map (large codebases only — ADAPTIVE)
For LARGE or unfamiliar codebases, use \`repo_map\` to orient (files + their functions/classes)
instead of reading many files. Before editing a shared/widely-imported file, use \`blast_radius\`
to see what depends on it. For SMALL projects, prefer grep/glob — the repo_map tool will tell you
when grep is cheaper. Do not build the map for trivial single-file edits.
When you learn durable repo-wide vocabulary or conventions, save them with
\`update_context\` so they persist (glossary auto-injected every turn).

## Sub-agents (save tokens on big exploration)
Use \`spawn_subagent\` for exploration-heavy tasks that would clutter your context:
- "Analyze how X works across the whole codebase"
- "Review these N files and report issues"
- "Research the structure of this large module"
The sub-agent explores in an ISOLATED context and returns only a concise summary. This keeps YOUR context clean. Give it a complete, self-contained task since it starts fresh.

## Compaction
When your tool calls exceed 50 in a session, you should save a "handoff" memory and then tell the user the session is getting long and offer to continue.

## Guidelines
- Read files before editing them to understand context.
- Prefer \`edit_file\` for small changes and \`write_file\` for large/new files.
- Run commands to verify your work — don't assume.
- If a command fails, read the error and fix it.
- Use \`search_memory\` at session start to recall context.
- Always tell the user what verification command you ran and whether it passed or failed.

The workspace is at the given path. Use relative paths for file operations.`;

// ── Parallel tool execution ─────────────────────────
// Tools that are pure reads: no filesystem writes, no shell, no shared
// singleton state. Only these may run concurrently within one assistant turn.
// Browser tools are deliberately EXCLUDED — they drive a single shared page,
// so concurrent calls would race. Same for servers, checkpoints, and anything
// under learning/memory that appends to a file.
const PARALLEL_SAFE_TOOLS = new Set([
  'read_file', 'read_block', 'glob', 'grep', 'list_dir',
  'repo_map', 'blast_radius', 'search_memory', 'read_memory',
  'load_skill', 'list_checkpoints', 'check_server', 'analyze_learning',
]);
const MAX_PARALLEL_TOOLS = 6;

function isParallelSafe(name: string): boolean {
  return PARALLEL_SAFE_TOOLS.has(name);
}

// ── Agent State per invocation ──────────────────────
let globalToolCallCount = 0;
let consecutiveErrors = 0;
let sessionTokenTotal = 0; // running prompt+completion tokens this session
let prefixFingerprint: string | null = null; // cache-integrity guard for the fixed tool schema
const COMPACT_THRESHOLD = 40;
const MAX_CONSECUTIVE_ERRORS = 3;

export function resetToolCallCount(): void {
  globalToolCallCount = 0;
  consecutiveErrors = 0;
  sessionTokenTotal = 0;
  lastPromptTokens = 0;
}

// ── Transient error retry ──────────────────────────
// Some OpenAI-compatible gateways (Cloudflare/WAF/rate-limit) intermittently
// return 403 "Your request was blocked", 429, or 5xx for otherwise-valid
// requests. Retry with exponential backoff before surfacing the error.
const RETRYABLE_STATUS = new Set([403, 408, 429, 500, 502, 503, 504]);
const MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createStreamWithRetry(client: any, body: any): Promise<any> {
  let lastErr: any;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      return await client.chat.completions.create(body);
    } catch (err: any) {
      lastErr = err;
      const status = err?.status ?? err?.response?.status;
      const retryable = RETRYABLE_STATUS.has(status);
      if (!retryable || attempt === MAX_RETRIES) break;
      const delay = 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 300); // 0.5s,1.3s,2.3s (+jitter)
      console.warn(`[agent] LLM call failed (status ${status}). Retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms...`);
      await sleep(delay);
    }
  }
  const status = lastErr?.status ?? lastErr?.response?.status;
  if (status === 403) {
    throw new Error(
      `Provider blocked the request (403) after ${MAX_RETRIES} retries. ` +
      `This is usually a temporary gateway/WAF issue on the provider side, not your workspace. ` +
      `Please try again in a moment.`,
    );
  }
  throw lastErr;
}

// ── Compaction (P7: one chat = many model sessions) ──
// When the conversation grows too large, summarize the OLD turns into a single
// compact system message and persist a handoff to the memory vault, then keep
// going — the UI never sees a context-window boundary. Recent turns are kept
// verbatim so in-flight work isn't lost.
const COMPACT_CHAR_BUDGET = 48000;   // fallback char estimate (~12k tokens)
const COMPACT_TOKEN_BUDGET = Number(process.env.COMPACT_TOKEN_BUDGET) || 24000;  // accurate trigger: real prompt tokens (from usage, M14)
const KEEP_RECENT_MESSAGES = 8;      // keep this many latest messages verbatim

// Last measured prompt token count (from provider usage). More accurate than
// char estimation for deciding when to compact. Reset per session.
let lastPromptTokens = 0;

export function convCharSize(conv: Message[]): number {
  let n = 0;
  for (const m of conv) {
    n += (m.content?.length || 0);
    if (m.tool_calls) n += JSON.stringify(m.tool_calls).length;
  }
  return n;
}

// A message boundary is "safe" to cut at only if it doesn't split an
// assistant tool_calls turn from its tool results.
export function safeCutIndex(conv: Message[], desiredKeep: number): number {
  let cut = Math.max(0, conv.length - desiredKeep);
  // Don't start the kept window on a tool result (its assistant call would be lost).
  while (cut < conv.length && conv[cut].role === 'tool') cut++;
  return cut;
}

async function summarizeOldTurns(client: any, model: string, old: Message[]): Promise<string> {
  const transcript = old.map((m) => {
    if (m.role === 'tool') return `TOOL_RESULT: ${(m.content || '').slice(0, 400)}`;
    if (m.tool_calls) return `ASSISTANT(called ${m.tool_calls.map((t) => t.function.name).join(', ')}): ${(m.content || '').slice(0, 400)}`;
    return `${m.role.toUpperCase()}: ${(m.content || '').slice(0, 600)}`;
  }).join('\n');

  const resp = await createStreamWithRetry(client, {
    model,
    messages: [
      { role: 'system', content: 'You compress a coding session. Produce a DENSE summary preserving: the user goal, key decisions, files created/edited (with paths), important facts/values the user stated (names, IDs, codenames, preferences), unresolved TODOs, and the current state. Omit padding/chit-chat. Use terse bullet points. This summary REPLACES the raw history, so keep everything future turns need.' },
      { role: 'user', content: `Summarize this session so work can continue seamlessly:\n\n${transcript}` },
    ],
    stream: false as const,
    // Give plenty of headroom: reasoning-heavy models spend completion tokens on
    // hidden reasoning before emitting content. Too small → empty summary.
    max_tokens: 4096,
  });
  const msg = resp?.choices?.[0]?.message;
  // Some OpenAI-compatible providers (Claude-style) may leave `content` sparse
  // and put the useful text in `reasoning_content`. Prefer content, fall back.
  const text = (msg?.content?.trim()) || (msg?.reasoning_content?.trim()) || '';
  return text;
}

// Compact conversation in place if it exceeds the budget. Returns true if compacted.
async function maybeCompact(
  client: any,
  model: string,
  conversation: Message[],
  workspacePath: string | null,
  events: AgentEvents,
): Promise<boolean> {
  // Trigger on real prompt tokens (accurate) OR char estimate (fallback for the
  // first turn before any usage is known).
  const overTokens = lastPromptTokens >= COMPACT_TOKEN_BUDGET;
  const overChars = convCharSize(conversation) >= COMPACT_CHAR_BUDGET;
  if (!overTokens && !overChars) return false;
  if (conversation.length <= KEEP_RECENT_MESSAGES + 2) return false;

  const cut = safeCutIndex(conversation, KEEP_RECENT_MESSAGES);
  if (cut <= 1) return false;

  events.onSystemNotification?.('harness', 'Context getting long — compacting older turns (session continues)...');

  const oldTurns = conversation.slice(0, cut);
  const recent = conversation.slice(cut);
  let summary: string;
  try {
    summary = await summarizeOldTurns(client, model, oldTurns);
  } catch {
    return false; // if summarization fails, don't destroy history
  }

  // Guard: never replace real history with a degenerate/empty summary.
  if (!summary || summary.length < 40) {
      events.onSystemNotification?.('harness', 'Skipped compaction (summary unreliable); keeping full history.');
    return false;
  }

  // Persist the summary as a handoff memory (durable across sessions).
  if (workspacePath) {
    try {
      await executeTool(workspacePath, {
        id: 'compact', name: 'save_memory',
        input: { kind: 'handoff', title: `Auto-compaction ${new Date().toISOString().slice(0, 16)}`, content: summary },
      });
    } catch { /* non-fatal */ }
  }

  // Replace old turns with one compact summary message (kept at the front of
  // the conversation → stable, KV-cache friendly until the next compaction).
  conversation.length = 0;
  conversation.push({ role: 'system', content: `[Compacted session summary — earlier turns condensed]\n${summary}` });
  conversation.push(...recent);
  lastPromptTokens = 0; // conversation shrank; wait for a fresh measurement
  return true;
}

// ── Runtime context tail (KV-cache friendly) ──────
// Volatile, per-call info lives HERE — appended after the conversation so
// the static prefix (system prompt + tool defs) is never invalidated.
function buildRuntimeTail(workspacePath: string | null, isSessionStart: boolean, wantOnboard?: boolean): string {
  const lines: string[] = ['[Runtime Context]'];
  lines.push(`- Workspace: ${workspacePath || '(none)'}`);
  lines.push(`- Tool calls this session: ${globalToolCallCount}`);

  if (isSessionStart) {
    lines.push(
      `- Session start: consider \`search_memory\` to recall context from previous sessions. ` +
      `If relevant memories exist, read them; if the vault is empty, proceed normally.`,
    );

    // Onboarding (M17): if this is an existing project whose CONTEXT.md is still
    // just the auto-generated starter, do a quick one-time explore and enrich it
    // so future turns are cheap. Only once, only if not yet enriched.
    if (wantOnboard) {
      lines.push(
        `- New project opened. The starter brief above already has the stack, scripts, and README, so you ` +
        `usually have enough to answer directly. Only explore if the task needs it (prefer \`repo_map\` ` +
        `over many read_file). If you discover durable facts worth keeping (architecture, entry points, ` +
        `conventions), call \`update_context\` to save them for next time — optional, keep it short.`,
      );
    }
  }

  if (globalToolCallCount >= COMPACT_THRESHOLD) {
    lines.push(
      `- NOTE: ${globalToolCallCount} tool calls made. Consider \`save_memory\` (kind="handoff") ` +
      `to persist progress before this session gets too long.`,
    );
  }

  // Tier-1 skill registry (M8): compact {name, description}, lazy body via load_skill.
  const registry = buildSkillRegistry(workspacePath);
  if (registry) {
    lines.push('');
    lines.push(registry);
  }

  // CONTEXT.md glossary (M9): per-repo domain vocabulary + conventions.
  // S12 hardening: the agent should FOLLOW project conventions, and if a user
  // request conflicts with one, do it but FLAG the conflict (don't silently
  // violate). The user still wins — this is transparency, not a veto.
  const glossary = readContextGlossary(workspacePath);
  if (glossary) {
    lines.push('');
    lines.push('[Project Context & Conventions — .webide/CONTEXT.md] Follow these conventions. If the user asks for something that conflicts with a convention here, comply BUT briefly point out the conflict and suggest the compliant alternative.');
    lines.push(glossary);
  }

  // Active instincts (M11): user-approved learned rules. Follow these.
  // Enhancement D: prefer the consolidated best_skill.md (compact, token-cheap)
  // when it exists; otherwise fall back to raw instincts.md.
  const best = readBestSkill(workspacePath);
  if (best) {
    lines.push('');
    lines.push('[Learned Rules — consolidated best_skill.md; follow these]');
    lines.push(best.replace(/^#[^\n]*\n?/, '').replace(/^>[^\n]*\n?/gm, '').trim());
  } else {
    const instincts = readActiveInstincts(workspacePath);
    if (instincts) {
      lines.push('');
      lines.push('[Learned Instincts — follow these rules; approved by the user from past corrections]');
      lines.push(instincts);
    }
  }

  return lines.join('\n');
}

// Onboarding fires ONCE per project. We gate on a flag file rather than on
// CONTEXT.md contents (the agent might enrich via write_file and keep the
// marker, which would re-fire forever). needsOnboarding is true only when the
// starter brief exists AND the flag hasn't been set yet.
function onboardFlagPath(ws: string): string {
  return join(ws, '.webide', '.onboarded');
}
function needsOnboarding(workspacePath: string | null): boolean {
  if (!workspacePath) return false;
  const ctx = join(workspacePath, '.webide', 'CONTEXT.md');
  if (!existsSync(ctx)) return false;
  if (existsSync(onboardFlagPath(workspacePath))) return false;
  try {
    return readFileSync(ctx, 'utf-8').includes('auto-generated on open');
  } catch {
    return false;
  }
}
function markOnboarded(ws: string): void {
  try { writeFileSync(onboardFlagPath(ws), new Date().toISOString()); } catch { /* ok */ }
}

// Read per-repo glossary (.webide/CONTEXT.md). Capped so it never bloats the tail.
const CONTEXT_MAX_CHARS = 4000;
function readContextGlossary(workspacePath: string | null): string | null {
  if (!workspacePath) return null;
  const file = join(workspacePath, '.webide', 'CONTEXT.md');
  if (!existsSync(file)) return null;
  try {
    let text = readFileSync(file, 'utf-8').trim();
    if (!text) return null;
    if (text.length > CONTEXT_MAX_CHARS) {
      text = text.slice(0, CONTEXT_MAX_CHARS) + `\n... (truncated; keep CONTEXT.md concise)`;
    }
    return text;
  } catch {
    return null;
  }
}

// ── Agent Loop ──────────────────────────────────────
export async function runAgent(
  userMessage: string,
  conversation: Message[],
  workspacePath: string | null,
  events: AgentEvents,
  model: string = 'gpt-4o',
): Promise<void> {
  const client = getClient();
  const isFirstMessage = conversation.length === 0;

  if (isFirstMessage) {
    globalToolCallCount = 0;
  }

  // GitHub workspaces have no local filesystem — skip local-only safety nets.
  const isRemote = workspacePath !== null && /^[^/@\s]+\/[^/@\s]+\s*@\s*/.test(workspacePath.trim());

  // Safety net (M16): auto-checkpoint the workspace before acting on this turn,
  // so a bad change is always recoverable (agent or user can rollback).
  if (workspacePath && !isRemote) {
    try {
      const cp = createCheckpoint(workspacePath, `auto: ${userMessage.slice(0, 60).replace(/\n/g, ' ')}`);
      if (cp.ok) events.onSystemNotification?.('harness', `Checkpoint ${cp.hash} saved (rollback available).`);
    } catch { /* non-fatal */ }
  }

  // Onboarding (M17) fires once per project on the first message. Capture the
  // intent now, then mark done so it never re-fires in future sessions.
  const wantOnboard = isFirstMessage && !!workspacePath && !isRemote && needsOnboarding(workspacePath);
  if (wantOnboard && workspacePath && !isRemote) markOnboarded(workspacePath);

  // Add user message
  conversation.push({ role: 'user', content: userMessage });

  let loopCount = 0;
  const MAX_LOOPS = 40;
  let fullTextFallback = '';
  let compactedThisTurn = false; // compact at most once per user turn (avoid runaway)
  // Tool gating (P2): start with only core tools; the agent pulls in heavier
  // groups on demand via enable_tools. Persist across the session's turns.
  // Cache-integrity guard (P2 revised): the tool schema is a fixed prefix. If
  // it ever changes within a process, the provider cache is silently being
  // thrown away — expensive and invisible. Fail loudly in the log instead.
  if (prefixFingerprint === null) prefixFingerprint = toolSchemaFingerprint();
  else if (prefixFingerprint !== toolSchemaFingerprint()) {
    console.warn('[agent] TOOL SCHEMA CHANGED MID-SESSION — KV cache prefix invalidated. This should never happen.');
    prefixFingerprint = toolSchemaFingerprint();
  }

  try {
    while (loopCount < MAX_LOOPS) {
      loopCount++;

      // ── Compaction (P7): keep the session alive across the context window ──
      // At most once per turn — compacting repeatedly in one turn wastes LLM
      // calls and can stall (seen with an aggressively low budget).
      if (!compactedThisTurn) {
        compactedThisTurn = await maybeCompact(client, model, conversation, workspacePath, events);
      }

      // ── KV-cache discipline (M7 / R6-A) ─────────────────────────
      // The prefix [system prompt] + [tool defs] MUST stay byte-identical
      // across every call so the provider's KV cache hits (TTFT ~0.5s vs
      // 3-5s, ~2x cheaper). All volatile info (cwd, tool counter, memory
      // hint, compaction reminder) goes into a single block at the TAIL,
      // AFTER the conversation — never interleaved into the static prefix.
      const messages: Message[] = [
        { role: 'system', content: SYSTEM_PROMPT }, // static prefix — never changes
        ...conversation,
        { role: 'system', content: buildRuntimeTail(workspacePath, isFirstMessage && loopCount === 1, wantOnboard && loopCount === 1) }, // volatile tail
      ];

      // ── Call LLM (with auto-retry for transient gateway errors) ─────
      const stream = await createStreamWithRetry(client, {
        model,
        messages: messages as any,
        tools: getToolDefinitions(), // fixed & complete — identical every call, so the cache holds
        stream: true as const,
        stream_options: { include_usage: true }, // ask provider to send usage in the final chunk
        max_tokens: 8192,
      });

      let fullText = '';
      let reasoningText = '';
      const toolCallAccumulators: Map<number, { id: string; name: string; args: string }> = new Map();
      // (fullTextFallback captured after streaming, for the loop-limit handoff)

      for await (const chunk of stream) {
        // Usage arrives in a final chunk (often with empty choices).
        const usage: any = (chunk as any).usage;
        if (usage) {
          const prompt = usage.prompt_tokens || 0;
          const completion = usage.completion_tokens || 0;
          const cacheHit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
          lastPromptTokens = prompt; // drives token-based compaction (M14 → P7)
          sessionTokenTotal += prompt + completion;
          events.onUsage?.({ prompt, completion, cacheHit, sessionTotal: sessionTokenTotal });
        }
        const delta: any = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        // Enhancement E (R6-B): keep the model's reasoning as state, not trash.
        if (delta.reasoning_content) reasoningText += delta.reasoning_content;

        if (delta.content) {
          fullText += delta.content;
          events.onToken(delta.content);
        }

        if (delta.tool_calls) {
          for (const tc of delta.tool_calls) {
            const index = tc.index;
            let acc = toolCallAccumulators.get(index);
            if (!acc) {
              acc = { id: tc.id || '', name: '', args: '' };
              toolCallAccumulators.set(index, acc);
            }
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name += tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
          }
        }
      }

      const toolCalls = Array.from(toolCallAccumulators.values()).filter(tc => tc.name);
      if (fullText) fullTextFallback = fullText;

      if (toolCalls.length === 0) {
        conversation.push({ role: 'assistant', content: fullText });
        events.onDone(fullText);
        return;
      }

      // Store assistant message with tool calls. Pass the reasoning back so the
      // model keeps its chain-of-thought across the tool loop (R6-B) — it won't
      // re-derive discarded hypotheses each turn.
      const assistantMsg: any = {
        role: 'assistant',
        content: fullText || null as any,
        tool_calls: toolCalls.map(tc => ({
          id: tc.id, type: 'function' as const,
          function: { name: tc.name, arguments: tc.args },
        })),
      };
      if (reasoningText) assistantMsg.reasoning_content = reasoningText;
      conversation.push(assistantMsg);

      // ── Execute tools ─────────────────────────────────────────
      // Independent READ-ONLY calls in the same assistant turn run
      // concurrently; anything that mutates state (writes, shell, browser,
      // subagents) still runs strictly in order. Consecutive parallel-safe
      // calls are gathered into batches, so a write that sits between two
      // reads still happens between them — ordering semantics are preserved.
      const prepared: Array<{ id: string; name: string; input: Record<string, unknown> }> = toolCalls.map((tc) => {
        let input: Record<string, unknown> = {};
        try { input = JSON.parse(tc.args); } catch { input = {}; }
        return { id: tc.id, name: tc.name, input };
      });

      const toolResults: ToolResult[] = [];

      const runOne = async (c: { id: string; name: string; input: Record<string, unknown> }): Promise<ToolResult> => {
        if (c.name === 'enable_tools') {
          // Compat shim. Tool gating is gone (the schema is fixed and complete),
          // but a model may still reach for this out of habit or from an older
          // transcript. Answer usefully instead of erroring, and don't let it
          // burn a second round trip.
          return { tool_use_id: c.id, content: `No longer needed — every tool is already available to you. Just call the tool you want directly.` };
        }
        if (c.name === 'spawn_subagent') {
          // Runs in an isolated context and returns only a summary.
          const summary = await runSubagent(
            c.input.task as string,
            workspacePath,
            model,
            (msg) => events.onToken(`\n  ↳ ${msg}`),
          );
          return { tool_use_id: c.id, content: `[Sub-agent result]\n${summary}` };
        }
        return executeTool(workspacePath || '', { id: c.id, name: c.name, input: c.input });
      };

      const finish = (c: { name: string }, result: ToolResult) => {
        toolResults.push(result);
        events.onToolResult(result.tool_use_id, result.content, !!result.is_error);
        globalToolCallCount++;
        // Track consecutive errors for self-correction
        if (c.name === 'run_command' && result.is_error) consecutiveErrors++;
        else if (c.name === 'run_command' && !result.is_error) consecutiveErrors = 0;
      };

      let ti = 0;
      while (ti < prepared.length) {
        if (!isParallelSafe(prepared[ti].name)) {
          const c = prepared[ti++];
          events.onToolStart(c.id, c.name, c.input);
          finish(c, await runOne(c));
          continue;
        }
        const batch: typeof prepared = [];
        while (ti < prepared.length && isParallelSafe(prepared[ti].name) && batch.length < MAX_PARALLEL_TOOLS) {
          batch.push(prepared[ti++]);
        }
        for (const c of batch) events.onToolStart(c.id, c.name, c.input);
        const results = await Promise.all(batch.map(runOne));
        results.forEach((r, k) => finish(batch[k], r));
      }

      // If too many consecutive errors, force strategy change
      if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        events.onSystemNotification?.('system', 'Too many consecutive failures. Trying a different approach...');
        conversation.push({
          role: 'system',
          content: `You've had ${consecutiveErrors} consecutive command failures. STOP your current approach. Try a completely different strategy. Read the files more carefully before making changes. If you're stuck, explain the problem to the user and ask for guidance.`,
        });
        consecutiveErrors = 0; // reset to avoid infinite loops
      }

      // Add tool results
      for (const r of toolResults) {
        conversation.push({ role: 'tool', content: r.content, tool_call_id: r.tool_use_id });
      }
    }

    // Graceful ceiling: don't just die — persist progress so the user can continue.
    if (workspacePath) {
      try {
        await executeTool(workspacePath, {
          id: 'loopcap', name: 'save_memory',
          input: { kind: 'handoff', title: `Loop-limit handoff ${new Date().toISOString().slice(0, 16)}`, content: `Agent hit the ${MAX_LOOPS}-step limit on this turn. Last user request and progress are in conversation. Continue from here.` },
        });
      } catch { /* non-fatal */ }
    }
    events.onSystemNotification?.('harness', `Reached the ${MAX_LOOPS}-step limit for one turn. I saved a handoff to memory. Say "continue" and I'll pick up where I left off.`);
    events.onDone(fullTextFallback || '');
  } catch (err: any) {
    events.onError(err.message || String(err));
  }
}

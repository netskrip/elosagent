import { getClient } from './provider';
import { executeTool, ToolResult, getActiveToolDefinitions, toolGroupsHint, groupForTool, hasUnixShell } from './tools';
import { runSubagent } from './subagent';
import { buildSkillRegistry } from './skills';
import { readActiveInstincts, readBestSkill } from './learning';
import { createCheckpoint } from './checkpoint';
import { startTraceRun, appendTraceStep, finishTraceRun, hasTraces, lastRunDigest } from './trace';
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
  /** Called when the caller aborts an in-flight turn. */
  onStopped?: () => void;
  /** Lightweight progress notification while a delegated agent is running. */
  onSubagentProgress?: (toolName: string) => void;
  onUsage?: (usage: TokenUsage) => void;
  onSystemNotification?: (type: string, text: string) => void;
}

type Message = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: any;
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

## Tool groups (you start with core file/shell tools only)
To save tokens, only core tools are loaded by default. If a task needs more, call
\`enable_tools\` with the group first, then use them:
- memory — persist/recall context across sessions
- browser — test running web apps
- repomap — structural map + blast_radius (large codebases)
- learning — record corrections, propose instincts
- agents — spawn_subagent for isolated exploration
The runtime context lists which groups are still available.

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

// ── Agent State per invocation ──────────────────────
let globalToolCallCount = 0;
let consecutiveErrors = 0;
let sessionTokenTotal = 0; // running prompt+completion tokens this session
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
export const RETRYABLE_STATUS = new Set([403, 408, 429, 500, 502, 503, 504]);
export const MAX_RETRIES = 3;

/**
 * Errors that mean the ACCOUNT itself is out of credits / quota / billing —
 * retrying will never help (the user must top up or fix billing). These are
 * detected from the provider's error body and surfaced immediately instead of
 * being retried into a wall of identical failures.
 */
export function isExhaustedError(err: any): boolean {
  const message = [
    err?.message,
    err?.error?.message,
    err?.error,
    err?.body,
    err?.data,
  ].filter(Boolean).map((m) => String(m)).join(' ').toLowerCase();
  if (!message) return false;
  return (
    message.includes('insufficient_quota') ||
    message.includes('billing_not_active') ||
    message.includes('billing has not been') ||
    message.includes('you exceeded your current quota') ||
    message.includes('quota exceeded') ||
    message.includes('insufficient quota') ||
    message.includes('out of credits') ||
    message.includes('no credits') ||
    message.includes('payment required') ||
    message.includes('account suspended') ||
    message.includes('billing issue')
  );
}

/** Providers report the code on the SDK error or on a raw response. Read both. */
export function statusOf(err: any): number | undefined {
  return err?.status ?? err?.response?.status;
}

/**
 * Back-off before retry `attempt` (0-based): 0.5s, 1s, 2s plus up to 300ms of
 * jitter so a fleet of clients does not resynchronise onto the same retry tick.
 * Jitter is injected rather than read from Math.random so it can be pinned.
 */
export function computeRetryDelay(attempt: number, rand: () => number = Math.random): number {
  return 500 * Math.pow(2, attempt) + Math.floor(rand() * 300);
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Seams for the retry loop. Production passes nothing and keeps the real clock,
 * real jitter and real console; tests inject so the suite runs in milliseconds
 * and the back-off schedule is observable instead of guessed at.
 */
export interface RetryDeps {
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  randomFn?: () => number;
  warn?: (message: string) => void;
}

export async function createStreamWithRetry(
  client: any,
  body: any,
  signal?: AbortSignal,
  deps: RetryDeps = {},
): Promise<any> {
  const sleepFn = deps.sleepFn ?? sleep;
  const randomFn = deps.randomFn ?? Math.random;
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  let lastErr: any;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    try {
      return await client.chat.completions.create(body, signal ? { signal } : undefined);
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      lastErr = err;
      const status = statusOf(err);
      // Quota/billing errors are NOT transient — never retry them, surface now.
      if (isExhaustedError(err)) {
        throw new Error(
          `Provider account has no credits / quota left (${status || 'error'}). ` +
          `This is a billing issue on the provider side — top up or fix billing, then try again.`,
        );
      }
      const retryable = RETRYABLE_STATUS.has(status as number);
      if (!retryable || attempt === MAX_RETRIES) break;
      const delay = computeRetryDelay(attempt, randomFn); // 0.5s,1s,2s (+jitter)
      warn(`[agent] LLM call failed (status ${status}). Retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms...`);
      await sleepFn(delay, signal);
    }
  }
  const status = statusOf(lastErr);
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
function buildRuntimeTail(workspacePath: string | null, isSessionStart: boolean, enabledGroups?: Set<string>, wantOnboard?: boolean): string {
  const lines: string[] = ['[Runtime Context]'];
  lines.push(`- Workspace: ${workspacePath || '(none)'}`);
  lines.push(`- Tool calls this session: ${globalToolCallCount}`);

  // Tool gating (P2): tell the agent which heavier tool groups it can pull in.
  if (enabledGroups) {
    const hint = toolGroupsHint(enabledGroups);
    if (hint) lines.push(`- ${hint}`);
  }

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

  // Loop observability: a compact digest of the LAST completed run. Like memory
  // but for loop state — lets the model continue where a previous run stopped
  // (what was tried, what errored) without re-reading the whole conversation.
  if (workspacePath && !/^[^/@\s]+\/[^/@\s]+\s*@\s*/.test(workspacePath.trim()) && hasTraces(workspacePath)) {
    const digest = lastRunDigest(workspacePath);
    if (digest) {
      lines.push('');
      lines.push(digest);
    }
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

/**
 * Repair persisted OpenAI chat history in place before it is sent back to a
 * provider. A tool result is only legal immediately after the assistant turn
 * that requested its ID. Interrupted writes can otherwise leave orphaned tool
 * messages (or a partial tool-call batch) that makes every later request fail.
 */
export function repairConversation(conversation: any[]): void {
  const repaired: Message[] = [];
  for (let i = 0; i < conversation.length; i++) {
    const raw = conversation[i];
    if (!raw || !['system', 'user', 'assistant', 'tool'].includes(raw.role)) continue;
    if (raw.role === 'tool') continue; // orphan unless consumed below

    if (raw.role !== 'assistant' || !Array.isArray(raw.tool_calls) || raw.tool_calls.length === 0) {
      // Content can legitimately be a multimodal user array or null on an
      // assistant tool-call turn. Conversation repair must not rewrite it.
      repaired.push({ ...raw });
      continue;
    }

    const calls = raw.tool_calls.filter((call: any) =>
      call && typeof call.id === 'string' && call.id &&
      call.type === 'function' && typeof call.function?.name === 'string' && call.function.name &&
      typeof call.function?.arguments === 'string',
    );
    if (calls.length !== raw.tool_calls.length) continue;

    const results: any[] = [];
    let j = i + 1;
    while (j < conversation.length && conversation[j]?.role === 'tool') {
      const result = conversation[j];
      if (typeof result.tool_call_id !== 'string' || typeof result.content !== 'string') break;
      results.push(result);
      j++;
    }
    const expected = new Set(calls.map((call: any) => call.id));
    const received = new Set(results.map(result => result.tool_call_id));
    // Keep only a complete one-to-one batch. Partial batches cannot be repaired
    // without inventing tool outputs, so dropping them is safer than replaying.
    if (results.length !== calls.length || received.size !== calls.length || [...expected].some(id => !received.has(id))) {
      i = j - 1;
      continue;
    }
    repaired.push({ ...raw, tool_calls: calls });
    repaired.push(...results.map(result => ({ ...result, content: result.content })));
    i = j - 1;
  }
  conversation.splice(0, conversation.length, ...repaired);
}

// ── Agent Loop ──────────────────────────────────────
export async function runAgent(
  userMessage: string,
  conversation: Message[],
  workspacePath: string | null,
  events: AgentEvents,
  model: string = 'gpt-4o',
  signal?: AbortSignal,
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

  // Loop observability: record this run as a JSONL trace (local workspaces).
  // This is the raw "loop engineering" data — steps, tokens, errors, outcome —
  // surfaced in the Trace panel and summarized into the runtime tail.
  const traceRun = workspacePath && !isRemote ? startTraceRun(workspacePath, model, userMessage) : null;
  const traceStep = (step: Parameters<typeof appendTraceStep>[2]) => {
    if (traceRun && workspacePath) appendTraceStep(workspacePath, traceRun.id, step);
  };
  const traceFinish = (outcome: { status: 'done' | 'error' | 'stopped'; error?: string }) => {
    if (traceRun && workspacePath) finishTraceRun(workspacePath, traceRun.id, outcome);
  };

  // Add user message
  conversation.push({ role: 'user', content: userMessage });

  let loopCount = 0;
  const MAX_LOOPS = 40;
  let fullTextFallback = '';
  let compactedThisTurn = false; // compact at most once per user turn (avoid runaway)
  let emptyResponseRetries = 0; // auto-retry an empty model turn up to N times
  const MAX_EMPTY_RETRIES = 3;
  // Tool gating (P2): start with only core tools; the agent pulls in heavier
  // groups on demand via enable_tools. Persist across the session's turns.
  const enabledGroups: Set<string> = (conversation as any).__enabledGroups || new Set<string>();
  (conversation as any).__enabledGroups = enabledGroups;

  try {
    while (loopCount < MAX_LOOPS) {
      if (signal?.aborted) { events.onStopped?.(); return; }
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
        { role: 'system', content: buildRuntimeTail(workspacePath, isFirstMessage && loopCount === 1, enabledGroups, wantOnboard && loopCount === 1) }, // volatile tail
      ];

      // ── Call LLM (with auto-retry for transient gateway errors) ─────
      const stream = await createStreamWithRetry(client, {
        model,
        messages: messages as any,
        tools: getActiveToolDefinitions(enabledGroups), // gated: core + enabled groups (P2)
        stream: true as const,
        stream_options: { include_usage: true }, // ask provider to send usage in the final chunk
        max_tokens: 8192,
      }, signal);

      let fullText = '';
      let reasoningText = '';
      const toolCallAccumulators: Map<number, { id: string; name: string; args: string }> = new Map();
      // (fullTextFallback captured after streaming, for the loop-limit handoff)

      for await (const chunk of stream) {
        if (signal?.aborted) { events.onStopped?.(); return; }
        // Usage arrives in a final chunk (often with empty choices).
        const usage: any = (chunk as any).usage;
        if (usage) {
          const prompt = usage.prompt_tokens || 0;
          const completion = usage.completion_tokens || 0;
          const cacheHit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0;
          lastPromptTokens = prompt; // drives token-based compaction (M14 → P7)
          sessionTokenTotal += prompt + completion;
          events.onUsage?.({ prompt, completion, cacheHit, sessionTotal: sessionTokenTotal });
          traceStep({ kind: 'llm', name: 'llm_call', detail: `prompt ${prompt} · completion ${completion}${cacheHit ? ` · cached ${cacheHit}` : ''}`, tokensIn: prompt, tokensOut: completion, cachedTokens: cacheHit });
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
        // Degenerate case: the model produced NO answer text and NO tool call
        // (often spent the whole turn on hidden reasoning and hit max_tokens).
        // Auto-retry with a nudge up to N times — an exhausted/billing error
        // would already have thrown in createStreamWithRetry, so if we're here
        // the provider is healthy and a retry is worth it.
        if (!fullText && emptyResponseRetries < MAX_EMPTY_RETRIES) {
          emptyResponseRetries++;
          traceStep({ kind: 'system', name: 'empty_response', detail: `Empty model turn — auto-retry ${emptyResponseRetries}/${MAX_EMPTY_RETRIES}` });
          conversation.push({
            role: 'system',
            content: 'Your previous response contained no visible text and no tool call. This usually means you ran out of output tokens while reasoning. Now, respond to the user\'s request: give a concise status update and either proceed with concrete tool calls toward the goal, or ask a clarifying question. Do NOT repeat your reasoning.',
          });
          continue; // loop again — the nudge message is now in the conversation
        }
        if (!fullText) {
          // All retries exhausted — tell the user plainly instead of an empty done.
          traceStep({ kind: 'error', name: 'empty_response', detail: `Model produced no output after ${MAX_EMPTY_RETRIES} retries`, isError: true });
          traceFinish({ status: 'error', error: 'Model produced no output after retries' });
          conversation.push({ role: 'assistant', content: fullText });
          events.onError('The model produced no visible output after several attempts. This can happen when it keeps hitting its output token limit while reasoning — try a model with a larger output window, or rephrase the request.');
          return;
        }
        traceStep({ kind: 'done', name: 'done', detail: fullText.slice(0, 200) });
        traceFinish({ status: 'done' });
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

      // Execute tools
      const toolResults: ToolResult[] = [];
      for (const tc of toolCalls) {
        if (signal?.aborted) { events.onStopped?.(); return; }
        let parsedInput: Record<string, unknown> = {};
        try { parsedInput = JSON.parse(tc.args); } catch { parsedInput = {}; }

        events.onToolStart(tc.id, tc.name, parsedInput);

        let result: ToolResult;
        if (tc.name === 'enable_tools') {
          // Pull a tool group into scope for subsequent turns (P2).
          const group = String(parsedInput.group || '').trim();
          if (group && group in ({ memory:1, browser:1, repomap:1, learning:1, agents:1 } as any)) {
            enabledGroups.add(group);
            result = { tool_use_id: tc.id, content: `Enabled "${group}" tools. They are now available.` };
          } else {
            result = { tool_use_id: tc.id, content: `Unknown group "${group}". Valid: memory, browser, repomap, learning, agents.`, is_error: true };
          }
        } else if (tc.name === 'spawn_subagent') {
          // Handle subagent specially — runs in isolated context, returns summary
          events.onSubagentProgress?.('spawn_subagent');
          const summary = await runSubagent(
            parsedInput.task as string,
            workspacePath,
            model,
            (msg) => events.onToken(`\n  ↳ ${msg}`),
          );
          result = { tool_use_id: tc.id, content: `[Sub-agent result]\n${summary}` };
        } else {
          // Safety net: if the model calls a gated tool by name, enable its group.
          const g = groupForTool(tc.name);
          if (g && g !== 'core') enabledGroups.add(g);
          result = await executeTool(workspacePath || '', {
            id: tc.id, name: tc.name, input: parsedInput,
          });
        }

        toolResults.push(result);
        events.onToolResult(result.tool_use_id, result.content, !!result.is_error);
        globalToolCallCount++;
        traceStep({
          kind: 'tool',
          name: tc.name,
          detail: `${String(tc.args).slice(0, 200)}${result.is_error ? ` → ${result.content.slice(0, 120)}` : ''}`,
          isError: !!result.is_error,
        });

        // Track consecutive errors for self-correction
        if (tc.name === 'run_command' && result.is_error) {
          consecutiveErrors++;
        } else if (tc.name === 'run_command' && !result.is_error) {
          consecutiveErrors = 0; // reset on success
        }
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
    traceStep({ kind: 'done', name: 'loop_limit', detail: `Reached ${MAX_LOOPS} steps; handoff saved` });
    traceFinish({ status: 'done' });
    events.onSystemNotification?.('harness', `Reached the ${MAX_LOOPS}-step limit for one turn. I saved a handoff to memory. Say "continue" and I'll pick up where I left off.`);
    events.onDone(fullTextFallback || '');
  } catch (err: any) {
    if (signal?.aborted || err?.name === 'AbortError') {
      traceStep({ kind: 'stop', name: 'stopped', detail: 'Aborted by caller' });
      traceFinish({ status: 'stopped' });
      events.onStopped?.();
      return;
    }
    traceStep({ kind: 'error', name: 'error', detail: (err?.message || String(err)).slice(0, 200), isError: true });
    traceFinish({ status: 'error', error: err?.message || String(err) });
    events.onError(err.message || String(err));
  }
}

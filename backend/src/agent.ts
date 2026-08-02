import { getClient, getActiveProvider, listProviders } from './provider';
import { executeTool, ToolResult, getActiveToolDefinitions, toolGroupsHint, groupForTool, hasUnixShell } from './tools';
import { runSubagent } from './subagent';
import { buildSkillRegistry } from './skills';
import { readActiveInstincts, readBestSkill } from './learning';
import { createCheckpoint } from './checkpoint';
import {
  classifyProviderError, decideRetry, describeFailure, formatRetryNotice,
  type Classification,
} from './llmerror';
import {
  detectProfile, runChecks, decideRepair, formatRepairFeedback, formatVerifySummary,
  type VerifyProfile,
} from './verify';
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

## Verify Gate (AUTOMATIC — you cannot finish a turn while it is red)
If this project defines test / build / typecheck scripts, they run AUTOMATICALLY after you
edit files and stop replying. You do not call them and you cannot skip them. If they fail,
the failures come back to you and you get a limited number of repair attempts before the
turn is handed back to the user.

Consequences you should plan around:
- Finishing with broken code is not an option any more, so prefer small verifiable steps.
- NEVER delete, skip or weaken a test, and never edit the check commands, to make the gate
  pass. That is treated as a failure of the change, not a success.
- You may still run the checks yourself while working — that is often faster than waiting
  for the gate — but you no longer need a final "let me verify" step just to be safe.

## Verification Loop (while you work)
After a file edit or write, verifying early is still the cheapest way to catch a mistake:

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

// ── Provider failure handling (M20) ────────────────
// Classification, back-off schedules and user-facing copy live in llmerror.ts
// (pure and fully tested). This file owns only the orchestration: sleep, abort,
// telling the user what is happening, and giving up in a useful way.
//
// The single most important rule here: a failure that will never succeed is not
// retried. Being out of credit is not a transient condition, and four polite
// retries against a dry account only delay the sentence "top up your account".

export { statusOf } from './llmerror';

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

/** Error thrown once retrying is pointless or exhausted. Carries the verdict. */
export class ProviderFailure extends Error {
  readonly classification: Classification;
  readonly userCanRetry: boolean;
  readonly attempts: number;
  constructor(message: string, classification: Classification, userCanRetry: boolean, attempts: number) {
    super(message);
    this.name = 'ProviderFailure';
    this.classification = classification;
    this.userCanRetry = userCanRetry;
    this.attempts = attempts;
  }
}

/** Names the active provider so a failure message can say who refused and what else is available. */
export function providerContext(): { providerName?: string; model?: string; otherProviders?: number } {
  try {
    const active = getActiveProvider();
    const total = listProviders().length;
    return {
      providerName: active?.name,
      model: active?.selectedModel,
      otherProviders: Math.max(0, total - 1),
    };
  } catch {
    return {}; // never let diagnostics break the error path
  }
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
  /** Shown to the user while a retry is pending — silence during a 30s wait reads as a hang. */
  onNotice?: (text: string) => void;
  /** Names the failure properly in the final message. */
  context?: { providerName?: string; model?: string; otherProviders?: number };
  now?: () => number;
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
  const now = deps.now ?? Date.now;

  let attempt = 0;
  let waited = 0;
  let last: Classification | undefined;

  for (;;) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
    try {
      return await client.chat.completions.create(body, signal ? { signal } : undefined);
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;

      const c = classifyProviderError(err, now());
      last = c;
      const decision = decideRetry(c, attempt, waited, randomFn);

      if (!decision.retry) {
        const advice = describeFailure(c, { ...deps.context, attempts: attempt, reason: decision.reason });
        warn(`[agent] provider failure (${c.kind}${c.status ? ` ${c.status}` : ''}) after ${attempt} retr${attempt === 1 ? 'y' : 'ies'}: ${c.providerMessage}`);
        throw new ProviderFailure(advice.message, c, advice.userCanRetry, attempt);
      }

      const notice = formatRetryNotice(c, attempt, decision.delayMs);
      warn(`[agent] ${notice}`);
      deps.onNotice?.(notice);

      await sleepFn(decision.delayMs, signal);
      waited += decision.delayMs;
      attempt++;
    }
  }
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
  force = false,
): Promise<boolean> {
  // Trigger on real prompt tokens (accurate) OR char estimate (fallback for the
  // first turn before any usage is known). `force` is the provider telling us
  // the prompt is too long — its opinion outranks our estimate, which was
  // evidently wrong or the request would not have been rejected.
  const overTokens = force || lastPromptTokens >= COMPACT_TOKEN_BUDGET;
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

  // Add user message
  conversation.push({ role: 'user', content: userMessage });

  let recoveredContextOverflow = false;
  let loopCount = 0;
  const MAX_LOOPS = 40;
  // ── Verify gate state (M19) ────────────────────────
  // Detected lazily: only a turn that actually edits files pays for detection.
  let verifyProfile: VerifyProfile | null = null;
  let verifyAttempts = 0;
  let lastVerifySignature: string | null = null;
  let mutatedThisTurn = false;
  const verifyDisabled = /^(off|0|false|no)$/i.test(process.env.ELOS_VERIFY || '');
  let fullTextFallback = '';
  let compactedThisTurn = false; // compact at most once per user turn (avoid runaway)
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

      // ── Call LLM (classified auto-retry, M20) ───────────────────────
      // Transient failures are retried with a back-off matched to the cause;
      // fatal ones (no credit, bad key, unknown model) fail immediately with an
      // instruction instead of a status code.
      let stream: any;
      try {
        stream = await createStreamWithRetry(client, {
          model,
          messages: messages as any,
          tools: getActiveToolDefinitions(enabledGroups), // gated: core + enabled groups (P2)
          stream: true as const,
          stream_options: { include_usage: true }, // ask provider to send usage in the final chunk
          max_tokens: 8192,
        }, signal, {
          onNotice: (text) => events.onSystemNotification?.('provider', text),
          context: providerContext(),
        });
      } catch (err: any) {
        // The prompt was too long for this model. Our own budget said otherwise,
        // so trust the provider, compact hard, and try once more — losing a turn
        // to a context wall when a summary would have saved it is a bad trade.
        if (err instanceof ProviderFailure && err.classification.kind === 'context_length' && !recoveredContextOverflow) {
          recoveredContextOverflow = true;
          events.onSystemNotification?.('provider', 'Prompt exceeded the model context — compacting and retrying once.');
          const didCompact = await maybeCompact(client, model, conversation, workspacePath, events, true);
          if (didCompact) { compactedThisTurn = true; continue; }
        }
        throw err;
      }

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

        // ── Verify gate (M19) ─────────────────────────
        // The model says it is done. Before we believe it, the project's own
        // checks get a veto. Zero tokens when green; on red the model gets the
        // trimmed failure and a bounded number of attempts to fix it.
        // Only turns that actually touched files are gated — a question about
        // the code should never trigger a test run.
        if (workspacePath && !isRemote && mutatedThisTurn && !verifyDisabled) {
          if (!verifyProfile) verifyProfile = detectProfile(workspacePath);

          if (verifyProfile.enabled) {
            events.onSystemNotification?.('verify', `Verifying (${verifyProfile.checks.map(c => c.id).join(' → ')})…`);
            const run = runChecks(workspacePath, verifyProfile);
            if (signal?.aborted) { events.onStopped?.(); return; }

            const decision = decideRepair(run, lastVerifySignature, verifyAttempts, verifyProfile.maxAttempts);
            lastVerifySignature = run.signature;
            events.onSystemNotification?.('verify', formatVerifySummary(run));

            if (decision.action === 'retry') {
              verifyAttempts = decision.attempt;
              // System role, not tool role: this is the harness speaking, and
              // it must not look like something the model chose to run.
              conversation.push({
                role: 'system',
                content: formatRepairFeedback(run, decision.attempt, verifyProfile.maxAttempts),
              });
              continue; // back into the loop — the model repairs, then we re-gate
            }

            if (decision.action === 'give_up') {
              const why = decision.reason === 'no_progress'
                ? 'the same failure repeated with no progress'
                : `${verifyProfile.maxAttempts} repair attempts were used`;
              events.onSystemNotification?.(
                'verify',
                `Stopped repairing — ${why}. The workspace is still red: restore a checkpoint or take it from here.`,
              );
              events.onDone(
                `${fullText}\n\n⚠️ **Verify gate is red** — ${why}. ${formatVerifySummary(run)}\n` +
                `Nothing was reverted; your checkpoint from the start of this turn is available under Restore.`,
              );
              return;
            }
          }
        }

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

        // A turn only faces the verify gate if it actually changed the code.
        // Read-only turns (questions, exploration) stay free.
        if ((tc.name === 'write_file' || tc.name === 'edit_file') && !result.is_error) {
          mutatedThisTurn = true;
        }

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
    events.onSystemNotification?.('harness', `Reached the ${MAX_LOOPS}-step limit for one turn. I saved a handoff to memory. Say "continue" and I'll pick up where I left off.`);
    events.onDone(fullTextFallback || '');
  } catch (err: any) {
    if (signal?.aborted || err?.name === 'AbortError') {
      events.onStopped?.();
      return;
    }
    events.onError(err.message || String(err));
  }
}

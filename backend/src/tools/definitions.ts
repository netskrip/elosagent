import type { ToolDefinition } from './types';

// ── Tool Definitions (OpenAI format) ────────────────
// Pure data: every tool the agent can call. Split out of the old monolithic
// tools.ts so the definitions can live independently of the executors.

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
      description: 'Get a structural overview of the codebase: files with their top-level functions/classes. Best for LARGE/unfamiliar projects to orient quickly without reading many files. Built lazily and cached.',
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
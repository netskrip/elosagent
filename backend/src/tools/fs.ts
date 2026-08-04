// File-system tool executors: read/write/edit/glob/grep/list_dir + the
// instant syntax check (M9). Extracted from the old monolithic tools.ts.
// These are the token-hungriest tools, so they carry the ranged-read and
// large-file guards that keep the agent's context lean (P3).

import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync, readdirSync, statSync, readFileSync } from 'fs';
import { join, relative, dirname } from 'path';
import { transform } from 'esbuild';
import type { ToolResult } from './types';

// ── Path safety ─────────────────────────────────────
export function safePath(ws: string, p: string): string {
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

export async function syntaxCheck(path: string, content: string): Promise<string | null> {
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

// Detect test files. Warn (not block) when the agent edits them — a common
// failure mode is "make the test green" by weakening/altering the test instead
// of fixing the code (test tampering, seen in S15). Tests are the spec.
export function isTestFile(path: string): boolean {
  const p = path.replace(/\\/g, '/').toLowerCase();
  return /(\.test\.|\.spec\.|__tests__\/|(^|\/)tests?\/|(^|\/)check\.[cm]?[jt]sx?$)/.test(p);
}
const TEST_EDIT_WARNING =
  `\n\n⚠️ You edited a TEST/spec file. Tests define the expected behavior — do NOT change them to make a ` +
  `failing test pass. If the test correctly describes the intended behavior, fix the SOURCE code instead. ` +
  `Only change a test if the requirement itself changed (and say so explicitly).`;

// Files bigger than this many lines are NOT dumped whole — the agent gets a
// head + a nudge to grep or read a specific range (offset/limit). Prevents
// wasting thousands of tokens reading a 5000-line file to change one line.
const READ_LARGE_FILE_LINES = 400;

export async function execReadFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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

  // Whole small file → return as-is.
  if (lines.length <= READ_LARGE_FILE_LINES) {
    return { tool_use_id: id, content };
  }

  // Large file → return a head + guidance instead of dumping everything.
  const head = lines.slice(0, READ_LARGE_FILE_LINES).map((l, i) => `${i + 1}: ${l}`).join('\n');
  return {
    tool_use_id: id,
    content:
      `${path} is large (${lines.length} lines). Showing first ${READ_LARGE_FILE_LINES} lines.\n` +
      `To find something specific, use \`grep\` for the symbol, then \`read_file\` with offset/limit to read that range. ` +
      `Avoid reading the whole file — it wastes tokens.\n\n${head}\n... (${lines.length - READ_LARGE_FILE_LINES} more lines)`,
  };
}

export async function execWriteFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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

export async function execEditFile(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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

export async function execGlob(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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
  if (all.length > 1000) {
    return { tool_use_id: id, content: all.slice(0, 1000).join('\n') + `\n... ${all.length - 1000} more` };
  }
  return { tool_use_id: id, content: all.join('\n') || '(empty)' };
}

export async function execGrep(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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
  const max = 200;
  const out = results.slice(0, max).map(r => `${r.file}:${r.line}: ${r.text}`).join('\n');
  return { tool_use_id: id, content: out + (results.length > max ? `\n... ${results.length - max} more` : '') };
}

export async function execListDir(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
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

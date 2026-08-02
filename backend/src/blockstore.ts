// ── Block Store (P1/P3/P4) ─────────────────────────
// "Reference, don't inline."
//
// Every large tool result is written to disk ONCE and replaced in the
// conversation by a short, tool-aware PREVIEW plus a block id. The agent can
// pull back any part of the full payload on demand via the `read_block` tool
// (line ranges, tail, or grep).
//
// Why this matters: the agent loop re-sends the whole conversation on every
// iteration. A 40 KB build log inlined at step 3 is paid for again at steps
// 4, 5, 6... With the block store it costs ~120 tokens once, and nothing is
// ever silently truncated away (the old behavior capped output and threw the
// rest in the bin with no recall path).
//
// Layout:
//   <workspace>/.webide/blocks/<id>/result   ← full, untruncated payload
//   <workspace>/.webide/blocks/<id>/meta.json
// GitHub workspaces (no local fs) fall back to ~/.elosagent/blocks/.

import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';

// ── Tunables ───────────────────────────────────────
/** Generic size above which a result is offloaded instead of inlined. */
const OFFLOAD_MIN_CHARS = Number(process.env.BLOCK_OFFLOAD_CHARS) || 3000;
/** read_file has its own knee: an explicit read should stay inline if sane. */
const READ_FILE_MAX_LINES = 400;
const READ_FILE_MAX_CHARS = 24000;
/** Hard ceiling on what a single read_block call may return to context. */
const READ_BLOCK_MAX_CHARS = 16000;
const READ_BLOCK_DEFAULT_LINES = 200;
/** Retention: keep the most recent N blocks per store. */
const MAX_BLOCKS = 400;

export interface BlockRef {
  id: string;
  dir: string;   // absolute
  rel: string;   // display path, e.g. ".webide/blocks/b_k3f9a01"
  bytes: number;
  lines: number;
}

// ── Store location ─────────────────────────────────
function isLocalWorkspace(ws: string | null | undefined): boolean {
  if (!ws) return false;
  try { return statSync(ws).isDirectory(); } catch { return false; }
}

export function blockStoreRoot(ws: string | null): string {
  if (isLocalWorkspace(ws)) return join(ws as string, '.webide', 'blocks');
  return join(homedir(), '.elosagent', 'blocks');
}

// ── ID generation ──────────────────────────────────
let seq = 0;
function nextId(): string {
  seq = (seq + 1) % 46656;
  return 'b_' + Date.now().toString(36).slice(-6) + seq.toString(36).padStart(3, '0');
}

// ── Retention ──────────────────────────────────────
const prunedRoots = new Set<string>();
function pruneOnce(root: string): void {
  if (prunedRoots.has(root)) return;
  prunedRoots.add(root);
  try {
    const entries = readdirSync(root)
      .filter((e) => e.startsWith('b_'))
      .map((e) => {
        let mtime = 0;
        try { mtime = statSync(join(root, e)).mtimeMs; } catch { /* ignore */ }
        return { e, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of entries.slice(MAX_BLOCKS)) {
      try { rmSync(join(root, old.e), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch { /* store may not exist yet — fine */ }
}

// ── Write ──────────────────────────────────────────
export function writeBlock(
  ws: string | null,
  tool: string,
  args: Record<string, unknown>,
  content: string,
  isError: boolean,
): BlockRef | null {
  try {
    const root = blockStoreRoot(ws);
    if (!existsSync(root)) mkdirSync(root, { recursive: true });
    pruneOnce(root);

    const id = nextId();
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });

    writeFileSync(join(dir, 'result'), content, 'utf-8');
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({ id, tool, args, isError, bytes: content.length, at: new Date().toISOString() }, null, 2),
      'utf-8',
    );

    return {
      id,
      dir,
      rel: isLocalWorkspace(ws) ? `.webide/blocks/${id}` : `~/.elosagent/blocks/${id}`,
      bytes: content.length,
      lines: content.split('\n').length,
    };
  } catch {
    return null; // the block store must NEVER break a tool call
  }
}

// ── Should this result be offloaded? ───────────────
/** Tools whose output is a short acknowledgement — never worth offloading. */
const NEVER_OFFLOAD = new Set([
  'read_block', 'enable_tools', 'write_file', 'edit_file', 'checkpoint',
  'rollback', 'save_memory', 'update_context', 'record_correction',
  'propose_instinct', 'retire_instinct', 'browser_click', 'browser_type',
  'browser_close', 'stop_server', 'start_server',
]);

export function shouldOffload(tool: string, content: string): boolean {
  if (NEVER_OFFLOAD.has(tool)) return false;
  if (!content) return false;
  if (tool === 'read_file') {
    return content.length > READ_FILE_MAX_CHARS || content.split('\n').length > READ_FILE_MAX_LINES;
  }
  return content.length > OFFLOAD_MIN_CHARS;
}

// ── Preview builders (tool-aware reduction, P3) ────
function human(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

function header(tool: string, ref: BlockRef, extra = ''): string {
  return `[${tool} · ${ref.id} · ${ref.lines} lines · ${human(ref.bytes)}]${extra}\n  ↳ full output: ${ref.rel}/result — reopen with read_block(id:"${ref.id}")`;
}

const ERROR_RE = /\b(error|failed|failure|exception|cannot find|not found|ETIMEDOUT|ENOENT)\b|✗|✖|\bFAIL\b/i;

/** Build a code outline (declarations + line numbers) instead of dumping a head. */
function outline(lines: string[]): string[] {
  const DECL = /^(\s*)(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var|def)\s+([A-Za-z_$][\w$]*)/;
  const PY_CLASS = /^(\s*)(class)\s+([A-Za-z_][\w]*)/;
  const out: string[] = [];
  for (let i = 0; i < lines.length && out.length < 60; i++) {
    const m = DECL.exec(lines[i]) || PY_CLASS.exec(lines[i]);
    if (!m) continue;
    const indent = m[1].length;
    const kind = m[2];
    // Bindings are only interesting at the top level — an indented `const x =`
    // inside a function body is noise, not structure. Functions/classes/types
    // may sit one level in (e.g. inside a namespace or a default export).
    if (/^(const|let|var)$/.test(kind) ? indent > 0 : indent > 2) continue;
    out.push(`  ${String(i + 1).padStart(5)}: ${lines[i].trim().slice(0, 100)}`);
  }
  return out;
}

function previewRunCommand(tool: string, content: string, ref: BlockRef): string {
  const lines = content.split('\n');
  const exitLine = /^Exit \d+:/.test(content) ? lines[0] : null;
  const parts = [header(tool, ref, exitLine ? `  ${exitLine}` : '')];

  // Errors are the whole point of reading a command log, and in a long build
  // they are drowned out by progress noise. Surface the matching lines
  // directly (with their line numbers) rather than a blind tail.
  const errs: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (ERROR_RE.test(lines[i])) errs.push(`${String(i + 1).padStart(6)}: ${lines[i].trim().slice(0, 200)}`);
  }

  if (errs.length > 0) {
    parts.push(`--- ${errs.length} line(s) matching /error|fail/ ---`);
    parts.push(...errs.slice(0, 12));
    if (errs.length > 12) {
      parts.push(`  ... ${errs.length - 12} more — read_block(id:"${ref.id}", grep:"error", context:2)`);
    }
    parts.push('--- last 5 lines ---');
    parts.push(lines.slice(-5).join('\n'));
  } else {
    parts.push('--- last 20 lines (no error patterns found) ---');
    parts.push(lines.slice(-20).join('\n'));
  }
  return parts.join('\n');
}

function previewReadFile(content: string, ref: BlockRef, path: string): string {
  const lines = content.split('\n');
  const syms = outline(lines);
  const parts = [header('read_file', ref, `  ${path}`)];
  if (syms.length > 0) {
    parts.push(`--- symbol outline (${syms.length} declarations) ---`);
    parts.push(...syms);
    parts.push(
      `--- This file was NOT dumped whole (${lines.length} lines). Read the part you need: ` +
      `read_block(id:"${ref.id}", start:<line>, end:<line>) or read_block(id:"${ref.id}", grep:"<symbol>"). ` +
      `Nothing was truncated — the whole file is in the block. ---`,
    );
  } else {
    parts.push('--- first 15 lines ---');
    parts.push(lines.slice(0, 15).join('\n'));
    parts.push(`--- ${lines.length - 15} more lines in the block. Use read_block to read a range or grep. ---`);
  }
  return parts.join('\n');
}

function previewGrep(content: string, ref: BlockRef): string {
  const byFile = new Map<string, string[]>();
  for (const line of content.split('\n')) {
    const m = /^([^:]+):(\d+):/.exec(line);
    const key = m ? m[1] : '(other)';
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key)!.push(line);
  }
  const parts = [header('grep', ref, `  ${byFile.size} file(s) matched`)];
  let shown = 0;
  for (const [file, hits] of byFile) {
    if (shown++ >= 40) { parts.push(`  ... ${byFile.size - 40} more files — read_block(id:"${ref.id}") for all`); break; }
    parts.push(`${file} (${hits.length})`);
    for (const h of hits.slice(0, 3)) parts.push(`    ${h.slice(file.length + 1, file.length + 141)}`);
    if (hits.length > 3) parts.push(`    ... ${hits.length - 3} more in this file`);
  }
  return parts.join('\n');
}

function previewPaths(tool: string, content: string, ref: BlockRef): string {
  const paths = content.split('\n').filter(Boolean);
  const dirs = new Map<string, number>();
  for (const p of paths) {
    const segs = p.split('/');
    const key = segs.length <= 1 ? '(root)' : segs.slice(0, Math.min(2, segs.length - 1)).join('/');
    dirs.set(key, (dirs.get(key) || 0) + 1);
  }
  const parts = [header(tool, ref, `  ${paths.length} entries`)];
  parts.push('--- grouped by directory ---');
  const sorted = [...dirs.entries()].sort((a, b) => b[1] - a[1]);
  for (const [d, n] of sorted.slice(0, 40)) parts.push(`  ${n.toString().padStart(5)}  ${d}/`);
  if (sorted.length > 40) parts.push(`  ... ${sorted.length - 40} more directories`);
  parts.push(`--- Full listing in the block. Narrow with grep, or read_block(id:"${ref.id}", grep:"<name>"). ---`);
  return parts.join('\n');
}

function previewGeneric(tool: string, content: string, ref: BlockRef): string {
  const lines = content.split('\n');
  const parts = [header(tool, ref)];
  parts.push(lines.slice(0, 12).join('\n'));
  if (lines.length > 24) {
    parts.push(`--- ... ${lines.length - 24} lines omitted (in the block) ... ---`);
    parts.push(lines.slice(-12).join('\n'));
  }
  return parts.join('\n');
}

/** Reduce a full tool result to a compact, tool-aware preview. */
export function buildPreview(
  tool: string,
  args: Record<string, unknown>,
  content: string,
  ref: BlockRef,
): string {
  switch (tool) {
    case 'run_command':
    case 'run_script':   return previewRunCommand(tool, content, ref); // both: errors first, then tail
    case 'read_file':    return previewReadFile(content, ref, String(args.path ?? ''));
    case 'grep':         return previewGrep(content, ref);
    case 'glob':
    case 'list_dir':     return previewPaths(tool, content, ref);
    default:             return previewGeneric(tool, content, ref);
  }
}

// ── read_block executor ────────────────────────────
function blockDir(ws: string | null, id: string): string | null {
  // Look in the workspace store first, then the global fallback store.
  for (const root of [blockStoreRoot(ws), join(homedir(), '.elosagent', 'blocks')]) {
    const d = join(root, id);
    if (existsSync(join(d, 'result'))) return d;
  }
  return null;
}

function clamp(text: string, note: string): string {
  if (text.length <= READ_BLOCK_MAX_CHARS) return text;
  return text.slice(0, READ_BLOCK_MAX_CHARS) + `\n... (clipped at ${READ_BLOCK_MAX_CHARS} chars — ${note})`;
}

export function readBlock(ws: string | null, input: Record<string, unknown>): { content: string; isError?: boolean } {
  const id = String(input.id || '').trim();
  if (!id) return { content: 'Error: `id` is required (the b_… id from a tool result header).', isError: true };

  const dir = blockDir(ws, id);
  if (!dir) return { content: `Block "${id}" not found (it may have been pruned). Re-run the tool to regenerate it.`, isError: true };

  let full: string;
  try { full = readFileSync(join(dir, 'result'), 'utf-8'); }
  catch (e: any) { return { content: `Error reading block ${id}: ${e?.message || e}`, isError: true }; }

  const lines = full.split('\n');
  const total = lines.length;
  const maxLines = typeof input.max_lines === 'number' ? Math.max(1, input.max_lines as number) : READ_BLOCK_DEFAULT_LINES;

  // ── grep mode ────────────────────────────────────
  const pattern = input.grep ? String(input.grep) : '';
  if (pattern) {
    let re: RegExp;
    try { re = new RegExp(pattern, 'i'); } catch { re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
    const ctx = typeof input.context === 'number' ? Math.max(0, Math.min(10, input.context as number)) : 0;
    const keep = new Set<number>();
    let hits = 0;
    for (let i = 0; i < total; i++) {
      if (!re.test(lines[i])) continue;
      hits++;
      for (let k = Math.max(0, i - ctx); k <= Math.min(total - 1, i + ctx); k++) keep.add(k);
    }
    if (hits === 0) return { content: `No lines in block ${id} match /${pattern}/i (${total} lines searched).` };
    const idx = [...keep].sort((a, b) => a - b).slice(0, maxLines);
    const out: string[] = [];
    let prev = -2;
    for (const i of idx) {
      if (i !== prev + 1 && prev !== -2) out.push('  ---');
      out.push(`${String(i + 1).padStart(6)}: ${lines[i]}`);
      prev = i;
    }
    const more = hits > idx.length ? `\n... ${hits - idx.length} more matching lines (raise max_lines)` : '';
    return { content: clamp(`[block ${id} · grep /${pattern}/i · ${hits} match(es) of ${total} lines]\n${out.join('\n')}${more}`, 'narrow the pattern') };
  }

  // ── range mode ───────────────────────────────────
  let start = typeof input.start === 'number' ? (input.start as number) : 1;
  if (start < 0) start = Math.max(1, total + start + 1); // negative = from the end
  if (start < 1) start = 1;
  const end = typeof input.end === 'number'
    ? Math.min(total, input.end as number)
    : Math.min(total, start + maxLines - 1);

  const slice = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(6)}: ${l}`).join('\n');
  const more = end < total ? `\n... (${total - end} more lines — read_block(id:"${id}", start:${end + 1}))` : '';
  return { content: clamp(`[block ${id} · lines ${start}-${end} of ${total}]\n${slice}${more}`, 'request a smaller range') };
}

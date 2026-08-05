// ── Function Index (ingatan lokasi fungsi) ─────────
// The agent "remembers" where functions live so it doesn't grep twice for the
// same symbol. Every time it reads a file (or builds the repo map) we capture
// name → file:line; the index is injected into the runtime tail so the agent
// knows exactly where to edit without re-searching.
//
// Layout (per workspace):
//   .webide/function-index.md   — append-only-ish, stable format, auto-updated
//
// Pure helpers here (parse / merge / render) so they can be unit-tested
// without a filesystem. File IO lives in the small wrapper functions below.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, relative, extname } from 'path';

export interface FuncEntry {
  name: string;   // function / class / const-arrow name
  file: string;   // repo-relative path (forward slashes)
  line: number;   // 1-based line of the declaration
}

// ── Parsing ────────────────────────────────────────
// Lightweight, dependency-free extraction of top-level-ish symbols. This is a
// "good enough" index (not a full parser): it catches the common shapes that
// an agent greps for. Tree-sitter repo_map is the heavier structural tool; this
// complements it with exact line numbers for fast edits.
const DECL_PATTERNS: RegExp[] = [
  // function name( ... )
  /^[ \t]*(?:export[ \t]+(?:default[ \t]+)?|async[ \t]+)?function[ \t]+([A-Za-z_$][\w$]*)/gm,
  // const name = (...) =>  /  const name = function
  /^[ \t]*(?:export[ \t]+)?const[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*(?:async[ \t]*)?(?:\([^;{]*\)|[\w$]+)[ \t]*=>/gm,
  /^[ \t]*(?:export[ \t]+)?const[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*function/gm,
  // class Name
  /^[ \t]*(?:export[ \t]+(?:default[ \t]+)?)?class[ \t]+([A-Za-z_$][\w$]*)/gm,
  // interface / type / enum (useful for TS projects)
  /^[ \t]*(?:export[ \t]+)?interface[ \t]+([A-Za-z_$][\w$]*)/gm,
  /^[ \t]*(?:export[ \t]+)?type[ \t]+([A-Za-z_$][\w$]*)/gm,
  /^[ \t]*(?:export[ \t]+)?enum[ \t]+([A-Za-z_$][\w$]*)/gm,
];

export function parseFunctions(content: string): { name: string; line: number }[] {
  const found = new Map<string, number>(); // name -> first line
  const lines = content.split('\n');

  for (const re of DECL_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const name = m[1];
      if (!name) continue;
      // Compute the 1-based line from the match index.
      const line = content.slice(0, m.index).split('\n').length;
      if (!found.has(name)) found.set(name, line);
    }
  }

  return [...found.entries()]
    .map(([name, line]) => ({ name, line }))
    .sort((a, b) => a.line - b.line);
}

// ── Merge ──────────────────────────────────────────
// Merge freshly-parsed entries for ONE file into the existing index.
// Entries for the same (name,file) update to the newest line; if the same name
// now lives in a different file (moved), the old entry is replaced.
export function mergeIntoIndex(existing: FuncEntry[], fresh: FuncEntry[]): FuncEntry[] {
  if (fresh.length === 0) return existing;
  const byKey = new Map<string, FuncEntry>();
  for (const e of existing) byKey.set(`${e.name}\u0000${e.file}`, e);
  for (const f of fresh) {
    // Remove any older entries with the same name (they moved / were renamed).
    for (const [k, v] of [...byKey.entries()]) {
      if (v.name === f.name && v.file !== f.file) byKey.delete(k);
    }
    byKey.set(`${f.name}\u0000${f.file}`, f);
  }
  return [...byKey.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

// ── Render (for the runtime tail) ──────────────────
export function renderIndex(entries: FuncEntry[], max = 120): string {
  if (entries.length === 0) return '';
  const shown = entries.slice(0, max);
  const lines = shown.map((e) => `${e.file}:${e.line} — ${e.name}`);
  let out = lines.join('\n');
  if (entries.length > max) out += `\n... (${entries.length - max} more; use repo_map / grep to drill in)`;
  return out;
}

// ── Parse the persisted index file back into entries ──
const INDEX_LINE_RE = /^([^:]+):(\d+)\s*[—–-]\s*(.+)$/;

export function parseIndexFile(text: string): FuncEntry[] {
  const out: FuncEntry[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('...')) continue;
    const m = line.match(INDEX_LINE_RE);
    if (!m) continue;
    const lineNum = Number(m[2]);
    if (!Number.isFinite(lineNum) || lineNum < 1) continue;
    out.push({ file: m[1].trim(), line: lineNum, name: m[3].trim() });
  }
  return out;
}

// ── File IO (thin wrappers) ────────────────────────
export function functionIndexPath(ws: string): string {
  return join(ws, '.webide', 'function-index.md');
}

export function readFunctionIndex(ws: string): FuncEntry[] {
  const file = functionIndexPath(ws);
  if (!existsSync(file)) return [];
  try {
    return parseIndexFile(readFileSync(file, 'utf-8'));
  } catch {
    return [];
  }
}

export function writeFunctionIndex(ws: string, entries: FuncEntry[]): void {
  try {
    mkdirSync(join(ws, '.webide'), { recursive: true });
    const header =
      '# Function Index — lokasi fungsi yang pernah agent temukan\n\n' +
      '> Auto-updated: saat agent membaca/mengedit file. Format `file:line — nama`.\n' +
      '> Kalau mau mengubah sesuatu (tombol, fungsi), cek dulu di sini — sudah tahu lokasinya.\n\n';
    const body = renderIndex(entries, 100000).trim();
    writeFileSync(functionIndexPath(ws), header + (body ? body + '\n' : '(kosong)\n'), 'utf-8');
  } catch { /* non-fatal */ }
}

/** Read a short, tail-friendly slice of the index (capped). */
export function readIndexForTail(ws: string | null, max = 120): string | null {
  if (!ws) return null;
  const entries = readFunctionIndex(ws);
  if (entries.length === 0) return null;
  const body = renderIndex(entries, max);
  return body || null;
}

// ── Integration helpers ────────────────────────────
// After the agent reads/edits a file, re-scan that one file's functions and
// merge them into the index. The extra read is cheap (only when the file is a
// code file) and keeps the "where does this live" memory fresh.

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts']);
export function isCodeFile(path: string): boolean {
  return CODE_EXT.has(extname(path).toLowerCase());
}

/**
 * Re-scan a single code file and fold its functions into the workspace index.
 * `absPath` is the absolute file; `relPath` is workspace-relative (forward slashes).
 */
export function updateIndexFromFile(ws: string, absPath: string, relPath: string): void {
  if (!isCodeFile(absPath)) return;
  let content: string;
  try {
    content = readFileSync(absPath, 'utf-8');
  } catch { return; }
  const fresh = parseFunctions(content).map(({ name, line }) => ({
    name, file: relPath.replace(/\\/g, '/'), line,
  }));
  if (fresh.length === 0) return;
  const existing = readFunctionIndex(ws);
  writeFunctionIndex(ws, mergeIntoIndex(existing, fresh));
}

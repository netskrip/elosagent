import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, join, relative, resolve as resolvePath, extname } from 'path';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { createHash } from 'crypto';

// ── Repo Map (M10 / R4 — tree-sitter, ADAPTIVE) ────
// Build a structural map of a codebase: per-file symbols (functions, classes)
// + import edges. Powers `repo_map` (overview) and `blast_radius` (who depends
// on a file). ADAPTIVE: for small projects, grep/glob is cheaper — the map is
// only built lazily on first query, and we tell the agent when grep suffices.
//
// Parser: @vscode/tree-sitter-wasm (WASM, no native compile). Works on Windows.

const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));

// tree-sitter is heavy — load lazily and only once.
let tsMod: any = null;
let parserReady = false;
const languages: Record<string, any> = {};

const WASM_DIR = (() => {
  // Resolve @vscode/tree-sitter-wasm/wasm regardless of hoisting.
  try {
    const pkg = require.resolve('@vscode/tree-sitter-wasm/package.json');
    return join(dirname(pkg), 'wasm');
  } catch {
    return join(__dirname, '..', 'node_modules', '@vscode', 'tree-sitter-wasm', 'wasm');
  }
})();

const EXT_LANG: Record<string, string> = {
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.jsx': 'tsx', // jsx grammar lives in tsx wasm
};

const WASM_FILE: Record<string, string> = {
  typescript: 'tree-sitter-typescript.wasm',
  tsx: 'tree-sitter-tsx.wasm',
  javascript: 'tree-sitter-javascript.wasm',
};

async function ensureParser(): Promise<any> {
  if (!parserReady) {
    tsMod = require('@vscode/tree-sitter-wasm');
    await tsMod.Parser.init();
    parserReady = true;
  }
  return tsMod;
}

async function getLanguage(lang: string): Promise<any> {
  if (languages[lang]) return languages[lang];
  const mod = await ensureParser();
  const wasmPath = join(WASM_DIR, WASM_FILE[lang]);
  const loaded = await mod.Language.load(wasmPath);
  languages[lang] = loaded;
  return loaded;
}

// ── Types ──────────────────────────────────────────
export interface FileEntry {
  path: string;               // relative, forward-slashes
  hash: string;               // sha256 of content
  symbols: string[];          // exported/top-level function & class names
  imports: string[];          // resolved relative import targets (repo-relative paths)
  rawImports: string[];       // original import specifiers
}

export interface RepoMap {
  files: Map<string, FileEntry>;
  builtAt: number;
}

// ── Extraction ─────────────────────────────────────
function symbolAndImportNodes(root: any): { symbols: string[]; imports: string[] } {
  const symbols: string[] = [];
  const imports: string[] = [];

  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;

    switch (node.type) {
      case 'function_declaration':
      case 'class_declaration':
      case 'interface_declaration':
      case 'type_alias_declaration':
      case 'enum_declaration': {
        const n = node.childForFieldName?.('name');
        if (n?.text) symbols.push(n.text);
        break;
      }
      case 'import_statement':
      case 'import_require_clause': {
        const src = node.childForFieldName?.('source') || findStringChild(node);
        if (src?.text) imports.push(src.text.replace(/^['"`]|['"`]$/g, ''));
        break;
      }
    }
    // top-level `export const x = () => {}` / `export const C = class {}`
    if (node.type === 'lexical_declaration' || node.type === 'variable_declaration') {
      for (let i = 0; i < node.namedChildCount; i++) {
        const decl = node.namedChild(i);
        if (decl?.type === 'variable_declarator') {
          const name = decl.childForFieldName?.('name');
          const value = decl.childForFieldName?.('value');
          if (name?.text && value && (value.type === 'arrow_function' || value.type === 'function_expression' || value.type === 'class')) {
            symbols.push(name.text);
          }
        }
      }
    }

    for (let i = 0; i < node.namedChildCount; i++) stack.push(node.namedChild(i));
  }

  return { symbols: [...new Set(symbols)], imports: [...new Set(imports)] };
}

function findStringChild(node: any): any {
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c?.type === 'string') return c;
  }
  return null;
}

// ── File scanning ──────────────────────────────────
const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.webide', 'coverage', '.next', 'out']);

export function listCodeFiles(root: string): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (e.startsWith('.') || IGNORE_DIRS.has(e)) continue;
      const full = join(dir, e);
      let s;
      try { s = statSync(full); } catch { continue; }
      if (s.isDirectory()) walk(full);
      else if (EXT_LANG[extname(e).toLowerCase()]) out.push(full);
    }
  }
  walk(root);
  return out;
}

// Resolve a relative import specifier to a repo-relative file path (best-effort).
function resolveImport(fromFileAbs: string, spec: string, root: string): string | null {
  if (!spec.startsWith('.')) return null; // external package — skip
  const base = resolvePath(dirname(fromFileAbs), spec);
  const candidates = [
    base,
    base + '.ts', base + '.tsx', base + '.js', base + '.jsx', base + '.mts', base + '.cts',
    join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js'),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) {
      return relative(root, c).replace(/\\/g, '/');
    }
  }
  return null;
}

// ── Build (incremental via hash) ───────────────────
export async function buildRepoMap(root: string, prev?: RepoMap): Promise<RepoMap> {
  const files = new Map<string, FileEntry>();
  const codeFiles = listCodeFiles(root);

  for (const abs of codeFiles) {
    const rel = relative(root, abs).replace(/\\/g, '/');
    let content: string;
    try { content = readFileSync(abs, 'utf-8'); } catch { continue; }
    const hash = createHash('sha256').update(content).digest('hex');

    // Incremental: reuse previous parse if unchanged.
    const cached = prev?.files.get(rel);
    if (cached && cached.hash === hash) {
      files.set(rel, cached);
      continue;
    }

    const lang = EXT_LANG[extname(abs).toLowerCase()];
    let symbols: string[] = [];
    let rawImports: string[] = [];
    try {
      const language = await getLanguage(lang);
      const mod = await ensureParser();
      const parser = new mod.Parser();
      parser.setLanguage(language);
      const tree = parser.parse(content);
      const extracted = symbolAndImportNodes(tree.rootNode);
      symbols = extracted.symbols;
      rawImports = extracted.imports;
      tree.delete?.();
      parser.delete?.();
    } catch {
      /* parse failed — keep file with empty symbols */
    }

    const imports = rawImports
      .map((spec) => resolveImport(abs, spec, root))
      .filter((x): x is string => !!x);

    files.set(rel, { path: rel, hash, symbols, imports, rawImports });
  }

  return { files, builtAt: Date.now() };
}

// ── Queries ────────────────────────────────────────
export function renderOverview(map: RepoMap, limit = 60): string {
  const entries = [...map.files.values()].sort((a, b) => b.symbols.length - a.symbols.length);
  const shown = entries.slice(0, limit);
  const lines = shown.map((f) => {
    const syms = f.symbols.slice(0, 8).join(', ');
    return `${f.path}${syms ? ` — ${syms}` : ''}`;
  });
  let out = `Repo map: ${map.files.size} code files.\n` + lines.join('\n');
  if (entries.length > limit) out += `\n... (${entries.length - limit} more files; use grep/glob or blast_radius to drill in)`;
  return out;
}

// Who imports `targetRel` (direct dependents) — the "blast radius".
export function blastRadius(map: RepoMap, targetRel: string): { dependents: string[]; imports: string[] } {
  const target = targetRel.replace(/\\/g, '/');
  const dependents: string[] = [];
  for (const f of map.files.values()) {
    if (f.imports.includes(target)) dependents.push(f.path);
  }
  const self = map.files.get(target);
  return { dependents: dependents.sort(), imports: self ? self.imports : [] };
}

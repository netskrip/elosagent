import { readdirSync, statSync, readFileSync, existsSync } from 'fs';
import { join, relative, extname } from 'path';

interface ExploreResult {
  summary: string;
  files: { path: string; type: string; size: number }[];
  structure: string;
  stack: string[];
  entryPoints: string[];
  totalFiles: number;
  totalDirs: number;
}

interface ExploreProgress {
  phase: string;
  detail: string;
  percent: number;
}

const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.svn', '.hg', '.webide', '.next', 'dist', 'build', '.cache', 'coverage', '.vscode']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.py', '.rs', '.go', '.java', '.kt', '.c', '.cpp', '.h', '.rb', '.php', '.swift', '.dart', '.vue', '.svelte']);
const CONFIG_FILES = new Set(['package.json', 'tsconfig.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle']);

export async function exploreWorkspace(
  workspacePath: string,
  onProgress?: (p: ExploreProgress) => void,
  signal?: AbortSignal,
): Promise<ExploreResult> {
  const files: { path: string; type: string; size: number }[] = [];
  let totalDirs = 0;

  onProgress?.({ phase: 'Scanning', detail: 'Reading directory structure...', percent: 10 });

  // Phase 1: Scan directory tree
  const visited = new Set<string>();
  let fileCount = 0;
  const MAX_FILES = 10000; // safety cap
  function scan(dir: string, depth: number) {
    if (signal?.aborted) return;
    if (depth > 8) return;
    if (fileCount > MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch { return; } // permission denied etc
    for (const entry of entries) {
      if (signal?.aborted) return;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (SKIP_DIRS.has(entry.name)) continue;
      // Skip symlinks to prevent infinite loops
      if (entry.isSymbolicLink()) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        // Dedup by real path guard
        if (visited.has(fullPath)) continue;
        visited.add(fullPath);
        totalDirs++;
        scan(fullPath, depth + 1);
      } else if (entry.isFile()) {
        try {
          const ext = extname(entry.name).toLowerCase();
          const stat = statSync(fullPath);
          files.push({ path: relative(workspacePath, fullPath).replace(/\\/g, '/'), type: ext, size: stat.size });
          fileCount++;
        } catch { /* file removed between readdir and stat — skip just this one */ }
      }
    }
  }
  scan(workspacePath, 0);

  if (signal?.aborted) return emptyResult();

  onProgress?.({ phase: 'Analyzing', detail: `Found ${files.length} files, ${totalDirs} directories`, percent: 40 });

  // Phase 2: Detect stack & entry points
  const stack: string[] = [];
  const entryPoints: string[] = [];
  const configFiles = files.filter(f => CONFIG_FILES.has(f.path.split('/').pop() || ''));

  for (const cf of configFiles) {
    try {
      const content = readFileSync(join(workspacePath, cf.path), 'utf-8');
      if (cf.path.endsWith('package.json')) {
        const pkg = JSON.parse(content);
        if (pkg.dependencies) {
          const deps = Object.keys(pkg.dependencies);
          if (deps.includes('react')) stack.push('React');
          if (deps.includes('next')) stack.push('Next.js');
          if (deps.includes('vue')) stack.push('Vue');
          if (deps.includes('express')) stack.push('Express');
          if (deps.includes('fastify')) stack.push('Fastify');
          if (deps.includes('socket.io')) stack.push('socket.io');
          if (deps.includes('prisma') || deps.includes('@prisma/client')) stack.push('Prisma');
          if (deps.includes('tailwindcss')) stack.push('Tailwind');
        }
        if (pkg.devDependencies) {
          if (pkg.devDependencies.typescript) stack.push('TypeScript');
          if (pkg.devDependencies.vite) stack.push('Vite');
        }
        if (pkg.scripts) {
          entryPoints.push(...Object.entries(pkg.scripts).slice(0, 5).map(([k, v]) => `${k}: ${v}`));
        }
      }
      if (cf.path.endsWith('tsconfig.json')) stack.push('TypeScript');
      if (cf.path.endsWith('pyproject.toml')) stack.push('Python');
      if (cf.path.endsWith('Cargo.toml')) stack.push('Rust');
      if (cf.path.endsWith('go.mod')) stack.push('Go');
    } catch { /* skip */ }
  }

  if (signal?.aborted) return emptyResult();

  onProgress?.({ phase: 'Building', detail: 'Generating structure overview...', percent: 70 });

  // Phase 3: Build structure tree (top 3 levels)
  const structure = buildTreeString(workspacePath, 3);

  // Phase 4: Read key files for summary
  onProgress?.({ phase: 'Summarizing', detail: 'Reading key files...', percent: 85 });

  let readmeSnippet = '';
  for (const name of ['README.md', 'readme.md', 'README.txt']) {
    const p = join(workspacePath, name);
    if (existsSync(p)) {
      try { readmeSnippet = readFileSync(p, 'utf-8').slice(0, 500); } catch { /* skip */ }
      break;
    }
  }

  const codeFiles = files.filter(f => CODE_EXTS.has(f.type));
  const uniqueStack = [...new Set(stack)];

  const summary = [
    `**Project:** ${workspacePath.split(/[\\/]/).pop()}`,
    `**Files:** ${files.length} files in ${totalDirs} directories`,
    `**Code files:** ${codeFiles.length} (${[...new Set(codeFiles.map(f => f.type))].join(', ')})`,
    uniqueStack.length > 0 ? `**Stack:** ${uniqueStack.join(', ')}` : '',
    entryPoints.length > 0 ? `**Scripts:** ${entryPoints.join('; ')}` : '',
    readmeSnippet ? `\n**README:**\n${readmeSnippet}` : '',
  ].filter(Boolean).join('\n');

  onProgress?.({ phase: 'Done', detail: 'Exploration complete', percent: 100 });

  return {
    summary,
    files,
    structure,
    stack: uniqueStack,
    entryPoints,
    totalFiles: files.length,
    totalDirs,
  };
}

function buildTreeString(dir: string, maxDepth: number, prefix = '', depth = 0): string {
  if (depth >= maxDepth) return '';
  let result = '';
  try {
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter(e => !e.name.startsWith('.') && !SKIP_DIRS.has(e.name) && !e.isSymbolicLink())
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 20); // max 20 items per level

    entries.forEach((entry, i) => {
      const isLast = i === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';
      const childPrefix = isLast ? '    ' : '│   ';
      result += `${prefix}${connector}${entry.name}${entry.isDirectory() ? '/' : ''}\n`;
      if (entry.isDirectory()) {
        result += buildTreeString(join(dir, entry.name), maxDepth, prefix + childPrefix, depth + 1);
      }
    });
  } catch { /* skip */ }
  return result;
}

function emptyResult(): ExploreResult {
  return { summary: '(exploration aborted)', files: [], structure: '', stack: [], entryPoints: [], totalFiles: 0, totalDirs: 0 };
}

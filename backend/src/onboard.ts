import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
// readdirSync already imported above; used for monorepo sub-package scan.

// ── Project onboarding (M17) ───────────────────────
// When an EXISTING project is opened, the agent shouldn't start blind and
// re-explore every session. On open we cheaply (NO LLM) detect the stack and
// write a starter brief to .webide/CONTEXT.md (which the runtime tail already
// injects every turn — M9). The agent then enriches it on the first message.

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.py', '.go', '.rs', '.java', '.rb', '.php', '.cs', '.vue', '.svelte']);
const IGNORE = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.webide', 'coverage', 'out', '__pycache__', '.venv', 'venv']);

function countCodeFiles(root: string, cap = 500): number {
  let n = 0;
  const stack = [root];
  while (stack.length && n < cap) {
    const dir = stack.pop()!;
    let entries: string[];
    try { entries = readdirSync(dir); } catch { continue; }
    for (const e of entries) {
      if (e.startsWith('.') || IGNORE.has(e)) continue;
      const full = join(dir, e);
      let s; try { s = statSync(full); } catch { continue; }
      if (s.isDirectory()) stack.push(full);
      else { const dot = e.lastIndexOf('.'); if (dot >= 0 && CODE_EXT.has(e.slice(dot).toLowerCase())) { n++; if (n >= cap) break; } }
    }
  }
  return n;
}

/** Is this an existing project worth onboarding (vs an empty/new folder)? */
export function isExistingProject(root: string): boolean {
  const markers = ['package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml', 'pom.xml', 'requirements.txt', '.git', 'composer.json', 'Gemfile'];
  if (markers.some((m) => existsSync(join(root, m)))) return true;
  return countCodeFiles(root, 5) >= 5; // several code files → treat as existing
}

function readSafe(root: string, file: string, max = 1500): string | null {
  const p = join(root, file);
  if (!existsSync(p)) return null;
  try { return readFileSync(p, 'utf-8').slice(0, max); } catch { return null; }
}

const DEP_LABELS: Record<string, string> = {
  react: 'React', next: 'Next.js', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular',
  express: 'Express', fastify: 'Fastify', '@nestjs/core': 'NestJS', koa: 'Koa', hono: 'Hono',
  vite: 'Vite', webpack: 'Webpack', typescript: 'TypeScript', 'socket.io': 'socket.io',
  prisma: 'Prisma', mongoose: 'MongoDB', pg: 'PostgreSQL', tailwindcss: 'Tailwind',
  jest: 'Jest', vitest: 'Vitest', playwright: 'Playwright', electron: 'Electron',
};

function collectFromPkg(raw: string | null, stack: Set<string>, scripts: string[], meta: string[], isRoot: boolean, label?: string): void {
  if (!raw) return;
  try {
    const pkg = JSON.parse(raw);
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    for (const [dep, lbl] of Object.entries(DEP_LABELS)) if (dep in deps) stack.add(lbl);
    if (pkg.type === 'module') stack.add('ESM');
    if (isRoot) {
      if (pkg.name) meta.push(`- Name: ${pkg.name}${pkg.version ? ` v${pkg.version}` : ''}`);
      if (pkg.description) meta.push(`- Description: ${pkg.description}`);
      if (pkg.workspaces) meta.push(`- Monorepo workspaces: ${JSON.stringify(pkg.workspaces)}`);
      for (const [k, v] of Object.entries(pkg.scripts || {})) scripts.push(`${k}: ${v}`);
    } else if (label) {
      const pkgScripts = Object.keys(pkg.scripts || {});
      if (pkgScripts.length) scripts.push(`[${label}] ${pkgScripts.join(', ')}`);
    }
  } catch { /* malformed */ }
}

/** Cheap, deterministic project brief from manifests + README (NO LLM). */
export function buildStarterBrief(root: string): string {
  const lines: string[] = [];
  const stack = new Set<string>();
  const scripts: string[] = [];

  // Root manifest.
  collectFromPkg(readSafe(root, 'package.json', 6000), stack, scripts, lines, true);

  // Monorepo: scan common sub-package locations so stack isn't shallow.
  const subDirs: string[] = ['backend', 'frontend', 'server', 'client', 'web', 'api', 'app'];
  try {
    const pkgsDir = join(root, 'packages');
    if (existsSync(pkgsDir)) for (const d of readdirSync(pkgsDir)) subDirs.push(join('packages', d));
    const appsDir = join(root, 'apps');
    if (existsSync(appsDir)) for (const d of readdirSync(appsDir)) subDirs.push(join('apps', d));
  } catch { /* ok */ }
  for (const sub of subDirs) {
    collectFromPkg(readSafe(root, join(sub, 'package.json'), 4000), stack, scripts, lines, false, sub);
  }

  // Non-JS ecosystems.
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'requirements.txt'))) stack.add('Python');
  if (existsSync(join(root, 'go.mod'))) stack.add('Go');
  if (existsSync(join(root, 'Cargo.toml'))) stack.add('Rust');
  if (existsSync(join(root, 'pom.xml')) || existsSync(join(root, 'build.gradle'))) stack.add('Java');
  if (existsSync(join(root, 'tsconfig.json')) || existsSync(join(root, 'backend', 'tsconfig.json'))) stack.add('TypeScript');

  const codeCount = countCodeFiles(root);
  const readme = readSafe(root, 'README.md', 1200) || readSafe(root, 'readme.md', 1200);

  const brief: string[] = ['# Project Context — auto-generated on open', ''];
  brief.push('> Starter brief from manifests (no LLM). The agent will enrich it.', '');
  brief.push('## Overview');
  if (lines.length) brief.push(...lines);
  brief.push(`- Detected stack: ${[...stack].join(', ') || 'unknown'}`);
  brief.push(`- Approx code files: ${codeCount}${codeCount >= 500 ? '+' : ''}`);
  if (scripts.length) {
    brief.push('', '## Scripts');
    brief.push(...scripts.slice(0, 12).map((s) => `- ${s}`));
  }
  if (readme) {
    brief.push('', '## README (excerpt)');
    brief.push(readme.trim().slice(0, 800));
  }
  return brief.join('\n') + '\n';
}

/** Does a CONTEXT.md already exist (don't overwrite the user's / prior brief)? */
export function hasContext(root: string): boolean {
  return existsSync(join(root, '.webide', 'CONTEXT.md'));
}

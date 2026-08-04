// File tree + path containment helpers for the REST layer.
// Extracted from the old monolithic index.ts.

import { existsSync, statSync, readdirSync, realpathSync } from 'fs';
import { join, relative, resolve, dirname } from 'path';

// File extensions to skip when reading (binary/generated)
export const BINARY_EXTS = new Set(['.pyc', '.pyo', '.exe', '.dll', '.so', '.dylib', '.bin', '.obj', '.lib', '.pdb', '.class', '.jar', '.zip', '.gz', '.tar', '.7z', '.ico', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.woff', '.woff2', '.ttf', '.eot', '.otf']);

// STRESS_REPORT #4/#5: robust containment (sibling-prefix + symlink safe).
export function resolvePath(p: string, workspacePath: string | null): string {
  if (!workspacePath) throw new Error('No workspace open');
  const base = resolve(workspacePath);
  const full = resolve(base, p);
  const rel = relative(base, full);
  if (rel.startsWith('..') || rel.startsWith('/') || (rel === '' && resolve(p) !== base)) {
    throw new Error('Path traversal blocked');
  }
  // Symlink escape check (same logic as tools.safePath).
  try {
    const real = realpathSync(full);
    const relReal = relative(base, real);
    if (relReal.startsWith('..') || relReal.startsWith('/')) {
      throw new Error('Path traversal blocked (symlink)');
    }
  } catch (err: any) {
    if (err?.message?.includes('Path traversal')) throw err;
    let probe = full;
    while (probe !== base && !existsSync(probe)) probe = dirname(probe);
    try {
      const relParent = relative(base, realpathSync(probe));
      if (relParent.startsWith('..') || relParent.startsWith('/')) {
        throw new Error('Path traversal blocked (symlink parent)');
      }
    } catch (err2: any) {
      if (err2?.message?.includes('Path traversal')) throw err2;
    }
  }
  return full;
}

// Strict containment check used by endpoints that take a path but aren't file
// tools (scan-secrets, gitignore-suggest). Prevents arbitrary-directory oracles.
export function isPathInsideWorkspace(p: string, workspacePath: string | null): boolean {
  try {
    if (!workspacePath) return false;
    const base = resolve(workspacePath);
    const full = resolve(base, p);
    const rel = relative(base, full);
    return !rel.startsWith('..') && !rel.startsWith('/') && rel !== '';
  } catch { return false; }
}

export interface FileNode {
  name: string; path: string; type: 'file' | 'directory'; children?: FileNode[];
}
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.svn', '.hg', '.webide']);
export function readDirectoryTree(dirPath: string): FileNode[] {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const nodes: FileNode[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      nodes.push({ name: entry.name, path: fullPath, type: 'directory', children: readDirectoryTree(fullPath) });
    } else if (entry.isFile()) {
      const ext = '.' + entry.name.split('.').pop()?.toLowerCase();
      if (BINARY_EXTS.has(ext)) continue;
      nodes.push({ name: entry.name, path: fullPath, type: 'file' });
    }
  }
  return nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function getParentDir(p: string): string | null {
  // Windows drive root like "C:\" has parent = drives list ("")
  if (process.platform === 'win32' && /^[A-Za-z]:\\?$/.test(p)) return '';
  const parent = join(p, '..');
  if (parent === p) return null;
  return parent;
}

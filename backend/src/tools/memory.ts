// Memory Vault tool executors (save/search/read) plus the vault path helpers.
// These are shared by the memory tools themselves and by learning.ts (a
// correction is also persisted as a "lesson" memory). Extracted from the old
// monolithic tools.ts so they can be imported without pulling in the dispatcher.

import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { safePath } from './fs';
import type { ToolResult } from './types';

// ── Memory Vault directory ─────────────────────────
export const MEMORY_DIR = '.webide/memory';

// For GitHub workspaces (no local filesystem), memory lives in a global vault
// under the user's home so it doesn't get lost and doesn't corrupt paths.
export function globalMemoryVaultPath(): string {
  return join(homedir(), '.elosagent', 'memory');
}

export function memoryVaultPath(ws: string): string {
  return join(ws, MEMORY_DIR);
}

async function ensureMemoryVault(ws: string): Promise<string> {
  const dir = memoryVaultPath(ws);
  if (!existsSync(dir)) {
    await mkdir(dir, { recursive: true });
  }
  return dir;
}

export async function execSaveMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const kind = input.kind as string;
  const title = input.title as string;
  const content = input.content as string;
  const tags = (input.tags as string) || '';

  const vaultDir = await ensureMemoryVault(ws);
  // Sanitize title for filename
  const safeTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);
  const now = new Date();
  const ts = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `${ts}-${kind}-${safeTitle}.md`;
  const fullPath = join(vaultDir, filename);

  const frontmatter = `---
kind: ${kind}
title: ${title.replace(/"/g, "'")}
tags: ${tags}
created: ${now.toISOString()}
status: active
---\n\n`;

  const fileContent = frontmatter + content;
  await writeFile(fullPath, fileContent, 'utf-8');

  return {
    tool_use_id: id,
    content: `Saved memory to ${MEMORY_DIR}/${filename}`,
  };
}

export async function execSearchMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const query = (input.query as string).toLowerCase();
  const kindFilter = (input.kind as string) || '';
  const limit = (input.limit as number) || 5;

  const vaultDir = memoryVaultPath(ws);
  if (!existsSync(vaultDir)) {
    return { tool_use_id: id, content: 'Memory Vault is empty. No memories saved yet.' };
  }

  const files = readdirSync(vaultDir).filter(f => f.endsWith('.md')).sort().reverse();
  const results: { file: string; title: string; kind: string; snippet: string }[] = [];

  for (const file of files) {
    if (results.length >= limit * 2) break; // read extra for filtering
    const fullPath = join(vaultDir, file);
    const content = readFileSync(fullPath, 'utf-8');
    const lower = content.toLowerCase();

    // Extract title from frontmatter
    const titleMatch = content.match(/^title:\s*(.+)$/m);
    const title = titleMatch ? titleMatch[1] : file;
    const kindMatch = content.match(/^kind:\s*(.+)$/m);
    const kind = kindMatch ? kindMatch[1] : '';

    // Filter by kind
    if (kindFilter && kind !== kindFilter) continue;

    // Search
    if (lower.includes(query) || title.toLowerCase().includes(query) || kind.toLowerCase().includes(query)) {
      // Get first line of content after frontmatter
      const body = content.replace(/---[\s\S]*?---\n*/, '').trim();
      const snippet = body.slice(0, 200).replace(/\n/g, ' ') + (body.length > 200 ? '...' : '');
      results.push({ file, title, kind, snippet });
    }
  }

  if (results.length === 0) {
    return { tool_use_id: id, content: `No memories found for "${query}"` };
  }

  const output = results.slice(0, limit).map(r =>
    `📌 ${r.title} [${r.kind}]\n   ${MEMORY_DIR}/${r.file}\n   ${r.snippet}`
  ).join('\n\n');

  return { tool_use_id: id, content: `Found ${results.length} memories:\n\n${output}` };
}

export async function execReadMemory(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const path = input.path as string;
  const fullPath = safePath(ws, `${MEMORY_DIR}/${path}`);

  if (!existsSync(fullPath)) {
    return { tool_use_id: id, content: `Memory not found: ${MEMORY_DIR}/${path}`, is_error: true };
  }

  const content = readFileSync(fullPath, 'utf-8');
  return { tool_use_id: id, content };
}

// Read titles of lesson-kind memories (bridge for analyze_learning in memories.ts).
// This lives with the memory vault so learning.ts can reuse it without a cycle.
export function readLessonMemories(ws: string): string[] {
  const vaultDir = memoryVaultPath(ws);
  if (!existsSync(vaultDir)) return [];
  const out: string[] = [];
  for (const file of readdirSync(vaultDir).filter((f) => f.endsWith('.md'))) {
    try {
      const content = readFileSync(join(vaultDir, file), 'utf-8');
      if (!/^kind:\s*lesson\s*$/m.test(content)) continue;
      const t = content.match(/^title:\s*(.+)$/m);
      if (t) out.push(t[1]);
    } catch { /* skip */ }
  }
  return out.slice(0, 20);
}
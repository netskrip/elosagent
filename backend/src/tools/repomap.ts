// Repo-map tool executors (M10): repo_map + blast_radius, with the adaptive
// gate for small repos and the update_context nudge. Extracted from the old
// monolithic tools.ts.

import { writeFile, mkdir } from 'fs/promises';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { buildRepoMap, listCodeFiles, renderOverview, blastRadius, RepoMap } from '../repomap';
import type { ToolResult } from './types';

// Map is built lazily (on first query) and cached per-workspace, rebuilt
// incrementally on subsequent calls. ADAPTIVE: for small repos we tell the
// agent grep/glob is usually cheaper (blast_radius still works if asked).
const SMALL_REPO_THRESHOLD = 200; // code files
const repoMapCache = new Map<string, RepoMap>();

async function getOrBuildMap(ws: string): Promise<RepoMap> {
  const prev = repoMapCache.get(ws);
  const map = await buildRepoMap(ws, prev); // incremental if prev exists
  repoMapCache.set(ws, map);
  return map;
}

export async function execRepoMap(ws: string, id: string): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const fileCount = listCodeFiles(ws).length;
  const map = await getOrBuildMap(ws);
  let out = renderOverview(map);
  if (fileCount < SMALL_REPO_THRESHOLD) {
    out =
      `[Adaptive note: this is a small project (${fileCount} code files). For most lookups, ` +
      `grep/glob is faster and cheaper than the repo map. Use blast_radius when you need to know ` +
      `what depends on a file.]\n\n` + out;
  }
  // Enhancement C: nudge the agent to persist durable domain vocabulary.
  out += `\n\n[Tip: if you learned durable domain terms/conventions here, save them with update_context so they persist in every future turn (CONTEXT.md glossary).]`;
  return { tool_use_id: id, content: out };
}

export async function execBlastRadius(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const file = String(input.path || '').replace(/\\/g, '/').trim();
  if (!file) return { tool_use_id: id, content: 'Error: path required', is_error: true };
  const map = await getOrBuildMap(ws);
  if (!map.files.has(file)) {
    return { tool_use_id: id, content: `File "${file}" not in repo map. Use repo_map to see indexed files (must be a TS/JS source file, repo-relative path).`, is_error: true };
  }
  const { dependents, imports } = blastRadius(map, file);
  const lines = [`Blast radius for ${file}:`];
  lines.push(`\nDirect dependents (files that import it) — ${dependents.length}:`);
  lines.push(dependents.length ? dependents.map((d) => `  - ${d}`).join('\n') : '  (none)');
  lines.push(`\nThis file imports — ${imports.length}:`);
  lines.push(imports.length ? imports.map((d) => `  - ${d}`).join('\n') : '  (none)');
  return { tool_use_id: id, content: lines.join('\n') };
}

// Enhancement C: let the agent persist domain vocabulary it discovers into
// .webide/CONTEXT.md (which the runtime tail auto-injects). repo_map suggests it.
export async function execUpdateContext(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const text = String(input.content || '').trim();
  if (!text) return { tool_use_id: id, content: 'Error: content required', is_error: true };
  const dir = join(ws, '.webide');
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
  const file = join(dir, 'CONTEXT.md');
  const header = '# Project Context — glossary & conventions\n\n> Auto-injected into the agent context each turn. Keep concise.\n';
  let existing = existsSync(file) ? readFileSync(file, 'utf-8') : header;
  // Once the agent enriches the brief, drop the "auto-generated" marker so the
  // one-time onboarding directive stops firing (M17).
  existing = existing.replace(/^# Project Context — auto-generated on open[^\n]*\n?/m, '# Project Context\n')
                     .replace(/^> Starter brief from manifests[^\n]*\n?/m, '');
  const updated = existing.trimEnd() + '\n' + text + '\n';
  await writeFile(file, updated, 'utf-8');
  return { tool_use_id: id, content: `Updated .webide/CONTEXT.md (+${text.length} chars). It will be in your context next turn.` };
}
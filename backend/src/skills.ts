import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// ── Skills System (M8 / R5 — 2-tier invocation) ────
// Tier 1: registry {name, description} — always-on in the runtime tail.
// Tier 2: full SKILL.md body — lazy-loaded on demand via the `load_skill` tool.
//
// A skill is a folder containing SKILL.md:
//   ---
//   name: my-skill
//   description: Trigger-rich. Use when the user asks to ...
//   ---
//   # body (Markdown, progressive disclosure via references/*.md)
//
// Skills are discovered from two locations (merged, workspace overrides bundled):
//   1. Bundled: backend/skills/<name>/SKILL.md   (ships with the app)
//   2. Workspace: <ws>/.webide/skills/<name>/SKILL.md  (user-added, per project)

export interface Skill {
  name: string;
  description: string;
  body: string;
  source: 'bundled' | 'workspace';
  dir: string;
}

// Resolve the bundled skills dir relative to this source file (works under tsx + tsc).
const __dirname = dirname(fileURLToPath(import.meta.url));
const BUNDLED_DIR = join(__dirname, '..', 'skills');

/** Parse a SKILL.md into frontmatter fields + body. Returns null if invalid. */
function parseSkill(raw: string): { name: string; description: string; body: string } | null {
  const m = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/);
  if (!m) return null;
  const [, front, body] = m;

  const fields: Record<string, string> = {};
  for (const line of front.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    // strip surrounding quotes
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    fields[key] = val;
  }

  if (!fields.name || !fields.description) return null;
  return { name: fields.name, description: fields.description, body: body.trim() };
}

/** Scan a directory of skill folders. Silent if the dir doesn't exist. */
function scanDir(baseDir: string, source: Skill['source'], out: Map<string, Skill>): void {
  if (!existsSync(baseDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(baseDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return;
  }

  for (const folder of entries) {
    const file = join(baseDir, folder, 'SKILL.md');
    if (!existsSync(file)) continue;
    try {
      const parsed = parseSkill(readFileSync(file, 'utf-8'));
      if (!parsed) continue;
      // workspace skills override bundled ones with the same name
      out.set(parsed.name, { ...parsed, source, dir: join(baseDir, folder) });
    } catch {
      /* skip unreadable skill */
    }
  }
}

/** Load all skills (bundled first, then workspace overrides). */
export function loadSkills(workspacePath: string | null): Skill[] {
  const map = new Map<string, Skill>();
  scanDir(BUNDLED_DIR, 'bundled', map);
  if (workspacePath) scanDir(join(workspacePath, '.webide', 'skills'), 'workspace', map);
  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

/** Tier-1 registry: compact {name, description} list for the runtime tail. */
export function buildSkillRegistry(workspacePath: string | null): string {
  const skills = loadSkills(workspacePath);
  if (skills.length === 0) return '';
  const lines = skills.map((s) => `  - ${s.name}: ${s.description}`);
  return (
    `[Available Skills] — If the user's task clearly matches one of these, you SHOULD call \`load_skill\` ` +
    `with its exact name FIRST and follow its checklist — the skills encode project-preferred practices ` +
    `and produce more consistent results than improvising. Load at most one that matches; skip if none fit.\n` +
    lines.join('\n')
  );
}

/** Tier-2: full body of one skill, or null if not found. */
export function getSkillBody(workspacePath: string | null, name: string): string | null {
  const skills = loadSkills(workspacePath);
  const skill = skills.find((s) => s.name === name);
  return skill ? skill.body : null;
}

/** Names only (for error messages / validation). */
export function listSkillNames(workspacePath: string | null): string[] {
  return loadSkills(workspacePath).map((s) => s.name);
}

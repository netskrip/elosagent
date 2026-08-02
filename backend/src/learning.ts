import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';

// ── Learning System (M11 / R6 Ch8 — dual-loop) ─────
// SAFE learning that never lets the agent self-modify live.
//
//   Online loop  → capture EVIDENCE of corrections (auto from chat:edit + tool).
//   Offline loop → aggregate evidence into CANDIDATE instincts (diagnosed,
//                  but NOT active). Falsifiable-change contract per candidate.
//   Gate         → USER approves a candidate → it becomes an active INSTINCT.
//                  Active instincts are injected into the runtime tail.
//
// Layout (per workspace):
//   .webide/learning/
//     evidence/<id>.json     — one correction signal each
//     candidates/<id>.json   — proposed instinct (pending approval)
//     instincts.md           — approved, ACTIVE instincts (ACE: stable-id entries)
//
// The agent can WRITE evidence and PROPOSE candidates, but promotion to an
// active instinct is outside its edit scope (user-gated). instincts.md is
// never rewritten wholesale — entries are appended with stable IDs.

export interface Evidence {
  id: string;
  createdAt: number;
  kind: 'user_edit' | 'correction' | 'other';
  summary: string;      // short description of what went wrong / was corrected
  before?: string;      // what the agent did / original
  after?: string;       // what the user wanted / corrected
  tags?: string[];
}

export interface Candidate {
  id: string;
  createdAt: number;
  title: string;
  // Falsifiable change contract (R6):
  pattern: string;         // the recurring failure pattern
  rootCause: string;
  instinct: string;        // the proposed rule to follow next time
  evidenceIds: string[];   // supporting evidence
  expectedImprovement: string;
  possibleRegression: string;
}

function dir(ws: string, sub: string): string {
  return join(ws, '.webide', 'learning', sub);
}

function ensureDir(p: string): void {
  if (!existsSync(p)) mkdirSync(p, { recursive: true });
}

// ── Online: evidence ───────────────────────────────
export function recordEvidence(ws: string, ev: Omit<Evidence, 'id' | 'createdAt'>): Evidence {
  const evidenceDir = dir(ws, 'evidence');
  ensureDir(evidenceDir);
  const full: Evidence = { id: randomUUID().slice(0, 8), createdAt: Date.now(), ...ev };
  writeFileSync(join(evidenceDir, `${full.id}.json`), JSON.stringify(full, null, 2), 'utf-8');
  return full;
}

export function listEvidence(ws: string): Evidence[] {
  const evidenceDir = dir(ws, 'evidence');
  if (!existsSync(evidenceDir)) return [];
  const out: Evidence[] = [];
  for (const f of readdirSync(evidenceDir)) {
    if (!f.endsWith('.json')) continue;
    try { out.push(JSON.parse(readFileSync(join(evidenceDir, f), 'utf-8'))); } catch { /* skip */ }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

// ── Offline: candidates ────────────────────────────
export function saveCandidate(ws: string, c: Omit<Candidate, 'id' | 'createdAt'>): Candidate {
  const candDir = dir(ws, 'candidates');
  ensureDir(candDir);
  const full: Candidate = { id: randomUUID().slice(0, 8), createdAt: Date.now(), ...c };
  writeFileSync(join(candDir, `${full.id}.json`), JSON.stringify(full, null, 2), 'utf-8');
  return full;
}

export function listCandidates(ws: string): Candidate[] {
  const candDir = dir(ws, 'candidates');
  if (!existsSync(candDir)) return [];
  const out: Candidate[] = [];
  for (const f of readdirSync(candDir)) {
    if (!f.endsWith('.json')) continue;
    try { out.push(JSON.parse(readFileSync(join(candDir, f), 'utf-8'))); } catch { /* skip */ }
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

export function getCandidate(ws: string, id: string): Candidate | null {
  const p = join(dir(ws, 'candidates'), `${id}.json`);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, 'utf-8')); } catch { return null; }
}

function deleteCandidateFile(ws: string, id: string): void {
  const p = join(dir(ws, 'candidates'), `${id}.json`);
  try { if (existsSync(p)) unlinkSync(p); } catch { /* ignore */ }
}

// ── Gate: promote candidate → active instinct ──────
const INSTINCTS_HEADER = '# Instincts — learned rules (active)\n\n> Approved via the learning gate. Injected into the agent runtime context.\n';

export function instinctsPath(ws: string): string {
  return join(ws, '.webide', 'learning', 'instincts.md');
}

/** Approve a candidate: append it to instincts.md (ACE stable-id entry) and drop the candidate. */
export function approveCandidate(ws: string, id: string): { ok: boolean; error?: string } {
  const cand = getCandidate(ws, id);
  if (!cand) return { ok: false, error: 'candidate not found' };

  ensureDir(dir(ws, ''));
  const file = instinctsPath(ws);
  if (!existsSync(file)) writeFileSync(file, INSTINCTS_HEADER, 'utf-8');

  const entry =
    `\n## [${cand.id}] ${cand.title}\n` +
    `- Rule: ${cand.instinct}\n` +
    `- Pattern: ${cand.pattern}\n` +
    `- Root cause: ${cand.rootCause}\n` +
    `- Approved: ${new Date().toISOString()}\n`;
  appendFileSync(file, entry, 'utf-8');

  deleteCandidateFile(ws, id);
  refreshBestSkillIfExists(ws); // keep consolidated artifact in sync
  return { ok: true };
}

export interface RejectedPattern {
  id: string;
  rejectedAt: number;
  title: string;
  pattern: string;
  instinct: string;
}

/**
 * Reject a candidate. SkillOpt-inspired "rejected-edit buffer": remember the
 * rejected pattern so analyze_learning/propose_instinct won't re-propose it.
 */
export function rejectCandidate(ws: string, id: string): { ok: boolean; error?: string } {
  const cand = getCandidate(ws, id);
  if (!cand) return { ok: false, error: 'candidate not found' };

  const rejDir = dir(ws, '');
  ensureDir(rejDir);
  const file = join(rejDir, 'rejected.json');
  let list: RejectedPattern[] = [];
  if (existsSync(file)) {
    try { list = JSON.parse(readFileSync(file, 'utf-8')); } catch { list = []; }
  }
  list.push({ id: cand.id, rejectedAt: Date.now(), title: cand.title, pattern: cand.pattern, instinct: cand.instinct });
  writeFileSync(file, JSON.stringify(list, null, 2), 'utf-8');

  deleteCandidateFile(ws, id);
  return { ok: true };
}

export function listRejected(ws: string): RejectedPattern[] {
  const file = join(dir(ws, ''), 'rejected.json');
  if (!existsSync(file)) return [];
  try { return JSON.parse(readFileSync(file, 'utf-8')); } catch { return []; }
}

// ── Bounded edit ops (SkillOpt-inspired: add/delete/replace) ──
export interface InstinctEntry { id: string; title: string; rule: string; block: string; }

/** Parse instincts.md into structured entries (by "## [id] title" blocks). */
export function listInstincts(ws: string): InstinctEntry[] {
  const file = instinctsPath(ws);
  if (!existsSync(file)) return [];
  let text: string;
  try { text = readFileSync(file, 'utf-8'); } catch { return []; }
  const entries: InstinctEntry[] = [];
  const re = /^## \[([^\]]+)\] (.+)$/gm;
  const matches = [...text.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = m.index!;
    const end = i + 1 < matches.length ? matches[i + 1].index! : text.length;
    const block = text.slice(start, end).trim();
    const ruleMatch = block.match(/^- Rule:\s*(.+)$/m);
    entries.push({ id: m[1], title: m[2], rule: ruleMatch ? ruleMatch[1] : '', block });
  }
  return entries;
}

/** Retire (delete) an instinct by id — bounded "delete" edit. */
export function retireInstinct(ws: string, id: string): { ok: boolean; error?: string } {
  const file = instinctsPath(ws);
  if (!existsSync(file)) return { ok: false, error: 'no instincts file' };
  const entries = listInstincts(ws);
  const target = entries.find((e) => e.id === id);
  if (!target) return { ok: false, error: 'instinct not found' };
  const kept = entries.filter((e) => e.id !== id);
  const body = kept.map((e) => e.block).join('\n\n');
  writeFileSync(file, INSTINCTS_HEADER + (body ? '\n' + body + '\n' : ''), 'utf-8');
  refreshBestSkillIfExists(ws); // keep consolidated artifact in sync
  return { ok: true };
}

// If a best_skill.md already exists, regenerate it so it never goes stale
// relative to instincts.md (the tail prefers best_skill.md when present).
function refreshBestSkillIfExists(ws: string): void {
  if (existsSync(bestSkillPath(ws))) {
    try { consolidateInstincts(ws); } catch { /* non-fatal */ }
  }
}

// ── Consolidation → best_skill.md (SkillOpt artifact) ──
export function bestSkillPath(ws: string): string {
  return join(ws, '.webide', 'learning', 'best_skill.md');
}

/** Compress all active instincts into a single deployable best_skill.md. */
export function consolidateInstincts(ws: string): { ok: boolean; count: number; path: string } {
  const entries = listInstincts(ws);
  ensureDir(dir(ws, ''));
  const rules = entries.map((e, i) => `${i + 1}. ${e.rule || e.title}`);
  const doc =
    `# best_skill.md — consolidated instincts\n\n` +
    `> Auto-generated from ${entries.length} approved instinct(s). A compact, deployable ruleset.\n\n` +
    `## Rules\n` +
    (rules.length ? rules.join('\n') : '(none yet)') + '\n';
  const file = bestSkillPath(ws);
  writeFileSync(file, doc, 'utf-8');
  return { ok: true, count: entries.length, path: '.webide/learning/best_skill.md' };
}

/** Read the consolidated best_skill.md (deployable ruleset), if present. */
export function readBestSkill(ws: string | null): string | null {
  if (!ws) return null;
  const file = bestSkillPath(ws);
  if (!existsSync(file)) return null;
  try {
    const text = readFileSync(file, 'utf-8').trim();
    return text || null;
  } catch {
    return null;
  }
}

// ── Active instincts (for runtime tail) ────────────
const INSTINCTS_MAX_CHARS = 3000;

export function readActiveInstincts(ws: string | null): string | null {
  if (!ws) return null;
  const file = instinctsPath(ws);
  if (!existsSync(file)) return null;
  try {
    let text = readFileSync(file, 'utf-8').trim();
    // Strip the header/comment lines for the tail — keep only the rules.
    text = text.replace(/^#[^\n]*\n?/, '').replace(/^>[^\n]*\n?/gm, '').trim();
    if (!text) return null;
    if (text.length > INSTINCTS_MAX_CHARS) {
      text = text.slice(0, INSTINCTS_MAX_CHARS) + '\n... (truncated)';
    }
    return text;
  } catch {
    return null;
  }
}

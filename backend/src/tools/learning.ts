// Learning-system tool executors (M11): record/analyze/propose/retire/
// consolidate. A correction is BOTH learning evidence AND a durable "lesson"
// memory — one action, unified stores (enhancement B). Extracted from the old
// monolithic tools.ts.

import { execSaveMemory, readLessonMemories } from './memory';
import {
  recordEvidence, listEvidence, listCandidates, listRejected, listInstincts,
  retireInstinct, consolidateInstincts, saveCandidate,
} from '../learning';
import type { ToolResult } from './types';

export async function execRecordCorrection(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const summary = String(input.summary || '').trim();
  if (!summary) return { tool_use_id: id, content: 'Error: summary required', is_error: true };
  const before = input.before ? String(input.before) : undefined;
  const after = input.after ? String(input.after) : undefined;

  const ev = recordEvidence(ws, { kind: 'correction', summary, before, after });

  // Also persist as a durable lesson memory (unified learning ↔ memory).
  try {
    const body = `${summary}${before ? `\n\nBefore: ${before}` : ''}${after ? `\n\nAfter: ${after}` : ''}\n\n(evidence id: ${ev.id})`;
    await execSaveMemory(ws, 'lesson-' + ev.id, { kind: 'lesson', title: summary.slice(0, 60), content: body, tags: 'correction learning' });
  } catch { /* non-fatal */ }

  return { tool_use_id: id, content: `Recorded correction (evidence ${ev.id}) + saved as a lesson memory. It will be aggregated by analyze_learning; a rule only becomes active after the user approves it.` };
}

export function execAnalyzeLearning(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const evidence = listEvidence(ws);
  const candidates = listCandidates(ws);
  if (evidence.length === 0) {
    return { tool_use_id: id, content: 'No correction evidence recorded yet. Nothing to analyze.' };
  }
  const lines = [`Correction evidence (${evidence.length}). Look for recurring patterns, then propose candidate instincts with propose_instinct (user must approve them).`];
  for (const e of evidence) {
    lines.push(`\n- [${e.id}] (${e.kind}) ${e.summary}`);
    if (e.before) lines.push(`    before: ${e.before.slice(0, 200).replace(/\n/g, ' ')}`);
    if (e.after) lines.push(`    after:  ${e.after.slice(0, 200).replace(/\n/g, ' ')}`);
  }
  if (candidates.length) {
    lines.push(`\nExisting pending candidates: ${candidates.map((c) => `[${c.id}] ${c.title}`).join('; ')} (don't duplicate these)`);
  }
  // Unified learning ↔ memory: also surface "lesson" memories as evidence.
  const lessons = readLessonMemories(ws);
  if (lessons.length) {
    lines.push(`\nLesson memories (also consider these as evidence):`);
    for (const l of lessons) lines.push(`  - ${l}`);
  }

  const rejected = listRejected(ws);
  if (rejected.length) {
    lines.push(`\nPreviously REJECTED patterns (do NOT propose these again): ${rejected.map((r) => r.title).join('; ')}`);
  }
  return { tool_use_id: id, content: lines.join('\n') };
}

export function execRetireInstinct(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const instinctId = String(input.id || '').trim();
  if (!instinctId) return { tool_use_id: id, content: 'Error: id required', is_error: true };
  const r = retireInstinct(ws, instinctId);
  if (!r.ok) {
    const active = listInstincts(ws).map((e) => `[${e.id}] ${e.title}`).join('; ');
    return { tool_use_id: id, content: `Could not retire "${instinctId}": ${r.error}. Active instincts: ${active || '(none)'}`, is_error: true };
  }
  return { tool_use_id: id, content: `Retired instinct [${instinctId}]. It is no longer in your runtime context.` };
}

export function execConsolidateInstincts(ws: string, id: string): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const r = consolidateInstincts(ws);
  return { tool_use_id: id, content: `Consolidated ${r.count} instinct(s) into ${r.path} (deployable ruleset).` };
}

export function execProposeInstinct(ws: string, id: string, input: Record<string, unknown>): ToolResult {
  if (!ws) return { tool_use_id: id, content: 'No workspace open', is_error: true };
  const title = String(input.title || '').trim();
  const pattern = String(input.pattern || '').trim();
  const rootCause = String(input.rootCause || '').trim();
  const instinct = String(input.instinct || '').trim();
  if (!title || !pattern || !rootCause || !instinct) {
    return { tool_use_id: id, content: 'Error: title, pattern, rootCause, instinct required', is_error: true };
  }
  const evidenceIds = listEvidence(ws).map((e) => e.id);
  const c = saveCandidate(ws, {
    title, pattern, rootCause, instinct,
    evidenceIds,
    expectedImprovement: input.expectedImprovement ? String(input.expectedImprovement) : '',
    possibleRegression: input.possibleRegression ? String(input.possibleRegression) : '',
  });
  return { tool_use_id: id, content: `Proposed candidate instinct [${c.id}] "${title}". It is PENDING — it will NOT affect behavior until the user approves it in the learning gate.` };
}
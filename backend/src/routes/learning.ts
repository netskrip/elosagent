// Learning system REST routes (M11 — dual-loop, user-gated).
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import {
  listEvidence, listCandidates, approveCandidate, rejectCandidate,
  readActiveInstincts, listInstincts, retireInstinct, listRejected, consolidateInstincts,
} from '../learning';

export function learningRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  const ws = () => getWorkspace();

  r.get('/evidence', (_req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.json({ evidence: [] });
    res.json({ evidence: listEvidence(workspacePath) });
  });

  r.get('/candidates', (_req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.json({ candidates: [] });
    res.json({ candidates: listCandidates(workspacePath) });
  });

  // Validation gate: only the USER can promote a candidate to an active instinct.
  r.post('/candidates/:id/approve', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    const r2 = approveCandidate(workspacePath, req.params.id);
    if (!r2.ok) return res.status(404).json({ error: r2.error });
    res.json({ ok: true, candidates: listCandidates(workspacePath) });
  });

  r.post('/candidates/:id/reject', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    const r2 = rejectCandidate(workspacePath, req.params.id);
    if (!r2.ok) return res.status(404).json({ error: r2.error });
    res.json({ ok: true, candidates: listCandidates(workspacePath) });
  });

  r.get('/instincts', (_req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.json({ instincts: '', entries: [] });
    res.json({ instincts: readActiveInstincts(workspacePath) || '', entries: listInstincts(workspacePath) });
  });

  // Bounded edit: retire (delete) an active instinct.
  r.post('/instincts/:id/retire', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    const r2 = retireInstinct(workspacePath, req.params.id);
    if (!r2.ok) return res.status(404).json({ error: r2.error });
    res.json({ ok: true, entries: listInstincts(workspacePath) });
  });

  r.get('/rejected', (_req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.json({ rejected: [] });
    res.json({ rejected: listRejected(workspacePath) });
  });

  r.post('/consolidate', (_req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    res.json(consolidateInstincts(workspacePath));
  });

  return r;
}
// Checkpoint REST routes (M18). Extracted from the old monolithic index.ts.
// The snapshot engine has existed since M16 and auto-snapshots before every
// agent turn, but it was reachable only as an *agent tool* — the human had no
// way to see or restore a checkpoint except by asking the agent to do it. These
// endpoints put it in the UI.

import { Router } from 'express';
import { listCheckpoints, createCheckpoint, rollbackTo, isValidCheckpointHash, sanitizeCheckpointLabel } from '../checkpoint';

export function checkpointRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  const ws = () => getWorkspace();

  r.get('/', (req, res) => {
    if (!ws()) return res.status(400).json({ error: 'No workspace open' });
    try {
      res.json({ checkpoints: listCheckpoints(ws()!) });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  r.post('/', (req, res) => {
    if (!ws()) return res.status(400).json({ error: 'No workspace open' });
    const { label } = req.body || {};
    if (label !== undefined && typeof label !== 'string') {
      return res.status(400).json({ error: 'label must be a string' });
    }
    const result = createCheckpoint(ws()!, sanitizeCheckpointLabel(label) || 'manual checkpoint');
    if (!result.ok) return res.status(500).json({ error: result.error });
    res.json({ ok: true, hash: result.hash });
  });

  r.post('/rollback', (req, res) => {
    if (!ws()) return res.status(400).json({ error: 'No workspace open' });
    const { hash } = req.body || {};
    if (!isValidCheckpointHash(hash)) {
      return res.status(400).json({ error: 'hash must be a valid checkpoint hash' });
    }
    const result = rollbackTo(ws()!, hash);
    if (!result.ok) return res.status(400).json({ error: result.error });
    res.json({ ok: true });
  });

  return r;
}
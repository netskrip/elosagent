// Provider REST routes. Extracted from the old monolithic index.ts.
import { Router } from 'express';
import { upsertProvider, listProviders, deleteProvider, activateProvider, setModel, getActiveProvider, isConfigured } from '../provider';

export function providerRoutes(): Router {
  const r = Router();

  r.get('/', (_req, res) => {
    res.json({ providers: listProviders(), active: getActiveProvider()?.id || null });
  });

  r.post('/', async (req, res) => {
    const { name, baseURL, apiKey } = req.body;
    if (!name || !baseURL || !apiKey) return res.status(400).json({ error: 'name, baseURL, apiKey required' });
    try { res.json(await upsertProvider({ name, baseURL, apiKey })); }
    catch (err: any) { res.status(400).json({ error: err.message }); }
  });

  r.put('/:id', async (req, res) => {
    const { name, baseURL, apiKey } = req.body;
    try { res.json(await upsertProvider({ id: req.params.id, name, baseURL, apiKey })); }
    catch (err: any) { res.status(400).json({ error: err.message }); }
  });

  r.delete('/:id', (req, res) => res.json({ ok: deleteProvider(req.params.id) }));
  r.post('/:id/activate', (req, res) => res.json({ ok: activateProvider(req.params.id) }));
  r.post('/:id/model', (req, res) => {
    const { model } = req.body;
    if (!model) return res.status(400).json({ error: 'model required' });
    res.json({ ok: setModel(req.params.id, model), model });
  });

  r.get('/status', (_req, res) => {
    res.json({ configured: isConfigured(), active: getActiveProvider() });
  });

  return r;
}
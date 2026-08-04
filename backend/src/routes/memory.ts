// Memory Vault REST routes. Extracted from the old monolithic index.ts.

import { Router } from 'express';
import { existsSync, readdirSync, readFileSync, unlinkSync } from 'fs';
import { join, resolve, relative } from 'path';

export function memoryRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  const ws = () => getWorkspace();

  r.get('/list', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.json({ memories: [] });
    const kind = req.query.kind as string || '';
    const vaultDir = join(workspacePath, '.webide', 'memory');
    if (!existsSync(vaultDir)) return res.json({ memories: [] });

    const files = readdirSync(vaultDir)
      .filter(f => f.endsWith('.md'))
      .sort()
      .reverse()
      .map(f => {
        const content = readFileSync(join(vaultDir, f), 'utf-8');
        const title = content.match(/^title:\s*(.+)$/m)?.[1] || f;
        const k = content.match(/^kind:\s*(.+)$/m)?.[1] || '';
        const tags = content.match(/^tags:\s*(.+)$/m)?.[1] || '';
        const created = content.match(/^created:\s*(.+)$/m)?.[1] || '';
        const body = content.replace(/---[\s\S]*?---\n*/, '').trim();
        return { file: f, title, kind: k, tags, created, snippet: body.slice(0, 150) };
      });

    const filtered = kind ? files.filter(m => m.kind === kind) : files;
    res.json({ memories: filtered });
  });

  r.get('/read', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    const file = req.query.file as string;
    if (!file) return res.status(400).json({ error: 'file query param required' });
    // STRESS_REPORT #4: memory endpoints must also use robust containment.
    const base = resolve(workspacePath, '.webide', 'memory');
    const fullPath = resolve(base, file);
    const rel = relative(base, fullPath);
    if (rel.startsWith('..') || rel.startsWith('/')) return res.status(400).json({ error: 'Invalid path' });
    if (!existsSync(fullPath)) return res.status(404).json({ error: 'Not found' });
    const content = readFileSync(fullPath, 'utf-8');
    res.json({ file, content });
  });

  r.delete('/delete', (req, res) => {
    const workspacePath = ws();
    if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
    const file = req.query.file as string;
    if (!file) return res.status(400).json({ error: 'file query param required' });
    const base = resolve(workspacePath, '.webide', 'memory');
    const fullPath = resolve(base, file);
    const rel = relative(base, fullPath);
    if (rel.startsWith('..') || rel.startsWith('/')) return res.status(400).json({ error: 'Invalid path' });
    try {
      unlinkSync(fullPath);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  return r;
}
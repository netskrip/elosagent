// File read/write REST routes + filesystem browser.
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import { existsSync, statSync, readFileSync } from 'fs';
import { writeFile, mkdir } from 'fs/promises';
import { resolvePath, BINARY_EXTS } from '../tree';

export function fileRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  const ws = () => getWorkspace();

  r.get('/read', (req, res) => {
    try {
      const path = req.query.path as string;
      if (!path) return res.status(400).json({ error: 'path query param required' });

      // Reject binary extensions early
      const ext = path.split('.').pop()?.toLowerCase();
      if (ext && BINARY_EXTS.has('.' + ext)) {
        return res.status(400).json({ error: 'Cannot read binary file as text' });
      }

      const fullPath = resolvePath(path, ws());
      if (!existsSync(fullPath)) return res.status(404).json({ error: 'File not found' });
      if (!statSync(fullPath).isFile()) return res.status(400).json({ error: 'Not a file' });

      let content: string;
      try {
        content = readFileSync(fullPath, 'utf-8');
      } catch {
        return res.status(400).json({ error: 'Cannot read file — likely binary or encoded' });
      }

      res.json({ path, content });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  r.post('/write', async (req, res) => {
    try {
      const { path, content } = req.body;
      // STRESS_REPORT #10: type-validate inputs — array/object/number previously
      // threw raw ERR_INVALID_ARG_TYPE 500s.
      if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path must be a non-empty string' });
      if (typeof content !== 'string') return res.status(400).json({ error: 'content must be a string' });
      const fullPath = resolvePath(path, ws());
      const dir = dirnameOf(fullPath);
      if (!existsSync(dir) || !statSync(dir).isDirectory()) await mkdir(dir, { recursive: true });
      await writeFile(fullPath, content, 'utf-8');
      res.json({ ok: true, path });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  return r;
}

// Path helper (avoid importing node:path in this module for one use).
function dirnameOf(p: string): string {
  const idx = p.lastIndexOf('/');
  const idx2 = p.lastIndexOf('\\');
  const cut = Math.max(idx, idx2);
  return cut <= 0 ? p : p.slice(0, cut);
}
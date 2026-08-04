// Filesystem browser route for the folder picker (/api/fs/browse).
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import { existsSync, readdirSync } from 'fs';
import { join } from 'path';
import { getParentDir } from '../tree';

export function fsBrowseRoutes(): Router {
  const r = Router();

  r.get('/browse', (req, res) => {
    const reqPath = req.query.path as string;

    try {
      // No path = list drives (Windows) or root (Unix)
      if (!reqPath) {
        if (process.platform === 'win32') {
          const drives: string[] = [];
          for (const letter of 'CDEFGHIJKLMNOP') {
            const drive = `${letter}:\\`;
            if (existsSync(drive)) drives.push(drive);
          }
          return res.json({ path: '', parent: null, dirs: drives.map(d => ({ name: d, path: d })) });
        }
      }

      const target = reqPath || (process.platform === 'win32' ? '' : '/');
      if (!target) return res.json({ path: '', parent: null, dirs: [] });

      const entries = readdirSync(target, { withFileTypes: true });
      const dirs = entries
        .filter(e => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
        .map(e => ({ name: e.name, path: join(target, e.name) }))
        .sort((a, b) => a.name.localeCompare(b.name));

      // Compute parent
      const parent = getParentDir(target);

      res.json({ path: target, parent, dirs });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  return r;
}
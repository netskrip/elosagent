// Workspace / recent / session / preview REST routes.
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { readDirectoryTree } from '../tree';
import { addRecent, removeRecent, listRecent } from '../recent';
import { loadSession, saveSession, getSession } from '../session';
import { isExistingProject, buildStarterBrief, hasContext } from '../onboard';
import { state } from '../state';

export function workspaceRoutes(getWorkspace: () => string | null, setWorkspace: (p: string) => void): Router {
  const r = Router();

  r.post('/open', (req, res) => {
    const { path } = req.body;
    if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (non-empty string)' });
    try {
      const tree = readDirectoryTree(path);
      setWorkspace(path);
      addRecent(path); // record only after a successful read

      // Onboarding (M17): existing project + no brief yet → write a cheap starter
      // brief so the agent isn't blind. The runtime tail auto-injects it (M9).
      let onboarded = false;
      try {
        if (isExistingProject(path) && !hasContext(path)) {
          mkdirSync(join(path, '.webide'), { recursive: true });
          writeFileSync(join(path, '.webide', 'CONTEXT.md'), buildStarterBrief(path), 'utf-8');
          onboarded = true;
        }
      } catch { /* non-fatal */ }

      res.json({ path, tree, onboarded });
    }
    catch (err) { res.status(500).json({ error: String(err) }); }
  });

  r.get('/current', (_req, res) => res.json({ path: getWorkspace() }));

  // Delete ElosAgent's per-project data folder (.webide) — memory, chat history,
  // checkpoints, learning, CONTEXT.md, skills. The project itself is untouched.
  // The client sends the workspace path explicitly (the global REST workspace can
  // be pointed at a different tab, so trusting it here would delete the wrong
  // project's data). We only ever touch <path>/.webide — never the path itself.
  r.delete('/webide', (req, res) => {
    const { path } = (req.body || {}) as { path?: unknown };
    if (typeof path !== 'string' || !path) {
      return res.status(400).json({ error: 'path required (the local workspace to clean)' });
    }
    const target = join(path, '.webide');
    // Safety: the target must end with exactly ".webide" and the parent must be
    // an absolute path — never allow deleting anything other than <path>/.webide.
    if (!/^[a-zA-Z]:[\\/]/.test(path) && !path.startsWith('/')) {
      return res.status(400).json({ error: 'path must be an absolute local path' });
    }
    const base = target.replace(/[\\/]+$/, '');
    if (base.split(/[\\/]/).pop() !== '.webide') {
      return res.status(400).json({ error: 'Invalid target' });
    }
    if (!existsSync(target)) return res.status(404).json({ error: 'No ElosAgent data in this project (.webide not found)' });
    try {
      rmSync(target, { recursive: true, force: true });
      // Clear the in-memory conversation/tools state for this workspace so a
      // later message can't resurrect the deleted chat from memory.
      for (const [sid, wsPath] of state.socketWorkspaces.entries()) {
        if (wsPath === path) {
          state.conversations.set(sid, []);
        }
      }
      res.json({ ok: true, path });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  // Recent workspaces
  r.get('/recent', (_req, res) => res.json({ recent: listRecent() }));
  r.delete('/recent', (req, res) => {
    const path = (req.query.path as string) || (req.body && req.body.path);
    if (!path) return res.status(400).json({ error: 'path required' });
    removeRecent(path);
    res.json({ ok: true, recent: listRecent() });
  });

  // Session (open workspace tabs) persistence
  r.get('/session', (_req, res) => {
    const s = getSession();
    // Re-validate: drop paths that no longer exist
    const valid = s.openWorkspaces.filter(p => existsSync(p));
    const active = valid.includes(s.activeWorkspace) ? s.activeWorkspace : (valid[0] || '');
    res.json({ openWorkspaces: valid, activeWorkspace: active });
  });
  r.post('/session', (req, res) => {
    const { openWorkspaces, activeWorkspace } = req.body || {};
    if (!Array.isArray(openWorkspaces)) return res.status(400).json({ error: 'openWorkspaces array required' });
    saveSession(openWorkspaces, activeWorkspace || '');
    res.json({ ok: true });
  });

  return r;
}

// Helper to mount workspace routes under /api/workspace AND /api (session).
export function sessionRoutes(): Router {
  const r = Router();
  r.get('/', (_req, res) => {
    const s = getSession();
    const valid = s.openWorkspaces.filter(p => existsSync(p));
    const active = valid.includes(s.activeWorkspace) ? s.activeWorkspace : (valid[0] || '');
    res.json({ openWorkspaces: valid, activeWorkspace: active });
  });
  r.post('/', (req, res) => {
    const { openWorkspaces, activeWorkspace } = req.body || {};
    if (!Array.isArray(openWorkspaces)) return res.status(400).json({ error: 'openWorkspaces array required' });
    saveSession(openWorkspaces, activeWorkspace || '');
    res.json({ ok: true });
  });
  return r;
}

// Auto-preview static server (Tasklet.ai-style live preview).
// Serves the current workspace on a fixed local port so the Preview tab can
// show the agent's result the moment files are written. See UX_REPORT.md Part 3.
import { createServer } from 'http';
import { resolve, relative } from 'path';
import { readFileSync } from 'fs';

export const PREVIEW_PORT = 7699;
const PREVIEW_MIME: Record<string, string> = { '.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.ico':'image/x-icon','.woff2':'font/woff2' };
let previewServerUp = false;
function ensurePreviewServer(getWorkspace: () => string | null) {
  if (previewServerUp) return;
  previewServerUp = true;
  createServer((req, res) => {
    try {
      const workspacePath = getWorkspace();
      if (!workspacePath) { res.writeHead(503); return res.end('no workspace open'); }
      let rel = decodeURIComponent((req.url || '/').split('?')[0]);
      if (rel === '/' || rel === '') rel = '/index.html';
      const wsRoot = resolve(workspacePath);
      const fp = resolve(wsRoot, '.' + rel);
      if (fp !== wsRoot && relative(wsRoot, fp).startsWith('..')) { res.writeHead(403); return res.end('forbidden'); }
      const data = readFileSync(fp);
      const ext = fp.slice(fp.lastIndexOf('.'));
      res.writeHead(200, { 'content-type': PREVIEW_MIME[ext.toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    } catch { res.writeHead(404); res.end('not found'); }
  }).listen(PREVIEW_PORT, '127.0.0.1');
}
function workspaceHasIndex(getWorkspace: () => string | null): boolean {
  const workspacePath = getWorkspace();
  if (!workspacePath) return false;
  try { return existsSync(join(workspacePath, 'index.html')) || existsSync(join(workspacePath, 'index.htm')); }
  catch { return false; }
}

export function previewRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  r.post('/ensure', (_req, res) => {
    if (!getWorkspace()) return res.status(400).json({ error: 'no workspace open' });
    ensurePreviewServer(getWorkspace);
    res.json({ url: `http://localhost:${PREVIEW_PORT}/`, hasIndex: workspaceHasIndex(getWorkspace) });
  });

  // Lets the Preview tab render an honest "● Live · localhost:7699" status chip
  // instead of being a black box (UX_REPORT.md Part 3).
  r.get('/status', (_req, res) => {
    res.json({
      up: previewServerUp,
      url: previewServerUp ? `http://localhost:${PREVIEW_PORT}/` : null,
      port: PREVIEW_PORT,
      hasIndex: workspaceHasIndex(getWorkspace),
      workspace: getWorkspace() || null,
    });
  });

  return r;
}
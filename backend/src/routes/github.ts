// GitHub REST routes (connect, device flow, repos, staging, commit, PR, push).
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import {
  connectGitHub, disconnectGitHub, getAuth, isConnected, toPublicGitHubAuth,
  listRepos, getRepoTree, getFolderContents, readRepoFile, getDefaultBranch,
  listBranches, stageWrite, discardStaged, readStaging, deleteStaging, writeStaging,
  commitChanges, checkConflicts, getRateLimit, invalidateRepoCache, pushLocalToGitHub,
  getCommitHistory, createBranch, deleteBranch, pullLatest, createPullRequest,
  resolveConflictKeepMine, resolveConflictKeepTheirs,
} from '../github';
import { scanSecrets, groupFindings, suggestGitignore } from '../secrets';
import { isPathInsideWorkspace } from '../tree';
import {
  deviceFlowStart, deviceFlowPoll, deviceFlowAvailable,
  detectLfsPatterns, matchesLfs,
} from '../github';

export function githubRoutes(getWorkspace: () => string | null): Router {
  const r = Router();
  const ws = () => getWorkspace();

  r.post('/connect', async (req, res) => {
    const { token } = req.body || {};
    if (!token) return res.status(400).json({ error: 'token required' });
    try {
      const auth = await connectGitHub(token);
      res.json({ ok: true, auth: toPublicGitHubAuth(auth) });
    } catch (err: any) {
      res.status(401).json({ error: err.message });
    }
  });

  r.delete('/disconnect', (_req, res) => {
    disconnectGitHub();
    res.json({ ok: true });
  });

  // ── Device Flow (U36, Phase 4) ────────────────────
  r.get('/device/available', (_req, res) => {
    res.json({ available: deviceFlowAvailable() });
  });

  r.post('/device/start', async (_req, res) => {
    try {
      const result = await deviceFlowStart();
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/device/poll', async (req, res) => {
    try {
      const { flowId } = req.body || {};
      if (!flowId) return res.status(400).json({ error: 'flowId required' });
      const result = await deviceFlowPoll(flowId);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/status', (_req, res) => {
    const auth = getAuth();
    // STRESS_REPORT #7: NEVER serialize the raw GitHubAuth (it contains `token`).
    res.json({ connected: isConnected(), auth: auth ? toPublicGitHubAuth(auth) : null, rateLimit: getRateLimit() });
  });

  r.get('/rate-limit', (_req, res) => {
    res.json(getRateLimit());
  });

  r.get('/repos', async (req, res) => {
    try {
      const search = (req.query.q as string) || '';
      const page = Number(req.query.page) || 1;
      const result = await listRepos(search, page);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/repos/:owner/:repo/tree', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const branch = (req.query.branch as string) || (await getDefaultBranch(owner, repo));
      const result = await getRepoTree(owner, repo, branch);
      // LFS detection (E16): mark files that are LFS-tracked as read-only
      let lfsPatterns: string[] | null = null;
      try { lfsPatterns = await detectLfsPatterns(owner, repo, branch); } catch { /* non-fatal */ }
      const markLfs = (nodes: typeof result.tree): typeof result.tree => nodes.map(node => ({
        ...node,
        isLfs: node.type === 'file' && !!lfsPatterns?.some(pattern => matchesLfs(node.path, pattern)),
        children: node.children ? markLfs(node.children) : undefined,
      }));
      res.json({ ...result, tree: markLfs(result.tree), branch, usesLfs: !!lfsPatterns });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/repos/:owner/:repo/contents', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const branch = (req.query.branch as string) || (await getDefaultBranch(owner, repo));
      const path = (req.query.path as string) || '';
      const items = await getFolderContents(owner, repo, branch, path);
      let lfsPatterns: string[] | null = null;
      try { lfsPatterns = await detectLfsPatterns(owner, repo, branch); } catch { /* non-fatal */ }
      res.json({
        items: items.map(item => ({
          ...item,
          isLfs: item.type === 'file' && !!lfsPatterns?.some(pattern => matchesLfs(item.path, pattern)),
        })),
        branch,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/repos/:owner/:repo/file', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const branch = (req.query.branch as string) || (await getDefaultBranch(owner, repo));
      const path = req.query.path as string;
      if (!path) return res.status(400).json({ error: 'path query param required' });
      const result = await readRepoFile(owner, repo, branch, path);
      let lfsPatterns: string[] | null = null;
      try { lfsPatterns = await detectLfsPatterns(owner, repo, branch); } catch { /* non-fatal */ }
      const isLfs = !!lfsPatterns?.some(pattern => matchesLfs(path, pattern));
      res.json({ ...result, path, branch, isLfs });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.get('/repos/:owner/:repo/branches', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const branches = await listBranches(owner, repo);
      res.json({ branches });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── GitHub staging ─────────────────────────────────
  r.get('/staging/:owner/:repo/:branch', (req, res) => {
    try {
      const { owner, repo, branch } = req.params;
      const buffer = readStaging(owner, repo, branch);
      res.json({ buffer });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/staging/:owner/:repo/:branch', (req, res) => {
    try {
      const { owner, repo, branch } = req.params;
      const { path, content, writtenBy, baseSha, baseCommitSha } = req.body || {};
      if (!path || content === undefined) return res.status(400).json({ error: 'path and content required' });
      const buffer = stageWrite(owner, repo, branch, path, content, writtenBy || 'editor', baseSha || null, baseCommitSha || '');
      res.json({ buffer });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.delete('/staging/:owner/:repo/:branch', (req, res) => {
    try {
      const { owner, repo, branch } = req.params;
      const path = (req.query.path as string) || '';
      discardStaged(owner, repo, branch, path || undefined);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── GitHub commit (Tree API, batch) ───────────────
  r.post('/repos/:owner/:repo/commit', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { branch, message, entries, createBranch, baseCommitSha } = req.body || {};
      if (!branch || !message) return res.status(400).json({ error: 'branch and message required' });
      if (!Array.isArray(entries) || entries.length === 0) return res.status(400).json({ error: 'entries array required' });

      // Conflict check (U28/E6)
      const check = await checkConflicts(owner, repo, branch, entries.map((e: any) => ({
        path: e.path,
        baseSha: e.baseSha ?? null,
        kind: e.kind,
      })));
      if (!check.safe) {
        return res.status(409).json({
          error: 'conflict',
          conflicts: check.conflicts,
          message: 'Some files changed on the remote. Resolve conflicts first.',
        });
      }

      const result = await commitChanges(owner, repo, branch, message, entries, {
        createBranch: !!createBranch,
        baseCommitSha,
      });

      // Clear staging for committed files
      const remaining = readStaging(owner, repo, branch);
      if (remaining) {
        for (const e of entries) delete remaining.files[e.path];
        // Remove empty buffer
        if (Object.keys(remaining.files).length === 0) {
          deleteStaging(owner, repo, branch);
        } else {
          // bump baseCommitSha after commit
          remaining.baseCommitSha = result.sha;
          writeStaging(remaining);
        }
      }

      // Invalidate repo cache — tree/refs changed
      invalidateRepoCache(owner, repo);

      res.json({ ok: true, result });
    } catch (err: any) {
      const isConflict = /conflict/i.test(err.message || '');
      res.status(isConflict ? 409 : 400).json({ error: err.message });
    }
  });

  r.post('/repos/:owner/:repo/compare', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { branch, files } = req.body || {};
      if (!branch || !Array.isArray(files)) return res.status(400).json({ error: 'branch and files array required' });
      const check = await checkConflicts(owner, repo, branch, files);
      res.json(check);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── GitHub Phase 3: branches / history / PR / pull ─
  r.get('/repos/:owner/:repo/commits', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const branch = (req.query.branch as string) || (await getDefaultBranch(owner, repo));
      const page = Number(req.query.page) || 1;
      const result = await getCommitHistory(owner, repo, branch, page);
      res.json({ ...result, branch });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/repos/:owner/:repo/branches', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { from, name } = req.body || {};
      if (!name) return res.status(400).json({ error: 'name required' });
      const fromBranch = from || (await getDefaultBranch(owner, repo));
      await createBranch(owner, repo, fromBranch, name);
      res.json({ ok: true, branches: await listBranches(owner, repo) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.delete('/repos/:owner/:repo/branches/:branch', async (req, res) => {
    try {
      const { owner, repo, branch } = req.params;
      await deleteBranch(owner, repo, branch);
      res.json({ ok: true, branches: await listBranches(owner, repo) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/repos/:owner/:repo/pull', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { branch } = req.body || {};
      const targetBranch = branch || (await getDefaultBranch(owner, repo));
      const result = await pullLatest(owner, repo, targetBranch);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/repos/:owner/:repo/pulls', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { head, base, title, body } = req.body || {};
      if (!head || !base || !title) return res.status(400).json({ error: 'head, base, title required' });
      const result = await createPullRequest(owner, repo, head, base, title, body);
      res.json({ ok: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // Conflict resolution (U28/E6): keep mine / keep theirs
  r.post('/repos/:owner/:repo/conflict/keep-mine', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { branch, path } = req.body || {};
      if (!branch || !path) return res.status(400).json({ error: 'branch and path required' });
      await resolveConflictKeepMine(owner, repo, branch, path);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  r.post('/repos/:owner/:repo/conflict/keep-theirs', async (req, res) => {
    try {
      const { owner, repo } = req.params;
      const { branch, path } = req.body || {};
      if (!branch || !path) return res.status(400).json({ error: 'branch and path required' });
      await resolveConflictKeepTheirs(owner, repo, branch, path);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── GitHub: secret scan + push local (Phase 2) ─────
  r.post('/scan-secrets', (req, res) => {
    const workspacePath = ws();
    const { path } = req.body || {};
    if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (string)' });
    // STRESS_REPORT #6: don't let this become a secret-finding oracle for
    // arbitrary directories — constrain to the active workspace root.
    if (!workspacePath || !isPathInsideWorkspace(path, workspacePath)) {
      return res.status(400).json({ error: 'path must be inside the active workspace' });
    }
    try {
      const findings = scanSecrets(path);
      const groups = groupFindings(findings);
      res.json({ findings, groups, count: findings.length });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  r.post('/gitignore-suggest', (req, res) => {
    const workspacePath = ws();
    const { path } = req.body || {};
    if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (string)' });
    if (!workspacePath || !isPathInsideWorkspace(path, workspacePath)) {
      return res.status(400).json({ error: 'path must be inside the active workspace' });
    }
    try {
      const suggestion = suggestGitignore(path);
      res.json({ suggestion });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  r.post('/push-local', async (req, res) => {
    const { path, repoName, description, private: isPrivate, branch, excludePaths, includeGitignore, addGitignore } = req.body || {};
    if (!path) return res.status(400).json({ error: 'path required' });
    if (!repoName) return res.status(400).json({ error: 'repoName required' });
    try {
      const result = await pushLocalToGitHub(path, {
        repoName,
        description: description || '',
        private: !!isPrivate,
        branch: branch || 'main',
        excludePaths: Array.isArray(excludePaths) ? excludePaths : [],
        includeGitignore: includeGitignore !== false,
        addGitignore: typeof addGitignore === 'string' ? addGitignore : undefined,
      }, (done, total, file) => {
        // Progress via JSON can't stream easily; log it. UI polls or waits.
        if (done % 10 === 0 || done === total) {
          console.log(`[github] push-local ${done}/${total} (${file})`);
        }
      });
      invalidateRepoCache(result.owner, result.repo);
      res.json({ ok: true, result });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  return r;
}
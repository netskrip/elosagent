import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { randomUUID } from 'crypto';
import { readdirSync, statSync, readFileSync, unlinkSync, existsSync, mkdirSync, writeFileSync, chmodSync, realpathSync } from 'fs';
import { join, dirname, relative, resolve } from 'path';
import { mkdir, writeFile } from 'fs/promises';
import * as pty from 'node-pty';

import { upsertProvider, listProviders, deleteProvider, activateProvider, setModel, getActiveProvider, isConfigured, loadPersisted } from './provider';
import { runAgent, repairConversation } from './agent';
import { loadRecent, addRecent, removeRecent, listRecent } from './recent';
import { recordEvidence, listEvidence, listCandidates, approveCandidate, rejectCandidate, readActiveInstincts, listInstincts, retireInstinct, listRejected, consolidateInstincts } from './learning';
import { stopAllServers, hookProcessCleanup } from './servers';
import { isExistingProject, buildStarterBrief, hasContext } from './onboard';
import { exploreWorkspace } from './explore';
import { loadSession, saveSession, getSession } from './session';
import {
  loadGitHubState, connectGitHub, disconnectGitHub, getAuth, isConnected, toPublicGitHubAuth,
  listRepos, getRepoTree, getFolderContents, readRepoFile, getDefaultBranch,
  listBranches, getBranchHead, stageWrite, stageDelete, discardStaged,
  readStaging, deleteStaging, writeStaging, commitChanges, checkConflicts, getRateLimit,
  invalidateRepoCache, pushLocalToGitHub,
  getCommitHistory, createBranch, deleteBranch, pullLatest, createPullRequest,
  resolveConflictKeepMine, resolveConflictKeepTheirs,
} from './github';
import { scanSecrets, groupFindings, suggestGitignore } from './secrets';
import { listTraceRuns, getTraceRun } from './trace';
import {
  parseAllowedOrigins, isOriginAllowed, evaluateBootstrapRequest,
  isTruthyEnv, tokensMatch, createBootstrapRejectionLogger,
} from './security';
import {
  deviceFlowStart, deviceFlowPoll, deviceFlowAvailable,
  detectLfsPatterns, matchesLfs,
} from './github';

const app = express();
app.use(express.json({ limit: '10mb' }));

// ── Security: origin allow-list + per-session token ──
// The app is single-user and local, but ANY website the user visits could
// otherwise connect to ws://localhost:7676 / call the REST API cross-origin
// (socket.io CORS '*' + no auth) → full RCE from a drive-by page (STRESS_REPORT
// #1, #6, #7). Mitigation:
//   • REST + socket.io only accept requests from the EXACT frontend origin(s).
//   • A per-session token (generated at boot, handed out by bootstrap) must be
//     presented by the frontend on socket connect and as a REST header.
// All the rules live in ./security so they can be unit-tested without a server.
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env, message => console.warn(message));

// Session token: random at boot. Frontend fetches /api/health/bootstrap to get
// it, then sends it on every socket connect + REST request. Simpler & more
// robust than a static env secret for a local single-user app.
const SESSION_TOKEN = randomUUID().replace(/-/g, '').slice(0, 32);

function originAllowed(origin: string | undefined): boolean {
  return isOriginAllowed(origin, ALLOWED_ORIGINS);
}

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true); // non-browser (curl) — token still required below
    if (originAllowed(origin)) return callback(null, true);
    return callback(new Error('Origin not allowed by CORS'));
  },
}));

// REST auth gate: every /api/* request (except the bootstrap endpoint) must
// carry the session token. Blocks cross-site calls even if CORS were bypassed.
app.use('/api', (req, res, next) => {
  if (req.path === '/health/bootstrap') return next();
  const token = req.headers['x-elos-token'] || req.headers['x-session-token'];
  if (!tokensMatch(token, SESSION_TOKEN)) {
    return res.status(401).json({ error: 'Unauthorized — missing/invalid session token' });
  }
  next();
});

const httpServer = createServer(app);
// Strict handshake: only allow the frontend origin AND require the session token
// as a socket.io auth payload. This is what kills the cross-site RCE.
const io = new Server(httpServer, {
  maxHttpBufferSize: 10 * 1024 * 1024,
  cors: {
    origin: (origin, cb) => cb(null, originAllowed(origin)),
    methods: ['GET', 'POST'],
    credentials: true,
  },
});
io.use((socket, next) => {
  const origin = (socket.handshake.headers as any).origin as string | undefined;
  if (!originAllowed(origin)) {
    return next(new Error('Origin not allowed'));
  }
  const token = (socket.handshake.auth as any)?.token;
  if (!tokensMatch(token, SESSION_TOKEN)) {
    return next(new Error('Invalid session token'));
  }
  next();
});

// ── State ──────────────────────────────────────────
let workspacePath: string | null = null; // current active workspace (for REST endpoints)
const socketWorkspaces = new Map<string, string>(); // socketId → workspacePath
const conversations = new Map<string, any[]>();
const terminals = new Map<string, pty.IPty>();
const runningAgents = new Map<string, AbortController>(); // socketId → abort controller for in-flight agent

function getSocketWorkspace(socketId: string): string | null {
  return socketWorkspaces.get(socketId) || workspacePath;
}

// ── Chat persistence helpers ───────────────────────
// GitHub workspaces have NO local path ("owner/repo @ branch") — chat/tools
// persistence is skipped for them (conversation is kept in memory for the
// session, staging lives in ~/.elosagent/staging).
function isGithubWsPath(ws: string | null): boolean {
  if (!ws) return false;
  return /^[^/@\s]+\/[^/@\s]+\s*@\s*/.test(ws.trim());
}

function chatFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'conversation.json');
}

function saveConversation(conv: any[], ws?: string | null): void {
  const filePath = chatFilePathFor(ws || workspacePath);
  if (!filePath) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(conv, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

// ── Tools persistence ──────────────────────────────
function toolsFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'tools.json');
}

function saveToolsHistory(tools: any[], ws: string | null): void {
  const filePath = toolsFilePathFor(ws);
  if (!filePath || tools.length === 0) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(tools, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

function loadToolsHistory(ws: string | null): any[] {
  const filePath = toolsFilePathFor(ws);
  if (!filePath) return [];
  try {
    if (!existsSync(filePath)) return [];
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch { return []; }
}

function loadConversationFor(ws: string | null): any[] {
  const filePath = chatFilePathFor(ws);
  if (!filePath) return [];
  try {
    if (!existsSync(filePath)) return [];
    const raw = readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch { return []; }
}

// ── Resume state (interrupted agent) ────────────────
// When the connection drops mid-turn we PAUSE the agent (abort) but keep the
// conversation + the interrupted user request on disk, so a reconnect can offer
// "Lanjutkan" and resume from exactly where it stopped — no re-explaining.
// Storage mirrors the conversation file: .webide/chat/resume.json (GitHub ws
// are skipped — same as chat persistence).
function resumeFilePathFor(ws: string | null): string {
  if (!ws || isGithubWsPath(ws)) return '';
  return join(ws, '.webide', 'chat', 'resume.json');
}

function saveResumeState(ws: string | null, conv: any[]): void {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return;
  try {
    // Repair first so the saved conversation is a valid resume point.
    repairConversation(conv as any[]);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(conv, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

function loadResumeState(ws: string | null): { conv: any[]; hasResume: boolean } {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return { conv: [], hasResume: false };
  try {
    if (!existsSync(filePath)) return { conv: [], hasResume: false };
    const conv = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(conv) || conv.length === 0) return { conv: [], hasResume: false };
    repairConversation(conv as any[]);
    return { conv: conv.length > 0 ? conv : [], hasResume: conv.length > 0 };
  } catch { return { conv: [], hasResume: false }; }
}

function clearResumeState(ws: string | null): void {
  const filePath = resumeFilePathFor(ws);
  if (!filePath) return;
  try { unlinkSync(filePath); } catch { /* non-fatal */ }
}

// ── Load persisted providers ───────────────────────
loadPersisted();
loadRecent();
loadSession();
loadGitHubState();
hookProcessCleanup();

// ── Auto-configure provider from env (if none persisted) ──
const envBaseURL = process.env.OPENAI_BASE_URL;
const envApiKey = process.env.OPENAI_API_KEY;
if (envBaseURL && envApiKey && !isConfigured()) {
  upsertProvider({ name: 'default', baseURL: envBaseURL, apiKey: envApiKey })
    .then(() => console.log('[provider] auto-configured from env'))
    .catch(e => console.log('[provider] env auto-config failed:', e.message));
}

// ── Provider API ──────────────────────────────────
app.get('/api/providers', (_req, res) => {
  res.json({ providers: listProviders(), active: getActiveProvider()?.id || null });
});

app.post('/api/providers', async (req, res) => {
  const { name, baseURL, apiKey } = req.body;
  if (!name || !baseURL || !apiKey) return res.status(400).json({ error: 'name, baseURL, apiKey required' });
  try { res.json(await upsertProvider({ name, baseURL, apiKey })); }
  catch (err: any) { res.status(400).json({ error: err.message }); }
});

app.put('/api/providers/:id', async (req, res) => {
  const { name, baseURL, apiKey } = req.body;
  try { res.json(await upsertProvider({ id: req.params.id, name, baseURL, apiKey })); }
  catch (err: any) { res.status(400).json({ error: err.message }); }
});

app.delete('/api/providers/:id', (req, res) => res.json({ ok: deleteProvider(req.params.id) }));
app.post('/api/providers/:id/activate', (req, res) => res.json({ ok: activateProvider(req.params.id) }));
app.post('/api/providers/:id/model', (req, res) => {
  const { model } = req.body;
  if (!model) return res.status(400).json({ error: 'model required' });
  res.json({ ok: setModel(req.params.id, model), model });
});

app.get('/api/providers/status', (_req, res) => {
  res.json({ configured: isConfigured(), active: getActiveProvider() });
});

// ── File API ───────────────────────────────────────
// STRESS_REPORT #4/#5: robust containment (sibling-prefix + symlink safe).
function resolvePath(p: string): string {
  if (!workspacePath) throw new Error('No workspace open');
  const base = resolve(workspacePath);
  const full = resolve(base, p);
  const rel = relative(base, full);
  if (rel.startsWith('..') || rel.startsWith('/') || (rel === '' && resolve(p) !== base)) {
    throw new Error('Path traversal blocked');
  }
  // Symlink escape check (same logic as tools.safePath).
  try {
    const real = realpathSync(full);
    const relReal = relative(base, real);
    if (relReal.startsWith('..') || relReal.startsWith('/')) {
      throw new Error('Path traversal blocked (symlink)');
    }
  } catch (err: any) {
    if (err?.message?.includes('Path traversal')) throw err;
    let probe = full;
    while (probe !== base && !existsSync(probe)) probe = dirname(probe);
    try {
      const relParent = relative(base, realpathSync(probe));
      if (relParent.startsWith('..') || relParent.startsWith('/')) {
        throw new Error('Path traversal blocked (symlink parent)');
      }
    } catch (err2: any) {
      if (err2?.message?.includes('Path traversal')) throw err2;
    }
  }
  return full;
}

// Strict containment check used by endpoints that take a path but aren't file
// tools (scan-secrets, gitignore-suggest). Prevents arbitrary-directory oracles.
function isPathInsideWorkspace(p: string): boolean {
  try {
    if (!workspacePath) return false;
    const base = resolve(workspacePath);
    const full = resolve(base, p);
    const rel = relative(base, full);
    return !rel.startsWith('..') && !rel.startsWith('/') && rel !== '';
  } catch { return false; }
}

// File extensions to skip when reading (binary/generated)
const BINARY_EXTS = new Set(['.pyc', '.pyo', '.exe', '.dll', '.so', '.dylib', '.bin', '.obj', '.lib', '.pdb', '.class', '.jar', '.zip', '.gz', '.tar', '.7z', '.ico', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.woff', '.woff2', '.ttf', '.eot', '.otf']);

app.get('/api/files/read', (req, res) => {
  try {
    const path = req.query.path as string;
    if (!path) return res.status(400).json({ error: 'path query param required' });
    
    // Reject binary extensions early
    const ext = path.split('.').pop()?.toLowerCase();
    if (ext && BINARY_EXTS.has('.' + ext)) {
      return res.status(400).json({ error: 'Cannot read binary file as text' });
    }
    
    const fullPath = resolvePath(path);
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

app.post('/api/files/write', async (req, res) => {
  try {
    const { path, content } = req.body;
    // STRESS_REPORT #10: type-validate inputs — array/object/number previously
    // threw raw ERR_INVALID_ARG_TYPE 500s.
    if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path must be a non-empty string' });
    if (typeof content !== 'string') return res.status(400).json({ error: 'content must be a string' });
    const fullPath = resolvePath(path);
    const dir = dirname(fullPath);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) await mkdir(dir, { recursive: true });
    await writeFile(fullPath, content, 'utf-8');
    res.json({ ok: true, path });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

import { listCheckpoints, createCheckpoint, rollbackTo, isValidCheckpointHash, sanitizeCheckpointLabel } from './checkpoint';

// ── Checkpoints API (M18) ─────────────────────────
// The snapshot engine has existed since M16 and auto-snapshots before every
// agent turn, but it was reachable only as an *agent tool* — the human had no
// way to see or restore a checkpoint except by asking the agent to do it. Since
// there is no sandbox (shell runs on the host as the user), the person needs a
// direct hand on the undo lever. These three endpoints put it in the UI.
app.get('/api/checkpoints', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace open' });
  try {
    res.json({ checkpoints: listCheckpoints(workspacePath) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/checkpoints', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace open' });
  const { label } = req.body || {};
  if (label !== undefined && typeof label !== 'string') {
    return res.status(400).json({ error: 'label must be a string' });
  }
  const result = createCheckpoint(workspacePath, sanitizeCheckpointLabel(label) || 'manual checkpoint');
  if (!result.ok) return res.status(500).json({ error: result.error });
  res.json({ ok: true, hash: result.hash });
});

app.post('/api/checkpoints/rollback', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace open' });
  const { hash } = req.body || {};
  if (!isValidCheckpointHash(hash)) {
    return res.status(400).json({ error: 'hash must be a valid checkpoint hash' });
  }
  const result = rollbackTo(workspacePath, hash);
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ok: true });
});

// ── Workspace API ─────────────────────────────────
app.post('/api/workspace/open', (req, res) => {
  const { path } = req.body;
  if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (non-empty string)' });
  try {
    const tree = readDirectoryTree(path);
    workspacePath = path;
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

app.get('/api/workspace/current', (_req, res) => res.json({ path: workspacePath }));

// ── Auto-preview static server (Tasklet.ai-style live preview) ──
// Serves the current workspace on a fixed local port so the Preview tab can
// show the agent's result the moment files are written. See UX_REPORT.md Part 3.
const PREVIEW_PORT = 7699;
const PREVIEW_MIME: Record<string, string> = { '.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.ico':'image/x-icon','.woff2':'font/woff2' };
let previewServerUp = false;
function ensurePreviewServer() {
  if (previewServerUp) return;
  previewServerUp = true;
  createServer((req, res) => {
    try {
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
function workspaceHasIndex(): boolean {
  if (!workspacePath) return false;
  try { return existsSync(join(workspacePath, 'index.html')) || existsSync(join(workspacePath, 'index.htm')); }
  catch { return false; }
}

app.post('/api/preview/ensure', (_req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'no workspace open' });
  ensurePreviewServer();
  res.json({ url: `http://localhost:${PREVIEW_PORT}/`, hasIndex: workspaceHasIndex() });
});

// Lets the Preview tab render an honest "● Live · localhost:7699" status chip
// instead of being a black box (UX_REPORT.md Part 3).
app.get('/api/preview/status', (_req, res) => {
  res.json({
    up: previewServerUp,
    url: previewServerUp ? `http://localhost:${PREVIEW_PORT}/` : null,
    port: PREVIEW_PORT,
    hasIndex: workspaceHasIndex(),
    workspace: workspacePath || null,
  });
});

// ── Recent workspaces ──────────────────────────────
app.get('/api/workspace/recent', (_req, res) => res.json({ recent: listRecent() }));

app.delete('/api/workspace/recent', (req, res) => {
  const path = (req.query.path as string) || (req.body && req.body.path);
  if (!path) return res.status(400).json({ error: 'path required' });
  removeRecent(path);
  res.json({ ok: true, recent: listRecent() });
});

// ── Session (open workspace tabs) persistence ──────
app.get('/api/session', (_req, res) => {
  const s = getSession();
  // Re-validate: drop paths that no longer exist
  const valid = s.openWorkspaces.filter(p => existsSync(p));
  const active = valid.includes(s.activeWorkspace) ? s.activeWorkspace : (valid[0] || '');
  res.json({ openWorkspaces: valid, activeWorkspace: active });
});

app.post('/api/session', (req, res) => {
  const { openWorkspaces, activeWorkspace } = req.body || {};
  if (!Array.isArray(openWorkspaces)) return res.status(400).json({ error: 'openWorkspaces array required' });
  saveSession(openWorkspaces, activeWorkspace || '');
  res.json({ ok: true });
});

// ── Learning system (M11 — dual-loop, user-gated) ──
app.get('/api/learning/evidence', (_req, res) => {
  if (!workspacePath) return res.json({ evidence: [] });
  res.json({ evidence: listEvidence(workspacePath) });
});

app.get('/api/learning/candidates', (_req, res) => {
  if (!workspacePath) return res.json({ candidates: [] });
  res.json({ candidates: listCandidates(workspacePath) });
});

// Validation gate: only the USER can promote a candidate to an active instinct.
app.post('/api/learning/candidates/:id/approve', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
  const r = approveCandidate(workspacePath, req.params.id);
  if (!r.ok) return res.status(404).json({ error: r.error });
  res.json({ ok: true, candidates: listCandidates(workspacePath) });
});

app.post('/api/learning/candidates/:id/reject', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
  const r = rejectCandidate(workspacePath, req.params.id);
  if (!r.ok) return res.status(404).json({ error: r.error });
  res.json({ ok: true, candidates: listCandidates(workspacePath) });
});

app.get('/api/learning/instincts', (_req, res) => {
  if (!workspacePath) return res.json({ instincts: '', entries: [] });
  res.json({ instincts: readActiveInstincts(workspacePath) || '', entries: listInstincts(workspacePath) });
});

// Bounded edit: retire (delete) an active instinct.
app.post('/api/learning/instincts/:id/retire', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
  const r = retireInstinct(workspacePath, req.params.id);
  if (!r.ok) return res.status(404).json({ error: r.error });
  res.json({ ok: true, entries: listInstincts(workspacePath) });
});

app.get('/api/learning/rejected', (_req, res) => {
  if (!workspacePath) return res.json({ rejected: [] });
  res.json({ rejected: listRejected(workspacePath) });
});

app.post('/api/learning/consolidate', (_req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace' });
  res.json(consolidateInstincts(workspacePath));
});

// ── Run traces (loop observability) ───────────────
app.get('/api/traces', (_req, res) => {
  if (!workspacePath) return res.json({ traces: [] });
  res.json({ traces: listTraceRuns(workspacePath, 20) });
});

app.get('/api/traces/:id', (req, res) => {
  if (!workspacePath) return res.status(400).json({ error: 'No workspace open' });
  const run = getTraceRun(workspacePath, req.params.id);
  if (!run) return res.status(404).json({ error: 'Trace not found' });
  res.json({ trace: run });
});

// ── Filesystem browser (for folder picker) ─────────
app.get('/api/fs/browse', (req, res) => {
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

function getParentDir(p: string): string | null {
  // Windows drive root like "C:\" has parent = drives list ("")
  if (process.platform === 'win32' && /^[A-Za-z]:\\?$/.test(p)) return '';
  const parent = join(p, '..');
  if (parent === p) return null;
  return parent;
}

// ── Memory Vault API ──────────────────────────────
app.get('/api/memory/list', (req, res) => {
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

app.get('/api/memory/read', (req, res) => {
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

app.delete('/api/memory/delete', (req, res) => {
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

// ── GitHub API ─────────────────────────────────────
app.post('/api/github/connect', async (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'token required' });
  try {
    const auth = await connectGitHub(token);
    res.json({ ok: true, auth: toPublicGitHubAuth(auth) });
  } catch (err: any) {
    res.status(401).json({ error: err.message });
  }
});

app.delete('/api/github/disconnect', (_req, res) => {
  disconnectGitHub();
  res.json({ ok: true });
});

// ── Device Flow (U36, Phase 4) ────────────────────
app.get('/api/github/device/available', (_req, res) => {
  res.json({ available: deviceFlowAvailable() });
});

app.post('/api/github/device/start', async (_req, res) => {
  try {
    const result = await deviceFlowStart();
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/github/device/poll', async (req, res) => {
  try {
    const { flowId } = req.body || {};
    if (!flowId) return res.status(400).json({ error: 'flowId required' });
    const result = await deviceFlowPoll(flowId);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── Security: bootstrap (public) — hands the frontend its session token ──
// Unauthenticated by necessity, so it is gated on peer address + fetch metadata
// + origin instead (see security.ts). Rejections are deliberately opaque to the
// caller: the reason goes to the server log only.
const logBootstrapRejection = createBootstrapRejectionLogger(message => console.warn(message));

app.get('/api/health/bootstrap', (req, res) => {
  const origin = req.headers.origin;
  const decision = evaluateBootstrapRequest({
    remoteAddress: req.socket.remoteAddress ?? undefined,
    origin,
    secFetchSite: req.headers['sec-fetch-site'] as string | undefined,
    allowedOrigins: ALLOWED_ORIGINS,
    trustRemote: isTruthyEnv(process.env.ELOS_TRUST_REMOTE_BOOTSTRAP),
  });
  if (!decision.allowed) {
    logBootstrapRejection(decision.reason, origin);
    return res.status(403).json({ error: 'Bootstrap not permitted' });
  }
  // The token must never be cached, by the browser or by anything in between.
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  res.set('Vary', 'Origin, Sec-Fetch-Site');
  res.json({ token: SESSION_TOKEN });
});

app.get('/api/github/status', (_req, res) => {
  const auth = getAuth();
  // STRESS_REPORT #7: NEVER serialize the raw GitHubAuth (it contains `token`).
  res.json({ connected: isConnected(), auth: auth ? toPublicGitHubAuth(auth) : null, rateLimit: getRateLimit() });
});

app.get('/api/github/rate-limit', (_req, res) => {
  res.json(getRateLimit());
});

app.get('/api/github/repos', async (req, res) => {
  try {
    const search = (req.query.q as string) || '';
    const page = Number(req.query.page) || 1;
    const result = await listRepos(search, page);
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/github/repos/:owner/:repo/tree', async (req, res) => {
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

app.get('/api/github/repos/:owner/:repo/contents', async (req, res) => {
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

app.get('/api/github/repos/:owner/:repo/file', async (req, res) => {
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

app.get('/api/github/repos/:owner/:repo/branches', async (req, res) => {
  try {
    const { owner, repo } = req.params;
    const branches = await listBranches(owner, repo);
    res.json({ branches });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

// ── GitHub staging ─────────────────────────────────
// Staging is scoped by owner/repo/branch — not by workspacePath,
// because a GitHub workspace has no local path.
app.get('/api/github/staging/:owner/:repo/:branch', (req, res) => {
  try {
    const { owner, repo, branch } = req.params;
    const buffer = readStaging(owner, repo, branch);
    res.json({ buffer });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/github/staging/:owner/:repo/:branch', (req, res) => {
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

app.delete('/api/github/staging/:owner/:repo/:branch', (req, res) => {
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
app.post('/api/github/repos/:owner/:repo/commit', async (req, res) => {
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

app.post('/api/github/repos/:owner/:repo/compare', async (req, res) => {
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
app.get('/api/github/repos/:owner/:repo/commits', async (req, res) => {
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

app.post('/api/github/repos/:owner/:repo/branches', async (req, res) => {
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

app.delete('/api/github/repos/:owner/:repo/branches/:branch', async (req, res) => {
  try {
    const { owner, repo, branch } = req.params;
    await deleteBranch(owner, repo, branch);
    res.json({ ok: true, branches: await listBranches(owner, repo) });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/github/repos/:owner/:repo/pull', async (req, res) => {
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

app.post('/api/github/repos/:owner/:repo/pulls', async (req, res) => {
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
app.post('/api/github/repos/:owner/:repo/conflict/keep-mine', async (req, res) => {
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

app.post('/api/github/repos/:owner/:repo/conflict/keep-theirs', async (req, res) => {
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
app.post('/api/github/scan-secrets', (req, res) => {
  const { path } = req.body || {};
  if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (string)' });
  // STRESS_REPORT #6: don't let this become a secret-finding oracle for
  // arbitrary directories — constrain to the active workspace root.
  if (!workspacePath || !isPathInsideWorkspace(path)) {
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

app.post('/api/github/gitignore-suggest', (req, res) => {
  const { path } = req.body || {};
  if (typeof path !== 'string' || !path) return res.status(400).json({ error: 'path required (string)' });
  if (!workspacePath || !isPathInsideWorkspace(path)) {
    return res.status(400).json({ error: 'path must be inside the active workspace' });
  }
  try {
    const suggestion = suggestGitignore(path);
    res.json({ suggestion });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/github/push-local', async (req, res) => {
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

// ── Health & Chat History ──────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', workspace: workspacePath, provider: getActiveProvider()?.name || null });
});

// Load persisted chat history for current workspace
app.get('/api/chat/history', (_req, res) => {
  if (!workspacePath) return res.json({ messages: [] });
  const conv = loadConversationFor(workspacePath);
  // Convert backend conversation format to frontend ChatMessage format
  const messages = conv
    .filter((m: any) => m.role === 'user' || m.role === 'assistant')
    .map((m: any) => ({
      role: m.role,
      text: m.content || null,
      toolCalls: [],
      done: true,
      timestamp: m.timestamp || Date.now(),
    }));
  res.json({ messages });
});

// ── WebSocket ──────────────────────────────────────
io.on('connection', (socket) => {
  console.log(`[io] connected: ${socket.id}`);
  const saved = loadConversationFor(workspacePath);
  conversations.set(socket.id, saved.length > 0 ? saved : []);
  if (workspacePath) socketWorkspaces.set(socket.id, workspacePath);

  // Switch workspace for this socket
  socket.on('chat:set-workspace', (path: string) => {
    if (!path) return;
    // Abort any in-flight agent before switching context (prevents the agent
    // from mutating a conversation that belongs to a different workspace).
    const prev = runningAgents.get(socket.id);
    if (prev) prev.abort();
    socketWorkspaces.set(socket.id, path);
    workspacePath = path;
    const conv = loadConversationFor(path);
    conversations.set(socket.id, conv.length > 0 ? conv : []);
    // Auto-emit history + tools so frontend doesn't need separate request
    const displayMsgs = conv
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
      .map((m: any) => ({ role: m.role, text: m.content || null, toolCalls: [], done: true, timestamp: m.timestamp || Date.now() }));
    socket.emit('chat:history', displayMsgs);
    socket.emit('tools:history', loadToolsHistory(path));
    socket.emit('chat:workspace-set', { path });
    // Tell the frontend whether there's an interrupted turn it can resume.
    socket.emit('chat:resume-state', { hasResume: loadResumeState(path).hasResume });
  });

  // Close the active workspace: abort any in-flight agent, save the
  // conversation, and clear the per-socket workspace state so the UI can go
  // back to the workspace picker without the backend still pointing at the
  // closed folder (which would make "Open a workspace first" checks pass
  // against a workspace the user believes is closed).
  socket.on('chat:close-workspace', () => {
    const prev = runningAgents.get(socket.id);
    if (prev) prev.abort();
    runningAgents.delete(socket.id);
    const conv = conversations.get(socket.id);
    const ws = getSocketWorkspace(socket.id);
    if (conv && conv.length > 0 && ws) saveConversation(conv, ws);
    conversations.delete(socket.id);
    socketWorkspaces.delete(socket.id);
    if (socketWorkspaces.size === 0) workspacePath = null;
    socket.emit('chat:workspace-closed');
  });

  socket.on('chat:get-history', () => {
    const conv = conversations.get(socket.id) || [];
    const displayMsgs = conv
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
      .map((m: any) => ({
        role: m.role,
        text: m.role === 'assistant' && m.content ? m.content : (m.content || null),
        toolCalls: [],
        done: true,
        timestamp: m.timestamp || Date.now(),
      }));
    socket.emit('chat:history', displayMsgs);
  });

  // ── Chat helper ────────────────────────────────────
  const runChat = async (text: string, conv: any[]) => {
    const ws = getSocketWorkspace(socket.id);
    if (!ws) { socket.emit('chat:error', 'Open a workspace first'); return; }
    if (!isConfigured()) { socket.emit('chat:error', 'Configure a provider first'); return; }
    // Guard: only one agent run per socket at a time. If a previous run is
    // still alive (e.g. stop wasn't confirmed), refuse the new message instead
    // of spawning a parallel loop that corrupts the conversation.
    if (runningAgents.has(socket.id)) {
      socket.emit('chat:error', 'Agent is still running — wait for it to stop or hit stop first.');
      return;
    }
    const active = getActiveProvider();
    const model = active?.selectedModel || 'gpt-4o';
    const ac = new AbortController();
    runningAgents.set(socket.id, ac);
    let stopped = false; // set when the run was aborted (vs completed/errored)
    let completed = false; // set when the agent finished naturally (onDone)
    try {
      await runAgent(text, conv, ws, {
        onToken: (t) => socket.emit('chat:token', t),
        onToolStart: (id, name, input) => socket.emit('chat:tool-start', { id, name, input }),
        onToolResult: (id, c, e) => socket.emit('chat:tool-result', { id, content: c, isError: e }),
        onDone: (t) => { completed = true; socket.emit('chat:done', { text: t }); },
        onError: (m) => socket.emit('chat:error', m),
        onStopped: () => { stopped = true; },
        onSubagentProgress: (toolName) => socket.emit('chat:subagent-progress', toolName),
        onUsage: (u) => socket.emit('chat:usage', u),
        onSystemNotification: (type, text) => socket.emit('chat:system-notification', { type, text }),
      }, model, ac.signal);
    } catch (err: any) {
      if (err?.name === 'AbortError') { stopped = true; }
      else { socket.emit('chat:error', err.message || String(err)); }
    } finally {
      // CRITICAL: delete from runningAgents BEFORE emitting chat:stopped, so a
      // client that receives the confirmation can immediately send the next
      // message without tripping the concurrency guard.
      runningAgents.delete(socket.id);
      if (stopped) socket.emit('chat:stopped');
      // A turn that completed NATURALLY means there is no interrupted work left
      // — clear any stale resume marker. (Do NOT clear when stopped: the
      // disconnect handler may have just written a fresh resume point, and this
      // finally would otherwise race it and delete it.)
      else if (completed) clearResumeState(getSocketWorkspace(socket.id));
    }
  };

  // ── Chat ───────────────────────────────────────────
  socket.on('chat:message', async (text: string) => {
    const conv = conversations.get(socket.id);
    if (!conv) return;
    await runChat(text, conv);
    saveConversation(conv, getSocketWorkspace(socket.id));
  });

  // ── Edit a previous user message → truncate history + regenerate ──
  // userIndex = the 0-based index of the user turn as shown in the UI
  // (counting only role==='user' messages). Everything from that user
  // message onward is dropped, then the new text is sent fresh.
  socket.on('chat:edit', async (payload: { userIndex: number; text: string }) => {
    const conv = conversations.get(socket.id);
    if (!conv) return;
    const { userIndex, text } = payload || ({} as any);
    if (typeof userIndex !== 'number' || typeof text !== 'string') {
      socket.emit('chat:error', 'Invalid edit payload'); return;
    }

    // Find the conv position of the Nth user message.
    let seen = -1;
    let cutAt = -1;
    for (let i = 0; i < conv.length; i++) {
      if (conv[i].role === 'user') {
        seen++;
        if (seen === userIndex) { cutAt = i; break; }
      }
    }

    // Learning (M11, online loop): an edited user message is a correction
    // signal. Record it as evidence — never acted on live, only aggregated
    // later by analyze_learning and gated by the user before becoming active.
    if (cutAt >= 0 && workspacePath) {
      const oldText = conv[cutAt]?.content;
      if (typeof oldText === 'string' && oldText.trim() && oldText.trim() !== text.trim()) {
        try {
          recordEvidence(workspacePath, {
            kind: 'user_edit',
            summary: 'User edited a prompt and regenerated (correction signal).',
            before: oldText.slice(0, 1000),
            after: text.slice(0, 1000),
          });
        } catch { /* non-fatal */ }
      }
    }

    // Truncate history: drop the target user message and everything after it.
    if (cutAt >= 0) conv.length = cutAt;

    socket.emit('chat:edit-accepted', { userIndex });
    await runChat(text, conv);
    saveConversation(conv, getSocketWorkspace(socket.id));
  });

  // ── Stop the in-flight agent ───────────────────────
  socket.on('chat:stop', () => {
    const ac = runningAgents.get(socket.id);
    if (ac) {
      ac.abort();
      console.log(`[io] chat:stop for ${socket.id} — aborting agent`);
    }
    // The abort propagates through runAgent → onStopped → 'chat:stopped' emit,
    // which is what the UI waits on before allowing a new message.
  });

  // ── Resume an interrupted turn (reconnect flow) ────
  // The conversation (with the interrupted user request still at the end) is
  // loaded from resume.json and handed back to the agent with resume:true, so
  // it continues exactly where it stopped instead of starting over.
  socket.on('chat:resume', async () => {
    const ws = getSocketWorkspace(socket.id);
    if (!ws) { socket.emit('chat:error', 'Open a workspace first'); return; }
    const { conv, hasResume } = loadResumeState(ws);
    if (!hasResume || conv.length === 0) {
      socket.emit('chat:error', 'Tidak ada pekerjaan yang bisa dilanjutkan.');
      return;
    }
    // The last user message is the ORIGINAL request ("write a long story...").
    // We must not let the model answer it fresh — instead we end the history at
    // the last COMPLETED user turn (drop trailing user), then push an explicit
    // "continue" instruction so the model picks up mid-work.
    const lastUserIdx = (() => {
      for (let i = conv.length - 1; i >= 0; i--) {
        if (conv[i].role === 'user') return i;
      }
      return -1;
    })();
    const original = lastUserIdx >= 0 ? conv[lastUserIdx].content : '';
    if (lastUserIdx >= 0) conv.length = lastUserIdx; // drop trailing incomplete user turn
    const resumeText = original
      ? `[Melanjutkan pekerjaan yang terputus] Lanjutkan dari titik terakhir. Permintaan asli Anda: "${String(original).slice(0, 300)}". Jangan ulangi dari awal — lanjutkan dari mana Anda berhenti.`
      : 'Continue from where you left off.';
    // Load resume conv into this socket's active conversation, then run.
    conversations.set(socket.id, conv);
    await runChat(resumeText, conv);
    // On success, clear the resume marker so it doesn't re-offer.
    clearResumeState(ws);
    saveConversation(conv, ws);
  });

  // ── Dismiss the resume offer (user chose "abaikan") ──
  socket.on('chat:resume-dismiss', () => {
    const ws = getSocketWorkspace(socket.id);
    if (ws) clearResumeState(ws);
  });

  // ── File tree ──────────────────────────────────────
  socket.on('workspace:read-tree', () => {
    if (!workspacePath) { socket.emit('workspace:tree', null); return; }
    try { socket.emit('workspace:tree', readDirectoryTree(workspacePath)); }
    catch { socket.emit('workspace:tree', null); }
  });

  // ── Clear chat ──────────────────────────────────────
  socket.on('chat:clear', () => {
    const conv = conversations.get(socket.id);
    if (conv) { conv.length = 0; saveConversation(conv, getSocketWorkspace(socket.id)); }
  });

  // ── Background Explore ──────────────────────────────
  let exploreAbort: AbortController | null = null;
  socket.on('explore:start', async () => {
    const ws = getSocketWorkspace(socket.id);
    if (!ws) { socket.emit('explore:error', 'No workspace open'); return; }
    if (exploreAbort) exploreAbort.abort();
    const ac = new AbortController();
    exploreAbort = ac;
    try {
      const result = await exploreWorkspace(ws, (p) => {
        if (!ac.signal.aborted) socket.emit('explore:progress', { ...p, workspace: ws });
      }, ac.signal);
      if (!ac.signal.aborted) socket.emit('explore:done', { ...result, workspace: ws });
    } catch (err: any) {
      if (err?.name !== 'AbortError' && !ac.signal.aborted) socket.emit('explore:error', err.message);
    }
    // Only null if this is still the active controller
    if (exploreAbort === ac) exploreAbort = null;
  });
  socket.on('explore:stop', () => {
    if (exploreAbort) { exploreAbort.abort(); exploreAbort = null; }
  });

  // ── Tools history persistence ──────────────────────
  socket.on('tools:save', (tools: any[]) => {
    saveToolsHistory(tools, getSocketWorkspace(socket.id));
  });
  socket.on('tools:get-history', () => {
    const tools = loadToolsHistory(getSocketWorkspace(socket.id));
    socket.emit('tools:history', tools);
  });

  // ── Terminal ───────────────────────────────────────
  socket.on('terminal:start', () => {
    try {
      // STRESS_REPORT #9: kill any existing PTY for this socket first — otherwise
      // repeated starts leak orphaned shell processes.
      const prev = terminals.get(socket.id);
      if (prev) { try { prev.kill(); } catch { /* ok */ } terminals.delete(socket.id); }

      const shell = process.platform === 'win32' ? 'powershell.exe' : 'bash';
      const cwd = workspacePath || process.cwd();
      const term = pty.spawn(shell, [], {
        name: 'xterm-color',
        cols: 80,
        rows: 24,
        cwd,
        env: { ...process.env as any, TERM: 'xterm-color' },
      });

      terminals.set(socket.id, term);
      console.log(`[pty] started for ${socket.id} (${shell})`);

      term.onData((data) => {
        socket.emit('terminal:output', data);
      });

      term.onExit(({ exitCode }) => {
        console.log(`[pty] exited for ${socket.id}: ${exitCode}`);
        terminals.delete(socket.id);
        socket.emit('terminal:exit', exitCode);
      });
    } catch (err: any) {
      socket.emit('chat:error', `Terminal error: ${err.message}`);
    }
  });

  socket.on('terminal:input', (data: string) => {
    const term = terminals.get(socket.id);
    if (term) term.write(data);
  });

  socket.on('terminal:resize', (dims: { cols: number; rows: number }) => {
    const term = terminals.get(socket.id);
    if (term) term.resize(dims.cols, dims.rows);
  });

  // ── Disconnect ─────────────────────────────────────
  socket.on('disconnect', () => {
    console.log(`[io] disconnected: ${socket.id}`);
    // Pause any in-flight agent. Unlike a hard abort, we KEEP the conversation
    // (repair + save as resume state) so a reconnect can continue the turn
    // instead of the user having to re-explain (opencode-style "continue").
    const ac = runningAgents.get(socket.id);
    if (ac) ac.abort();
    runningAgents.delete(socket.id);
    const conv = conversations.get(socket.id);
    const ws = getSocketWorkspace(socket.id);
    // If an agent was running when the connection dropped, save a resume point.
    const wasRunning = !!ac;
    if (conv && conv.length > 0) {
      if (wasRunning) saveResumeState(ws, conv); // interrupted → resumeable
      else saveConversation(conv, ws);           // idle → normal save
    }
    conversations.delete(socket.id);
    socketWorkspaces.delete(socket.id);
    const term = terminals.get(socket.id);
    if (term) { term.kill(); terminals.delete(socket.id); }
    // Auto-cleanup: kill any dev servers the agent left running (no more leaks).
    const killed = stopAllServers();
    if (killed) console.log(`[servers] stopped ${killed} managed server(s) on disconnect`);
  });
});

// ── File tree utility ─────────────────────────────
interface FileNode {
  name: string; path: string; type: 'file' | 'directory'; children?: FileNode[];
}
const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.svn', '.hg', '.webide']);
function readDirectoryTree(dirPath: string): FileNode[] {
  const entries = readdirSync(dirPath, { withFileTypes: true });
  const nodes: FileNode[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
    const fullPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      nodes.push({ name: entry.name, path: fullPath, type: 'directory', children: readDirectoryTree(fullPath) });
    } else if (entry.isFile()) {
      const ext = '.' + entry.name.split('.').pop()?.toLowerCase();
      if (BINARY_EXTS.has(ext)) continue;
      nodes.push({ name: entry.name, path: fullPath, type: 'file' });
    }
  }
  return nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

// ── Start ──────────────────────────────────────────
const PORT = process.env.PORT || 7676;

// A stale backend holding the port used to crash this process with a raw
// `Unhandled 'error' event` stack trace. Explain it in plain language instead.
httpServer.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  const isWin = process.platform === 'win32';
  const W = 65;
  const line = (txt: string) => `│ ${txt.padEnd(W - 2)}│`;
  console.error(`
┌${'─'.repeat(W)}┐
${line(`Port ${PORT} is already in use.`)}
└${'─'.repeat(W)}┘

Another elosagent backend is probably still running from an earlier
session. Close it, then start again.

  Find and stop it:
${isWin
  ? `    netstat -ano | findstr :${PORT}\n    taskkill /PID <PID_from_last_column> /F`
  : `    lsof -ti:${PORT} | xargs kill`}

  Or run this backend on a different port:
${isWin
  ? `    set PORT=7677 && npm run dev`
  : `    PORT=7677 npm run dev`}
`);
  process.exit(1);
});

httpServer.listen(PORT, () => {
  console.log(`[elosagent] backend running on http://localhost:${PORT}`);
});

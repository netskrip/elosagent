import { Octokit } from 'octokit';
import { homedir } from 'os';
import { join, relative, isAbsolute } from 'path';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync,
  readdirSync, statSync, lstatSync, realpathSync,
} from 'fs';
import ignore from 'ignore';
import { randomUUID } from 'crypto';

// ── GitHub Integration (P1.1–P1.7) ─────────────────
// PAT auth (token-agnostic), HTTP layer with ETag caching + rate limit
// tracking, repo browse, tree loading (truncated fallback), file read,
// staging buffer persisted to disk, batch commit via Git Tree API.

// ── Types ──────────────────────────────────────────
export type AuthKind = 'pat-classic' | 'pat-fine-grained' | null;

export interface GitHubAuth {
  token: string;
  authKind: AuthKind;
  username: string;
  avatar: string | null;
  scopes: string[]; // only meaningful for pat-classic
  connectedAt: number;
}

/** The only GitHub authentication fields safe to serialize to a browser. */
export type PublicGitHubAuth = Omit<GitHubAuth, 'token'>;

export function toPublicGitHubAuth(value: GitHubAuth): PublicGitHubAuth {
  const { username, authKind, avatar, scopes, connectedAt } = value;
  return { username, authKind, avatar, scopes, connectedAt };
}

export interface RateLimitInfo {
  remaining: number;
  limit: number;
  resetAt: number | null; // epoch ms
}

export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

export interface StagedFile {
  kind: ChangeKind;
  path: string;
  oldPath?: string;
  content: string | null;
  encoding: 'utf-8' | 'base64';
  baseSha: string | null;
  baseCommitSha: string;
  updatedAt: string;
  writtenBy: 'editor' | 'agent';
}

export interface StagingBuffer {
  owner: string;
  repo: string;
  branch: string;
  baseCommitSha: string;
  files: Record<string, StagedFile>;
  pendingCommit?: {
    message: string;
    startedAt: string;
    paths: string[];
    targetBranch: string;
  };
}

export interface GitHubRepo {
  id: number;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  updatedAt: string | null;
  stars: number;
}

export interface GitHubFileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: GitHubFileNode[];
  isLfs?: boolean;
}

// ── Config ─────────────────────────────────────────
const CONFIG_DIR = join(homedir(), '.elosagent');
const AUTH_FILE = join(CONFIG_DIR, 'github.json');
const CACHE_DIR = join(CONFIG_DIR, 'cache');
const ETAG_FILE = join(CACHE_DIR, 'etag.json');
const STAGING_DIR = join(CONFIG_DIR, 'staging');

interface EtagEntry {
  etag?: string;
  body: unknown;
  fetchedAt: number;
}

let auth: GitHubAuth | null = null;
let rateLimit: RateLimitInfo = { remaining: 5000, limit: 5000, resetAt: null };
let etagCache: Record<string, EtagEntry> = {};
let octokit: Octokit | null = null;

interface DeviceFlowSession {
  flowId: string;
  deviceCode: string;
  expiresAt: number;
  interval: number;
  nextPollAt: number;
}
let deviceFlowSession: DeviceFlowSession | null = null;

/** GitHub Device Flow is opt-in: register an OAuth app and set this server-side. */
function deviceClientId(): string | null {
  return process.env.ELOS_GITHUB_CLIENT_ID?.trim() || process.env.GITHUB_CLIENT_ID?.trim() || null;
}

export function deviceFlowAvailable(): boolean {
  return !!deviceClientId();
}

/**
 * Seams for tests only. Production callers pass nothing and keep the real global
 * fetch, the real clock, and the real connectGitHub, so behaviour is unchanged.
 */
export interface DeviceFlowDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  connect?: (token: string) => Promise<GitHubAuth>;
}

export async function deviceFlowStart(deps: DeviceFlowDeps = {}): Promise<{ flowId: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }> {
  const doFetch = deps.fetchFn ?? fetch;
  const nowFn = deps.now ?? Date.now;
  const clientId = deviceClientId();
  if (!clientId) throw new Error('GitHub Device Flow is not configured. Set ELOS_GITHUB_CLIENT_ID on the backend.');
  const response = await doFetch('https://github.com/login/device/code', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, scope: 'repo read:user' }),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok || !data.device_code || !data.user_code || !data.verification_uri) {
    throw new Error(data.error_description || data.error || `GitHub Device Flow could not start (HTTP ${response.status}).`);
  }
  const interval = Math.max(1, Number(data.interval) || 5);
  const expiresIn = Math.max(1, Number(data.expires_in) || 900);
  const flowId = randomUUID();
  const now = nowFn();
  deviceFlowSession = {
    flowId,
    deviceCode: data.device_code,
    interval,
    expiresAt: now + expiresIn * 1000,
    nextPollAt: now + interval * 1000,
  };
  return { flowId, userCode: data.user_code, verificationUri: data.verification_uri, expiresIn, interval };
}

type DeviceFlowPollResult = {
  status: 'pending' | 'authorized' | 'expired' | 'denied';
  auth?: PublicGitHubAuth;
  interval?: number;
  retryAfter?: number;
};

export async function deviceFlowPoll(flowId: string, deps: DeviceFlowDeps = {}): Promise<DeviceFlowPollResult> {
  const doFetch = deps.fetchFn ?? fetch;
  const nowFn = deps.now ?? Date.now;
  const connect = deps.connect ?? connectGitHub;
  const clientId = deviceClientId();
  const session = deviceFlowSession;
  if (!clientId) throw new Error('GitHub Device Flow is not configured.');
  if (!flowId) throw new Error('flowId required');
  if (!session || session.flowId !== flowId) throw new Error('Device Flow is stale or no longer active.');
  const now = nowFn();
  if (now >= session.expiresAt) {
    deviceFlowSession = null;
    return { status: 'expired' };
  }
  if (now < session.nextPollAt) {
    return {
      status: 'pending',
      interval: session.interval,
      retryAfter: Math.max(1, Math.ceil((session.nextPollAt - now) / 1000)),
    };
  }
  // Reserve the next slot before awaiting GitHub so concurrent polls cannot race.
  session.nextPollAt = now + session.interval * 1000;
  const response = await doFetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, device_code: session.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  });
  const data: any = await response.json().catch(() => ({}));
  if (data.access_token) {
    // Keep the session until connect() succeeds: if it throws, the caller can poll
    // again instead of losing an already-granted authorization.
    const connected = await connect(data.access_token);
    deviceFlowSession = null;
    return { status: 'authorized', auth: toPublicGitHubAuth(connected) };
  }
  switch (data.error) {
    case 'authorization_pending':
      return { status: 'pending', interval: session.interval };
    case 'slow_down':
      session.interval += 5;
      session.nextPollAt = nowFn() + session.interval * 1000;
      return { status: 'pending', interval: session.interval };
    case 'access_denied': deviceFlowSession = null; return { status: 'denied' };
    case 'expired_token': deviceFlowSession = null; return { status: 'expired' };
    default: throw new Error(data.error_description || data.error || `GitHub Device Flow polling failed (HTTP ${response.status}).`);
  }
}

// ── Persistence helpers ────────────────────────────
function ensureDirs(): void {
  if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true });
  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
  if (!existsSync(STAGING_DIR)) mkdirSync(STAGING_DIR, { recursive: true });
}

/** Restrict a file to the owner (Windows ignores this, Unix enforces it). */
function lockDown(path: string): void {
  try { chmodSync(path, 0o600); } catch { /* best effort — non-fatal */ }
}

export function loadGitHubState(): void {
  try {
    ensureDirs();
    if (existsSync(AUTH_FILE)) {
      const data = JSON.parse(readFileSync(AUTH_FILE, 'utf-8'));
      if (data && data.token) {
        auth = data;
        octokit = new Octokit({ auth: data.token });
      }
    }
    if (existsSync(ETAG_FILE)) {
      etagCache = JSON.parse(readFileSync(ETAG_FILE, 'utf-8')) || {};
    }
  } catch (err) {
    console.error('[github] load failed:', err);
  }
}

function persistAuth(): void {
  try {
    ensureDirs();
    writeFileSync(AUTH_FILE, JSON.stringify(auth, null, 2), 'utf-8');
    lockDown(AUTH_FILE); // the token is a credential — owner-only on disk
  } catch (err) {
    console.error('[github] persist auth failed:', err);
  }
}

function persistEtagCache(): void {
  try {
    ensureDirs();
    writeFileSync(ETAG_FILE, JSON.stringify(etagCache, null, 2), 'utf-8');
  } catch { /* non-fatal */ }
}

// ── Staging buffer persistence ─────────────────────
export function stagingFileName(owner: string, repo: string, branch: string): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '-');
  return join(STAGING_DIR, `${safe(owner)}--${safe(repo)}--${safe(branch)}.json`);
}

export function readStaging(owner: string, repo: string, branch: string): StagingBuffer | null {
  try {
    const file = stagingFileName(owner, repo, branch);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, 'utf-8'));
    if (!data || !data.files) return null;
    // Preserve the real branch name (file name has sanitized chars)
    data.branch = branch;
    return data as StagingBuffer;
  } catch (err) {
    console.error('[github] read staging failed:', err);
    return null;
  }
}

export function writeStaging(buffer: StagingBuffer): void {
  try {
    ensureDirs();
    const file = stagingFileName(buffer.owner, buffer.repo, buffer.branch);
    writeFileSync(file, JSON.stringify(buffer, null, 2), 'utf-8');
  } catch (err) {
    console.error('[github] write staging failed:', err);
  }
}

export function deleteStaging(owner: string, repo: string, branch: string): void {
  try {
    const file = stagingFileName(owner, repo, branch);
    if (existsSync(file)) writeFileSync(file, '{}', 'utf-8'); // keep file, empty
  } catch { /* non-fatal */ }
}

// ── Auth ───────────────────────────────────────────
export function detectAuthKind(token: string): AuthKind {
  if (token.startsWith('github_pat_')) return 'pat-fine-grained';
  if (token.startsWith('ghp_') || token.startsWith('gho_') || token.startsWith('ghu_')) return 'pat-classic';
  return 'pat-classic'; // default — classic tokens can have arbitrary prefixes (old format)
}

export async function connectGitHub(token: string): Promise<GitHubAuth> {
  const clean = token.trim();
  if (!clean) throw new Error('Token required');

  const client = new Octokit({ auth: clean });
  // Validate by calling /user
  let user: any;
  let scopes: string[] = [];
  try {
    const res = await client.request('GET /user');
    user = res.data;
    scopes = String(res.headers['x-oauth-scopes'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } catch (err: any) {
    if (err?.status === 401) throw new Error('Token invalid or revoked. Generate a new one in GitHub Settings.');
    throw new Error(`GitHub auth failed: ${err?.message || String(err)}`);
  }

  auth = {
    token: clean,
    authKind: detectAuthKind(clean),
    username: user.login,
    avatar: user.avatar_url || null,
    scopes,
    connectedAt: Date.now(),
  };
  octokit = client;
  persistAuth();
  return auth;
}

export function disconnectGitHub(): void {
  auth = null;
  octokit = null;
  try {
    ensureDirs();
    writeFileSync(AUTH_FILE, '{}', 'utf-8');
  } catch { /* non-fatal */ }
}

export function getAuth(): GitHubAuth | null {
  return auth;
}

export function isConnected(): boolean {
  return !!auth && !!octokit;
}

function requireClient(): Octokit {
  if (!octokit || !auth) throw new Error('Not connected to GitHub. Connect first.');
  return octokit;
}

// ── Rate limit ─────────────────────────────────────
export function getRateLimit(): RateLimitInfo {
  return rateLimit;
}

function updateRateLimit(headers: Record<string, any>): void {
  const remaining = headers['x-ratelimit-remaining'];
  const limit = headers['x-ratelimit-limit'];
  const reset = headers['x-ratelimit-reset'];
  if (remaining !== undefined) rateLimit.remaining = Number(remaining);
  if (limit !== undefined) rateLimit.limit = Number(limit);
  if (reset !== undefined) rateLimit.resetAt = Number(reset) * 1000;
}

// ── ETag conditional request wrapper ───────────────
// Returns cached body on 304 (which does NOT count against rate limit).
async function requestWithCache<T>(
  route: string,
  options: Record<string, any> = {},
  opts: { cache?: boolean; invalidate?: boolean } = {},
): Promise<T> {
  const client = requireClient();
  const cacheKey = `${options.method || 'GET'} ${route}`;
  const useCache = opts.cache !== false && options.method === 'GET';

  let headers: Record<string, string> = { ...(options.headers || {}) };
  if (useCache) {
    const cached = etagCache[cacheKey];
    if (cached?.etag) headers['If-None-Match'] = cached.etag;
  }

  try {
    const res: any = await client.request(route, { ...options, headers });

    // Success (200/201/204)
    updateRateLimit(res.headers);
    const data = res.data as T;

    // Cache GET responses with their ETag
    if (useCache) {
      const etag = res.headers['etag'];
      if (etag) {
        etagCache[cacheKey] = { etag, body: data, fetchedAt: Date.now() };
        persistEtagCache();
      }
    }

    // Invalidate repo-related cache after mutations
    if (opts.invalidate) {
      for (const key of Object.keys(etagCache)) {
        if (key.includes(route.split('/')[1] === 'repos' ? '/repos/' : '')) {
          // too broad; invalidation handled by caller via invalidateRepoCache
        }
      }
    }

    return data;
  } catch (err: any) {
    // 304 → use cached body
    if (err?.status === 304 && useCache) {
      const cached = etagCache[cacheKey];
      if (cached) return cached.body as T;
      throw new Error('GitHub 304 but no cache — unexpected');
    }

    updateRateLimit(err?.headers || {});

    // 401 → token revoked
    if (err?.status === 401) {
      throw new Error('Token is no longer valid (401). Reconnect with a new token.');
    }
    // 403 → rate limit or permission
    if (err?.status === 403) {
      const remaining = err?.headers?.['x-ratelimit-remaining'];
      if (remaining === '0' || Number(remaining) === 0) {
        const reset = err?.headers?.['x-ratelimit-reset'];
        const secs = reset ? Math.max(0, Math.ceil(Number(reset) - Date.now() / 1000)) : 60;
        throw new Error(`GitHub API rate limit exceeded. Retry in ~${secs}s.`);
      }
      // Permission error
      const msg = extractGitHubMessage(err);
      if (auth?.authKind === 'pat-fine-grained') {
        throw new Error(`GitHub permission error: ${msg}. Your fine-grained token may not have Contents: Read and write for this repo.`);
      }
      throw new Error(`GitHub access denied: ${msg}. Classic token needs scope "repo".`);
    }
    // 404 → repo/file not found or no access
    if (err?.status === 404) {
      throw new Error('Not found or no access (404). Repo may be private or you lack access.');
    }
    // 422 → validation / push protection
    if (err?.status === 422) {
      const msg = extractGitHubMessage(err);
      if (/secret|GH013|push cannot contain/i.test(msg)) {
        throw new Error(`GitHub blocked this push — secret detected: ${msg}`);
      }
      throw new Error(`GitHub rejected the request (422): ${msg}`);
    }

    throw new Error(err?.message || String(err));
  }
}

function extractGitHubMessage(err: any): string {
  const msgs: string[] = [];
  if (typeof err?.message === 'string') msgs.push(err.message);
  if (Array.isArray(err?.errors)) {
    for (const e of err.errors) {
      if (typeof e?.message === 'string') msgs.push(e.message);
    }
  }
  if (msgs.length === 0) return 'unknown error';
  return msgs.join('; ');
}

// ── Repo browsing ─────────────────────────────────
export async function listRepos(search?: string, page = 1, perPage = 30): Promise<{ repos: GitHubRepo[]; hasMore: boolean }> {
  if (search && search.trim()) {
    const res: any = await requestWithCache(`GET /search/repositories`, {
      q: `user:${auth!.username} ${search.trim()}`,
      per_page: perPage,
      page,
    });
    const items = Array.isArray(res.items) ? res.items : [];
    return {
      repos: items.map(mapRepo),
      hasMore: items.length >= perPage,
    };
  }

  const res: any = await requestWithCache(`GET /user/repos`, {
    per_page: perPage,
    page,
    sort: 'updated',
  });
  const items = Array.isArray(res) ? res : [];
  return { repos: items.map(mapRepo), hasMore: items.length >= perPage };
}

function mapRepo(r: any): GitHubRepo {
  return {
    id: r.id,
    owner: r.owner?.login || r.owner?.name || '',
    name: r.name,
    fullName: r.full_name || `${r.owner?.login}/${r.name}`,
    description: r.description || null,
    private: !!r.private,
    defaultBranch: r.default_branch || 'main',
    updatedAt: r.updated_at || null,
    stars: r.stargazers_count || 0,
  };
}

// ── Branch / ref ──────────────────────────────────
export async function getDefaultBranch(owner: string, repo: string): Promise<string> {
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}`, {
    owner,
    repo,
  });
  return res.default_branch || 'main';
}

export async function listBranches(owner: string, repo: string): Promise<string[]> {
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/branches`, { owner, repo, per_page: 100 });
  return Array.isArray(res) ? res.map((b: any) => b.name) : [];
}

export async function getBranchHead(owner: string, repo: string, branch: string): Promise<string> {
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/branches/{branch}`, { owner, repo, branch });
  return res.commit?.sha || '';
}

// ── File tree ─────────────────────────────────────
// Returns recursive tree + truncated flag. Fallback to lazy-load per folder
// when truncated (Contents API), per plan §5.8.
export async function getRepoTree(
  owner: string,
  repo: string,
  branch: string,
): Promise<{ tree: GitHubFileNode[]; truncated: boolean; sha: string }> {
  const headSha = await getBranchHead(owner, repo, branch);
  if (!headSha) return { tree: [], truncated: false, sha: '' };

  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/git/trees/{sha}`, {
    owner,
    repo,
    sha: headSha,
    recursive: 1,
  });

  const entries: any[] = Array.isArray(res.tree) ? res.tree : [];
  const truncated = !!res.truncated;

  // Build nested tree from flat list
  const root: GitHubFileNode[] = [];
  const map = new Map<string, GitHubFileNode>();
  const dirs = new Set<string>();

  for (const e of entries) {
    const p = (e.path || '') as string;
    if (!p) continue;
    const parts = p.split('/');
    const isDir = e.type === 'tree' || parts.length > 1;
    if (isDir) dirs.add(parts.slice(0, -1).join('/'));

    // Create directory nodes lazily
    for (let i = 0; i < parts.length - 1; i++) {
      const dirPath = parts.slice(0, i + 1).join('/');
      if (!map.has(dirPath)) {
        const node: GitHubFileNode = {
          name: parts[i],
          path: dirPath,
          type: 'directory',
          children: [],
        };
        map.set(dirPath, node);
      }
    }

    const name = parts[parts.length - 1];
    const path = p;
    const node: GitHubFileNode = {
      name,
      path,
      type: e.type === 'tree' ? 'directory' : 'file',
    };
    if (node.type === 'directory') node.children = [];
    map.set(path, node);
  }

  // Assemble hierarchy
  const placed = new Set<string>();
  for (const [path, node] of map) {
    const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (parentPath && map.has(parentPath)) {
      map.get(parentPath)!.children!.push(node);
    } else if (!parentPath) {
      root.push(node);
    }
    placed.add(path);
  }

  // Sort: dirs first, then files, alphabetical
  const sortNodes = (nodes: GitHubFileNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) if (n.children) sortNodes(n.children);
  };
  sortNodes(root);

  return { tree: root, truncated, sha: headSha };
}

// Lazy-load a single folder via Contents API (fallback when tree truncated)
export async function getFolderContents(
  owner: string,
  repo: string,
  branch: string,
  path: string,
): Promise<GitHubFileNode[]> {
  const cleanPath = path.replace(/^\/+|\/+$/g, '');
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/contents/{path}`, {
    owner,
    repo,
    path: cleanPath || '',
    ref: branch,
  });
  const items = Array.isArray(res) ? res : [];
  return items.map((i: any) => ({
    name: i.name,
    path: i.path,
    type: i.type === 'dir' ? 'directory' : 'file',
    children: i.type === 'dir' ? [] : undefined,
  }));
}

// ── File read ─────────────────────────────────────
export async function readRepoFile(
  owner: string,
  repo: string,
  branch: string,
  path: string,
): Promise<{ content: string; encoding: 'utf-8' | 'base64'; blobSha: string; commitSha: string }> {
  const cleanPath = path.replace(/^\/+/, '');
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/contents/{path}`, {
    owner,
    repo,
    path: cleanPath,
    ref: branch,
  });

  const isText = res.encoding === 'utf-8' || res.encoding === 'base64' || res.content !== undefined;
  if (!isText) {
    throw new Error('Unsupported file format');
  }

  // Contents API returns base64 regardless; detect if binary by extension/content
  let content: string;
  let encoding: 'utf-8' | 'base64' = 'utf-8';
  const buf = Buffer.from(res.content || '', 'base64');

  // Heuristic: if buffer contains null bytes → binary → keep base64
  const isBinary = buf.includes(0);
  if (isBinary) {
    encoding = 'base64';
    content = res.content; // keep base64 as-is
  } else {
    content = buf.toString('utf-8');
  }

  const commitSha = await getBranchHead(owner, repo, branch);

  return {
    content,
    encoding,
    blobSha: res.sha,
    commitSha,
  };
}

// ── Staging ops ───────────────────────────────────
export function stageWrite(
  owner: string,
  repo: string,
  branch: string,
  path: string,
  content: string,
  writtenBy: 'editor' | 'agent',
  baseSha: string | null,
  baseCommitSha: string,
): StagingBuffer {
  let buffer = readStaging(owner, repo, branch);
  if (!buffer) {
    buffer = { owner, repo, branch, baseCommitSha, files: {} };
  }

  const existing = buffer.files[path];
  const kind: ChangeKind = existing?.kind === 'deleted' ? 'added' : 'modified';

  buffer.files[path] = {
    kind: existing?.kind === 'renamed' ? existing.kind : kind,
    path,
    oldPath: existing?.oldPath,
    content,
    encoding: 'utf-8',
    baseSha: baseSha ?? existing?.baseSha ?? null,
    baseCommitSha,
    updatedAt: new Date().toISOString(),
    writtenBy,
  };

  writeStaging(buffer);
  return buffer;
}

export function stageDelete(
  owner: string,
  repo: string,
  branch: string,
  path: string,
  baseSha: string | null,
  baseCommitSha: string,
): StagingBuffer {
  let buffer = readStaging(owner, repo, branch);
  if (!buffer) {
    buffer = { owner, repo, branch, baseCommitSha, files: {} };
  }
  buffer.files[path] = {
    kind: 'deleted',
    path,
    content: null,
    encoding: 'utf-8',
    baseSha: baseSha ?? null,
    baseCommitSha,
    updatedAt: new Date().toISOString(),
    writtenBy: 'editor',
  };
  writeStaging(buffer);
  return buffer;
}

export function discardStaged(owner: string, repo: string, branch: string, path?: string): void {
  const buffer = readStaging(owner, repo, branch);
  if (!buffer) return;
  if (path) {
    delete buffer.files[path];
  } else {
    buffer.files = {};
  }
  writeStaging(buffer);
}

// ── Commit via Git Tree API ───────────────────────
export interface CommitEntry {
  path: string;
  kind: ChangeKind;
  content: string | null;
  encoding: 'utf-8' | 'base64';
  oldPath?: string;
}

export async function commitChanges(
  owner: string,
  repo: string,
  branch: string,
  message: string,
  entries: CommitEntry[],
  options: { createBranch?: boolean; baseCommitSha?: string } = {},
): Promise<{ sha: string; url: string }> {
  const client = requireClient();

  // 1. Ensure branch exists (create if needed)
  let headSha: string;
  try {
    headSha = await getBranchHead(owner, repo, branch);
  } catch {
    headSha = '';
  }

  if (!headSha) {
    if (!options.createBranch) {
      throw new Error(`Branch "${branch}" does not exist.`);
    }
    // Empty repo or missing branch → use default branch head or create from scratch
    const defaultBranch = await getDefaultBranch(owner, repo).catch(() => 'main');
    try {
      headSha = await getBranchHead(owner, repo, defaultBranch);
    } catch {
      headSha = '';
    }
  }

  // 2. Create blobs
  const blobShas: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.kind === 'deleted') continue;
    const content = entry.content ?? '';
    const encoding = entry.encoding === 'base64' ? 'base64' : 'utf-8';
    const blob = await client.request('POST /repos/{owner}/{repo}/git/blobs', {
      owner,
      repo,
      content,
      encoding,
    });
    blobShas[entry.path] = blob.data.sha;
  }

  // 3. Build new tree from base tree + changes
  const baseTreeSha = headSha ? await getTreeSha(owner, repo, headSha) : '';
  const treeItems: any[] = [];

  for (const entry of entries) {
    if (entry.kind === 'deleted') {
      treeItems.push({ path: entry.path, sha: null, mode: '100644', type: 'blob' });
    } else if (entry.kind === 'renamed' && entry.oldPath) {
      // Remove old, add new
      treeItems.push({ path: entry.oldPath, sha: null, mode: '100644', type: 'blob' });
      treeItems.push({ path: entry.path, sha: blobShas[entry.path], mode: '100644', type: 'blob' });
    } else {
      treeItems.push({ path: entry.path, sha: blobShas[entry.path], mode: '100644', type: 'blob' });
    }
  }

  const treeRes = await client.request('POST /repos/{owner}/{repo}/git/trees', {
    owner,
    repo,
    base_tree: baseTreeSha || undefined,
    tree: treeItems,
  });
  const newTreeSha = treeRes.data.sha;

  // 4. Create commit
  const commitRes = await client.request('POST /repos/{owner}/{repo}/git/commits', {
    owner,
    repo,
    message,
    tree: newTreeSha,
    parents: headSha ? [headSha] : [],
  });
  const commitSha = commitRes.data.sha;

  // 5. Update ref (atomic last step)
  if (headSha) {
    await client.request('PATCH /repos/{owner}/{repo}/git/refs/{ref}', {
      owner,
      repo,
      ref: `heads/${branch}`,
      sha: commitSha,
      force: false,
    });
  } else {
    // Empty repo — create the branch ref
    await client.request('POST /repos/{owner}/{repo}/git/refs', {
      owner,
      repo,
      ref: `refs/heads/${branch}`,
      sha: commitSha,
    });
  }

  return {
    sha: commitSha,
    url: `https://github.com/${owner}/${repo}/commit/${commitSha}`,
  };
}

async function getTreeSha(owner: string, repo: string, commitSha: string): Promise<string> {
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/git/commits/{sha}`, {
    owner,
    repo,
    sha: commitSha,
  });
  return res.tree?.sha || '';
}

// ── Conflict detection (U28/E6) ───────────────────
// Compare each staged file's baseSha against the current remote blob SHA.
// Returns conflicting paths + whether commit is safe.
export interface ConflictCandidate {
  path: string;
  baseSha: string | null;
  kind?: ChangeKind;
}

export async function checkConflicts(
  owner: string,
  repo: string,
  branch: string,
  files: ConflictCandidate[],
): Promise<{ safe: boolean; conflicts: { path: string; remoteSha: string; baseSha: string | null }[] }> {
  const conflicts: { path: string; remoteSha: string; baseSha: string | null }[] = [];

  for (const f of files) {
    // Files that only exist locally (added) have no remote — check existence
    if (f.baseSha === null) {
      try {
        const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/contents/{path}`, {
          owner,
          repo,
          path: f.path.replace(/^\/+/, ''),
          ref: branch,
        });
        // Exists remotely but we thought it was new → conflict
        conflicts.push({ path: f.path, remoteSha: res.sha, baseSha: null });
      } catch (err: any) {
        // 404 → file doesn't exist remotely → safe (not a conflict)
        if (err?.status === 404 || /not found/i.test(err?.message)) continue;
        throw err;
      }
      continue;
    }

    // Existing file — compare blob SHA
    try {
      const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/contents/{path}`, {
        owner,
        repo,
        path: f.path.replace(/^\/+/, ''),
        ref: branch,
      });
      if (res.sha !== f.baseSha) {
        conflicts.push({ path: f.path, remoteSha: res.sha, baseSha: f.baseSha });
      }
    } catch (err: any) {
      // 404 → file deleted remotely
      if (err?.status === 404 || /not found/i.test(err?.message)) {
        conflicts.push({ path: f.path, remoteSha: '', baseSha: f.baseSha });
        continue;
      }
      throw err;
    }
  }

  return { safe: conflicts.length === 0, conflicts };
}

// ── Invalidate cache for a repo after commit ──────
export function invalidateRepoCache(owner: string, repo: string): void {
  let changed = false;
  for (const key of Object.keys(etagCache)) {
    if (key.includes(`/repos/${owner}/${repo}`)) {
      delete etagCache[key];
      changed = true;
    }
  }
  if (changed) persistEtagCache();
}

// ── Git LFS attributes (E16) ───────────────────────
/** Parse ordered .gitattributes rules into the patterns currently marked LFS. */
export function parseLfsPatterns(content: string): string[] | null {
  const state = new Map<string, boolean>();
  for (const line of content.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) continue;
    const [pattern, ...attributes] = clean.split(/\s+/);
    // Attribute rules are ordered. For the same pattern, the last filter
    // assignment wins; unrelated attributes leave the previous value intact.
    for (const attribute of attributes) {
      if (attribute === 'filter=lfs') state.set(pattern, true);
      else if (attribute === '-filter' || attribute === '!filter' || attribute === 'filter=!lfs' ||
        (attribute.startsWith('filter=') && attribute !== 'filter=lfs')) state.set(pattern, false);
    }
  }
  const patterns = [...state].filter(([, enabled]) => enabled).map(([pattern]) => pattern);
  return patterns.length ? patterns : null;
}

/** Return .gitattributes patterns whose final filter state is lfs. */
export async function detectLfsPatterns(
  owner: string,
  repo: string,
  branch: string,
  loadFile: typeof readRepoFile = readRepoFile,
): Promise<string[] | null> {
  let content: string;
  try { content = (await loadFile(owner, repo, branch, '.gitattributes')).content; }
  catch (err: any) {
    if (err?.status === 404 || /not found/i.test(err?.message || '')) return null;
    throw err;
  }
  return parseLfsPatterns(content);
}

function globToAttributesRegex(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        while (glob[i + 1] === '*') i++;
        // A **/ segment may match zero or more complete directories.
        if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; }
        else out += '.*';
      } else out += '[^/]*';
    } else if (char === '?') out += '[^/]';
    else if (char === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close < 0) out += '\\[';
      else {
        let cls = glob.slice(i + 1, close);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += '[' + cls.replace(/\\/g, '\\\\') + ']';
        i = close;
      }
    } else out += char.replace(/[.\+^${}()|\\]/g, '\\$&');
  }
  return out;
}

/** Match common Git attributes path patterns against a repository-relative path. */
export function matchesLfs(path: string, pattern: string): boolean {
  const target = path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/');
  let glob = pattern.trim().replace(/\\/g, '/');
  if (!glob || glob.startsWith('#') || glob.startsWith('!') || glob.endsWith('/')) return false;
  const anchored = glob.startsWith('/');
  if (anchored) glob = glob.slice(1);
  try {
    const source = globToAttributesRegex(glob);
    // Per gitattributes, a slash makes the pattern relative to the attributes
    // file (root here); without a slash, it matches a basename at any depth.
    return new RegExp(anchored || glob.includes('/') ? `^${source}$` : `(?:^|/)${source}$`).test(target);
  } catch { return false; }
}

// ── Push local workspace to a NEW GitHub repo (U16–U20) ──
// Creates the repo (if needed) then uploads all files (respecting .gitignore
// + explicit excludes) in ONE commit via the Git Tree API. Progress callback
// lets the UI show "Uploading 23/50 files...".
export interface PushLocalOptions {
  repoName: string;
  description?: string;
  private?: boolean;
  branch?: string;
  excludePaths?: string[];    // extra relative paths to exclude
  includeGitignore?: boolean; // respect root .gitignore (default true)
  /** Optional generated .gitignore content; added only when the file is absent. */
  addGitignore?: string;
  autoInit?: boolean;         // create repo if it doesn't exist (default true)
}

export interface CollectedPushFile {
  path: string;
  content: string;
  encoding: 'utf-8' | 'base64';
}

/** Never pushed, whatever .gitignore says — heavy build output and secrets. */
export const ALWAYS_EXCLUDED_PATHS = ['node_modules/', '.git/', 'dist/', 'build/', '.next/', '.webide/', '.env'];

/** GitHub refuses a blob above 100 MB, so there is no point uploading one. */
export const MAX_PUSH_FILE_BYTES = 100 * 1024 * 1024;

export type CollectPushFilesOptions = Pick<PushLocalOptions, 'excludePaths' | 'includeGitignore' | 'addGitignore'>;

/**
 * Is this entry excluded? Directories must be tested in their "dir/" form: the
 * ignore package does not match a `node_modules/` pattern against bare
 * `node_modules`, so testing only the file form left every ignored directory
 * looking includable and the walk descended into all of node_modules, throwing
 * the contents away one file at a time.
 */
export function isIgnoredEntry(
  ig: { ignores(path: string): boolean },
  rel: string,
  isDirectory: boolean,
): boolean {
  if (!rel) return false;
  return isDirectory ? ig.ignores(rel + '/') || ig.ignores(rel) : ig.ignores(rel);
}

/** True when `target` is `root` itself or sits underneath it. */
function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Walk a local folder and collect everything that should land in the first
 * remote commit, honouring the root .gitignore, the always-excluded list and
 * any explicit user excludes.
 *
 * Split out of pushLocalToGitHub so the selection rules can be tested without a
 * network, a token, or a repo — this decides what leaves the user's machine, so
 * "probably right" is not good enough.
 */
export function collectPushFiles(
  localFolder: string,
  options: CollectPushFilesOptions = {},
): CollectedPushFile[] {
  const ig = ignore();

  const gitignorePath = join(localFolder, '.gitignore');
  try {
    if (options.includeGitignore !== false && statSync(gitignorePath).isFile()) {
      ig.add(readFileSync(gitignorePath, 'utf-8'));
    }
  } catch { /* no .gitignore — fine */ }
  ig.add(ALWAYS_EXCLUDED_PATHS);
  for (const ex of options.excludePaths || []) ig.add(ex);

  // Symlinks are resolved against the REAL root: /tmp and /tmp/../tmp must not
  // be treated as different places when deciding whether a link escapes.
  let rootReal: string;
  try { rootReal = realpathSync(localFolder); } catch { rootReal = localFolder; }

  const files: CollectedPushFile[] = [];

  const take = (rel: string, full: string, size: number) => {
    if (size > MAX_PUSH_FILE_BYTES) return;
    const buf = readFileSync(full);
    const isBin = buf.includes(0);
    files.push({
      path: rel,
      content: isBin ? buf.toString('base64') : buf.toString('utf-8'),
      encoding: isBin ? 'base64' : 'utf-8',
    });
  };

  const walk = (dir: string) => {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      const full = join(dir, name);
      // lstat, not stat: we must know a symlink IS one before following it.
      let link: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean; size: number };
      try { link = lstatSync(full); } catch { continue; }
      const rel = relative(localFolder, full).replace(/\\/g, '/');

      if (link.isSymbolicLink()) {
        // A link may point anywhere. Followed blindly, "assets -> /etc" copies
        // /etc into a brand-new (possibly public) repo, and "sub/loop -> .."
        // recurses until the stack gives out. Honour only links that stay
        // inside the workspace, and never by recursing into them: a linked
        // directory is already visited at its real location.
        let realTarget: string;
        try { realTarget = realpathSync(full); } catch { continue; } // broken link
        if (!isInsideRoot(rootReal, realTarget)) continue;
        let target: { isFile(): boolean; size: number };
        try { target = statSync(full); } catch { continue; }
        if (!target.isFile()) continue;
        if (isIgnoredEntry(ig, rel, false)) continue;
        take(rel, full, target.size);
        continue;
      }

      if (link.isDirectory()) {
        // Test the directory FORM ("dist/"): the ignore package does not match
        // a "dist/" pattern against bare "dist", so without the slash the whole
        // of node_modules was walked and discarded one file at a time.
        if (isIgnoredEntry(ig, rel, true)) continue;
        walk(full);
        continue;
      }

      if (!link.isFile()) continue; // sockets, fifos, devices
      if (isIgnoredEntry(ig, rel, false)) continue;
      take(rel, full, link.size);
    }
  };
  walk(localFolder);

  // The UI offers a generated ignore file when the workspace has none. Leave the
  // local folder untouched; include it in the first remote commit instead.
  if (options.addGitignore?.trim() && !existsSync(gitignorePath) && !files.some((file) => file.path === '.gitignore')) {
    files.push({ path: '.gitignore', content: options.addGitignore, encoding: 'utf-8' });
  }

  return files;
}

export async function pushLocalToGitHub(
  localFolder: string,
  options: PushLocalOptions,
  onProgress?: (done: number, total: number, file: string) => void,
): Promise<{ owner: string; repo: string; branch: string; commitSha: string; url: string }> {
  const client = requireClient();
  const owner = auth!.username;
  const repo = options.repoName.trim().replace(/[^a-zA-Z0-9_.-]/g, '-');
  if (!repo) throw new Error('Repository name required');
  const branch = options.branch || 'main';

  // 1. Ensure repo exists
  let repoExists = false;
  try {
    await requestWithCache(`GET /repos/{owner}/{repo}`, { owner, repo });
    repoExists = true;
  } catch {
    repoExists = false;
  }

  if (!repoExists) {
    if (!options.autoInit) throw new Error(`Repo "${owner}/${repo}" does not exist.`);
    try {
      await client.request('POST /user/repos', {
        name: repo,
        description: options.description || '',
        private: !!options.private,
        auto_init: false, // we'll push the first commit ourselves
      });
    } catch (err: any) {
      if (err?.status === 422) throw new Error(`Repo "${repo}" may already exist or name is invalid.`);
      throw err;
    }
  }

  // 2. Collect files (respect .gitignore + excludes)
  const files = collectPushFiles(localFolder, options);

  if (files.length === 0) {
    throw new Error('No files to push (all excluded by .gitignore).');
  }

  // 3. Create blobs (all at once — repo is new so no conflict)
  const blobShas: Record<string, string> = {};
  let doneCount = 0;
  for (const f of files) {
    const blob = await client.request('POST /repos/{owner}/{repo}/git/blobs', {
      owner, repo,
      content: f.content,
      encoding: f.encoding,
    });
    blobShas[f.path] = blob.data.sha;
    doneCount++;
    onProgress?.(doneCount, files.length, f.path);
  }

  // 4. Build tree (no base tree — first commit)
  const treeItems = files.map((f) => ({
    path: f.path,
    sha: blobShas[f.path],
    mode: '100644' as const,
    type: 'blob' as const,
  }));
  const treeRes = await client.request('POST /repos/{owner}/{repo}/git/trees', {
    owner, repo,
    tree: treeItems,
  });
  const newTreeSha = treeRes.data.sha;

  // 5. Create commit (no parents — first commit)
  const commitRes = await client.request('POST /repos/{owner}/{repo}/git/commits', {
    owner, repo,
    message: options.description ? `Initial commit: ${options.description}` : 'Initial commit',
    tree: newTreeSha,
    parents: [],
  });
  const commitSha = commitRes.data.sha;

  // 6. Create branch ref (atomic last step)
  await client.request('POST /repos/{owner}/{repo}/git/refs', {
    owner, repo,
    ref: `refs/heads/${branch}`,
    sha: commitSha,
  });

  return {
    owner, repo, branch, commitSha,
    url: `https://github.com/${owner}/${repo}`,
  };
}

// ── Tool adapters (P1.8) ──────────────────────────
// Let the agent's read_file / write_file / edit_file / glob / grep /
// list_dir work against a GitHub repo without a local clone.
// Workspace path format: "owner/repo @ branch"

export interface GhToolResult {
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

export function parseGithubWorkspace(ws: string): { owner: string; repo: string; branch: string } | null {
  if (!ws) return null;
  const m = ws.trim().match(/^([^/@\s]+)\/([^/@\s]+)\s*@\s*(.+)$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2], branch: m[3].trim() };
}

export function isGithubWorkspace(ws: string): boolean {
  return parseGithubWorkspace(ws) !== null;
}

const READ_LARGE_FILE_LINES = 500;

// Read the CURRENT effective content of a path in a GitHub workspace:
// staged version wins over remote (so the agent sees what would be committed).
async function effectiveContent(
  gh: { owner: string; repo: string; branch: string },
  path: string,
): Promise<{ content: string; baseSha: string | null; commitSha: string } | null> {
  const buf = readStaging(gh.owner, gh.repo, gh.branch);
  const staged = buf?.files?.[path];
  if (staged && staged.content !== null) {
    return { content: staged.content, baseSha: staged.baseSha ?? null, commitSha: staged.baseCommitSha || buf?.baseCommitSha || '' };
  }
  try {
    const remote = await readRepoFile(gh.owner, gh.repo, gh.branch, path);
    if (remote.encoding === 'base64') {
      return { content: remote.content, baseSha: remote.blobSha, commitSha: remote.commitSha };
    }
    return { content: remote.content, baseSha: remote.blobSha, commitSha: remote.commitSha };
  } catch {
    return null; // not found remotely either
  }
}

export async function githubToolReadFile(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const path = String(input.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!path) return { tool_use_id: id, content: 'Error: path required', is_error: true };

  const eff = await effectiveContent(gh, path);
  if (eff === null) return { tool_use_id: id, content: `File not found: ${path}`, is_error: true };

  const lines = eff.content.split('\n');
  const offset = typeof input.offset === 'number' ? Math.max(0, input.offset as number) : undefined;
  const limit = typeof input.limit === 'number' ? (input.limit as number) : undefined;

  if (offset !== undefined || limit !== undefined) {
    const start = offset ? offset - 1 : 0;
    const end = limit ? start + limit : lines.length;
    const slice = lines.slice(start, end).map((l, i) => `${start + i + 1}: ${l}`).join('\n');
    return { tool_use_id: id, content: `[lines ${start + 1}-${Math.min(end, lines.length)} of ${lines.length}]\n${slice}` };
  }

  if (lines.length <= READ_LARGE_FILE_LINES) {
    return { tool_use_id: id, content: eff.content };
  }

  const head = lines.slice(0, READ_LARGE_FILE_LINES).map((l, i) => `${i + 1}: ${l}`).join('\n');
  return {
    tool_use_id: id,
    content:
      `${path} is large (${lines.length} lines). Showing first ${READ_LARGE_FILE_LINES} lines.\n` +
      `To find something specific, use \`grep\` for the symbol, then \`read_file\` with offset/limit. ` +
      `Avoid reading the whole file.\n\n${head}\n... (${lines.length - READ_LARGE_FILE_LINES} more lines)`,
  };
}

export async function githubToolWriteFile(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const path = String(input.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const content = input.content === undefined ? '' : String(input.content);
  if (!path) return { tool_use_id: id, content: 'Error: path required', is_error: true };

  // Determine baseSha: staged (keep existing) or remote (fresh) or null (new file)
  const buf = readStaging(gh.owner, gh.repo, gh.branch);
  const staged = buf?.files?.[path];
  let baseSha: string | null = staged?.baseSha ?? null;
  let commitSha = staged?.baseCommitSha || buf?.baseCommitSha || '';
  if (baseSha === null) {
    try {
      const remote = await readRepoFile(gh.owner, gh.repo, gh.branch, path);
      baseSha = remote.blobSha;
      commitSha = remote.commitSha;
    } catch { /* new file */ }
  }

  stageWrite(gh.owner, gh.repo, gh.branch, path, content, 'agent', baseSha, commitSha);

  const syntax = await syntaxCheckRemote(path, content);
  let base = `Staged ${content.length} chars to ${path} (GitHub workspace — commit to push).`;
  if (syntax) base += `\n\n${syntax}`;
  return { tool_use_id: id, content: base, is_error: !!syntax };
}

export async function githubToolEditFile(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const path = String(input.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const oldStr = String(input.old || '');
  const newStr = String(input.new || '');
  if (!path) return { tool_use_id: id, content: 'Error: path required', is_error: true };

  const eff = await effectiveContent(gh, path);
  if (eff === null) return { tool_use_id: id, content: `File not found: ${path}`, is_error: true };
  if (!eff.content.includes(oldStr)) {
    return { tool_use_id: id, content: 'Could not find exact match for `old` string.', is_error: true };
  }
  const updated = eff.content.replace(oldStr, newStr);

  stageWrite(gh.owner, gh.repo, gh.branch, path, updated, 'agent', eff.baseSha, eff.commitSha);

  const syntax = await syntaxCheckRemote(path, updated);
  let base = `Edited ${path} (GitHub workspace — staged, commit to push).`;
  if (syntax) base += `\n\n${syntax}`;
  return { tool_use_id: id, content: base, is_error: !!syntax };
}

export async function githubToolGlob(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const filter = String(input.filter || '').replace(/^\./, '');
  const { tree } = await getRepoTree(gh.owner, gh.repo, gh.branch);
  const all: string[] = [];
  const walk = (nodes: GitHubFileNode[]) => {
    for (const n of nodes) {
      if (n.type === 'directory') walk(n.children || []);
      else {
        if (!filter || n.name.endsWith('.' + filter)) all.push(n.path);
      }
    }
  };
  walk(tree);
  if (all.length > 1000) {
    return { tool_use_id: id, content: all.slice(0, 1000).join('\n') + `\n... ${all.length - 1000} more` };
  }
  return { tool_use_id: id, content: all.join('\n') || '(empty)' };
}

export async function githubToolGrep(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const pattern = String(input.pattern || '');
  if (!pattern) return { tool_use_id: id, content: 'Error: pattern required', is_error: true };

  try {
    // GitHub code search API — needs `repo` scope; efficient for remote search.
    const client = requireClient();
    const q = `repo:${gh.owner}/${gh.repo} ${JSON.stringify(pattern)}`;
    const res: any = await client.request('GET /search/code', {
      q,
      per_page: 50,
    });
    const items: any[] = Array.isArray(res.data.items) ? res.data.items : [];
    if (items.length === 0) return { tool_use_id: id, content: `No matches for "${pattern}"` };
    const out = items.map((i) => `${i.path}:1: (match in file)`).join('\n');
    return {
      tool_use_id: id,
      content:
        out + `\n\n[Note: GitHub code search returns file names, not line contents. ` +
        `Use read_file on the relevant files to inspect matches. ` +
        `For exact line matches, clone locally or use the staging buffer.]`,
    };
  } catch (err: any) {
    // Fallback: search only staged files + fetched tree names
    const buf = readStaging(gh.owner, gh.repo, gh.branch);
    const staged = buf?.files || {};
    const lines: string[] = [];
    for (const [path, f] of Object.entries(staged)) {
      if (f.content && f.content.includes(pattern)) {
        const ls = f.content.split('\n');
        for (let i = 0; i < ls.length; i++) {
          if (ls[i].includes(pattern)) lines.push(`${path}:${i + 1}: ${ls[i].trim()}`);
        }
      }
    }
    if (lines.length === 0) {
      return {
        tool_use_id: id,
        content: `GitHub code search failed (${err?.message || 'error'}) and no staged files match. ` +
          `Tip: use glob + read_file to inspect, or clone the repo locally for full grep.`,
        is_error: true,
      };
    }
    return { tool_use_id: id, content: lines.slice(0, 200).join('\n') };
  }
}

export async function githubToolListDir(
  gh: { owner: string; repo: string; branch: string },
  id: string,
  input: Record<string, unknown>,
): Promise<GhToolResult> {
  const path = String(input.path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const { tree } = await getRepoTree(gh.owner, gh.repo, gh.branch);

  // Find the folder node (or use root if no path)
  let folder: GitHubFileNode | null = null;
  const walk = (nodes: GitHubFileNode[]) => {
    for (const n of nodes) {
      if (n.type === 'directory' && n.path === path) { folder = n; return; }
      if (n.type === 'directory' && n.children && n.children.length > 0) walk(n.children);
    }
  };
  if (path) walk(tree);

  const nodes = folder ? ((folder as any).children || []) : tree;
  if (nodes.length === 0) return { tool_use_id: id, content: `(empty dir: ${path || '/'})` };
  const out = nodes.map((n: any) => (n.type === 'directory' ? `${n.name}/` : n.name)).join('\n');
  return { tool_use_id: id, content: out };
}

// ── Syntax check (esbuild) — mirrors tools.ts, kept local to avoid a circular import ──
const SYNTAX_EXT: Record<string, 'ts' | 'tsx' | 'js' | 'jsx'> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
};

async function syntaxCheckRemote(path: string, content: string): Promise<string | null> {
  const dot = path.lastIndexOf('.');
  const ext = dot === -1 ? '' : path.slice(dot).toLowerCase();
  const loader = SYNTAX_EXT[ext];
  if (!loader) return null;
  try {
    // Dynamic import to avoid loading esbuild at module init (kept lazy)
    const { transform } = await import('esbuild');
    await transform(content, { loader, sourcefile: path });
    return null;
  } catch (err: any) {
    const errs = err?.errors;
    if (Array.isArray(errs) && errs.length > 0) {
      const lines = errs.slice(0, 5).map((e: any) => {
        const loc = e.location ? `line ${e.location.line}:${e.location.column}` : '';
        return `  - ${e.text}${loc ? ` (${loc})` : ''}`;
      });
      return `⚠️ Syntax check failed for ${path}:\n${lines.join('\n')}\nFix the syntax error, then re-verify.`;
    }
    return `⚠️ Syntax check failed for ${path}: ${err?.message || String(err)}`;
  }
}

// ── Phase 3: Branch / Pull / History / PR ──────────
export interface CommitInfo {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  avatar: string | null;
  date: string;
  url: string;
}

/** List commit history for a branch, paginated (U39). */
export async function getCommitHistory(
  owner: string,
  repo: string,
  branch: string,
  page = 1,
  perPage = 30,
): Promise<{ commits: CommitInfo[]; hasMore: boolean }> {
  const res: any = await requestWithCache(`GET /repos/{owner}/{repo}/commits`, {
    owner,
    repo,
    sha: branch,
    per_page: perPage,
    page,
  });
  const items = Array.isArray(res) ? res : [];
  const commits: CommitInfo[] = items.map((c: any) => ({
    sha: c.sha,
    shortSha: c.sha?.slice(0, 7) || '',
    message: (c.commit?.message || '').split('\n')[0],
    author: c.commit?.author?.name || c.author?.login || '',
    avatar: c.author?.avatar_url || null,
    date: c.commit?.author?.date || c.commit?.committer?.date || '',
    url: c.html_url || `https://github.com/${owner}/${repo}/commit/${c.sha}`,
  }));
  return { commits, hasMore: items.length >= perPage };
}

/** Create a branch from the current HEAD (U31). */
export async function createBranch(owner: string, repo: string, fromBranch: string, newBranch: string): Promise<void> {
  const client = requireClient();
  const headSha = await getBranchHead(owner, repo, fromBranch);
  if (!headSha) throw new Error(`Branch "${fromBranch}" not found`);
  try {
    await client.request('POST /repos/{owner}/{repo}/git/refs', {
      owner,
      repo,
      ref: `refs/heads/${newBranch}`,
      sha: headSha,
    });
  } catch (err: any) {
    if (err?.status === 422) throw new Error(`Branch "${newBranch}" already exists`);
    throw err;
  }
}

/** Delete a branch (U32) — refuses if it's the default branch. */
export async function deleteBranch(owner: string, repo: string, branch: string): Promise<void> {
  const client = requireClient();
  const defaultBranch = await getDefaultBranch(owner, repo);
  if (branch === defaultBranch) {
    throw new Error('Cannot delete the default branch.');
  }
  await client.request('DELETE /repos/{owner}/{repo}/git/refs/{ref}', {
    owner,
    repo,
    ref: `heads/${branch}`,
  });
}

/**
 * Pull latest from remote (U27): update baseCommitSha + baseSha for files NOT
 * currently staged. Staged files keep their base (they're the user's work).
 * Returns the new HEAD sha + whether anything changed.
 */
export async function pullLatest(
  owner: string,
  repo: string,
  branch: string,
): Promise<{ newHeadSha: string; changed: boolean }> {
  const before = await getBranchHead(owner, repo, branch);
  const tree = await getRepoTree(owner, repo, branch);
  const after = tree.sha;

  // Update staging buffer baseCommitSha (staged files keep their baseSha)
  const buffer = readStaging(owner, repo, branch);
  if (buffer && after && after !== buffer.baseCommitSha) {
    buffer.baseCommitSha = after;
    writeStaging(buffer);
  }

  // Invalidate cache so next reads see the new state
  invalidateRepoCache(owner, repo);

  return { newHeadSha: after, changed: !!before && before !== after };
}

/** Create a pull request (U40). */
export async function createPullRequest(
  owner: string,
  repo: string,
  head: string,
  base: string,
  title: string,
  body?: string,
): Promise<{ url: string; number: number }> {
  const client = requireClient();
  const res = await client.request('POST /repos/{owner}/{repo}/pulls', {
    owner,
    repo,
    title,
    head,
    base,
    body: body || '',
  });
  return {
    url: res.data.html_url,
    number: res.data.number,
  };
}

/** Resolve a conflict with "keep mine" — overwrite remote with local staged content. */
export async function resolveConflictKeepMine(
  owner: string,
  repo: string,
  branch: string,
  path: string,
): Promise<void> {
  requireClient(); // ensure connected — reads remote blob
  const buffer = readStaging(owner, repo, branch);
  const staged = buffer?.files?.[path];
  if (!staged || staged.content === null) {
    throw new Error(`No staged content for ${path}`);
  }
  // Refresh the remote blob SHA so the next commit sees a matching base
  const remote = await readRepoFile(owner, repo, branch, path).catch(() => null);
  staged.baseSha = remote?.blobSha || null;
  staged.baseCommitSha = buffer!.baseCommitSha;
  writeStaging(buffer!);
}

/** Resolve a conflict with "keep theirs" — drop local edit, refetch remote. */
export async function resolveConflictKeepTheirs(
  owner: string,
  repo: string,
  branch: string,
  path: string,
): Promise<void> {
  const buffer = readStaging(owner, repo, branch);
  if (!buffer) return;
  delete buffer.files[path];
  writeStaging(buffer);
}

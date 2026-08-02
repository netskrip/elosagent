import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';

// ── GitHub Connect + Repo Browser ──────────────────
// Modal flow: Connect (paste PAT) → Select Repository → Open as workspace.
// Used from WorkspaceSelect ("Open GitHub Repository").

interface Props {
  onRepoOpened: (owner: string, repo: string, branch: string) => void;
  onClose: () => void;
}

interface GitHubAuth {
  authKind: 'pat-classic' | 'pat-fine-grained' | null;
  username: string;
  avatar: string | null;
  scopes: string[];
  connectedAt: number;
}

interface Repo {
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

type Screen = 'connect' | 'repos';

interface DeviceFlowInfo {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export default function GitHubConnect({ onRepoOpened, onClose }: Props) {
  const t = useT();
  const [screen, setScreen] = useState<Screen>('connect');
  const [token, setToken] = useState('');
  const [auth, setAuth] = useState<GitHubAuth | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Device Flow state
  const [deviceAvailable, setDeviceAvailable] = useState(false);
  const [deviceFlow, setDeviceFlow] = useState<DeviceFlowInfo | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<'idle' | 'waiting' | 'authorized' | 'expired' | 'denied'>('idle');

  // Repo list
  const [repos, setRepos] = useState<Repo[]>([]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [manualRepo, setManualRepo] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<Repo | null>(null);
  const [branch, setBranch] = useState('');

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearPollTimer = () => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
  };

  useEffect(() => () => clearPollTimer(), []);

  const closeModal = () => {
    clearPollTimer();
    onClose();
  };

  // Fetch auth status on mount
  useEffect(() => {
    fetch('/api/github/status')
      .then((r) => r.json())
      .then((data) => {
        if (data.connected && data.auth) {
          setAuth(data.auth);
          setScreen('repos');
        }
      })
      .catch(() => {});
    fetch('/api/github/device/available')
      .then((r) => r.json())
      .then((data) => setDeviceAvailable(!!data.available))
      .catch(() => {});
  }, []);

  // ── Device Flow ──────────────────────────────────
  const startDeviceFlow = async () => {
    clearPollTimer();
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/github/device/start', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Device Flow failed'); return; }
      setDeviceFlow({
        flowId: data.flowId,
        userCode: data.userCode,
        verificationUri: data.verificationUri,
        expiresIn: data.expiresIn,
        interval: data.interval,
      });
      setDeviceStatus('waiting');
      pollDeviceFlow(data.flowId, data.interval || 5);
    } catch (err: any) {
      setError(err.message || 'Device Flow failed');
    } finally {
      setLoading(false);
    }
  };

  const pollDeviceFlow = (flowId: string, initialInterval: number) => {
    clearPollTimer();
    let currentInterval = initialInterval;
    const poll = async () => {
      pollTimerRef.current = null;
      try {
        const res = await fetch('/api/github/device/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ flowId }),
        });
        const data = await res.json();
        if (!res.ok) { clearPollTimer(); setError(data.error || 'Poll failed'); return; }
        if (data.status === 'authorized') {
          clearPollTimer();
          setDeviceStatus('authorized');
          setAuth(data.auth);
          setDeviceFlow(null);
          setScreen('repos');
          loadRepos();
          return;
        }
        if (data.status === 'expired') { clearPollTimer(); setDeviceStatus('expired'); setDeviceFlow(null); return; }
        if (data.status === 'denied') { clearPollTimer(); setDeviceStatus('denied'); setDeviceFlow(null); return; }
        currentInterval = data.interval ?? currentInterval;
        const delay = data.retryAfter ?? currentInterval;
        pollTimerRef.current = setTimeout(poll, delay * 1000);
      } catch (err: any) {
        clearPollTimer();
        setError(err.message || 'Poll failed');
      }
    };
    pollTimerRef.current = setTimeout(poll, currentInterval * 1000);
  };

  const connect = async () => {
    if (!token.trim()) { setError('Paste your GitHub Personal Access Token'); return; }
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/github/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim() }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Connect failed'); return; }
      setAuth(data.auth);
      setScreen('repos');
      loadRepos();
    } catch (err: any) {
      setError(err.message || 'Connection failed');
    } finally {
      setLoading(false);
    }
  };

  const disconnect = async () => {
    try { await fetch('/api/github/disconnect', { method: 'DELETE' }); } catch { /* ignore */ }
    setAuth(null);
    setScreen('connect');
    setRepos([]);
  };

  const loadRepos = async (pg = 1, q = '') => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({ page: String(pg) });
      if (q) params.set('q', q);
      const res = await fetch(`/api/github/repos?${params}`);
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Failed to load repos'); return; }
      setRepos(data.repos || []);
      setHasMore(!!data.hasMore);
      setPage(pg);
    } catch (err: any) {
      setError(err.message || 'Failed to load repos');
    } finally {
      setLoading(false);
    }
  };

  const searchRepos = () => {
    setPage(1);
    loadRepos(1, search);
  };

  const openRepo = async (repo: Repo, targetBranch?: string) => {
    setLoading(true);
    setError('');
    try {
      const br = targetBranch || branch || repo.defaultBranch || 'main';
      // Validate access by fetching tree
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/tree?branch=${encodeURIComponent(br)}`
      );
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Cannot open repo'); return; }
      onRepoOpened(repo.owner, repo.name, br);
    } catch (err: any) {
      setError(err.message || 'Failed to open repo');
    } finally {
      setLoading(false);
    }
  };

  const openManualRepo = async () => {
    const m = manualRepo.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '');
    const parts = m.split('/');
    if (parts.length < 2) { setError('Format: owner/repo'); return; }
    const owner = parts[0];
    const name = parts[1];
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tree?branch=${encodeURIComponent(branch || 'main')}`
      );
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Cannot open repo'); return; }
      onRepoOpened(owner, name, branch || data.branch || 'main');
    } catch (err: any) {
      setError(err.message || 'Failed to open repo');
    } finally {
      setLoading(false);
    }
  };

  const timeAgo = (iso: string | null) => {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    const diff = Date.now() - t;
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    return `${days}d ago`;
  };

  return (
    <div className="modal-overlay" onClick={closeModal}>
      <div className="modal-card github-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>{screen === 'connect' ? 'Connect to GitHub' : 'Select Repository'}</h2>
          <button className="modal-close" onClick={closeModal}>✕</button>
        </div>

        {/* ── CONNECT SCREEN ─────────────────────── */}
        {screen === 'connect' && (
          <div className="github-connect">
            {/* Device Flow (if configured) */}
            {deviceAvailable && !deviceFlow && (
              <div className="device-flow-box">
                <div className="device-flow-title"><span aria-hidden="true">🍀</span> {t('github.orConnect')}</div>
                <button
                  className="btn btn-sm btn-github"
                  onClick={startDeviceFlow}
                  disabled={loading}
                >
                  {loading ? 'Starting...' : 'Connect with Device Flow'}
                </button>
              </div>
            )}

            {deviceFlow && (
              <div className="device-flow-active">
                <div className="device-flow-steps">
                  <div className="device-flow-step">
                    1. Buka <a href={deviceFlow.verificationUri} target="_blank" rel="noopener noreferrer">{deviceFlow.verificationUri}</a>
                  </div>
                  <div className="device-flow-step">
                    2. Masukkan kode:
                    <div className="device-code">{deviceFlow.userCode}</div>
                  </div>
                  <div className="device-flow-step">
                    3. Tunggu konfirmasi... {deviceStatus === 'authorized' ? '✅' : '⏳'}
                  </div>
                </div>
                {deviceStatus === 'expired' && <p className="welcome-error">Kode expired. Coba lagi.</p>}
                {deviceStatus === 'denied' && <p className="welcome-error">Access denied.</p>}
              </div>
            )}

            <div className="device-divider"><span>{t('github.orPat')}</span></div>

            <p className="github-hint">
              Paste your GitHub Personal Access Token to connect.
            </p>
            <input
              type="password"
              className="welcome-input github-token-input"
              placeholder="ghp_xxxxxxxxxxxxxxxxxxxx"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && connect()}
              autoFocus
            />
            <div className="github-token-info">
              <strong>Generate token:</strong> GitHub → Settings → Developer settings →
              Personal access tokens → Tokens (classic)
              <br />
              <strong>Scope:</strong> <code>repo</code> (required)
              <br />
              <span className="github-fine-note">
                Fine-grained token (<code>github_pat_</code>) {t('github.alsoWorks')}{' '}
                <code>Contents: Read and write</code> per repo.
              </span>
            </div>
            {error && <p className="welcome-error">{error}</p>}
            <div className="github-actions">
              <button className="btn btn-sm btn-ghost" onClick={closeModal}>Cancel</button>
              <button className="btn btn-sm btn-open" onClick={connect} disabled={loading || !token.trim()}>
                {loading ? 'Connecting...' : 'Connect'}
              </button>
            </div>
          </div>
        )}

        {/* ── REPOS SCREEN ───────────────────────── */}
        {screen === 'repos' && auth && (
          <div className="github-repos">
            {/* Connection status */}
            <div className="github-status-bar">
              <span className="github-status-user">
                {auth.avatar && <img src={auth.avatar} alt="" className="github-avatar" />}
                <strong>@{auth.username}</strong>
              </span>
              <span className="github-status-token">
                {auth.authKind === 'pat-fine-grained'
                  ? 'fine-grained token'
                  : auth.scopes.length > 0
                    ? `scopes: ${auth.scopes.join(', ')}`
                    : 'classic token'}
              </span>
              <button className="btn btn-sm btn-ghost" onClick={disconnect}>Disconnect</button>
            </div>

            {/* Search */}
            <div className="github-search-row">
              <input
                className="welcome-input"
                placeholder="🔍 Search repos..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchRepos()}
              />
              <button className="btn btn-sm btn-ghost" onClick={searchRepos}>Search</button>
            </div>

            {/* Repo list */}
            <div className="github-repo-list">
              {loading && repos.length === 0 && <div className="fs-empty">Loading repos...</div>}
              {!loading && repos.length === 0 && <div className="fs-empty">No repos found</div>}
              {repos.map((r) => (
                <div
                  key={r.id}
                  className={`github-repo-item ${selectedRepo?.id === r.id ? 'selected' : ''}`}
                  onClick={() => {
                    setSelectedRepo(r);
                    setBranch(r.defaultBranch || 'main');
                  }}
                  onDoubleClick={() => openRepo(r)}
                >
                  <span className="github-repo-icon">{r.private ? '🔒' : '🌐'}</span>
                  <span className="github-repo-info">
                    <span className="github-repo-name">{r.fullName}</span>
                    {r.description && <span className="github-repo-desc">{r.description}</span>}
                    <span className="github-repo-meta">⭐ {r.stars} · Updated {timeAgo(r.updatedAt)}</span>
                  </span>
                </div>
              ))}
            </div>

            {/* Pagination */}
            <div className="github-pagination">
              <button
                className="btn btn-sm btn-ghost"
                disabled={page <= 1}
                onClick={() => loadRepos(page - 1, search)}
              >
                ← Prev
              </button>
              <span className="recent-page-info">Page {page}</span>
              <button
                className="btn btn-sm btn-ghost"
                disabled={!hasMore}
                onClick={() => loadRepos(page + 1, search)}
              >
                Next →
              </button>
            </div>

            {/* Manual entry */}
            <div className="github-manual">
              <span className="github-manual-label">— or enter manually —</span>
              <input
                className="welcome-input"
                placeholder="owner/repo"
                value={manualRepo}
                onChange={(e) => setManualRepo(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && openManualRepo()}
              />
            </div>

            {/* Branch + open */}
            {selectedRepo && (
              <div className="github-open-row">
                <input
                  className="welcome-input github-branch-input"
                  placeholder="Branch (default: main)"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && openRepo(selectedRepo)}
                />
                <button
                  className="btn btn-sm btn-open"
                  disabled={loading}
                  onClick={() => openRepo(selectedRepo)}
                >
                  {loading ? 'Opening...' : 'Open Repository'}
                </button>
              </div>
            )}

            {error && <p className="welcome-error">{error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

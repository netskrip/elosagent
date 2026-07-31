import { useEffect, useState } from 'react';
import GitHubConnect from './GitHubConnect';

interface Props {
  onWorkspaceOpened: (path: string) => void;
  onGithubRepoOpened: (owner: string, repo: string, branch: string) => void;
}

interface DirEntry { name: string; path: string; }
interface RecentWorkspace { path: string; name: string; openedAt: number; }

const RECENT_PAGE_SIZE = 5;

export default function WorkspaceSelect({ onWorkspaceOpened, onGithubRepoOpened }: Props) {
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // GitHub connect modal
  const [showGithub, setShowGithub] = useState(false);

  // Recent workspaces
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [recentPage, setRecentPage] = useState(0);

  // Folder browser modal state
  const [browsing, setBrowsing] = useState(false);
  const [currentDir, setCurrentDir] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [dirs, setDirs] = useState<DirEntry[]>([]);

  // Load recent workspaces on mount
  useEffect(() => {
    fetch('/api/workspace/recent')
      .then((r) => r.json())
      .then((data) => setRecent(data.recent || []))
      .catch(() => {});
  }, []);

  const openPath = async (target: string) => {
    if (!target.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/workspace/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: target.trim() }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Failed to open'); return; }
      onWorkspaceOpened(target.trim());
    } catch (err: any) {
      setError(err.message || 'Connection failed');
    } finally {
      setLoading(false);
    }
  };

  const removeRecent = async (target: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      const res = await fetch(`/api/workspace/recent?path=${encodeURIComponent(target)}`, { method: 'DELETE' });
      const data = await res.json();
      setRecent(data.recent || []);
    } catch { /* ignore */ }
  };

  const totalPages = Math.ceil(recent.length / RECENT_PAGE_SIZE);
  const pageItems = recent.slice(recentPage * RECENT_PAGE_SIZE, recentPage * RECENT_PAGE_SIZE + RECENT_PAGE_SIZE);

  const loadDir = async (dirPath: string) => {
    try {
      const res = await fetch(`/api/fs/browse?path=${encodeURIComponent(dirPath)}`);
      const data = await res.json();
      if (data.error) { setError(data.error); return; }
      setCurrentDir(data.path);
      setParentDir(data.parent);
      setDirs(data.dirs || []);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleBrowse = () => {
    setBrowsing(true);
    loadDir(''); // start at drives/root
  };

  const handleSelectCurrent = () => {
    if (currentDir) {
      setPath(currentDir);
      setBrowsing(false);
    }
  };

  const handleOpen = () => openPath(path);

  return (
    <div className="welcome-screen">
      <div className="welcome-card">
        <div className="welcome-logo">ElosAgent</div>
        <p className="welcome-tagline">Web IDE lokal — canggih, hemat token, gak perlu ngulang</p>

        <div className="welcome-section">
          <label className="welcome-label">Select Project Folder</label>
          <div className="welcome-path-row">
            <input
              className="welcome-input"
              placeholder="C:\Users\...\project"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleOpen()}
              autoFocus
            />
            <button className="btn btn-browse" onClick={handleBrowse}>
              Browse
            </button>
          </div>
          <p className="welcome-hint">
            Click Browse to navigate, or paste the full path
          </p>
          {error && <p className="welcome-error">{error}</p>}
          <button
            className="btn btn-open"
            onClick={handleOpen}
            disabled={!path.trim() || loading}
          >
            {loading ? 'Opening...' : 'Open Workspace'}
          </button>
        </div>

        {/* ── GitHub ─────────────────────────────── */}
        <div className="welcome-section github-section">
          <label className="welcome-label">Or work on GitHub</label>
          <button
            className="btn btn-github"
            onClick={() => setShowGithub(true)}
          >
            🐙 Open GitHub Repository
          </button>
          <p className="welcome-hint">
            Connect with a Personal Access Token, browse your repos, edit & commit — without cloning.
          </p>
        </div>

        {/* ── Recent workspaces ─────────────────────────── */}
        {recent.length > 0 && (
          <div className="welcome-section recent-section">
            <label className="welcome-label">Recent</label>
            <div className="recent-list">
              {pageItems.map((r) => (
                <div
                  key={r.path}
                  className="recent-item"
                  onClick={() => openPath(r.path)}
                  title={r.path}
                >
                  <span className="recent-icon">📁</span>
                  <span className="recent-info">
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-path">{r.path}</span>
                  </span>
                  <button
                    className="recent-remove"
                    onClick={(e) => removeRecent(r.path, e)}
                    title="Remove from recent"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
            {totalPages > 1 && (
              <div className="recent-pagination">
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setRecentPage((p) => Math.max(0, p - 1))}
                  disabled={recentPage === 0}
                >
                  ← Prev
                </button>
                <span className="recent-page-info">{recentPage + 1} / {totalPages}</span>
                <button
                  className="btn btn-sm btn-ghost"
                  onClick={() => setRecentPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={recentPage >= totalPages - 1}
                >
                  Next →
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── GitHub connect modal ─────────────────── */}
      {showGithub && (
        <GitHubConnect
          onRepoOpened={(owner, repo, branch) => {
            setShowGithub(false);
            onGithubRepoOpened(owner, repo, branch);
          }}
          onClose={() => setShowGithub(false)}
        />
      )}

      {/* ── Folder browser modal ─────────────────────── */}
      {browsing && (
        <div className="modal-overlay" onClick={() => setBrowsing(false)}>
          <div className="modal-card fs-browser" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Select Folder</h2>
              <button className="modal-close" onClick={() => setBrowsing(false)}>✕</button>
            </div>

            <div className="fs-current">{currentDir || 'This PC'}</div>

            <div className="fs-list">
              {parentDir !== null && (
                <div className="fs-item fs-up" onClick={() => loadDir(parentDir)}>
                  📁 ..
                </div>
              )}
              {dirs.length === 0 && <div className="fs-empty">(no subfolders)</div>}
              {dirs.map((d) => (
                <div key={d.path} className="fs-item" onClick={() => loadDir(d.path)}>
                  📁 {d.name}
                </div>
              ))}
            </div>

            <div className="fs-footer">
              <span className="fs-selected" title={currentDir}>{currentDir || 'Select a drive'}</span>
              <button className="btn btn-sm" onClick={handleSelectCurrent} disabled={!currentDir}>
                Select This Folder
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

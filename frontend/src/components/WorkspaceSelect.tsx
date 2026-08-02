import { useEffect, useState } from 'react';
import GitHubConnect from './GitHubConnect';
import LanguageSwitcher from './LanguageSwitcher';
import { useT } from '../i18n';

interface Props {
  onWorkspaceOpened: (path: string) => void;
  onGithubRepoOpened: (owner: string, repo: string, branch: string) => void;
}

interface DirEntry { name: string; path: string; }
interface RecentWorkspace { path: string; name: string; openedAt: number; }

const RECENT_PAGE_SIZE = 5;

// UX_REPORT #6: the placeholder used to show a Windows path even on Unix.
// Match the host OS so the example is always something the user could type.
function samplePath(): string {
  const ua = navigator.userAgent || '';
  if (/Windows/i.test(ua)) return 'C:\\Users\\you\\projects\\my-app';
  if (/Mac OS X|Macintosh/i.test(ua)) return '/Users/you/projects/my-app';
  return '/home/you/projects/my-app';
}

export default function WorkspaceSelect({ onWorkspaceOpened, onGithubRepoOpened }: Props) {
  const t = useT();
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // GitHub connect modal
  const [showGithub, setShowGithub] = useState(false);

  // Recent workspaces
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [recentPage, setRecentPage] = useState(0);
  // UX_REPORT polish: deleting a recent entry now asks first (no silent loss).
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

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
      if (!res.ok) { setError(data.error || t('welcome.failedOpen')); return; }
      onWorkspaceOpened(target.trim());
    } catch (err: any) {
      setError(err.message || t('welcome.connectionFailed'));
    } finally {
      setLoading(false);
    }
  };

  const removeRecent = async (target: string) => {
    setConfirmRemove(null);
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
      <main className="welcome-card">
        <div className="welcome-topbar">
          <LanguageSwitcher variant="light" />
        </div>
        {/* UX_REPORT #4: real heading structure — this is the page's <h1>. */}
        <h1 className="welcome-logo">{t('app.name')}</h1>
        <p className="welcome-tagline">{t('app.tagline')}</p>

        <section className="welcome-section" aria-labelledby="ws-folder-heading">
          <h2 id="ws-folder-heading" className="welcome-heading">{t('welcome.selectFolder')}</h2>
          <label className="welcome-label" htmlFor="ws-path-input">{t('welcome.pathLabel')}</label>
          <div className="welcome-path-row">
            <input
              id="ws-path-input"
              className="welcome-input"
              placeholder={samplePath()}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleOpen()}
              autoFocus
            />
            <button type="button" className="btn btn-browse" onClick={handleBrowse}>
              {t('welcome.browse')}
            </button>
          </div>
          <p className="welcome-hint">{t('welcome.browseHint')}</p>
          {error && <p className="welcome-error" role="alert">{error}</p>}
          {/* UX_REPORT #6: filled accent styling so the primary action never reads as disabled. */}
          <button
            type="button"
            className="btn btn-primary btn-open"
            onClick={handleOpen}
            disabled={!path.trim() || loading}
          >
            {loading ? t('welcome.opening') : t('welcome.open')}
          </button>
        </section>

        {/* ── GitHub ─────────────────────────────── */}
        <section className="welcome-section github-section" aria-labelledby="ws-github-heading">
          <h2 id="ws-github-heading" className="welcome-heading">{t('welcome.orGithub')}</h2>
          <button
            type="button"
            className="btn btn-github"
            onClick={() => setShowGithub(true)}
          >
            <span aria-hidden="true">🐙</span> {t('welcome.openGithub')}
          </button>
          <p className="welcome-hint">{t('welcome.githubHint')}</p>
        </section>

        {/* ── Recent workspaces ─────────────────────────── */}
        {recent.length > 0 && (
          <section className="welcome-section recent-section" aria-labelledby="ws-recent-heading">
            <h2 id="ws-recent-heading" className="welcome-heading">{t('welcome.recent')}</h2>
            <ul className="recent-list">
              {pageItems.map((r) => (
                <li key={r.path} className="recent-row">
                  {confirmRemove === r.path ? (
                    <div className="recent-item recent-item-confirm">
                      <span className="recent-confirm-text">{t('welcome.removeConfirm')}</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => removeRecent(r.path)}
                      >{t('welcome.removeYes')}</button>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => setConfirmRemove(null)}
                      >{t('welcome.removeNo')}</button>
                    </div>
                  ) : (
                    <div className="recent-item">
                      <button
                        type="button"
                        className="recent-open"
                        onClick={() => openPath(r.path)}
                        title={r.path}
                      >
                        <span className="recent-icon" aria-hidden="true">📁</span>
                        <span className="recent-info">
                          <span className="recent-name">{r.name}</span>
                          <span className="recent-path">{r.path}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="recent-remove"
                        onClick={(e) => { e.stopPropagation(); setConfirmRemove(r.path); }}
                        title={t('welcome.remove')}
                        aria-label={`${t('welcome.remove')}: ${r.name}`}
                      >
                        <span aria-hidden="true">✕</span>
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {totalPages > 1 && (
              <div className="recent-pagination">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setRecentPage((p) => Math.max(0, p - 1))}
                  disabled={recentPage === 0}
                >
                  {t('welcome.prev')}
                </button>
                <span className="recent-page-info">{recentPage + 1} / {totalPages}</span>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setRecentPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={recentPage >= totalPages - 1}
                >
                  {t('welcome.next')}
                </button>
              </div>
            )}
          </section>
        )}
      </main>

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
          <div className="modal-card fs-browser" role="dialog" aria-modal="true" aria-label={t('welcome.selectFolderModal')} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{t('welcome.selectFolderModal')}</h2>
              <button type="button" className="modal-close" onClick={() => setBrowsing(false)} aria-label={t('common.close')}>
                <span aria-hidden="true">✕</span>
              </button>
            </div>

            <div className="fs-current">{currentDir || t('welcome.thisPc')}</div>

            <div className="fs-list">
              {parentDir !== null && (
                <button type="button" className="fs-item fs-up" onClick={() => loadDir(parentDir)}>
                  <span aria-hidden="true">📁</span> ..
                </button>
              )}
              {dirs.length === 0 && <div className="fs-empty">{t('welcome.noSubfolders')}</div>}
              {dirs.map((d) => (
                <button type="button" key={d.path} className="fs-item" onClick={() => loadDir(d.path)}>
                  <span aria-hidden="true">📁</span> {d.name}
                </button>
              ))}
            </div>

            <div className="fs-footer">
              <span className="fs-selected" title={currentDir}>{currentDir || t('welcome.selectDrive')}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleSelectCurrent} disabled={!currentDir}>
                {t('welcome.selectThisFolder')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

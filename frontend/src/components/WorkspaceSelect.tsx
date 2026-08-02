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

function formatRecentTime(ts: number): string {
  try {
    const d = new Date(ts);
    const now = Date.now();
    const diff = now - ts;
    if (diff < 60_000) return 'just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  } catch {
    return '';
  }
}

export default function WorkspaceSelect({ onWorkspaceOpened, onGithubRepoOpened }: Props) {
  const t = useT();
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // GitHub connect modal
  const [showGithub, setShowGithub] = useState(false);
  // GitHub option is toggleable and hidden by default (declutters the screen)
  const [showGithubOption, setShowGithubOption] = useState(false);

  // Recent workspaces
  const [recent, setRecent] = useState<RecentWorkspace[]>([]);
  const [recentPage, setRecentPage] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  // Folder browser modal state
  const [browsing, setBrowsing] = useState(false);
  const [currentDir, setCurrentDir] = useState('');
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [dirs, setDirs] = useState<DirEntry[]>([]);
  const [dirLoading, setDirLoading] = useState(false);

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
    setDirLoading(true);
    try {
      const res = await fetch(`/api/fs/browse?path=${encodeURIComponent(dirPath)}`);
      const data = await res.json();
      if (data.error) { setError(data.error); return; }
      setCurrentDir(data.path);
      setParentDir(data.parent);
      setDirs(data.dirs || []);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDirLoading(false);
    }
  };

  const handleBrowse = () => {
    setBrowsing(true);
    setError('');
    loadDir(''); // start at drives/root
  };

  const handleSelectCurrent = () => {
    if (currentDir) {
      setPath(currentDir);
      setBrowsing(false);
    }
  };

  const handleOpen = () => openPath(path);

  const pathLabel = path ? path.split(/[\\/]/).pop() : '';

  return (
    <div className="welcome-screen">
      {/* Ambient decorative glows */}
      <div className="welcome-orb welcome-orb-1" aria-hidden="true" />
      <div className="welcome-orb welcome-orb-2" aria-hidden="true" />
      <div className="welcome-grid" aria-hidden="true" />

      <main className="welcome-card">
        <div className="welcome-topbar">
          <div className="welcome-brand">
            <span className="welcome-brand-mark" aria-hidden="true">⚡</span>
            <span className="welcome-brand-name">{t('app.name')}</span>
          </div>
          <LanguageSwitcher variant="light" />
        </div>

        {/* Hero */}
        <header className="welcome-hero">
          <h1 className="welcome-logo">
            <span className="welcome-logo-mark" aria-hidden="true">⚡</span>
            {t('app.name')}
          </h1>
          <p className="welcome-tagline">{t('app.tagline')}</p>
          <div className="welcome-divider" aria-hidden="true" />
        </header>

        {/* ── Open local project ─────────────────────── */}
        <section className="welcome-section welcome-panel" aria-labelledby="ws-folder-heading">
          <div className="welcome-panel-head">
            <span className="welcome-panel-icon" aria-hidden="true">📂</span>
            <h2 id="ws-folder-heading" className="welcome-heading">{t('welcome.selectFolder')}</h2>
          </div>

          <label className="welcome-label" htmlFor="ws-path-input">{t('welcome.pathLabel')}</label>
          <div className="welcome-path-row">
            <div className="welcome-input-wrap">
              <span className="welcome-input-icon" aria-hidden="true">📁</span>
              <input
                id="ws-path-input"
                className="welcome-input"
                placeholder={samplePath()}
                value={path}
                onChange={(e) => setPath(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleOpen()}
                autoFocus
                spellCheck={false}
              />
              {pathLabel && <span className="welcome-input-badge">{pathLabel}</span>}
            </div>
            <button type="button" className="btn btn-browse" onClick={handleBrowse}>
              <span aria-hidden="true">🗂</span> {t('welcome.browse')}
            </button>
          </div>
          <p className="welcome-hint">{t('welcome.browseHint')}</p>
          {error && <p className="welcome-error" role="alert">{error}</p>}

          <button
            type="button"
            className="btn btn-primary btn-open"
            onClick={handleOpen}
            disabled={!path.trim() || loading}
          >
            {loading ? (
              <><span className="spinner spinner-sm" aria-hidden="true" /> {t('welcome.opening')}</>
            ) : (
              <><span aria-hidden="true">→</span> {t('welcome.open')}</>
            )}
          </button>
        </section>

        {/* ── Recent workspaces ──────────────────────── */}
        {recent.length > 0 && (
          <section className="welcome-section recent-section" aria-labelledby="ws-recent-heading">
            <div className="welcome-panel-head">
              <span className="welcome-panel-icon" aria-hidden="true">🕘</span>
              <h2 id="ws-recent-heading" className="welcome-heading">{t('welcome.recent')}</h2>
              <span className="welcome-count">{recent.length}</span>
            </div>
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
                        <span className="recent-icon" aria-hidden="true">
                          <span className="recent-icon-glyph">📁</span>
                        </span>
                        <span className="recent-info">
                          <span className="recent-name">{r.name}</span>
                          <span className="recent-path">{r.path}</span>
                        </span>
                        <span className="recent-time">{formatRecentTime(r.openedAt)}</span>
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

        {/* ── GitHub (toggleable, hidden by default) ─────── */}
        <section className="welcome-section github-section" aria-labelledby="ws-github-heading">
          <button
            type="button"
            className="github-toggle"
            onClick={() => setShowGithubOption(v => !v)}
            aria-expanded={showGithubOption}
            aria-controls="ws-github-body"
          >
            <span className="welcome-panel-head github-toggle-head">
              <span className="welcome-panel-icon" aria-hidden="true">🐙</span>
              <span className="welcome-heading" id="ws-github-heading">{t('welcome.orGithub')}</span>
              <span className={`github-toggle-chevron ${showGithubOption ? 'open' : ''}`} aria-hidden="true">▾</span>
            </span>
          </button>

          {showGithubOption && (
            <div id="ws-github-body" className="github-toggle-body">
              <button
                type="button"
                className="btn btn-github"
                onClick={() => setShowGithub(true)}
              >
                <span className="github-logo" aria-hidden="true">
                  <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"/></svg>
                </span>
                {t('welcome.openGithub')}
              </button>
              <p className="welcome-hint">{t('welcome.githubHint')}</p>
            </div>
          )}
        </section>

        <footer className="welcome-footer">
          <span className="welcome-footer-dot" aria-hidden="true" />
          <span>{t('welcome.localOnly')}</span>
        </footer>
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

            <div className="fs-location">
              <span className="fs-location-icon" aria-hidden="true">📍</span>
              <span className="fs-location-path">{currentDir || t('welcome.thisPc')}</span>
            </div>

            <div className="fs-list">
              {parentDir !== null && (
                <button type="button" className="fs-item fs-up" onClick={() => loadDir(parentDir)}>
                  <span className="fs-item-icon" aria-hidden="true">⬆</span>
                  <span className="fs-item-name">..</span>
                  <span className="fs-item-meta">{t('welcome.upLevel')}</span>
                </button>
              )}
              {!dirLoading && dirs.length === 0 && <div className="fs-empty">{t('welcome.noSubfolders')}</div>}
              {dirLoading && <div className="fs-empty fs-loading"><span className="spinner spinner-sm" aria-hidden="true" /> {t('welcome.loading')}</div>}
              {!dirLoading && dirs.map((d) => (
                <button type="button" key={d.path} className="fs-item" onClick={() => loadDir(d.path)}>
                  <span className="fs-item-icon" aria-hidden="true">📁</span>
                  <span className="fs-item-name">{d.name}</span>
                </button>
              ))}
            </div>

            <div className="fs-footer">
              <span className="fs-selected" title={currentDir}>
                {currentDir ? <><span className="fs-selected-label">{t('welcome.selected')}</span> {currentDir}</> : t('welcome.selectDrive')}
              </span>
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

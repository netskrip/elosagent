import { useEffect, useState } from 'react';

// ── Commit History modal (U39) ─────────────────────
// Lists commits for the active branch, paginated. Click → open on github.com.
// "Create PR" button available when on a non-default branch.

interface Props {
  owner: string;
  repo: string;
  branch: string;
  onClose: () => void;
  onCreatePR?: () => void;
}

interface CommitInfo {
  sha: string;
  shortSha: string;
  message: string;
  author: string;
  avatar: string | null;
  date: string;
  url: string;
}

export default function HistoryModal({ owner, repo, branch, onClose, onCreatePR }: Props) {
  const [commits, setCommits] = useState<CommitInfo[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    loadPage(1);
  }, []);

  const loadPage = async (pg: number) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?branch=${encodeURIComponent(branch)}&page=${pg}`
      );
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Failed to load history'); return; }
      setCommits(data.commits || []);
      setHasMore(!!data.hasMore);
      setPage(pg);
    } catch (err: any) {
      setError(err.message || 'Failed to load history');
    } finally {
      setLoading(false);
    }
  };

  const timeAgo = (iso: string) => {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    const diff = Date.now() - t;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    const days = Math.floor(hrs / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(iso).toLocaleDateString();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card history-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>History — {owner}/{repo}</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="history-branch-line">
          @ <code>{branch}</code>
          {onCreatePR && (
            <button className="btn btn-sm btn-open" onClick={onCreatePR} style={{ marginLeft: 'auto' }}>
              Create Pull Request
            </button>
          )}
        </div>

        {loading && commits.length === 0 && <div className="fs-empty">Loading commits...</div>}
        {error && <p className="welcome-error">{error}</p>}
        {!loading && commits.length === 0 && !error && <div className="fs-empty">No commits</div>}

        <div className="history-list">
          {commits.map((c) => (
            <a
              key={c.sha}
              className="history-item"
              href={c.url}
              target="_blank"
              rel="noopener noreferrer"
              title={c.sha}
            >
              <span className="history-dot">●</span>
              <span className="history-main">
                <span className="history-message">{c.message}</span>
                <span className="history-meta">
                  {c.avatar && <img src={c.avatar} alt="" className="history-avatar" />}
                  {c.author} · {timeAgo(c.date)}
                </span>
              </span>
              <span className="history-sha">{c.shortSha}</span>
            </a>
          ))}
        </div>

        {(hasMore || page > 1) && (
          <div className="github-pagination">
            <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => loadPage(page - 1)}>← Prev</button>
            <span className="recent-page-info">Page {page}</span>
            <button className="btn btn-sm btn-ghost" disabled={!hasMore} onClick={() => loadPage(page + 1)}>Next →</button>
          </div>
        )}
      </div>
    </div>
  );
}

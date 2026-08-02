import { useEffect, useState } from 'react';

// ── Create Pull Request modal (U40) ────────────────
// From: current branch → Into: selected base branch.
// Title defaults to the latest commit message.

interface Props {
  owner: string;
  repo: string;
  branch: string;
  onClose: () => void;
  onCreated: (url: string) => void;
}

export default function CreatePRModal({ owner, repo, branch, onClose, onCreated }: Props) {
  const [base, setBase] = useState('main');
  const [bases, setBases] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    // Load branches + default branch + latest commit message
    fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`)
      .then(r => r.json())
      .then(data => {
        const bs: string[] = data.branches || [];
        setBases(bs);
        // Default base = branch that isn't the current one, prefer 'main'
        const defaultBase = bs.find(b => b === 'main') || bs.find(b => b !== branch) || bs[0] || 'main';
        setBase(defaultBase);
      })
      .catch(() => {});

    fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?branch=${encodeURIComponent(branch)}&page=1`)
      .then(r => r.json())
      .then(data => {
        const c = data.commits?.[0];
        if (c) setTitle(c.message);
      })
      .catch(() => {});
  }, []);

  const create = async () => {
    if (!title.trim()) { setError('Title required'); return; }
    setLoading(true);
    setError('');
    setSuccess('');
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ head: branch, base, title: title.trim(), body }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Create PR failed'); return; }
      setSuccess(`PR #${data.number} created`);
      setTimeout(() => onCreated(data.url), 1000);
    } catch (err: any) {
      setError(err.message || 'Create PR failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card pr-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Create Pull Request</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="pr-from-to">
          <span className="pr-branch-chip">{owner}/{repo}:{branch}</span>
          <span className="pr-arrow">→</span>
          <select
            className="pr-base-select"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          >
            {bases.filter(b => b !== branch).map(b => (
              <option key={b} value={b}>{owner}/{repo}:{b}</option>
            ))}
            {bases.length === 0 && <option value="main">main</option>}
          </select>
        </div>

        <div className="push-field">
          <label className="commit-label">Title</label>
          <input className="welcome-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="PR title" />
        </div>

        <div className="push-field">
          <label className="commit-label">Description (optional)</label>
          <textarea
            className="welcome-input commit-message-input"
            rows={3}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="What does this PR do?"
          />
        </div>

        {error && <p className="welcome-error">{error}</p>}
        {success && <p className="commit-success">{success}</p>}

        <div className="github-actions">
          <button className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-sm btn-open" onClick={create} disabled={loading || !title.trim()}>
            {loading ? 'Creating...' : 'Create PR'}
          </button>
        </div>
      </div>
    </div>
  );
}

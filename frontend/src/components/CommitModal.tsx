import { useEffect, useState } from 'react';
import { useT } from '../i18n';

// ── Commit & Push modal ────────────────────────────
// Lists staged changes, lets user write a commit message,
// optionally create a new branch, then commits via Tree API.

interface Props {
  owner: string;
  repo: string;
  branch: string;
  onClose: () => void;
  onCommitted: () => void;
}

interface StagedFile {
  kind: 'added' | 'modified' | 'deleted' | 'renamed';
  path: string;
  oldPath?: string;
  content: string | null;
  encoding: 'utf-8' | 'base64';
  baseSha: string | null;
  baseCommitSha: string;
  updatedAt: string;
  writtenBy: 'editor' | 'agent';
}

interface StagingBuffer {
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

const KIND_LABEL: Record<string, { letter: string; cls: string; label: string }> = {
  added: { letter: 'A', cls: 'kind-added', label: 'added' },
  modified: { letter: 'M', cls: 'kind-modified', label: 'modified' },
  deleted: { letter: 'D', cls: 'kind-deleted', label: 'deleted' },
  renamed: { letter: 'R', cls: 'kind-renamed', label: 'renamed' },
};

export default function CommitModal({ owner, repo, branch, onClose, onCommitted }: Props) {
  const t = useT();
  const [buffer, setBuffer] = useState<StagingBuffer | null>(null);
  const [message, setMessage] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [createBranch, setCreateBranch] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [conflicts, setConflicts] = useState<{ path: string; remoteSha: string; baseSha: string | null }[]>([]);

  useEffect(() => {
    loadStaging();
  }, []);

  const loadStaging = async () => {
    try {
      const res = await fetch(
        `/api/github/staging/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`
      );
      const data = await res.json();
      const buf = data.buffer;
      setBuffer(buf);
      if (buf?.files) setSelected(new Set(Object.keys(buf.files)));
    } catch (err: any) {
      setError(err.message || 'Failed to load staging');
    }
  };

  const files = buffer?.files ? Object.values(buffer.files) : [];
  const targetBranch = createBranch && newBranch.trim() ? newBranch.trim() : branch;

  const toggleAll = () => {
    if (selected.size === files.length) setSelected(new Set());
    else setSelected(new Set(files.map(f => f.path)));
  };

  const toggleOne = (path: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const commit = async () => {
    if (!message.trim()) { setError('Commit message required'); return; }
    if (selected.size === 0) { setError('Select at least one file'); return; }

    setLoading(true);
    setError('');
    setSuccess('');
    try {
      const entries = files
        .filter(f => selected.has(f.path))
        .map(f => ({
          path: f.path,
          kind: f.kind,
          oldPath: f.oldPath,
          content: f.content,
          encoding: f.encoding,
          baseSha: f.baseSha,
        }));

      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch: targetBranch,
          message: message.trim(),
          entries,
          createBranch,
          baseCommitSha: buffer?.baseCommitSha,
        }),
      });
      const data = await res.json();

      if (!res.ok) {
        if (data.error === 'conflict') {
          setConflicts(data.conflicts || []);
          setError(`Conflict detected — ${(data.conflicts || []).length} file(s) changed on the remote.`);
        } else {
          setError(data.error || 'Commit failed');
        }
        return;
      }

      setSuccess(`Committed: ${data.result?.sha?.slice(0, 7) || 'done'}`);
      setTimeout(onCommitted, 1200);
    } catch (err: any) {
      setError(err.message || 'Commit failed');
    } finally {
      setLoading(false);
    }
  };

  const resolveKeepMine = async (path: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/conflict/keep-mine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch, path }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Resolve failed'); return; }
      setConflicts(prev => prev.filter(c => c.path !== path));
      await loadStaging();
    } catch (err: any) {
      setError(err.message || 'Resolve failed');
    } finally {
      setLoading(false);
    }
  };

  const resolveKeepTheirs = async (path: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/conflict/keep-theirs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch, path }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Resolve failed'); return; }
      setConflicts(prev => prev.filter(c => c.path !== path));
      await loadStaging();
    } catch (err: any) {
      setError(err.message || 'Resolve failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card commit-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Commit & Push</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="commit-repo-line">
          {owner}/{repo} @ <code>{branch}</code>
        </div>

        {/* Branch option */}
        <div className="commit-branch-row">
          <label className="commit-checkbox">
            <input
              type="checkbox"
              checked={createBranch}
              onChange={(e) => setCreateBranch(e.target.checked)}
            />
            Create new branch:
          </label>
          {createBranch && (
            <input
              className="welcome-input commit-new-branch"
              placeholder="feature/name"
              value={newBranch}
              onChange={(e) => setNewBranch(e.target.value)}
            />
          )}
        </div>

        {/* Changed files */}
        <div className="commit-files">
          <div className="commit-files-header">
            <span>Changed files ({files.length})</span>
            <button className="btn btn-sm btn-ghost" onClick={toggleAll}>
              {selected.size === files.length && files.length > 0 ? 'Deselect All' : 'Select All'}
            </button>
          </div>
          <div className="commit-files-list">
            {files.length === 0 && <div className="fs-empty">No staged changes</div>}
            {files.map((f) => {
              const meta = KIND_LABEL[f.kind] || KIND_LABEL.modified;
              return (
                <div
                  key={f.path}
                  className={`commit-file ${selected.has(f.path) ? 'selected' : ''}`}
                  onClick={() => toggleOne(f.path)}
                >
                  <span className={`commit-kind ${meta.cls}`}>{meta.letter}</span>
                  <span className="commit-file-path">
                    {f.kind === 'renamed' && f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                  </span>
                  <span className="commit-file-by">{f.writtenBy === 'agent' ? '🤖' : '✍️'}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Commit message */}
        <div className="commit-message-row">
          <label className="commit-label">Commit message</label>
          <textarea
            className="welcome-input commit-message-input"
            placeholder="feat: describe your change"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={2}
          />
        </div>

        {/* Conflict resolution */}
        {conflicts.length > 0 && (
          <div className="conflict-box">
            <div className="conflict-title">⚠️ Conflict — {conflicts.length} file(s) changed on remote</div>
            <div className="conflict-hint">{t('commit.noAutoMerge')}</div>
            {conflicts.map((c) => (
              <div key={c.path} className="conflict-item">
                <div className="conflict-path">{c.path}</div>
                <div className="conflict-actions">
                  <button className="btn btn-sm btn-ghost" onClick={() => resolveKeepMine(c.path)} disabled={loading}>
                    Keep mine (overwrite remote)
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => resolveKeepTheirs(c.path)} disabled={loading}>
                    Keep theirs (discard local)
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {error && <p className="welcome-error">{error}</p>}
        {success && <p className="commit-success">{success}</p>}

        <div className="github-actions">
          <button className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-sm btn-open"
            onClick={commit}
            disabled={loading || files.length === 0 || selected.size === 0 || !message.trim() || conflicts.length > 0}
          >
            {loading ? 'Committing...' : `Commit & Push → ${targetBranch}`}
          </button>
        </div>
      </div>
    </div>
  );
}

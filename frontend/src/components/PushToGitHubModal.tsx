import { useEffect, useState } from 'react';
import { useT } from '../i18n';

// ── Push to GitHub modal (U16–U20, Phase 2) ────────
// From a LOCAL workspace: scan for secrets → fill repo name/desc/visibility →
// push all files to a new GitHub repo → workspace becomes linked.

interface Props {
  localPath: string;
  onClose: () => void;
  onPushed: (owner: string, repo: string, branch: string) => void;
}

interface SecretFinding {
  path: string;
  line: number;
  type: string;
  sample: string;
  reason: string;
}

export default function PushToGitHubModal({ localPath, onClose, onPushed }: Props) {
  const t = useT();
  const [repoName, setRepoName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(true);
  const [branch, setBranch] = useState('main');
  const [excludePaths, setExcludePaths] = useState<string[]>([]);

  const [findings, setFindings] = useState<SecretFinding[]>([]);
  const [excludedFiles, setExcludedFiles] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [ackRisk, setAckRisk] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // .gitignore suggestion (E11)
  const [gitignoreSuggestion, setGitignoreSuggestion] = useState<{ name: string; content: string } | null>(null);
  const [addGitignore, setAddGitignore] = useState(true);

  // Default repo name = folder name
  useEffect(() => {
    const name = localPath.split(/[\\/]/).pop() || 'project';
    setRepoName(name.toLowerCase().replace(/[^a-z0-9_.-]/g, '-'));
    // Auto scan secrets on mount
    runScan();
    // Suggest .gitignore if none exists
    fetch('/api/github/gitignore-suggest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: localPath }),
    })
      .then(r => r.json())
      .then(data => {
        if (data.suggestion) setGitignoreSuggestion(data.suggestion);
      })
      .catch(() => {});
  }, [localPath]);

  const runScan = async () => {
    setScanning(true);
    setError('');
    try {
      const res = await fetch('/api/github/scan-secrets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: localPath }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Scan failed'); setFindings([]); }
      else {
        setFindings(data.findings || []);
        // Default: exclude every file that has a finding
        const paths = new Set<string>((data.findings || []).map((f: SecretFinding) => f.path));
        setExcludedFiles(paths);
      }
    } catch (err: any) {
      setError(err.message || 'Scan failed');
    } finally {
      setScanning(false);
    }
  };

  const toggleExclude = (path: string) => {
    setExcludedFiles(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const unexcludedFindings = findings.filter(f => !excludedFiles.has(f.path));
  const hasRisks = unexcludedFindings.length > 0;
  const isPublicRisk = !isPrivate && hasRisks;

  const push = async () => {
    if (!repoName.trim()) { setError('Repository name required'); return; }
    if (hasRisks && !ackRisk) { setError('Exclude all secret findings or acknowledge the risk'); return; }
    setLoading(true);
    setError('');
    setSuccess('');
    try {
      const res = await fetch('/api/github/push-local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: localPath,
          repoName: repoName.trim(),
          description,
          private: isPrivate,
          branch,
          excludePaths: Array.from(excludedFiles),
          addGitignore: addGitignore && gitignoreSuggestion ? gitignoreSuggestion.content : '',
        }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Push failed'); return; }
      setSuccess(`Repo created: ${data.result.owner}/${data.result.repo}`);
      setTimeout(() => onPushed(data.result.owner, data.result.repo, data.result.branch), 1200);
    } catch (err: any) {
      setError(err.message || 'Push failed');
    } finally {
      setLoading(false);
    }
  };

  const findingsByPath = new Map<string, SecretFinding[]>();
  for (const f of findings) {
    if (!findingsByPath.has(f.path)) findingsByPath.set(f.path, []);
    findingsByPath.get(f.path)!.push(f);
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card push-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Push to GitHub</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="push-path-line">📁 {localPath}</div>

        {/* Repo details */}
        <div className="push-field">
          <label className="commit-label">Repository name</label>
          <input
            className="welcome-input"
            value={repoName}
            onChange={(e) => setRepoName(e.target.value)}
            placeholder="my-project"
          />
        </div>
        <div className="push-field">
          <label className="commit-label">Description (optional)</label>
          <input
            className="welcome-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What is this project?"
          />
        </div>
        <div className="push-visibility">
          <label className={`push-vis-option ${!isPrivate ? 'active' : ''}`}>
            <input type="radio" checked={!isPrivate} onChange={() => setIsPrivate(false)} />
            🌐 Public
          </label>
          <label className={`push-vis-option ${isPrivate ? 'active' : ''}`}>
            <input type="radio" checked={isPrivate} onChange={() => setIsPrivate(true)} />
            🔒 Private
          </label>
        </div>
        <div className="push-field">
          <label className="commit-label">Branch</label>
          <input
            className="welcome-input"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="main"
          />
        </div>

        {/* .gitignore suggestion (E11) */}
        {gitignoreSuggestion && (
          <div className="push-gitignore">
            <label className="commit-checkbox">
              <input
                type="checkbox"
                checked={addGitignore}
                onChange={(e) => setAddGitignore(e.target.checked)}
              />
              Add <code>.gitignore</code> {t('push.gitignoreMissing', { name: gitignoreSuggestion.name })}
            </label>
          </div>
        )}

        {/* Secret scan results */}
        <div className="push-scan">
          <div className="push-scan-header">
            <span>
              {scanning ? '🔍 Scanning for secrets...' :
                findings.length === 0 ? '✅ No secrets detected' :
                `🔴 ${findings.length} secret finding(s)`}
            </span>
            <button className="btn btn-sm btn-ghost" onClick={runScan} disabled={scanning}>Rescan</button>
          </div>

          {findings.length > 0 && (
            <div className="push-scan-list">
              {Array.from(findingsByPath.entries()).map(([path, items]) => (
                <div key={path} className={`push-finding ${excludedFiles.has(path) ? 'excluded' : ''}`}>
                  <label className="push-finding-toggle">
                    <input
                      type="checkbox"
                      checked={excludedFiles.has(path)}
                      onChange={() => toggleExclude(path)}
                    />
                    <span className="push-finding-path">{path}</span>
                  </label>
                  <div className="push-finding-items">
                    {items.map((f, i) => (
                      <div key={i} className="push-finding-item">
                        <span className="push-finding-type">{f.type}</span>
                        {f.line > 0 && <span className="push-finding-line">line {f.line}</span>}
                        <span className="push-finding-sample">{f.sample}</span>
                        <span className="push-finding-reason">{f.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {isPublicRisk && (
            <div className="push-public-warning">
              ⚠️ Repo PUBLIC + {unexcludedFindings.length} finding(s) NOT excluded.
              API keys in a public repo cannot be undone — rotation required.
            </div>
          )}

          {hasRisks && (
            <label className="push-ack">
              <input type="checkbox" checked={ackRisk} onChange={(e) => setAckRisk(e.target.checked)} />
              Saya paham risikonya — push tetap jalan dengan temuan yang belum di-exclude.
            </label>
          )}
        </div>

        {error && <p className="welcome-error">{error}</p>}
        {success && <p className="commit-success">{success}</p>}

        <div className="github-actions">
          <button className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
          <button
            className="btn btn-sm btn-open"
            onClick={push}
            disabled={loading || scanning || !repoName.trim()}
          >
            {loading ? 'Pushing...' : 'Create & Push'}
          </button>
        </div>
      </div>
    </div>
  );
}

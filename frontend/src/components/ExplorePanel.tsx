import { useEffect, useRef, useState } from 'react';
import { Socket } from 'socket.io-client';
import { useT } from '../i18n';

interface ExploreProgress {
  phase: string;
  detail: string;
  percent: number;
}

interface ExploreFile {
  path: string;
  type: string;
  size: number;
}

interface ExploreResult {
  summary: string;
  files: ExploreFile[];
  structure: string;
  stack: string[];
  entryPoints: string[];
  totalFiles: number;
  totalDirs: number;
}

interface Props {
  socket: Socket | null;
  workspacePath?: string;
}

export default function ExplorePanel({ socket, workspacePath }: Props) {
  const t = useT();
  const [exploring, setExploring] = useState(false);
  const [progress, setProgress] = useState<ExploreProgress | null>(null);
  const [result, setResult] = useState<ExploreResult | null>(null);
  const [error, setError] = useState('');
  const [structureOpen, setStructureOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);

  useEffect(() => {
    if (!socket) return;
    // Ignore events for a different workspace
    const forThisWs = (ws?: string) => !workspacePath || !ws || ws === workspacePath;
    const onProgress = (p: ExploreProgress & { workspace?: string }) => { if (forThisWs(p.workspace)) { setProgress(p); setExploring(true); } };
    const onDone = (r: ExploreResult & { workspace?: string }) => { if (forThisWs(r.workspace)) { setResult(r); setExploring(false); setProgress(null); } };
    const onError = (msg: string) => { setError(msg); setExploring(false); };

    socket.on('explore:progress', onProgress);
    socket.on('explore:done', onDone);
    socket.on('explore:error', onError);
    return () => {
      socket.off('explore:progress', onProgress);
      socket.off('explore:done', onDone);
      socket.off('explore:error', onError);
    };
  }, [socket, workspacePath]);

  const startExplore = () => {
    setError('');
    setResult(null);
    setExploring(true);
    setProgress({ phase: 'Starting', detail: 'Initializing...', percent: 0 });
    socket?.emit('explore:start');
  };

  const stopExplore = () => {
    socket?.emit('explore:stop');
    setExploring(false);
    setProgress(null);
  };

  return (
    <div className="explore-panel">
      <div className="explore-header">
        <span className="explore-title">🔍 Explore Workspace</span>
        {!exploring ? (
          <button className="btn btn-sm" onClick={startExplore}>Explore</button>
        ) : (
          <button className="btn btn-sm btn-danger" onClick={stopExplore}>Stop</button>
        )}
      </div>

      <div className="explore-body">
        {/* Progress bar */}
        {exploring && progress && (
          <div className="explore-progress">
            <div className="explore-progress-header">
              <span className="explore-phase">{progress.phase}</span>
              <span className="explore-percent">{progress.percent}%</span>
            </div>
            <div className="explore-progress-bar">
              <div className="explore-progress-fill" style={{ width: `${progress.percent}%` }} />
            </div>
            <span className="explore-detail">{progress.detail}</span>
          </div>
        )}

        {error && <div className="explore-error">{error}</div>}

        {/* Results */}
        {result && (
          <div className="explore-results">
            {/* Summary bubble */}
            <div className="explore-bubble">
              <div className="explore-bubble-body" dangerouslySetInnerHTML={{ __html: markdownToHtml(result.summary) }} />
            </div>

            {/* Stack tags */}
            {result.stack.length > 0 && (
              <div className="explore-tags">
                {result.stack.map(s => <span key={s} className="explore-tag">{s}</span>)}
              </div>
            )}

            {/* Structure (collapsible) */}
            <details open={structureOpen} onToggle={(e) => setStructureOpen((e.target as HTMLDetailsElement).open)}>
              <summary className="explore-section-title">📁 Structure ({result.totalDirs} dirs, {result.totalFiles} files)</summary>
              <pre className="explore-tree">{result.structure}</pre>
            </details>

            {/* Files list (collapsible) */}
            <details open={filesOpen} onToggle={(e) => setFilesOpen((e.target as HTMLDetailsElement).open)}>
              <summary className="explore-section-title">📄 Files by type</summary>
              <div className="explore-file-groups">
                {Object.entries(groupByType(result.files)).map(([type, files]) => (
                  <div key={type} className="explore-file-group">
                    <span className="explore-file-type">{type} ({files.length})</span>
                    <div className="explore-file-list">
                      {files.slice(0, 20).map(f => (
                        <span key={f.path} className="explore-file-item" title={f.path}>{f.path}</span>
                      ))}
                      {files.length > 20 && <span className="explore-file-more">+{files.length - 20} more</span>}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          </div>
        )}

        {!exploring && !result && !error && (
          <div className="explore-empty">
            <span className="explore-empty-icon" aria-hidden="true">🔍</span>
            <p>{t('explore.click')} <strong>Explore</strong> {t('explore.toScan')}</p>
            <p className="explore-hint">{t('explore.desc')}</p>
          </div>
        )}
      </div>
    </div>
  );
}

function groupByType(files: ExploreFile[]): Record<string, ExploreFile[]> {
  const groups: Record<string, ExploreFile[]> = {};
  for (const f of files) {
    const t = f.type || '(no ext)';
    if (!groups[t]) groups[t] = [];
    groups[t].push(f);
  }
  return Object.fromEntries(Object.entries(groups).sort((a, b) => b[1].length - a[1].length));
}

function markdownToHtml(md: string): string {
  // Escape HTML first to prevent XSS from README/file content
  const escaped = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\n/g, '<br/>');
}

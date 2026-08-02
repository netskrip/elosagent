import { useState, useEffect, useRef } from 'react';
import { useT } from '../i18n';

interface Props {
  autoUrl?: string | null;
  /** Bumped by the parent whenever the workspace changes, so status re-checks. */
  workspaceKey?: string;
}

/**
 * UX_REPORT.md Part 3 — the "show me live" moment.
 * The agent writes a web file → the workspace is served locally → this panel
 * loads it automatically and hot-reloads on every later edit. A Run button and
 * a status chip keep the mechanism visible instead of magic-and-mysterious.
 */
export default function PreviewPanel({ autoUrl, workspaceKey }: Props) {
  const t = useT();
  const [url, setUrl] = useState('');
  const [currentUrl, setCurrentUrl] = useState('');
  const [key, setKey] = useState(0);
  const [live, setLive] = useState<{ up: boolean; url: string | null; port: number } | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const inputId = useRef(`preview-url-${Math.random().toString(36).slice(2, 8)}`).current;

  // Tasklet-style: when the agent writes web files, auto-load + live-reload.
  useEffect(() => {
    if (autoUrl) {
      setUrl(autoUrl.split('?')[0]);
      setCurrentUrl(autoUrl);
      setKey(k => k + 1);
      setError('');
    }
  }, [autoUrl]);

  // Keep the status chip honest.
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      fetch('/api/preview/status')
        .then(r => r.json())
        .then(d => { if (!cancelled) setLive({ up: !!d.up, url: d.url, port: d.port }); })
        .catch(() => {});
    };
    check();
    const iv = setInterval(check, 5000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [workspaceKey, autoUrl]);

  const handleGo = () => {
    if (!url.trim()) return;
    setCurrentUrl(url.trim());
    setKey(k => k + 1); // force iframe reload
    setError('');
  };

  const handleRefresh = () => setKey(k => k + 1);

  // UX_REPORT C3: one click boots a server for the workspace and points here.
  const handleRun = async () => {
    setStarting(true);
    setError('');
    try {
      const res = await fetch('/api/preview/ensure', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.url) { setError(data.error || t('preview.failed')); return; }
      setUrl(data.url);
      setCurrentUrl(`${data.url}?t=${Date.now()}`);
      setKey(k => k + 1);
    } catch {
      setError(t('preview.failed'));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="preview-panel">
      <div className="preview-toolbar">
        <label className="sr-only" htmlFor={inputId}>{t('preview.url')}</label>
        <input
          id={inputId}
          className="preview-url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleGo()}
          placeholder="http://localhost:3000"
        />
        <button type="button" className="btn btn-sm" onClick={handleGo} disabled={!url.trim()}>{t('preview.go')}</button>
        {currentUrl && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={handleRefresh} title={t('preview.refresh')} aria-label={t('preview.refresh')}>
            <span aria-hidden="true">↻</span>
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-primary preview-run"
          onClick={handleRun}
          disabled={starting}
          title={t('preview.runTip')}
        >
          <span aria-hidden="true">▶</span> {starting ? t('preview.starting') : t('preview.run')}
        </button>
        {live?.up && (
          <span className="preview-status" title={t('preview.liveTip')}>
            <span className="preview-status-dot" aria-hidden="true" />
            {t('preview.live')} · localhost:{live.port}
          </span>
        )}
        {currentUrl && (
          <a
            className="btn btn-sm btn-ghost preview-external"
            href={currentUrl}
            target="_blank"
            rel="noreferrer"
            title={t('preview.openExternal')}
            aria-label={t('preview.openExternal')}
          >
            <span aria-hidden="true">↗</span>
          </a>
        )}
      </div>
      <div className="preview-body">
        {currentUrl ? (
          <iframe
            key={key}
            className="preview-iframe"
            src={currentUrl}
            title={t('tab.preview')}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        ) : (
          <div className="preview-empty">
            <span className="preview-empty-icon" aria-hidden="true">🖥️</span>
            <p className="preview-empty-title">{t('preview.empty')}</p>
            <p className="preview-hint">{t('preview.emptyHint')}</p>
            <button type="button" className="btn btn-primary preview-run" onClick={handleRun} disabled={starting}>
              <span aria-hidden="true">▶</span> {starting ? t('preview.starting') : t('preview.run')}
            </button>
            {error && <p className="preview-error" role="alert">{error}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

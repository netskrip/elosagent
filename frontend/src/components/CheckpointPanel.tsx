import { useEffect, useState } from 'react';
import { useT } from '../i18n';

// ── Checkpoint panel (M18) ─────────────────────────
// The workspace is snapshotted automatically before every agent turn, but until
// now the only way to restore one was to ask the agent in chat. Since shell
// commands run on the host with no sandbox, the human needs a direct undo.
// Restore is destructive, so it takes a deliberate second click — and the
// backend always takes a safety snapshot first, which we say out loud.

interface CheckpointEntry {
  hash: string;
  label: string;
  when: string;
}

interface Props {
  onClose: () => void;
  onRestored: () => void;
}

export default function CheckpointPanel({ onClose, onRestored }: Props) {
  const t = useT();
  const [items, setItems] = useState<CheckpointEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [confirmHash, setConfirmHash] = useState<string | null>(null);
  const [busyHash, setBusyHash] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/checkpoints');
      const data = await res.json();
      if (!res.ok) { setError(data.error || t('cp.loadFailed')); return; }
      setItems(data.checkpoints || []);
    } catch (err: any) {
      setError(err?.message || t('cp.loadFailed'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  // Esc closes — matches the other modals.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const saveNow = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/checkpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: t('cp.manualLabel') }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || t('cp.saveFailed')); return; }
      await load();
    } catch (err: any) {
      setError(err?.message || t('cp.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const restore = async (hash: string) => {
    setBusyHash(hash);
    setError('');
    try {
      const res = await fetch('/api/checkpoints/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hash }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || t('cp.restoreFailed')); return; }
      setConfirmHash(null);
      onRestored();
      await load();
    } catch (err: any) {
      setError(err?.message || t('cp.restoreFailed'));
    } finally {
      setBusyHash(null);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card checkpoint-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={t('cp.title')}>
        <div className="modal-header">
          <h2>{t('cp.title')}</h2>
          <button className="modal-close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>

        <p className="cp-hint">{t('cp.hint')}</p>

        <div className="cp-toolbar">
          <button className="btn btn-sm" onClick={saveNow} disabled={saving}>
            {saving ? t('cp.saving') : t('cp.saveNow')}
          </button>
          <button className="btn btn-sm btn-ghost" onClick={load} disabled={loading}>{t('cp.refresh')}</button>
        </div>

        {error && <p className="welcome-error">{error}</p>}
        {loading && items.length === 0 && <div className="fs-empty">{t('cp.loading')}</div>}
        {!loading && items.length === 0 && !error && <div className="fs-empty">{t('cp.empty')}</div>}

        <div className="cp-list">
          {items.map((c) => (
            <div key={c.hash} className="cp-item">
              <span className="cp-dot" aria-hidden="true">●</span>
              <span className="cp-main">
                <span className="cp-label">{c.label}</span>
                <span className="cp-meta">{c.when} · <code className="cp-hash">{c.hash}</code></span>
              </span>
              {confirmHash === c.hash ? (
                <span className="cp-confirm">
                  <span className="cp-confirm-text">{t('cp.confirmText')}</span>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => restore(c.hash)}
                    disabled={busyHash === c.hash}
                  >
                    {busyHash === c.hash ? t('cp.restoring') : t('cp.confirmYes')}
                  </button>
                  <button className="btn btn-sm btn-ghost" onClick={() => setConfirmHash(null)}>{t('cp.cancel')}</button>
                </span>
              ) : (
                <button className="btn btn-sm btn-ghost" onClick={() => setConfirmHash(c.hash)}>{t('cp.restore')}</button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

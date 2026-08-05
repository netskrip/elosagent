import { useEffect, useState } from 'react';
import { useT } from '../i18n';

// ── Types ──────────────────────────────────────────
interface Provider {
  id: string;
  name: string;
  baseURL: string;
  apiKey: string;
  selectedModel: string;
  models: string[];
}

interface Props {
  onClose: () => void;
  onChange: () => void; // called after any change
  workspacePath: string | null; // active local workspace (for "delete ElosAgent data")
}

export default function ProviderSettings({ onClose, onChange, workspacePath }: Props) {
  const t = useT();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // ── Danger zone: delete ElosAgent data (.webide) ─────
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteMsg, setDeleteMsg] = useState('');
  const [deleted, setDeleted] = useState(false);

  const handleDeleteWebide = async () => {
    if (!workspacePath) return;
    setDeleting(true);
    setDeleteMsg('');
    try {
      const res = await fetch('/api/workspace/webide', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: workspacePath }),
      });
      const data = await res.json();
      if (!res.ok) { setDeleteMsg(data.error || 'Failed to delete'); return; }
      setDeleted(true);
      setConfirmDelete(false);
      onChange();
      // Full reload — the socket reconnects, workspace reopens fresh (a clean
      // starter brief is written again), and no deleted chat can be resurrected
      // from memory. This is the simplest guarantee that the reset is complete.
      setTimeout(() => window.location.reload(), 800);
    } catch (err: any) {
      setDeleteMsg(err?.message || 'Failed to delete');
    } finally {
      setDeleting(false);
    }
  };

  // ── Form state (for add/edit) ───────────────────────
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formURL, setFormURL] = useState('');
  const [formKey, setFormKey] = useState('');
  const [formError, setFormError] = useState('');
  const [formLoading, setFormLoading] = useState(false);

  // ── Fetch providers ────────────────────────────────
  const fetchProviders = async () => {
    try {
      const res = await fetch('/api/providers');
      const data = await res.json();
      setProviders(data.providers || []);
      setActiveId(data.active);
    } catch { /* ignore */ }
    setLoading(false);
  };

  useEffect(() => { fetchProviders(); }, []);

  // ── Activate provider ──────────────────────────────
  const handleActivate = async (id: string) => {
    await fetch(`/api/providers/${id}/activate`, { method: 'POST' });
    setActiveId(id);
    onChange();
  };

  // ── Change model ───────────────────────────────────
  const handleSetModel = async (id: string, model: string) => {
    await fetch(`/api/providers/${id}/model`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    setProviders(prev => prev.map(p => p.id === id ? { ...p, selectedModel: model } : p));
    onChange();
  };

  // ── Delete provider ────────────────────────────────
  const handleDelete = async (id: string) => {
    await fetch(`/api/providers/${id}`, { method: 'DELETE' });
    await fetchProviders();
    onChange();
  };

  // ── Save (add or update) ───────────────────────────
  const handleSave = async () => {
    if (!formName.trim() || !formURL.trim() || !formKey.trim()) return;
    setFormLoading(true);
    setFormError('');
    try {
      const method = editId ? 'PUT' : 'POST';
      const url = editId ? `/api/providers/${editId}` : '/api/providers';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: formName.trim(), baseURL: formURL.trim(), apiKey: formKey.trim() }),
      });
      const data = await res.json();
      if (!res.ok) { setFormError(data.error || 'Failed to save'); return; }
      setShowForm(false);
      setEditId(null);
      setFormName('');
      setFormURL('');
      setFormKey('');
      await fetchProviders();
      onChange();
    } catch (err: any) {
      setFormError(err.message);
    }
    setFormLoading(false);
  };

  // ── Start edit ─────────────────────────────────────
  const startEdit = (p: Provider) => {
    setEditId(p.id);
    setFormName(p.name);
    setFormURL(p.baseURL);
    setFormKey('');
    setShowForm(true);
    setFormError('');
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Provider Settings</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="modal-body">
          {loading && <p className="modal-loading">Loading...</p>}

          {!loading && providers.length === 0 && (
            <p className="modal-empty">No providers configured yet.</p>
          )}

          {/* Provider list */}
          {!loading && providers.map((p) => (
            <div key={p.id} className={`provider-card ${p.id === activeId ? 'active' : ''}`}>
              <div className="provider-info">
                <span className="provider-name">{p.name}</span>
                <span className="provider-url">{p.baseURL}</span>
                <span className="provider-model">{p.selectedModel || 'No model selected'}</span>
                {p.id === activeId && <span className="provider-badge">Active</span>}
              </div>
              <div className="provider-actions">
                {p.id !== activeId && (
                  <button className="btn btn-sm" onClick={() => handleActivate(p.id)}>Activate</button>
                )}
                <button className="btn btn-sm" onClick={() => startEdit(p)}>Edit</button>
                <button className="btn btn-sm btn-danger" onClick={() => handleDelete(p.id)}>Delete</button>
              </div>
            </div>
          ))}

          {/* ── Danger zone: delete ElosAgent data for this project ── */}
          <div className="danger-zone">
            <h3 className="danger-zone-title">{t('danger.title')}</h3>
            <p className="danger-zone-desc">
              {workspacePath ? t('danger.desc', { path: workspacePath }) : t('danger.noWorkspace')}
            </p>
            {!deleted ? (
              !confirmDelete ? (
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={!workspacePath}
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('danger.button')}
                </button>
              ) : (
                <div className="danger-confirm">
                  <p className="danger-confirm-text">{t('danger.confirm')}</p>
                  <div className="form-buttons">
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={deleting || !workspacePath}
                      onClick={handleDeleteWebide}
                    >
                      {deleting ? t('danger.deleting') : t('danger.confirmYes')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      {t('danger.cancel')}
                    </button>
                  </div>
                </div>
              )
            ) : (
              <p className="danger-done">{t('danger.done')}</p>
            )}
            {deleteMsg && <p className="form-error">{deleteMsg}</p>}
          </div>
        </div>

        {/* Add / Edit form */}
        {showForm && (
          <div className="modal-form">
            <h3>{editId ? 'Edit Provider' : 'Add Provider'}</h3>
            <label className="form-label">Name</label>
            <input className="form-input" value={formName} onChange={e => setFormName(e.target.value)} placeholder="My Provider" />

            <label className="form-label">Base URL</label>
            <input className="form-input" value={formURL} onChange={e => setFormURL(e.target.value)} placeholder="https://api.openai.com/v1" />

            <label className="form-label">API Key</label>
            <input className="form-input" type="password" value={formKey} onChange={e => setFormKey(e.target.value)} placeholder={editId ? 'Leave blank to keep current' : 'sk-...'} />

            {formError && <p className="form-error">{formError}</p>}

            <div className="form-buttons">
              <button className="btn" onClick={handleSave} disabled={formLoading}>
                {formLoading ? 'Saving...' : 'Save'}
              </button>
              <button className="btn btn-ghost" onClick={() => { setShowForm(false); setEditId(null); }}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {!showForm && (
          <div className="modal-footer">
            <button className="btn" onClick={() => { setShowForm(true); setEditId(null); setFormName(''); setFormURL(''); setFormKey(''); }}>
              + Add Provider
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

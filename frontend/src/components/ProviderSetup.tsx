import { useState } from 'react';

interface Props {
  onConfigured: () => void;
}

export default function ProviderSetup({ onConfigured }: Props) {
  const [providers, setProviders] = useState<Array<{ id: string; name: string; baseURL: string; apiKey: string; models: string[]; selectedModel: string }>>([]);
  const [step, setStep] = useState<'add' | 'select-model' | 'done'>('add');
  const [name, setName] = useState('');
  const [baseURL, setBaseURL] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [currentProviderId, setCurrentProviderId] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState('');

  const handleAdd = async () => {
    if (!name.trim() || !baseURL.trim() || !apiKey.trim()) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), baseURL: baseURL.trim(), apiKey: apiKey.trim() }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || 'Failed'); return; }

      setProviders(prev => [...prev, data]);
      setCurrentProviderId(data.id);

      if (data.models && data.models.length > 0) {
        setSelectedModel(data.selectedModel || data.models[0]);
        setStep('select-model');
      } else {
        // No models — just proceed
        onConfigured();
      }
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  };

  const handleSelectModel = async () => {
    if (!currentProviderId || !selectedModel) return;
    setLoading(true);
    try {
      await fetch(`/api/providers/${currentProviderId}/model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: selectedModel }),
      });
      onConfigured();
    } catch (err: any) {
      setError(err.message);
    }
    setLoading(false);
  };

  // ── Step: Add provider ────────────────────────────
  if (step === 'add') {
    return (
      <div className="welcome-screen">
        <div className="welcome-card">
          <div className="welcome-logo">ElosAgent</div>
          <p className="welcome-tagline">Configure your AI provider</p>

          <div className="welcome-section">
            <label className="welcome-label">Provider Name</label>
            <input className="welcome-input" value={name} onChange={e => setName(e.target.value)} placeholder="My Provider" />

            <label className="welcome-label" style={{ marginTop: '0.75rem' }}>Base URL</label>
            <input className="welcome-input" value={baseURL} onChange={e => setBaseURL(e.target.value)} placeholder="https://api.openai.com/v1" />

            <label className="welcome-label" style={{ marginTop: '0.75rem' }}>API Key</label>
            <input className="welcome-input" type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder="sk-..." />

            {error && <p className="welcome-error">{error}</p>}

            <button className="btn btn-open" onClick={handleAdd} disabled={loading || !name || !baseURL || !apiKey}>
              {loading ? 'Connecting...' : 'Add Provider'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Step: Select model ────────────────────────────
  if (step === 'select-model') {
    const provider = providers.find(p => p.id === currentProviderId);
    const models = provider?.models || [];

    return (
      <div className="welcome-screen">
        <div className="welcome-card">
          <div className="welcome-logo">ElosAgent</div>
          <p className="welcome-tagline">Select a model for <strong>{name}</strong></p>

          <div className="welcome-section">
            <label className="welcome-label">Model</label>
            <select
              className="welcome-input"
              value={selectedModel}
              onChange={e => setSelectedModel(e.target.value)}
            >
              <option value="">-- select --</option>
              {models.map(m => <option key={m} value={m}>{m}</option>)}
            </select>

            {error && <p className="welcome-error">{error}</p>}

            <button className="btn btn-open" onClick={handleSelectModel} disabled={!selectedModel || loading}>
              {loading ? 'Saving...' : 'Start Coding'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}

import { useEffect, useState } from 'react';

// ── Trace panel (loop observability) ───────────────
// Lists recorded agent runs (the JSONL trace files written by the backend
// under .webide/traces/) and shows a step-by-step timeline for a selected run.
// This is the raw "loop engineering" data: what the model did, in order, with
// token usage and errors — so you can see how a run actually played out.

interface TraceStep {
  step: number;
  kind: string;
  ts: number;
  name?: string;
  detail?: string;
  tokensIn?: number;
  tokensOut?: number;
  isError?: boolean;
}

interface TraceRun {
  id: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  model: string;
  userPrompt: string;
  status: 'running' | 'done' | 'error' | 'stopped';
  stepCount: number;
  toolCalls: number;
  totalTokens: number;
  lastError?: string;
  steps: TraceStep[];
}

function fmtDuration(ms: number): string {
  if (!ms) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

function fmtTime(ts: number): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return String(ts);
  }
}

function statusBadge(status: TraceRun['status']): React.ReactNode {
  const cls = `trace-status trace-status-${status}`;
  const label = status === 'done' ? '✓ done' : status === 'error' ? '✗ error' : status === 'stopped' ? '■ stopped' : '● running';
  return <span className={cls}>{label}</span>;
}

function stepIcon(kind: string): string {
  switch (kind) {
    case 'tool': return '🔧';
    case 'llm': return '🤖';
    case 'error': return '❌';
    case 'done': return '✅';
    case 'stop': return '■';
    default: return '•';
  }
}

export default function TracePanel() {
  const [traces, setTraces] = useState<TraceRun[]>([]);
  const [selected, setSelected] = useState<TraceRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [showAllSteps, setShowAllSteps] = useState(false);

  const refresh = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/traces');
      const data = await res.json();
      setTraces(data.traces || []);
    } catch {
      setTraces([]);
    }
    setLoading(false);
  };

  useEffect(() => { refresh(); }, []);

  const openRun = async (id: string) => {
    try {
      const res = await fetch(`/api/traces/${encodeURIComponent(id)}`);
      const data = await res.json();
      if (data.trace) setSelected(data.trace);
    } catch { /* ignore */ }
  };

  // ── Detail view ─────────────────────────────────────
  if (selected) {
    const run = selected;
    const steps = showAllSteps ? run.steps : run.steps.slice(-40);
    return (
      <div className="trace-panel">
        <div className="trace-toolbar">
          <button className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}>← Back</button>
          <span className="trace-count">{run.stepCount} steps</span>
        </div>
        <div className="trace-detail">
          <div className="trace-detail-header">
            <span className="trace-detail-title">Run {run.id}</span>
            {statusBadge(run.status)}
          </div>
          <div className="trace-meta">
            <div className="trace-meta-line"><strong>Prompt:</strong> {run.userPrompt}</div>
            <div className="trace-meta-line">
              <strong>Model:</strong> {run.model} · <strong>Duration:</strong> {fmtDuration(run.durationMs)} ·{' '}
              <strong>Tool calls:</strong> {run.toolCalls} · <strong>Tokens:</strong> {run.totalTokens}
            </div>
            <div className="trace-meta-line"><strong>Started:</strong> {fmtTime(run.startedAt)} · <strong>Finished:</strong> {fmtTime(run.finishedAt)}</div>
            {run.lastError && <div className="trace-last-error">⚠ {run.lastError}</div>}
          </div>
          <div className="trace-steps">
            {steps.length === 0 && <p className="trace-empty">No steps recorded yet.</p>}
            {steps.map((s) => (
              <div key={s.step} className={`trace-step trace-step-${s.kind}${s.isError ? ' trace-step-error' : ''}`}>
                <span className="trace-step-icon" aria-hidden="true">{stepIcon(s.kind)}</span>
                <span className="trace-step-time">{fmtTime(s.ts)}</span>
                <span className="trace-step-name">{s.name || s.kind}</span>
                {(s.tokensIn || s.tokensOut) ? (
                  <span className="trace-step-tokens">({s.tokensIn || 0}→{s.tokensOut || 0})</span>
                ) : null}
                <span className="trace-step-detail">{s.detail || ''}</span>
              </div>
            ))}
          </div>
          {run.steps.length > 40 && (
            <button className="btn btn-sm btn-ghost trace-show-all" onClick={() => setShowAllSteps(v => !v)}>
              {showAllSteps ? 'Show last 40' : `Show all ${run.steps.length} steps`}
            </button>
          )}
        </div>
      </div>
    );
  }

  // ── List view ───────────────────────────────────────
  return (
    <div className="trace-panel">
      <div className="trace-toolbar">
        <span className="trace-title">Run traces</span>
        <button className="btn btn-sm btn-ghost" onClick={refresh} disabled={loading}>↻ Refresh</button>
      </div>
      <div className="trace-list">
        {loading && <p className="trace-empty">Loading...</p>}
        {!loading && traces.length === 0 && (
          <div className="trace-empty">
            <p>No run traces yet.</p>
            <p className="trace-hint">Every agent run is recorded automatically — prompts, tool calls, errors, tokens — so you can see exactly how it worked.</p>
          </div>
        )}
        {traces.map((r) => (
          <div key={r.id} className="trace-card" onClick={() => openRun(r.id)} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') openRun(r.id); }}>
            <div className="trace-card-header">
              {statusBadge(r.status)}
              <span className="trace-card-time">{fmtTime(r.startedAt)}</span>
            </div>
            <div className="trace-card-prompt">{r.userPrompt}</div>
            <div className="trace-card-meta">
              {fmtDuration(r.durationMs)} · {r.toolCalls} tool call(s) · {r.totalTokens} tokens
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

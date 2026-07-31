import { useEffect, useState } from 'react';

// ── Learning panel (M13) ───────────────────────────
// UI for the dual-loop learning gate: review candidate instincts (approve/
// reject), see active instincts (retire), and consolidate into best_skill.md.

interface Candidate {
  id: string;
  createdAt: number;
  title: string;
  pattern: string;
  rootCause: string;
  instinct: string;
  expectedImprovement?: string;
  possibleRegression?: string;
}

interface InstinctEntry { id: string; title: string; rule: string; }
interface Evidence { id: string; kind: string; summary: string; createdAt: number; }

export default function LearningPanel() {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [instincts, setInstincts] = useState<InstinctEntry[]>([]);
  const [evidence, setEvidence] = useState<Evidence[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const [c, i, e] = await Promise.all([
        fetch('/api/learning/candidates').then((r) => r.json()),
        fetch('/api/learning/instincts').then((r) => r.json()),
        fetch('/api/learning/evidence').then((r) => r.json()),
      ]);
      setCandidates(c.candidates || []);
      setInstincts(i.entries || []);
      setEvidence(e.evidence || []);
    } catch { /* ignore */ }
    setLoading(false);
  };

  useEffect(() => { refresh(); }, []);

  const act = async (url: string, key: string) => {
    setBusy(key);
    try { await fetch(url, { method: 'POST' }); await refresh(); }
    catch { /* ignore */ }
    setBusy(null);
  };

  return (
    <div className="learning-panel">
      <div className="learning-toolbar">
        <span className="learning-title">Learning</span>
        <div className="learning-actions">
          <button className="btn btn-sm btn-ghost" onClick={refresh} disabled={loading}>↻ Refresh</button>
          <button
            className="btn btn-sm"
            onClick={() => act('/api/learning/consolidate', 'consolidate')}
            disabled={busy === 'consolidate' || instincts.length === 0}
            title="Compress active instincts into best_skill.md"
          >
            Consolidate → best_skill.md
          </button>
        </div>
      </div>

      {loading && <p className="learning-empty">Loading...</p>}

      {!loading && (
        <div className="learning-body">
          {/* Pending candidates — the validation gate */}
          <section className="learning-section">
            <h3 className="learning-h">Pending candidates <span className="learning-badge">{candidates.length}</span></h3>
            {candidates.length === 0 && <p className="learning-hint">No pending candidates. The agent proposes instincts after learning from corrections.</p>}
            {candidates.map((c) => (
              <div key={c.id} className="learning-card">
                <div className="learning-card-title">{c.title}</div>
                <div className="learning-rule">Rule: {c.instinct}</div>
                <div className="learning-meta"><b>Pattern:</b> {c.pattern}</div>
                <div className="learning-meta"><b>Root cause:</b> {c.rootCause}</div>
                {c.expectedImprovement && <div className="learning-meta"><b>Expected:</b> {c.expectedImprovement}</div>}
                {c.possibleRegression && <div className="learning-meta"><b>Risk:</b> {c.possibleRegression}</div>}
                <div className="learning-card-actions">
                  <button className="btn btn-sm" onClick={() => act(`/api/learning/candidates/${c.id}/approve`, c.id)} disabled={busy === c.id}>✓ Approve</button>
                  <button className="btn btn-sm btn-danger" onClick={() => act(`/api/learning/candidates/${c.id}/reject`, c.id)} disabled={busy === c.id}>✕ Reject</button>
                </div>
              </div>
            ))}
          </section>

          {/* Active instincts */}
          <section className="learning-section">
            <h3 className="learning-h">Active instincts <span className="learning-badge">{instincts.length}</span></h3>
            {instincts.length === 0 && <p className="learning-hint">No active instincts yet. Approve a candidate to activate it — it will guide the agent every turn.</p>}
            {instincts.map((it) => (
              <div key={it.id} className="learning-card active">
                <div className="learning-card-title">{it.title} <span className="learning-id">[{it.id}]</span></div>
                <div className="learning-rule">{it.rule}</div>
                <div className="learning-card-actions">
                  <button className="btn btn-sm btn-ghost" onClick={() => act(`/api/learning/instincts/${it.id}/retire`, it.id)} disabled={busy === it.id}>Retire</button>
                </div>
              </div>
            ))}
          </section>

          {/* Evidence (read-only) */}
          <section className="learning-section">
            <h3 className="learning-h">Correction evidence <span className="learning-badge">{evidence.length}</span></h3>
            {evidence.length === 0 && <p className="learning-hint">No evidence recorded. Editing a prompt or the agent's record_correction adds evidence here.</p>}
            {evidence.slice(-10).reverse().map((e) => (
              <div key={e.id} className="learning-evidence">
                <span className={`learning-kind ${e.kind}`}>{e.kind}</span> {e.summary}
              </div>
            ))}
          </section>
        </div>
      )}
    </div>
  );
}

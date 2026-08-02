import { useEffect, useState } from 'react';

interface Memory {
  file: string;
  title: string;
  kind: string;
  tags: string;
  created: string;
  snippet: string;
}

function formatDate(s: string): string {
  try {
    const d = new Date(s);
    if (isNaN(d.getTime())) return s;
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12: true });
  } catch { return s; }
}

function kindIcon(k: string): string {
  switch (k) {
    case 'progress': return '📊';
    case 'decision': return '🔀';
    case 'lesson': return '💡';
    case 'handoff': return '🤝';
    default: return '📝';
  }
}

export default function MemoryPanel() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [loading, setLoading] = useState(true);
  const [kindFilter, setKindFilter] = useState('');
  const [selected, setSelected] = useState<{ file: string; content: string } | null>(null);

  const fetchMemories = async (kind?: string) => {
    setLoading(true);
    try {
      const url = kind ? `/api/memory/list?kind=${kind}` : '/api/memory/list';
      const res = await fetch(url);
      const data = await res.json();
      setMemories(data.memories || []);
    } catch { setMemories([]); }
    setLoading(false);
  };

  useEffect(() => { fetchMemories(); }, []);

  const handleFilter = (k: string) => {
    setKindFilter(k);
    fetchMemories(k || undefined);
  };

  const handleRead = async (file: string) => {
    try {
      const res = await fetch(`/api/memory/read?file=${encodeURIComponent(file)}`);
      const data = await res.json();
      setSelected({ file, content: data.content });
    } catch { /* ignore */ }
  };

  const handleDelete = async (file: string) => {
    if (!confirm(`Delete "${file}"?`)) return;
    try {
      await fetch(`/api/memory/delete?file=${encodeURIComponent(file)}`, { method: 'DELETE' });
      if (selected?.file === file) setSelected(null);
      fetchMemories(kindFilter || undefined);
    } catch { /* ignore */ }
  };

  // ── Detail view (bubble style) ─────────────────────
  if (selected) {
    const parts = selected.content.split('---');
    const frontmatter = parts.length >= 3 ? parts[1].trim() : '';
    const body = parts.length >= 3 ? parts.slice(2).join('---').trim() : selected.content;

    // Parse frontmatter
    const meta: Record<string, string> = {};
    for (const line of frontmatter.split('\n')) {
      const m = line.match(/^(\w+):\s*(.+)/);
      if (m) meta[m[1]] = m[2];
    }

    return (
      <div className="memory-panel">
        <div className="memory-detail">
          <div className="memory-detail-header">
            <button className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}>← Back</button>
            <button className="btn btn-sm btn-danger" onClick={() => handleDelete(selected.file)}>Delete</button>
          </div>
          <div className="memory-detail-body">
            {/* Bubble card */}
            <div className="memory-bubble">
              <div className="memory-bubble-header">
                <span className="memory-bubble-icon">{kindIcon(meta.kind || '')}</span>
                <span className="memory-bubble-title">{meta.title || selected.file}</span>
                <span className={`memory-kind ${meta.kind || ''}`}>{meta.kind || 'note'}</span>
              </div>
              {meta.created && <div className="memory-bubble-date">{formatDate(meta.created)}</div>}
              {meta.tags && <div className="memory-bubble-tags">{meta.tags.split(',').map(t => <span key={t.trim()} className="memory-tag">{t.trim()}</span>)}</div>}
              <div className="memory-bubble-body">{renderMemoryMarkdown(body)}</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ── List view ───────────────────────────────────────
  return (
    <div className="memory-panel">
      <div className="memory-toolbar">
        <div className="memory-filters">
          {['', 'progress', 'decision', 'lesson', 'handoff'].map(k => (
            <button
              key={k}
              className={`btn btn-sm ${kindFilter === k ? 'btn-active' : 'btn-ghost'}`}
              onClick={() => handleFilter(k)}
            >
              {k || 'All'}
            </button>
          ))}
        </div>
        <span className="memory-count">{memories.length} entries</span>
      </div>

      <div className="memory-list">
        {loading && <p className="memory-empty">Loading...</p>}
        {!loading && memories.length === 0 && (
          <div className="memory-empty">
            <p>No memories yet.</p>
            <p className="memory-hint">Memories are saved automatically when the agent completes milestones or makes decisions.</p>
          </div>
        )}
        {memories.map(m => (
          <div key={m.file} className="memory-card" onClick={() => handleRead(m.file)}>
            <div className="memory-card-header">
              <span className={`memory-kind ${m.kind}`}>{m.kind}</span>
              <span className="memory-date">{formatDate(m.created)}</span>
            </div>
            <div className="memory-card-title">{m.title}</div>
            <div className="memory-card-snippet">{m.snippet}</div>
            {m.tags && <div className="memory-card-tags">{m.tags}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

function renderMemoryMarkdown(text: string): React.ReactNode {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return parts.map((part, i) => {
    if (part.startsWith('```') && part.endsWith('```')) {
      const inner = part.slice(3, -3).trim();
      const code = inner.includes('\n') ? inner.slice(inner.indexOf('\n') + 1) : inner;
      return <pre key={i} className="memory-code-block"><code>{code || inner}</code></pre>;
    }
    return <span key={i}>{renderMemoryLines(part)}</span>;
  });
}

function renderMemoryLines(text: string): React.ReactNode {
  return text.split('\n').map((line, li) => {
    const trimmed = line.trim();
    if (!trimmed) return <br key={li} />;

    // Headers
    const hm = trimmed.match(/^(#{1,4})\s+(.+)/);
    if (hm) return <p key={li} className={`memory-h memory-h${hm[1].length}`}><strong>{formatInline(hm[2])}</strong></p>;

    // List
    if (/^[-*+]\s/.test(trimmed)) return <li key={li} className="memory-li">{formatInline(trimmed.replace(/^[-*+]\s/, ''))}</li>;
    if (/^\d+[.)]\s/.test(trimmed)) return <li key={li} className="memory-li">{formatInline(trimmed.replace(/^\d+[.)]\s/, ''))}</li>;

    // HR
    if (/^[-*_]{3,}\s*$/.test(trimmed)) return <hr key={li} className="memory-hr" />;

    return <p key={li} className="memory-para">{formatInline(line)}</p>;
  });
}

function formatInline(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return parts.map((p, i) => {
    if (p.startsWith('`') && p.endsWith('`')) return <code key={i} className="memory-inline-code">{p.slice(1, -1)}</code>;
    if (p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith('*') && p.endsWith('*') && p.length > 2) return <em key={i}>{p.slice(1, -1)}</em>;
    return p;
  });
}

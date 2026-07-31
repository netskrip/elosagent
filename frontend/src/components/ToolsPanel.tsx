import { useEffect, useRef } from 'react';

interface ToolCallDisplay {
  id: string;
  name: string;
  input: string;
  output?: string;
  isError?: boolean;
}

interface Props {
  toolCalls: ToolCallDisplay[];
  onClear?: () => void;
}

export default function ToolsPanel({ toolCalls, onClear }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [toolCalls]);

  if (toolCalls.length === 0) {
    return (
      <div className="tools-panel">
        <div className="tools-empty">
          <span className="tools-empty-icon">🔧</span>
          <p>Tools akan tampil di sini saat agent bekerja</p>
        </div>
      </div>
    );
  }

  return (
    <div className="tools-panel">
      <div className="tools-header">
        <span className="tools-title">🔧 Activity Log ({toolCalls.length})</span>
        {onClear && (
          <button className="btn btn-sm btn-ghost" onClick={onClear}>Clear</button>
        )}
      </div>
      <div className="tools-list">
        {toolCalls.map((tc, idx) => (
          <div key={tc.id} className={`tool-entry ${tc.isError ? 'tool-entry-error' : ''} ${!tc.output ? 'tool-entry-running' : ''}`}>
            <div className="tool-entry-header">
              <span className="tool-entry-num">#{idx + 1}</span>
              <span className="tool-entry-icon">{toolIcon(tc.name)}</span>
              <span className="tool-entry-name">{toolStatusLabel(tc.name, safeParse(tc.input))}</span>
              {!tc.output && <span className="tool-entry-status working">⟳</span>}
              {tc.output && (tc.isError ? <span className="tool-entry-status error">❌</span> : <span className="tool-entry-status done">✅</span>)}
            </div>
            <details>
              <summary>📥 Input</summary>
              <pre className="tool-entry-pre">{tc.input}</pre>
            </details>
            {tc.output && (
              <details>
                <summary>📤 Output {tc.isError ? '(error)' : ''}</summary>
                <pre className={`tool-entry-pre ${tc.isError ? 'tool-entry-pre-error' : ''}`}>{tc.output}</pre>
              </details>
            )}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

function safeParse(jsonStr: string): Record<string, unknown> {
  try { return JSON.parse(jsonStr); }
  catch { return {}; }
}

function toolStatusLabel(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'read_file': return `Reading ${input.path || 'file'}`;
    case 'write_file': return `Writing ${input.path || 'file'}`;
    case 'edit_file': return `Editing ${input.path || 'file'}`;
    case 'glob': return 'Listing files';
    case 'grep': return `Searching "${input.pattern || ''}"`;
    case 'list_dir': return `Listing ${input.path || 'directory'}`;
    case 'run_command': return `Running: ${String(input.command || '').slice(0, 40)}`;
    case 'save_memory': return 'Saving to memory';
    case 'search_memory': return 'Searching memory';
    case 'read_memory': return 'Reading memory';
    case 'browser_open': return `Opening ${input.url || 'browser'}`;
    case 'browser_find': return 'Finding elements';
    case 'browser_click': return 'Clicking';
    case 'browser_type': return 'Typing';
    case 'browser_console': return 'Reading console';
    case 'browser_network': return 'Checking network';
    case 'browser_cookies': return 'Reading cookies';
    case 'browser_get_text': return 'Reading page text';
    case 'browser_eval': return 'Running script';
    case 'browser_close': return 'Closing browser';
    case 'spawn_subagent': return 'Delegating to sub-agent';
    default: return `Running ${name}`;
  }
}

function toolIcon(name: string): string {
  switch (name) {
    case 'read_file': case 'write_file': case 'edit_file': return '📄';
    case 'glob': case 'list_dir': return '📁';
    case 'grep': return '🔍';
    case 'run_command': return '▶';
    case 'save_memory': case 'search_memory': case 'read_memory': return '🧠';
    case 'browser_open': case 'browser_find': case 'browser_click': case 'browser_type':
    case 'browser_console': case 'browser_network': case 'browser_cookies':
    case 'browser_get_text': case 'browser_eval': case 'browser_close': return '🌐';
    case 'spawn_subagent': return '🤖';
    default: return '🔧';
  }
}

import { useEffect, useRef, useState } from 'react';
import { useT, t as tr } from '../i18n';

interface ToolCallDisplay {
  id: string;
  name: string;
  input: string;
  output?: string;
  /** Untruncated output, kept so the user can expand (UX_REPORT C5). */
  fullOutput?: string;
  isError?: boolean;
}

interface Props {
  toolCalls: ToolCallDisplay[];
  onClear?: () => void;
  /** UX_REPORT C2: activity cards are click-to-open. */
  onOpenFile?: (path: string) => void;
}

const FILE_TOOLS = new Set(['read_file', 'write_file', 'edit_file']);

export default function ToolsPanel({ toolCalls, onClear, onOpenFile }: Props) {
  const t = useT();
  const bottomRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [toolCalls]);

  if (toolCalls.length === 0) {
    return (
      <div className="tools-panel">
        <div className="tools-empty">
          <span className="tools-empty-icon" aria-hidden="true">🔧</span>
          <p>{t('tools.empty')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="tools-panel">
      <div className="tools-header">
        <h2 className="tools-title">
          <span aria-hidden="true">💻</span> {t('tools.title')}
          <span className="tools-title-count">({toolCalls.length})</span>
        </h2>
        {onClear && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClear}>{t('tools.clear')}</button>
        )}
      </div>
      <div className="tools-terminal">
        {toolCalls.map((tc) => {
          const input = safeParse(tc.input);
          const filePath = FILE_TOOLS.has(tc.name) && input.path ? String(input.path) : null;
          const canOpen = !!(filePath && onOpenFile && !tc.isError);
          const isExpanded = !!expanded[tc.id];
          const full = tc.fullOutput ?? tc.output ?? '';
          const shown = isExpanded ? full : (tc.output ?? '');
          const truncated = full.length > (tc.output?.length ?? 0);
          const status = !tc.output ? 'working' : (tc.isError ? 'error' : 'done');

          return (
            <div key={tc.id} className={`term-line ${status} ${tc.isError ? 'term-line-error' : ''}`}>
              {/* Command line with prompt — one continuous shell session */}
              <div className="term-input">
                <span className="term-prompt" aria-hidden="true">❯</span>
                {canOpen ? (
                  <button
                    type="button"
                    className="term-input-cmd term-title-link"
                    onClick={() => onOpenFile!(filePath!)}
                    title={t('tools.openFile')}
                  >
                    {formatInput(tc.name, input)}
                  </button>
                ) : (
                  <pre className="term-pre term-cmd">{formatInput(tc.name, input)}</pre>
                )}
                <span className="term-title-status">
                  {status === 'working' && <span className="term-status working">⟳</span>}
                  {status === 'done' && <span className="term-status done">✓</span>}
                  {status === 'error' && <span className="term-status error">✕</span>}
                </span>
              </div>

              {/* Label describing the action, dim — like a shell comment */}
              <div className="term-label">
                <span className="term-label-icon" aria-hidden="true">{toolIcon(tc.name)}</span>
                <span className="term-label-name">{toolTitle(tc.name, input)}</span>
              </div>

              {/* Output — flowing stdout/stderr lines, no box */}
              {tc.output && (
                <div className={`term-output ${tc.isError ? 'term-output-error' : ''}`}>
                  <pre className="term-pre">{shown}</pre>
                  {truncated && (
                    <button
                      type="button"
                      className="term-expand"
                      onClick={() => setExpanded(prev => ({ ...prev, [tc.id]: !isExpanded }))}
                    >
                      {isExpanded ? `▴ ${t('tools.showLess')}` : `▾ ${t('tools.showMore')}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}

function safeParse(jsonStr: string): Record<string, unknown> {
  try { return JSON.parse(jsonStr); }
  catch { return {}; }
}

// Human title of the action (what the agent is doing)
function toolTitle(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case 'read_file': return tr('tool.read', { path: String(input.path || '') });
    case 'write_file': return tr('tool.write', { path: String(input.path || '') });
    case 'edit_file': return tr('tool.edit', { path: String(input.path || '') });
    case 'glob': return tr('tool.glob');
    case 'grep': return tr('tool.grep', { q: String(input.pattern || '').slice(0, 40) });
    case 'list_dir': return tr('tool.listDir', { path: String(input.path || '') });
    case 'run_command': return tr('tool.run', { cmd: String(input.command || '').slice(0, 50) });
    case 'save_memory': return tr('tool.saveMemory');
    case 'search_memory': return tr('tool.searchMemory');
    case 'read_memory': return tr('tool.readMemory');
    case 'browser_open': return tr('tool.browserOpen', { url: String(input.url || '') });
    case 'browser_find': return tr('tool.browserFind');
    case 'browser_click': return tr('tool.browserClick');
    case 'browser_type': return tr('tool.browserType');
    case 'browser_console': return tr('tool.browserConsole');
    case 'browser_network': return tr('tool.browserNetwork');
    case 'browser_cookies': return tr('tool.browserCookies');
    case 'browser_get_text': return tr('tool.browserText');
    case 'browser_eval': return tr('tool.browserEval');
    case 'browser_close': return tr('tool.browserClose');
    case 'spawn_subagent': return tr('tool.subagent');
    case 'enable_tools': return tr('tool.enableTools', { group: String(input.group || '') });
    default: return name;
  }
}

// Input shown as a compact one-line command where possible
function formatInput(name: string, input: Record<string, unknown>): string {
  // For commands/files show the essentials as one line; otherwise JSON.
  switch (name) {
    case 'read_file': case 'write_file': case 'edit_file': case 'list_dir':
      return String(input.path || '(no path)');
    case 'run_command':
      return String(input.command || '');
    case 'glob':
      return String(input.pattern || '(no pattern)');
    case 'grep':
      return `grep "${String(input.pattern || '')}"` + (input.path ? ` in ${input.path}` : '');
    case 'browser_open':
      return String(input.url || '');
    case 'spawn_subagent':
      return String(input.task || '').slice(0, 300) + (String(input.task || '').length > 300 ? '…' : '');
    default:
      return JSON.stringify(input, null, 2);
  }
}

function toolIcon(name: string): string {
  switch (name) {
    case 'read_file': case 'write_file': case 'edit_file': return '📄';
    case 'glob': case 'list_dir': return '📁';
    case 'grep': return '🔍';
    case 'run_command': return '❯';
    case 'save_memory': case 'search_memory': case 'read_memory': return '🧠';
    case 'browser_open': case 'browser_find': case 'browser_click': case 'browser_type':
    case 'browser_console': case 'browser_network': case 'browser_cookies':
    case 'browser_get_text': case 'browser_eval': case 'browser_close': return '🌐';
    case 'spawn_subagent': return '🤖';
    case 'enable_tools': return '⚙️';
    default: return '🔧';
  }
}

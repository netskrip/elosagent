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

// Cap how much of an output is shown inline. The full output is still one click
// away ("show more"). This keeps a long grep/read from flooding the terminal.
const INLINE_MAX_CHARS = 600;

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
          <span aria-hidden="true">💻</span> {t('tools.title')} ({toolCalls.length})
        </h2>
        {onClear && (
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClear}>{t('tools.clear')}</button>
        )}
      </div>
      <div className="tools-terminal">
        {toolCalls.map((tc, idx) => {
          const input = safeParse(tc.input);
          const filePath = FILE_TOOLS.has(tc.name) && input.path ? String(input.path) : null;
          const canOpen = !!(filePath && onOpenFile && !tc.isError);
          const isExpanded = !!expanded[tc.id];
          const full = tc.fullOutput ?? tc.output ?? '';
          const inline = (tc.output ?? '').length > INLINE_MAX_CHARS
            ? (tc.output ?? '').slice(0, INLINE_MAX_CHARS)
            : (tc.output ?? '');
          const hasMore = full.length > inline.length;

          return (
            <div key={tc.id} className={`term-seg ${tc.isError ? 'term-seg-error' : ''}`}>
              {/* Command line: prompt + action, like a real terminal input */}
              <div className="term-input">
                <span className="term-num" aria-hidden="true">{String(idx + 1).padStart(2, '0')}</span>
                <span className="term-prompt" aria-hidden="true">❯</span>
                {canOpen ? (
                  <button
                    type="button"
                    className="term-input-text term-input-link"
                    onClick={() => onOpenFile!(filePath!)}
                    title={t('tools.openFile')}
                  >
                    {formatInput(tc.name, input)}
                  </button>
                ) : (
                  <span className="term-input-text">{formatInput(tc.name, input)}</span>
                )}
                <span className="term-status">
                  {!tc.output && <span className="term-status-working">⟳</span>}
                  {tc.output && (tc.isError
                    ? <span className="term-status-error" title={t('tools.failed')}>✕</span>
                    : <span className="term-status-done" title={t('tools.done')}>✓</span>)}
                </span>
              </div>

              {/* Output — plain lines flowing below the command, like stdout */}
              {tc.output && (
                <div className={`term-output ${tc.isError ? 'term-output-error' : ''}`}>
                  <pre className="term-pre">{isExpanded ? full : inline}</pre>
                  {hasMore && (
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

// Input shown as a compact one-line command — the "what the agent is doing"
// line. Long payloads are cut; the detail is in the output below.
function formatInput(name: string, input: Record<string, unknown>): string {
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
      return String(input.task || '').slice(0, 120) + (String(input.task || '').length > 120 ? '…' : '');
    default:
      return JSON.stringify(input, null, 2).slice(0, 200) + (JSON.stringify(input, null, 2).length > 200 ? '…' : '');
  }
}

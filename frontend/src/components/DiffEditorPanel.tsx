interface DiffLine {
  type: 'add' | 'del' | 'same';
  content: string;
  lineNum: number;
}

interface Props {
  original: string;
  modified: string;
  filePath: string;
  onAccept?: () => void;
  onReject?: () => void;
}

export default function DiffEditorPanel({ original, modified, filePath, onAccept, onReject }: Props) {
  const diff = computeDiff(original, modified);

  return (
    <div className="diff-panel">
      <div className="diff-header">
        <span className="diff-file">📄 {filePath.split('/').pop() || filePath.split('\\').pop()}</span>
        <div className="diff-stats">
          <span className="diff-stat diff-stat-add">+{diff.filter(l => l.type === 'add').length}</span>
          <span className="diff-stat diff-stat-del">-{diff.filter(l => l.type === 'del').length}</span>
        </div>
        <div className="diff-actions">
          {onReject && <button className="btn btn-sm btn-ghost" onClick={onReject}>✕ Reject</button>}
          {onAccept && <button className="btn btn-sm" onClick={onAccept}>✓ Accept</button>}
        </div>
      </div>
      <div className="diff-body">
        <div className="diff-lines">
          {diff.map((line, i) => (
            <div key={i} className={`diff-line diff-line-${line.type}`}>
              <span className="diff-gutter">
                <span className="diff-gutter-sign">{line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}</span>
                <span className="diff-gutter-num">{line.lineNum}</span>
              </span>
              <span className="diff-content">{line.content}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function computeDiff(before: string, after: string): DiffLine[] {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  const result: DiffLine[] = [];
  let beforeIdx = 0;
  let afterIdx = 0;

  while (beforeIdx < beforeLines.length || afterIdx < afterLines.length) {
    if (beforeIdx < beforeLines.length && afterIdx < afterLines.length && beforeLines[beforeIdx] === afterLines[afterIdx]) {
      result.push({ type: 'same', content: beforeLines[beforeIdx], lineNum: beforeIdx + 1 });
      beforeIdx++;
      afterIdx++;
    } else if (beforeIdx < beforeLines.length && afterIdx < afterLines.length) {
      // Check if next line of after matches current line of before (insertion)
      if (afterIdx + 1 < afterLines.length && beforeLines[beforeIdx] === afterLines[afterIdx + 1]) {
        result.push({ type: 'add', content: afterLines[afterIdx], lineNum: afterIdx + 1 });
        afterIdx++;
      }
      // Check if next line of before matches current line of after (deletion)
      else if (beforeIdx + 1 < beforeLines.length && beforeLines[beforeIdx + 1] === afterLines[afterIdx]) {
        result.push({ type: 'del', content: beforeLines[beforeIdx], lineNum: beforeIdx + 1 });
        beforeIdx++;
      } else {
        // Direct replacement: one removed, one added
        result.push({ type: 'del', content: beforeLines[beforeIdx], lineNum: beforeIdx + 1 });
        result.push({ type: 'add', content: afterLines[afterIdx], lineNum: afterIdx + 1 });
        beforeIdx++;
        afterIdx++;
      }
    } else if (beforeIdx < beforeLines.length) {
      result.push({ type: 'del', content: beforeLines[beforeIdx], lineNum: beforeIdx + 1 });
      beforeIdx++;
    } else {
      result.push({ type: 'add', content: afterLines[afterIdx], lineNum: afterIdx + 1 });
      afterIdx++;
    }
    if (result.length > 500) break; // safety limit
  }

  return result;
}

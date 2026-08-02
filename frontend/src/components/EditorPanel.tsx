import { useCallback, useEffect, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';

interface Props {
  filePath: string | null;
  content: string | null;
  onSave: (path: string, content: string) => void;
  onClose: () => void;
  loading?: boolean;
  readOnly?: boolean;
}

// Map file extensions to Monaco language IDs
const LANG_MAP: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
  json: 'json', md: 'markdown', css: 'css', scss: 'scss', html: 'html',
  py: 'python', rs: 'rust', go: 'go', java: 'java', kt: 'kotlin',
  yaml: 'yaml', yml: 'yaml', xml: 'xml', sql: 'sql', sh: 'shell',
  bash: 'shell', zsh: 'shell', c: 'c', cpp: 'cpp', h: 'c',
};

function detectLang(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  return LANG_MAP[ext] || 'plaintext';
}

export default function EditorPanel({ filePath, content, onSave, onClose, loading, readOnly = false }: Props) {
  const [editorContent, setEditorContent] = useState<string>(content || '');
  const [modified, setModified] = useState(false);
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);

  useEffect(() => {
    setEditorContent(content || '');
    setModified(false);
  }, [filePath, content, readOnly]);

  const saveRef = useRef<() => void>(() => {});

  const handleSave = useCallback(() => {
    if (!readOnly && filePath && editorContent) {
      onSave(filePath, editorContent);
      setModified(false);
    }
  }, [filePath, editorContent, onSave, readOnly]);

  saveRef.current = handleSave;

  const handleEditorDidMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      saveRef.current();
    });
  };

  const handleChange = (value: string | undefined) => {
    if (readOnly) return;
    setEditorContent(value || '');
    if (!modified) setModified(true);
  };

  useEffect(() => {
    editorRef.current?.updateOptions({ readOnly });
    if (readOnly) setModified(false);
  }, [readOnly]);

  if (!filePath) {
    return (
      <div className="editor-empty">
        <p>Select a file from the sidebar to start editing</p>
      </div>
    );
  }

  if (loading) {
    return <div className="editor-loading"><p>Loading...</p></div>;
  }

  const lang = detectLang(filePath);

  return (
    <div className="editor-panel">
      <div className="editor-header">
        <span className="editor-filename">📄 {filePath.split('/').pop() || filePath.split('\\').pop()}</span>
        <span className="editor-path" title={filePath}>{filePath}</span>
        <div className="editor-actions">
          {readOnly && <span className="editor-readonly">Read only</span>}
          {modified && <span className="editor-modified">Unsaved</span>}
          <button className="btn btn-sm" onClick={handleSave} disabled={readOnly || !modified}>
            Save
          </button>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>
      </div>
      <div className="editor-body">
        <Editor
          key={filePath}
          language={lang}
          value={editorContent}
          onChange={handleChange}
          onMount={handleEditorDidMount}
          theme="vs-dark"
          options={{
            fontSize: 13,
            fontFamily: 'Consolas, "Cascadia Code", monospace',
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            lineNumbers: 'on',
            tabSize: 2,
            automaticLayout: true,
            wordWrap: 'on',
            readOnly,
          }}
        />
      </div>
    </div>
  );
}

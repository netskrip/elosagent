import { useCallback, useEffect, useRef, useState } from 'react';
import { io as socketIO, Socket } from 'socket.io-client';
import FileTree from './components/FileTree';
import ChatPanel from './components/ChatPanel';
import type { ToolCallDisplay, FileChange } from './components/ChatPanel';
import ToolsPanel from './components/ToolsPanel';
import MemoryPanel from './components/MemoryPanel';
import LearningPanel from './components/LearningPanel';
import PreviewPanel from './components/PreviewPanel';
import EditorPanel from './components/EditorPanel';
import DiffEditorPanel from './components/DiffEditorPanel';
import ProviderSetup from './components/ProviderSetup';
import ProviderSettings from './components/ProviderSettings';
import WorkspaceSelect from './components/WorkspaceSelect';
import ExplorePanel from './components/ExplorePanel';

type WorkspaceTab = 'preview' | 'code' | 'tools' | 'explore' | 'memory' | 'learning';

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
}

type AppScreen = 'workspace' | 'provider-setup' | 'ide';

interface DiffEntry { path: string; action: 'write' | 'edit'; oldContent: string; newContent: string; ts: number; }

interface WorkspaceState {
  id: string;
  path: string;
  name: string;
  fileTree: FileNode[];
  activeTab: WorkspaceTab;
  selectedFile: string | null;
  editorContent: string | null;
  toolCalls: ToolCallDisplay[];
  diffs: DiffEntry[];
  activeDiffIdx: number;
}

let wsCounter = 0;
function newWsId() { return `ws-${++wsCounter}`; }

export default function App() {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [screen, setScreen] = useState<AppScreen>('workspace');

  // Multiple workspaces — persist to localStorage
  const [workspaces, setWorkspaces] = useState<WorkspaceState[]>([]);
  const [activeWsId, setActiveWsId] = useState('');
  const initRef = useRef(false);

  // Save workspace tabs — only paths + active path (not on tree/tool/editor changes)
  const savedKeyRef = useRef('');
  useEffect(() => {
    if (!initRef.current) return; // don't save during restore
    if (workspaces.length === 0) return;
    const paths = workspaces.map(w => w.path);
    const active = workspaces.find(w => w.id === activeWsId);
    // Only persist when the set of paths or active path actually changed
    const key = JSON.stringify([paths, active?.path || '']);
    if (key === savedKeyRef.current) return;
    savedKeyRef.current = key;
    localStorage.setItem('elos-workspaces', JSON.stringify(paths));
    if (active) localStorage.setItem('elos-active-ws', active.path);
    fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ openWorkspaces: paths, activeWorkspace: active?.path || '' }),
    }).catch(() => {});
  }, [workspaces, activeWsId]);

  const activeWs = workspaces.find(w => w.id === activeWsId);
  const workspacePath = activeWs?.path || '';
  const fileTree = activeWs?.fileTree || [];
  const activeTab = activeWs?.activeTab || 'preview';
  const selectedFile = activeWs?.selectedFile || null;
  const toolCalls = activeWs?.toolCalls || [];

  const updateActiveWs = (updater: Partial<WorkspaceState>) => {
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, ...updater } : w));
  };
  const setActiveTab = (tab: WorkspaceTab) => updateActiveWs({ activeTab: tab });
  const setFileTree = (tree: FileNode[]) => updateActiveWs({ fileTree: tree });
  const setSelectedFile = (file: string | null) => updateActiveWs({ selectedFile: file });
  const setToolCalls = (calls: ToolCallDisplay[]) => updateActiveWs({ toolCalls: calls });
  const diffs = activeWs?.diffs || [];
  const activeDiffIdx = activeWs?.activeDiffIdx || 0;
  const setDiffs = (d: DiffEntry[] | ((prev: DiffEntry[]) => DiffEntry[])) => {
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, diffs: typeof d === 'function' ? d(w.diffs) : d } : w));
  };
  const setActiveDiffIdx = (idx: number | ((prev: number) => number)) => {
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, activeDiffIdx: typeof idx === 'function' ? idx(w.activeDiffIdx) : idx } : w));
  };

  const [showSettings, setShowSettings] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
  const [showWorkspace, setShowWorkspace] = useState(true);
  const [providerVersion, setProviderVersion] = useState(0);

  // Tools tracking (from ChatPanel)
  const handleToolCallsChange = useCallback((calls: ToolCallDisplay[]) => {
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, toolCalls: calls } : w));
  }, [activeWsId]);

  const handleToolsRunning = useCallback(() => {
    setShowWorkspace(true);
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, activeTab: 'tools' } : w));
  }, [activeWsId]);

  // Editor state (shared across workspaces for simplicity — only active ws matters)
  const editorContent = activeWs?.editorContent || null;
  const setEditorContent = (c: string | null) => updateActiveWs({ editorContent: c });
  const [editorLoading, setEditorLoading] = useState(false);

  const fileSnapshotsRef = useRef<Map<string, string>>(new Map());

  // Called before agent writes a file — cache old content
  const snapshotFile = useCallback(async (path: string) => {
    if (fileSnapshotsRef.current.has(path)) return;
    try {
      const res = await fetch(`/api/files/read?path=${encodeURIComponent(path)}`);
      if (res.ok) {
        const data = await res.json();
        fileSnapshotsRef.current.set(path, data.content || '');
      } else {
        fileSnapshotsRef.current.set(path, '');
      }
    } catch { fileSnapshotsRef.current.set(path, ''); }
  }, []);

  const handleFileChanged = useCallback(async (change: FileChange) => {
    const oldContent = fileSnapshotsRef.current.get(change.path) || '';
    fileSnapshotsRef.current.delete(change.path);

    // Fetch new content (after write)
    let newContent = '';
    try {
      const res = await fetch(`/api/files/read?path=${encodeURIComponent(change.path)}`);
      if (res.ok) { const data = await res.json(); newContent = data.content || ''; }
    } catch { /* ignore */ }

    if (oldContent !== newContent) {
      setDiffs(prev => {
        const next = [...prev, { path: change.path, action: change.action, oldContent, newContent, ts: Date.now() }];
        setActiveDiffIdx(next.length - 1);
        return next;
      });
    }

    setShowWorkspace(true);
    setActiveTab('code');
    if (selectedFile === change.path) setEditorContent(newContent);
  }, [selectedFile]);

  // ── Resizable panels ──────────────────────────────
  const [sidebarWidth, setSidebarWidth] = useState(220);
  const [workspaceWidth, setWorkspaceWidth] = useState(0); // 0 = flex auto
  const appBodyRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef<'sidebar' | 'workspace' | null>(null);

  const handleMouseDown = (which: 'sidebar' | 'workspace') => (e: React.MouseEvent) => {
    e.preventDefault();
    draggingRef.current = which;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMouseMove = (ev: MouseEvent) => {
      if (!appBodyRef.current) return;
      const rect = appBodyRef.current.getBoundingClientRect();

      if (draggingRef.current === 'sidebar') {
        const newW = Math.max(140, Math.min(450, ev.clientX - rect.left));
        setSidebarWidth(newW);
      } else if (draggingRef.current === 'workspace') {
        const newW = Math.max(250, Math.min(rect.width * 0.7, rect.right - ev.clientX));
        setWorkspaceWidth(newW);
      }
    };

    const onMouseUp = () => {
      draggingRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  // ── Socket ──────────────────────────────────────────
  useEffect(() => {
    const s = socketIO();
    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    setSocket(s);
    return () => { s.disconnect(); };
  }, []);

  // ── Restore workspaces on load ──────────────────────
  const restoreDoneRef = useRef(false);
  useEffect(() => {
    if (restoreDoneRef.current) return;
    restoreDoneRef.current = true;

    const restoreFrom = (savedPaths: string[], activePath: string) => {
      const restored: WorkspaceState[] = savedPaths.map(p => ({
        id: newWsId(), path: p,
        name: p.split('\\').pop() || p.split('/').pop() || 'project',
        fileTree: [], activeTab: 'preview' as WorkspaceTab, selectedFile: null,
        editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0,
      }));
      const activeWs = restored.find(w => w.path === activePath) || restored[0];
      // Prevent save-effect from re-writing the same data right after restore
      savedKeyRef.current = JSON.stringify([savedPaths, activeWs.path]);
      setWorkspaces(restored);
      setActiveWsId(activeWs.id);
      initRef.current = true; // now allow saves for subsequent changes
      // Fetch trees; set backend workspace to the ACTIVE one only
      for (const w of restored) fetchFileTree(w.path, w.id);
      setTimeout(() => socket?.emit('chat:set-workspace', activeWs.path), 100);
      fetch('/api/providers/status')
        .then(r => r.json())
        .then(data => setScreen(data.configured ? 'ide' : 'provider-setup'))
        .catch(() => setScreen('provider-setup'));
    };

    const tryLocalStorage = () => {
      try {
        const savedPaths: string[] = JSON.parse(localStorage.getItem('elos-workspaces') || '[]');
        if (savedPaths.length > 0) { restoreFrom(savedPaths, localStorage.getItem('elos-active-ws') || ''); return; }
      } catch { /* ignore */ }
      initRef.current = true; // nothing to restore — allow future saves
    };

    // Try backend session first (survives browser change)
    fetch('/api/session')
      .then(r => r.json())
      .then(data => {
        if (data.openWorkspaces && data.openWorkspaces.length > 0) {
          restoreFrom(data.openWorkspaces, data.activeWorkspace || '');
        } else {
          tryLocalStorage();
        }
      })
      .catch(tryLocalStorage);
  }, []);

  // ── Sync backend + reload tree when switching workspace tab ──
  useEffect(() => {
    if (!activeWs || !socket) return;
    // Emit after short delay to let ChatPanel remount + register listeners first
    const t = setTimeout(() => {
      socket.emit('chat:set-workspace', activeWs.path);
    }, 50);
    if (activeWs.fileTree.length === 0) {
      fetchFileTree(activeWs.path, activeWs.id);
    }
    return () => clearTimeout(t);
  }, [activeWsId, socket]);

  const fetchFileTree = async (path: string, targetWsId?: string) => {
    if (!path) return;
    try {
      const res = await fetch('/api/workspace/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      });
      const data = await res.json();
      if (data.tree) {
        const wsId = targetWsId || activeWsId;
        setWorkspaces(prev => prev.map(w => w.id === wsId ? { ...w, fileTree: data.tree } : w));
      }
    } catch { /* ignore */ }
  };

  // ── File operations ─────────────────────────────────
  const handleFileSelect = async (path: string) => {
    setActiveTab('code');
    setSelectedFile(path);
    setEditorLoading(true);
    setEditorContent(null);
    // Auto-open workspace panel if closed
    setShowWorkspace(true);
    try {
      const res = await fetch(`/api/files/read?path=${encodeURIComponent(path)}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        setEditorContent(`// Error: ${errData.error || 'Failed to load file'}\n// ${path}`);
      } else {
        const data = await res.json();
        if (data.content !== undefined) setEditorContent(data.content);
      }
    } catch {
      setEditorContent('// Error loading file — connection failed');
    }
    setEditorLoading(false);
  };

  const handleFileSave = useCallback(async (path: string, content: string) => {
    try {
      await fetch('/api/files/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content }),
      });
    } catch { /* ignore */ }
  }, []);

  // ── Workspace ───────────────────────────────────────
  const handleWorkspaceOpened = (path: string) => {
    initRef.current = true; // opening manually — allow saves
    let wsId = '';
    let isNew = false;
    setWorkspaces(prev => {
      const existing = prev.find(w => w.path === path);
      if (existing) { wsId = existing.id; return prev; }
      wsId = newWsId();
      isNew = true;
      const name = path.split('\\').pop() || path.split('/').pop() || 'project';
      return [...prev, { id: wsId, path, name, fileTree: [], activeTab: 'explore' as WorkspaceTab, selectedFile: null, editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0 }];
    });
    // Set active synchronously (wsId computed in the functional update above)
    setActiveWsId(wsId);
    if (isNew) {
      fetchFileTree(path, wsId);
      setTimeout(() => { socket?.emit('chat:set-workspace', path); socket?.emit('explore:start'); }, 50);
    } else {
      socket?.emit('chat:set-workspace', path);
    }
    fetch('/api/providers/status')
      .then(r => r.json())
      .then(data => setScreen(data.configured ? 'ide' : 'provider-setup'))
      .catch(() => setScreen('provider-setup'));
  };

  const handleProviderConfigured = () => setScreen('ide');

  // ── Screens ─────────────────────────────────────────
  if (screen === 'workspace') return <WorkspaceSelect onWorkspaceOpened={handleWorkspaceOpened} />;
  if (screen === 'provider-setup') return <ProviderSetup onConfigured={handleProviderConfigured} />;

  // ── IDE Layout (Tasklet-style: Chat left, Workspace right) ──
  return (
    <div className="app">
      <header className="app-header">
        <div className="app-logo">
          <span className="logo-icon">⚡</span>
          ElosAgent
        </div>
        {/* Workspace tabs */}
        <div className="workspace-tabs">
          {workspaces.map(w => (
            <div key={w.id} className={`workspace-tab ${w.id === activeWsId ? 'active' : ''}`}
              onClick={() => { setActiveWsId(w.id); socket?.emit('chat:set-workspace', w.path); }}
              title={w.path}>
              <span className="workspace-tab-name">📁 {w.name}</span>
              {workspaces.length > 1 && (
                <button className="workspace-tab-close" onClick={(e) => {
                  e.stopPropagation();
                  setWorkspaces(prev => {
                    const filtered = prev.filter(ws => ws.id !== w.id);
                    if (w.id === activeWsId) {
                      if (filtered.length > 0) { setActiveWsId(filtered[0].id); socket?.emit('chat:set-workspace', filtered[0].path); }
                      else {
                        localStorage.removeItem('elos-workspaces');
                        localStorage.removeItem('elos-active-ws');
                        fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ openWorkspaces: [], activeWorkspace: '' }) }).catch(() => {});
                        setScreen('workspace');
                      }
                    }
                    return filtered;
                  });
                }}>✕</button>
              )}
            </div>
          ))}
          <button className="workspace-tab-add" onClick={() => setScreen('workspace')} title="Open workspace">+</button>
        </div>
        <div className="header-right">
          <span className={`status-dot ${connected ? 'connected' : 'disconnected'}`} />
          <span style={{ fontSize: 12, color: 'rgba(245,240,225,0.65)' }}>
            {connected ? 'Terhubung' : 'Terputus'}
          </span>
          <button className="btn btn-icon" onClick={() => setShowSettings(true)} title="Settings" style={{ color: 'rgba(245,240,225,0.65)', fontSize: 15 }}>⚙</button>
        </div>
      </header>

      {showSettings && <ProviderSettings onClose={() => setShowSettings(false)} onChange={() => setProviderVersion(v => v + 1)} />}

      <div className="app-body" ref={appBodyRef}>
        {/* LEFT SIDEBAR: File explorer with project-style tree (toggleable) */}
        {showFiles && (
          <aside className="files-sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth }}>
            <div className="sidebar-header">
              <h3 className="sidebar-title">EXPLORER</h3>
              <button
                className="sidebar-toggle-btn"
                onClick={() => setShowFiles(false)}
                title="Tutup explorer"
              >✕</button>
            </div>
            <FileTree nodes={fileTree} onFileSelect={handleFileSelect} selectedFile={selectedFile} />
          </aside>
        )}
        {showFiles && <div className="resize-handle" onMouseDown={handleMouseDown('sidebar')} />}
        {!showFiles && (
          <button
            className="sidebar-show-btn"
            onClick={() => setShowFiles(true)}
            title="Buka explorer"
          >☰</button>
        )}

        {/* CENTER: Chat (primary) — takes remaining space */}
        <div className={`chat-side ${!showWorkspace ? 'chat-side-full' : ''}`}>
          <ChatPanel key={workspacePath} socket={socket} workspaceOpen={true} providerVersion={providerVersion} onToolCallsChange={handleToolCallsChange} onToolsRunning={handleToolsRunning} onFileChanged={handleFileChanged} onFileAboutToChange={snapshotFile} />
        </div>

        {/* RIGHT: Workspace panel (toggleable) */}
        {showWorkspace && <div className="resize-handle" onMouseDown={handleMouseDown('workspace')} />}
        {showWorkspace && (
          <div className="workspace-side" style={workspaceWidth > 0 ? { width: workspaceWidth, minWidth: workspaceWidth, flex: 'none' } : undefined}>
            <div className="tab-bar">
              <button className={`tab ${activeTab === 'preview' ? 'active' : ''}`} onClick={() => setActiveTab('preview')}>🖥️ Preview</button>
              <button className={`tab ${activeTab === 'code' ? 'active' : ''}`} onClick={() => setActiveTab('code')}>📝 Code</button>
              <button className={`tab ${activeTab === 'tools' ? 'active' : ''}`} onClick={() => setActiveTab('tools')}>🔧 Tools</button>
              <button className={`tab ${activeTab === 'explore' ? 'active' : ''}`} onClick={() => setActiveTab('explore')}>🔍 Explore</button>
              <button className={`tab ${activeTab === 'memory' ? 'active' : ''}`} onClick={() => setActiveTab('memory')}>🧠 Memory</button>
              <button className={`tab ${activeTab === 'learning' ? 'active' : ''}`} onClick={() => setActiveTab('learning')}>🎓 Learning</button>
              <button className="tab tab-close" onClick={() => setShowWorkspace(false)} title="Close panel">✕</button>
            </div>

            <div className="workspace-content">
              {/* Preview */}
              <div style={{ display: activeTab === 'preview' ? 'block' : 'none', height: '100%' }}>
                <PreviewPanel />
              </div>

              {/* Code: editor + diff view */}
              {activeTab === 'code' && (
                <div className="code-tab-container">
                  {/* Diff bar — file changes from agent */}
                  {diffs.length > 0 && (
                    <div className="diff-bar">
                      <div className="diff-bar-tabs">
                        {diffs.map((d, idx) => (
                          <button
                            key={d.ts}
                            className={`diff-bar-tab ${idx === activeDiffIdx ? 'active' : ''}`}
                            onClick={() => setActiveDiffIdx(idx)}
                            title={d.path}
                          >
                            <span className={`diff-bar-action ${d.action}`}>{d.action === 'write' ? '✚' : '✎'}</span>
                            {d.path.split(/[\\/]/).pop()}
                          </button>
                        ))}
                      </div>
                      <button className="diff-bar-clear" onClick={() => setDiffs([])} title="Clear diffs">✕</button>
                    </div>
                  )}

                  {/* Show diff if selected, otherwise editor */}
                  {diffs.length > 0 && diffs[activeDiffIdx] ? (
                    <DiffEditorPanel
                      filePath={diffs[activeDiffIdx].path}
                      original={diffs[activeDiffIdx].oldContent}
                      modified={diffs[activeDiffIdx].newContent}
                      onAccept={() => {
                        // Open file in editor
                        const d = diffs[activeDiffIdx];
                        setSelectedFile(d.path);
                        setEditorContent(d.newContent);
                        setDiffs(prev => prev.filter((_, i) => i !== activeDiffIdx));
                        setActiveDiffIdx(0);
                      }}
                      onReject={() => {
                        setDiffs(prev => prev.filter((_, i) => i !== activeDiffIdx));
                        setActiveDiffIdx(Math.max(0, activeDiffIdx - 1));
                      }}
                    />
                  ) : (
                    <div className="code-editor">
                      <EditorPanel
                        filePath={selectedFile}
                        content={editorContent}
                        onSave={handleFileSave}
                        onClose={() => { setSelectedFile(null); setEditorContent(null); }}
                        loading={editorLoading}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Tools: activity log */}
              {activeTab === 'tools' && (
                <ToolsPanel toolCalls={toolCalls} onClear={() => setToolCalls([])} />
              )}

              {/* Explore */}
              {activeTab === 'explore' && <ExplorePanel socket={socket} workspacePath={workspacePath} />}

              {/* Memory */}
              {activeTab === 'memory' && <MemoryPanel />}

              {/* Learning */}
              {activeTab === 'learning' && <LearningPanel />}
            </div>
          </div>
        )}
        {!showWorkspace && (
          <button
            className="workspace-show-btn"
            onClick={() => setShowWorkspace(true)}
            title="Buka workspace panel"
          >▣</button>
        )}
      </div>
    </div>
  );
}

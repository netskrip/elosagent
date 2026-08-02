import { useCallback, useEffect, useRef, useState } from 'react';
import { io as socketIO, Socket } from 'socket.io-client';
import { getToken, getBootstrapStatus } from './api';
import FileTree from './components/FileTree';
import ChatPanel from './components/ChatPanel';
import type { ToolCallDisplay, FileChange } from './components/ChatPanel';
import ToolsPanel from './components/ToolsPanel';
import MemoryPanel from './components/MemoryPanel';
import LearningPanel from './components/LearningPanel';
import TracePanel from './components/TracePanel';
import PreviewPanel from './components/PreviewPanel';
import EditorPanel from './components/EditorPanel';
import DiffEditorPanel from './components/DiffEditorPanel';
import ProviderSetup from './components/ProviderSetup';
import ProviderSettings from './components/ProviderSettings';
import WorkspaceSelect from './components/WorkspaceSelect';
import ExplorePanel from './components/ExplorePanel';
import CommitModal from './components/CommitModal';
import PushToGitHubModal from './components/PushToGitHubModal';
import HistoryModal from './components/HistoryModal';
import CreatePRModal from './components/CreatePRModal';
import LanguageSwitcher from './components/LanguageSwitcher';
import CheckpointPanel from './components/CheckpointPanel';
import { useT, t as tr } from './i18n';

type WorkspaceTab = 'preview' | 'code' | 'tools' | 'explore' | 'memory' | 'learning' | 'trace';

interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
  isLfs?: boolean;
}

type AppScreen = 'workspace' | 'provider-setup' | 'ide';

interface DiffEntry { path: string; action: 'write' | 'edit'; oldContent: string; newContent: string; ts: number; }

interface GithubMeta {
  owner: string;
  repo: string;
  branch: string;
  defaultBranch: string;
  usesLfs?: boolean;
  lfsPatterns?: string[];
}

interface WorkspaceState {
  id: string;
  path: string;
  name: string;
  type: 'local' | 'github';
  github?: GithubMeta;
  fileTree: FileNode[];
  activeTab: WorkspaceTab;
  selectedFile: string | null;
  editorContent: string | null;
  selectedFileIsLfs?: boolean;
  toolCalls: ToolCallDisplay[];
  diffs: DiffEntry[];
  activeDiffIdx: number;
  stagingCount?: number;   // number of changed files in staging
}

let wsCounter = 0;
function newWsId() { return `ws-${++wsCounter}`; }

// Backend workspace identifier: local = path, github = "owner/repo @ branch"
function backendWsPath(w: WorkspaceState): string {
  if (w.type === 'github' && w.github) {
    return `${w.github.owner}/${w.github.repo} @ ${w.github.branch}`;
  }
  return w.path;
}

/**
 * Bootstrap failed → the app renders but every /api call would 401, which used
 * to look like a random broken state. Say what happened and how to fix it.
 * Overlaid (fixed) so it works on every screen without disturbing layouts that
 * assume a full-height viewport. Never shows tokens or header values.
 */
function BootstrapNotice() {
  const t = useT();
  const [dismissed, setDismissed] = useState(false);
  const status = getBootstrapStatus();
  if (dismissed || status === 'ok' || status === 'pending') return null;
  const forbidden = status === 'forbidden';
  return (
    <div className="conn-banner conn-banner-fixed" role="alert">
      <span className="conn-banner-icon" aria-hidden="true">⚠</span>
      <div className="conn-banner-body">
        <strong>{forbidden ? t('bootstrap.forbiddenTitle') : t('bootstrap.unreachableTitle')}</strong>
        <p>{forbidden ? t('bootstrap.forbiddenBody') : t('bootstrap.unreachableBody')}</p>
        {forbidden && (
          <p className="conn-banner-detail">{t('bootstrap.customOrigin')}: <code>ELOS_FRONTEND_ORIGIN</code></p>
        )}
      </div>
      <div className="conn-banner-actions">
        <button type="button" className="btn btn-sm" onClick={() => setDismissed(true)}>{t('common.close')}</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => window.location.reload()}>{t('conn.reload')}</button>
      </div>
    </div>
  );
}

export default function App() {
  const t = useT();
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  // Why the socket is down, straight from the server's handshake rejection.
  const [connError, setConnError] = useState<string | null>(null);
  const [screen, setScreen] = useState<AppScreen>('workspace');

  // Multiple workspaces — persist to localStorage
  const [workspaces, setWorkspaces] = useState<WorkspaceState[]>([]);
  const [activeWsId, setActiveWsId] = useState('');
  const initRef = useRef(false);

  // Refs mirroring state for use inside stable callbacks (useCallback with [])
  const workspacesRef = useRef<WorkspaceState[]>([]);
  const activeWsIdRef = useRef('');
  workspacesRef.current = workspaces;
  activeWsIdRef.current = activeWsId;

  // Save workspace tabs — only paths + active path (not on tree/tool/editor changes)
  const savedKeyRef = useRef('');
  useEffect(() => {
    if (!initRef.current) return; // don't save during restore
    if (workspaces.length === 0) return;
    // Serialize each workspace: local = path, github = "gh:owner/repo@branch"
    const paths = workspaces.map(w =>
      w.type === 'github' && w.github
        ? `gh:${w.github.owner}/${w.github.repo}@${w.github.branch}`
        : w.path
    );
    const active = workspaces.find(w => w.id === activeWsId);
    const activeKey = active ? (active.type === 'github' && active.github
      ? `gh:${active.github.owner}/${active.github.repo}@${active.github.branch}`
      : active.path) : '';
    // Only persist when the set of paths or active path actually changed
    const key = JSON.stringify([paths, activeKey]);
    if (key === savedKeyRef.current) return;
    savedKeyRef.current = key;
    localStorage.setItem('elos-workspaces', JSON.stringify(paths));
    if (active) localStorage.setItem('elos-active-ws', activeKey);
    // Backend session only stores local paths (GitHub restored from localStorage)
    const localPaths = workspaces.filter(w => w.type === 'local').map(w => w.path);
    const localActive = active?.type === 'local' ? active.path : (localPaths[0] || '');
    fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ openWorkspaces: localPaths, activeWorkspace: localActive }),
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
  // ── Auto-preview + live Explorer refresh (UX_REPORT.md Part 3) ──
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const previewOnRef = useRef(false);
  const refreshTreeRef = useRef<() => void>(() => {});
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
  const [showCheckpoints, setShowCheckpoints] = useState(false);
  const [showCommitModal, setShowCommitModal] = useState(false);
  const [showPushModal, setShowPushModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [showPRModal, setShowPRModal] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [showBranchMenu, setShowBranchMenu] = useState(false);
  const [showFiles, setShowFiles] = useState(true);
  const [showWorkspace, setShowWorkspace] = useState(true);
  const [providerVersion, setProviderVersion] = useState(0);

  // ── Responsive layout (UX_REPORT.md #2) ───────────
  // Below 900px the three columns can't coexist, so we collapse to one pane
  // and expose a segmented switcher. Chat is the default view.
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches);
  const [mobileView, setMobileView] = useState<'files' | 'chat' | 'workspace'>('chat');
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const onChange = (e: MediaQueryListEvent | MediaQueryList) => setIsNarrow(e.matches);
    onChange(mq);
    mq.addEventListener('change', onChange as (e: MediaQueryListEvent) => void);
    return () => mq.removeEventListener('change', onChange as (e: MediaQueryListEvent) => void);
  }, []);

  // Tools tracking (from ChatPanel)
  const handleToolCallsChange = useCallback((calls: ToolCallDisplay[]) => {
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, toolCalls: calls } : w));
  }, [activeWsId]);

  const handleToolsRunning = useCallback(() => {
    setShowWorkspace(true);
    setMobileView('workspace');
    setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, activeTab: 'tools' } : w));
  }, [activeWsId]);

  // Editor state (shared across workspaces for simplicity — only active ws matters)
  const editorContent = activeWs?.editorContent || null;
  const setEditorContent = (c: string | null) => updateActiveWs({ editorContent: c });
  const selectedFileIsLfs = !!activeWs?.selectedFileIsLfs;
  const setSelectedFileIsLfs = (value: boolean) => updateActiveWs({ selectedFileIsLfs: value });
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
    setMobileView('workspace');

    // Live-refresh the Explorer so new files appear immediately
    refreshTreeRef.current();

    // Tasklet.ai-style auto-preview: agent wrote a web file → show it live
    const isWeb = /\.(html?|css|m?js)$/i.test(change.path);
    let switchedToPreview = false;
    if (isWeb) {
      try {
        const r = await fetch('/api/preview/ensure', { method: 'POST' });
        if (r.ok) {
          const { url } = await r.json();
          setPreviewUrl(`${url}?t=${Date.now()}`); // cache-bust → iframe live-reload
          if (!previewOnRef.current && /\.html?$/i.test(change.path)) {
            previewOnRef.current = true;
            setActiveTab('preview');
            switchedToPreview = true;
          }
        }
      } catch { /* preview is best-effort */ }
    }

    if (!switchedToPreview) setActiveTab('code');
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

  // ── Poll staging count for GitHub workspaces ──────
  // Agent tools write to staging on the backend; the frontend can't know
  // without an event, so we poll lightly (local, cheap). Only when a GitHub
  // workspace is active.
  useEffect(() => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo, branch } = activeWs.github;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/github/staging/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`);
        const data = await res.json();
        if (!cancelled && data.buffer?.files) {
          const count = Object.keys(data.buffer.files).length;
          setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, stagingCount: count } : w));
        }
      } catch { /* ignore */ }
    };
    tick();
    const iv = setInterval(tick, 2000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [activeWsId, activeWs?.type]);

  // ── Restore workspaces on load ──────────────────────
  const restoreDoneRef = useRef(false);
  useEffect(() => {
    if (restoreDoneRef.current) return;
    restoreDoneRef.current = true;

    const restoreFrom = (savedPaths: string[], activePath: string) => {
      // Parse each entry: "gh:owner/repo@branch" → GitHub workspace, else local
      const parseEntry = (p: string): WorkspaceState => {
        if (p.startsWith('gh:')) {
          const rest = p.slice(3);
          const atIdx = rest.lastIndexOf('@');
          if (atIdx > 0) {
            const repoPath = rest.slice(0, atIdx);
            const branch = rest.slice(atIdx + 1);
            const slashIdx = repoPath.indexOf('/');
            if (slashIdx > 0) {
              const owner = repoPath.slice(0, slashIdx);
              const repo = repoPath.slice(slashIdx + 1);
              return {
                id: newWsId(), path: `${owner}/${repo}`, name: repo, type: 'github' as const,
                github: { owner, repo, branch, defaultBranch: branch },
                fileTree: [], activeTab: 'preview' as WorkspaceTab, selectedFile: null,
                editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0, stagingCount: 0,
              };
            }
          }
        }
        return {
          id: newWsId(), path: p, type: 'local' as const,
          name: p.split('\\').pop() || p.split('/').pop() || 'project',
          fileTree: [], activeTab: 'preview' as WorkspaceTab, selectedFile: null,
          editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0, stagingCount: 0,
        };
      };

      const restored: WorkspaceState[] = savedPaths.map(parseEntry);
      const activeWs = restored.find(w => backendWsPath(w) === activePath || w.path === activePath) || restored[0];
      // Prevent save-effect from re-writing the same data right after restore
      savedKeyRef.current = JSON.stringify([savedPaths, backendWsPath(activeWs)]);
      setWorkspaces(restored);
      setActiveWsId(activeWs.id);
      initRef.current = true; // now allow saves for subsequent changes
      // Fetch trees; set backend workspace to the ACTIVE one only
      for (const w of restored) {
        if (w.type === 'github' && w.github) fetchGithubTree(w.github.owner, w.github.repo, w.github.branch, w.id);
        else fetchFileTree(w.path, w.id);
      }
      setTimeout(() => socket?.emit('chat:set-workspace', backendWsPath(activeWs)), 100);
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

  // Translate the backend's terse handshake error into something a human can
  // act on. Keyed off the messages thrown by io.use() on the server.
  const connReason = (() => {
    const m = (connError || '').toLowerCase();
    if (!connError) return { key: 'down', text: t('conn.reasonDown') };
    if (m.includes('origin')) return { key: 'origin', text: t('conn.reasonOrigin') };
    if (m.includes('token')) return { key: 'token', text: t('conn.reasonToken') };
    if (m.includes('xhr') || m.includes('timeout') || m.includes('failed'))
      return { key: 'down', text: t('conn.reasonDown') };
    return { key: 'other', text: t('conn.reasonOther') };
  })();

  // ── Socket ──────────────────────────────────────────
  useEffect(() => {
    // STRESS_REPORT #1: socket.io handshake must carry the session token
    // (origin check + token check on the backend).
    const s = socketIO({ auth: { token: getToken() } });
    s.on('connect', () => {
      setConnected(true);
      setConnError(null);
      // After a reconnect the backend has fresh socket state (new socket.id,
      // empty socketWorkspaces map). Re-assert the active workspace so chat
      // doesn't fail with "Open a workspace first".
      const ws = workspacesRef.current.find(w => w.id === activeWsIdRef.current);
      if (ws) s.emit('chat:set-workspace', backendWsPath(ws));
    });
    s.on('disconnect', () => setConnected(false));
    // A bare "Disconnected" badge tells the user nothing. The backend rejects
    // handshakes with a specific message ("Origin not allowed" / "Invalid
    // session token"); surface it so the cause is obvious and fixable.
    s.on('connect_error', (err: Error) => {
      setConnected(false);
      setConnError(err?.message || 'unknown');
    });
    setSocket(s);
    return () => { s.disconnect(); };
  }, []);

  // ── Poll staging count for GitHub workspaces ──────
  // Agent tools write to staging on the backend; the frontend can't know
  // without an event, so we poll lightly (local, cheap). Only when a GitHub
  // workspace is active.
  useEffect(() => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo, branch } = activeWs.github;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`/api/github/staging/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`);
        const data = await res.json();
        if (!cancelled && data.buffer?.files) {
          const count = Object.keys(data.buffer.files).length;
          setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, stagingCount: count } : w));
        }
      } catch { /* ignore */ }
    };
    tick();
    const iv = setInterval(tick, 2000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [activeWsId, activeWs?.type]);

  // ── Sync backend + reload tree when switching workspace tab ──
  useEffect(() => {
    if (!activeWs || !socket) return;
    // Emit after short delay to let ChatPanel remount + register listeners first
    const t = setTimeout(() => {
      socket.emit('chat:set-workspace', backendWsPath(activeWs));
    }, 50);
    if (activeWs.fileTree.length === 0) {
      if (activeWs.type === 'github' && activeWs.github) {
        fetchGithubTree(activeWs.github.owner, activeWs.github.repo, activeWs.github.branch, activeWs.id);
      } else {
        fetchFileTree(activeWs.path, activeWs.id);
      }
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

  // Keep a fresh tree-refresh handle for handleFileChanged (defined earlier)
  useEffect(() => {
    refreshTreeRef.current = () => {
      if (activeWs && activeWs.type !== 'github' && activeWs.path) fetchFileTree(activeWs.path, activeWs.id);
    };
  });

  // ── File operations ─────────────────────────────────
  // Stable indirection so callbacks created with [] deps can still reach the
  // latest handleFileSelect (which closes over activeWs).
  const handleFileSelectRef = useRef<((path: string) => void) | null>(null);

  /**
   * UX_REPORT C2/R2: any file mentioned in the chat result card or the activity
   * log is a link — clicking it opens that exact file in the Code tab, on the
   * right pane, on any screen size.
   */
  const handleOpenFileInEditor = useCallback((path: string) => {
    if (!path) return;
    setShowWorkspace(true);
    setMobileView('workspace');
    handleFileSelectRef.current?.(path);
  }, []);

  const handleFileSelect = async (path: string) => {
    setActiveTab('code');
    setSelectedFile(path);
    setEditorLoading(true);
    setEditorContent(null);
    setSelectedFileIsLfs(false);
    // Auto-open workspace panel if closed
    setShowWorkspace(true);
    try {
      if (activeWs?.type === 'github' && activeWs.github) {
        const { owner, repo, branch } = activeWs.github;
        // The backend is the single source of truth for Git attributes matching.
        const res = await fetch(
          `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`
        );
        if (!res.ok) {
          const errData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          setEditorContent(`// Error: ${errData.error || 'Failed to load file'}\n// ${path}`);
        } else {
          const data = await res.json();
          if (data.content !== undefined) {
            setSelectedFileIsLfs(!!data.isLfs);
            setEditorContent(data.content);
          }
        }
      } else {
        const res = await fetch(`/api/files/read?path=${encodeURIComponent(path)}`);
        if (!res.ok) {
          const errData = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          setEditorContent(`// Error: ${errData.error || 'Failed to load file'}\n// ${path}`);
        } else {
          const data = await res.json();
          if (data.content !== undefined) setEditorContent(data.content);
        }
      }
    } catch {
      setEditorContent('// Error loading file — connection failed');
    }
    setEditorLoading(false);
  };
  handleFileSelectRef.current = handleFileSelect;

  const handleFileSave = useCallback(async (path: string, content: string) => {
    try {
      // Get current ws type via ref to avoid stale closure
      const ws = workspacesRef.current.find(w => w.id === activeWsIdRef.current);
      if (ws?.type === 'github' && ws.github) {
        const { owner, repo, branch } = ws.github;
        // Read current file to get baseSha
        let baseSha: string | null = null;
        let baseCommitSha = '';
        try {
          const res = await fetch(
            `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/file?branch=${encodeURIComponent(branch)}&path=${encodeURIComponent(path)}`
          );
          if (res.ok) {
            const data = await res.json();
            baseSha = data.blobSha || null;
            baseCommitSha = data.commitSha || '';
          }
        } catch { /* ignore */ }

        const res = await fetch(
          `/api/github/staging/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              path,
              content,
              writtenBy: 'editor',
              baseSha,
              baseCommitSha,
            }),
          }
        );
        if (res.ok) {
          const data = await res.json();
          // Update staging count
          setWorkspaces(prev => prev.map(w => w.id === activeWsIdRef.current
            ? { ...w, stagingCount: data.buffer ? Object.keys(data.buffer.files || {}).length : 0 }
            : w));
        }
      } else {
        await fetch('/api/files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, content }),
        });
      }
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
      return [...prev, { id: wsId, path, name, type: 'local', fileTree: [], activeTab: 'explore' as WorkspaceTab, selectedFile: null, editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0, stagingCount: 0 }];
    });
    // Set active synchronously (wsId computed in the functional update above)
    setActiveWsId(wsId);
    if (isNew) {
      fetchFileTree(path, wsId);
      const wsForEmit: WorkspaceState = {
        id: wsId, path, name: path.split('\\').pop() || path.split('/').pop() || 'project',
        type: 'local', fileTree: [], activeTab: 'explore' as WorkspaceTab, selectedFile: null,
        editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0, stagingCount: 0,
      };
      setTimeout(() => {
        socket?.emit('chat:set-workspace', backendWsPath(wsForEmit));
        socket?.emit('explore:start');
      }, 50);
    } else {
      const existing = workspacesRef.current.find(w => w.id === wsId);
      socket?.emit('chat:set-workspace', existing ? backendWsPath(existing) : path);
    }
    fetch('/api/providers/status')
      .then(r => r.json())
      .then(data => setScreen(data.configured ? 'ide' : 'provider-setup'))
      .catch(() => setScreen('provider-setup'));
  };

  // ── GitHub workspace ─────────────────────────────
  const handleGithubRepoOpened = (owner: string, repo: string, branch: string) => {
    initRef.current = true;
    const path = `${owner}/${repo}`;
    const displayPath = `${owner}/${repo} @ ${branch}`;
    let wsId = '';
    setWorkspaces(prev => {
      const existing = prev.find(w => w.path === path && w.type === 'github' && w.github?.branch === branch);
      if (existing) { wsId = existing.id; setActiveWsId(wsId); return prev; }
      wsId = newWsId();
      const w: WorkspaceState = {
        id: wsId, path, name: repo, type: 'github',
        github: { owner, repo, branch, defaultBranch: branch },
        fileTree: [], activeTab: 'explore' as WorkspaceTab, selectedFile: null,
        editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0, stagingCount: 0,
      };
      return [...prev, w];
    });
    setActiveWsId(wsId);
    // Fetch tree from GitHub
    fetchGithubTree(owner, repo, branch, wsId);
    setTimeout(() => { socket?.emit('chat:set-workspace', displayPath); }, 50);
    fetch('/api/providers/status')
      .then(r => r.json())
      .then(data => setScreen(data.configured ? 'ide' : 'provider-setup'))
      .catch(() => setScreen('provider-setup'));
  };

  // ── Close the active workspace ─────────────────────
  // Mirrors the per-tab ✕ behavior but is always available from the header.
  // Closes ONLY the active workspace; if others are open, switches to one of
  // them, otherwise returns to the workspace picker. The backend socket state
  // is cleared so it stops pointing at the closed folder.
  const closeWorkspace = (wsId: string) => {
    setWorkspaces(prev => {
      const filtered = prev.filter(ws => ws.id !== wsId);
      if (wsId === activeWsIdRef.current) {
        if (filtered.length > 0) {
          const next = filtered[0];
          setActiveWsId(next.id);
          socket?.emit('chat:set-workspace', backendWsPath(next));
        } else {
          // Last workspace closed — go back to the picker and clear persisted state.
          localStorage.removeItem('elos-workspaces');
          localStorage.removeItem('elos-active-ws');
          fetch('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ openWorkspaces: [], activeWorkspace: '' }) }).catch(() => {});
          socket?.emit('chat:close-workspace');
          setActiveWsId('');
          setScreen('workspace');
        }
      }
      return filtered;
    });
  };

  const fetchGithubTree = async (owner: string, repo: string, branch: string, wsId: string) => {
    try {
      const res = await fetch(
        `/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tree?branch=${encodeURIComponent(branch)}`
      );
      const data = await res.json();
      if (data.tree) {
        setWorkspaces(prev => prev.map(w => w.id === wsId
          ? {
              ...w,
              fileTree: data.tree,
              github: w.github ? { ...w.github, usesLfs: !!data.usesLfs, lfsPatterns: data.lfsPatterns || [] } : w.github,
            }
          : w));
      }
    } catch { /* ignore */ }
  };

  // ── GitHub Phase 3: branch / pull / history / PR ──
  const loadBranches = async () => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo } = activeWs.github;
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`);
      const data = await res.json();
      if (data.branches) setBranches(data.branches);
    } catch { /* ignore */ }
  };

  const switchBranch = (branch: string) => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo } = activeWs.github;
    // Update workspace branch + reload tree + clear selection
    setWorkspaces(prev => prev.map(w => w.id === activeWsId
      ? { ...w, github: { ...w.github!, branch }, fileTree: [], selectedFile: null, editorContent: null, stagingCount: 0 }
      : w));
    fetchGithubTree(owner, repo, branch, activeWsId);
    socket?.emit('chat:set-workspace', `${owner}/${repo} @ ${branch}`);
    setShowBranchMenu(false);
    setBranches([]);
  };

  const pullRemote = async () => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo, branch } = activeWs.github;
    try {
      const res = await fetch(`/api/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch }),
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || tr('common.pullFailed')); return; }
      // Reload tree + refresh staging count
      fetchGithubTree(owner, repo, branch, activeWsId);
      loadStagingCount();
      alert(data.changed ? tr('common.pullOk') : tr('common.pullUpToDate'));
    } catch (err: any) {
      alert(err.message || tr('common.pullFailed'));
    }
  };

  const loadStagingCount = async () => {
    if (activeWs?.type !== 'github' || !activeWs.github) return;
    const { owner, repo, branch } = activeWs.github;
    try {
      const res = await fetch(`/api/github/staging/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}`);
      const data = await res.json();
      if (data.buffer?.files) {
        const count = Object.keys(data.buffer.files).length;
        setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, stagingCount: count } : w));
      }
    } catch { /* ignore */ }
  };

  // UX_REPORT R3: the result card's "Open preview" — boot the server if needed
  // and jump straight to the running app. Never "go start a dev server".
  const openPreview = useCallback(async () => {
    setShowWorkspace(true);
    setMobileView('workspace');
    setWorkspaces(prev => prev.map(w => w.id === activeWsIdRef.current ? { ...w, activeTab: 'preview' as WorkspaceTab } : w));
    try {
      const r = await fetch('/api/preview/ensure', { method: 'POST' });
      if (r.ok) { const { url } = await r.json(); if (url) setPreviewUrl(`${url}?t=${Date.now()}`); }
    } catch { /* best-effort */ }
  }, []);

  const handleProviderConfigured = () => setScreen('ide');

  // ── Screens ─────────────────────────────────────────
  if (screen === 'workspace') return <><BootstrapNotice /><WorkspaceSelect onWorkspaceOpened={handleWorkspaceOpened} onGithubRepoOpened={handleGithubRepoOpened} /></>;
  if (screen === 'provider-setup') return <><BootstrapNotice /><ProviderSetup onConfigured={handleProviderConfigured} /></>;

  // ── IDE Layout (Tasklet-style: Chat left, Workspace right) ──
  return (
    <div className="app">
      <BootstrapNotice />
      <header className="app-header">
        <h1 className="app-logo">
          <span className="logo-icon" aria-hidden="true">⚡</span>
          {t('app.name')}
        </h1>
        {/* Workspace tabs */}
        <div className="workspace-tabs">
          {workspaces.map(w => (
            <div key={w.id} className={`workspace-tab ${w.id === activeWsId ? 'active' : ''}`}
              onClick={() => { setActiveWsId(w.id); socket?.emit('chat:set-workspace', backendWsPath(w)); }}
              title={w.path}>
              <span className="workspace-tab-name">{w.type === 'github' ? '🐙' : '📁'} {w.name}</span>
              {w.type === 'github' && w.github && (
                <span className="workspace-tab-branch">{w.github.branch}</span>
              )}
              {w.stagingCount ? (
                <span className="workspace-tab-changed" title={t('header.changedFiles', { n: w.stagingCount })}>● {w.stagingCount}</span>
              ) : null}
              {workspaces.length > 1 && (
                <button type="button" className="workspace-tab-close" aria-label={t('header.closeWorkspaceTab')} onClick={(e) => {
                  e.stopPropagation();
                  closeWorkspace(w.id);
                }}>✕</button>
              )}
            </div>
          ))}
          <button type="button" className="workspace-tab-add" onClick={() => setScreen('workspace')} title={t('header.openWorkspace')} aria-label={t('header.openWorkspace')}>+</button>
        </div>
        <div className="header-right">
          {/* Close Project — always available for the active workspace */}
          {activeWs && (
            <button
              type="button"
              className="btn btn-icon btn-icon-danger"
              onClick={() => closeWorkspace(activeWs.id)}
              title={t('header.closeProject')}
              aria-label={t('header.closeProject')}
            >
              <span aria-hidden="true">✕</span>
            </button>
          )}
          {/* GitHub actions — show for github-type workspace */}
          {activeWs?.type === 'github' && activeWs.github && (
            <>
              {/* Branch dropdown */}
              <div className="branch-dropdown">
                <button
                  className="btn btn-github-action branch-btn"
                  onClick={() => { if (branches.length === 0) loadBranches(); setShowBranchMenu(v => !v); }}
                  type="button"
                  title={t('header.switchBranch')}
                >
                  ⎇ {activeWs.github.branch} ▾
                </button>
                {showBranchMenu && (
                  <div className="branch-menu">
                    {branches.map(b => (
                      <div
                        key={b}
                        className={`branch-menu-item ${b === activeWs.github!.branch ? 'active' : ''}`}
                        onClick={() => switchBranch(b)}
                      >
                        {b === activeWs.github!.branch ? '✓ ' : ''}{b}
                      </div>
                    ))}
                    {branches.length === 0 && <div className="branch-menu-empty">{t('header.loading')}</div>}
                  </div>
                )}
              </div>

              {/* Pull */}
              <button
                className="btn btn-github-action"
                type="button"
                onClick={pullRemote}
                title={t('header.pullTip')}
              >
                <span aria-hidden="true">↓</span> {t('header.pull')}
              </button>

              {/* History */}
              <button
                className="btn btn-github-action"
                type="button"
                onClick={() => { setShowHistoryModal(true); }}
                title={t('header.historyTip')}
              >
                <span aria-hidden="true">🕘</span> {t('header.history')}
              </button>

              {/* Commit & Push */}
              <button
                className="btn btn-github-action"
                onClick={() => setShowCommitModal(true)}
                disabled={!activeWs.stagingCount}
                title={activeWs.stagingCount ? t('header.commitTip', { n: activeWs.stagingCount }) : t('header.commitNone')}
              >
                <span aria-hidden="true">⬆️</span> {t('header.commitPush')} {activeWs.stagingCount ? `(${activeWs.stagingCount})` : ''}
              </button>
            </>
          )}
          {/* Push to GitHub — show for local (non-github) workspace */}
          {activeWs?.type === 'local' && (
            <button
              type="button"
              className="btn btn-github-action"
              onClick={() => setShowPushModal(true)}
              title={t('header.pushToGithubTip')}
            >
              <span aria-hidden="true">⬆️</span> {t('header.pushToGithub')}
            </button>
          )}
          {/* Toggle workspace panel — always available (reopens it when closed) */}
          <button
            type="button"
            className={`btn btn-icon ${showWorkspace ? 'btn-icon-active' : ''}`}
            onClick={() => {
              if (isNarrow) {
                setMobileView('workspace');
                setShowWorkspace(true);
              } else {
                setShowWorkspace(v => !v);
              }
            }}
            title={showWorkspace ? t('panel.closeWorkspacePanel') : t('panel.openWorkspacePanel')}
            aria-label={showWorkspace ? t('panel.closeWorkspacePanel') : t('panel.openWorkspacePanel')}
          ><span aria-hidden="true">▣</span></button>
          <LanguageSwitcher />
          <span
            className="conn-status"
            title={connected ? t('header.connectedTip') : connReason.text}
            role="status"
            aria-live="polite"
          >
            <span className={`status-dot ${connected ? 'connected' : 'disconnected'}`} aria-hidden="true" />
            <span className="conn-status-text">{connected ? t('header.connected') : t('header.disconnected')}</span>
          </span>
          <button type="button" className="btn btn-icon" onClick={() => setShowCheckpoints(true)} title={t('cp.title')} aria-label={t('cp.title')} disabled={!activeWs}><span aria-hidden="true">⟲</span></button>
          <button type="button" className="btn btn-icon" onClick={() => setShowSettings(true)} title={t('header.settings')} aria-label={t('header.settings')}><span aria-hidden="true">⚙</span></button>
        </div>
      </header>

      {/* Commit modal for GitHub workspace */}
      {showCommitModal && activeWs?.type === 'github' && activeWs.github && (
        <CommitModal
          owner={activeWs.github.owner}
          repo={activeWs.github.repo}
          branch={activeWs.github.branch}
          onClose={() => setShowCommitModal(false)}
          onCommitted={() => {
            setShowCommitModal(false);
            // Refresh tree + reset staging count
            fetchGithubTree(activeWs.github!.owner, activeWs.github!.repo, activeWs.github!.branch, activeWs.id);
            setWorkspaces(prev => prev.map(w => w.id === activeWsId ? { ...w, stagingCount: 0 } : w));
          }}
        />
      )}

      {/* Push to GitHub modal for local workspace */}
      {showPushModal && activeWs?.type === 'local' && (
        <PushToGitHubModal
          localPath={activeWs.path}
          onClose={() => setShowPushModal(false)}
          onPushed={(owner, repo, branch) => {
            setShowPushModal(false);
            // Convert the local workspace into a linked GitHub workspace
            setWorkspaces(prev => prev.map(w => w.id === activeWsId
              ? {
                  ...w,
                  type: 'github',
                  github: { owner, repo, branch, defaultBranch: branch },
                  name: repo,
                  path: `${owner}/${repo}`,
                  fileTree: [],
                  stagingCount: 0,
                }
              : w));
            fetchGithubTree(owner, repo, branch, activeWsId);
            socket?.emit('chat:set-workspace', `${owner}/${repo} @ ${branch}`);
          }}
        />
      )}

      {/* History modal */}
      {showHistoryModal && activeWs?.type === 'github' && activeWs.github && (
        <HistoryModal
          owner={activeWs.github.owner}
          repo={activeWs.github.repo}
          branch={activeWs.github.branch}
          onClose={() => setShowHistoryModal(false)}
          onCreatePR={() => { setShowHistoryModal(false); setShowPRModal(true); }}
        />
      )}

      {/* Create PR modal */}
      {showPRModal && activeWs?.type === 'github' && activeWs.github && (
        <CreatePRModal
          owner={activeWs.github.owner}
          repo={activeWs.github.repo}
          branch={activeWs.github.branch}
          onClose={() => setShowPRModal(false)}
          onCreated={(url) => {
            setShowPRModal(false);
            window.open(url, '_blank');
          }}
        />
      )}

      {showSettings && <ProviderSettings onClose={() => setShowSettings(false)} onChange={() => setProviderVersion(v => v + 1)} />}
      {showCheckpoints && (
        <CheckpointPanel
          onClose={() => setShowCheckpoints(false)}
          onRestored={() => {
            // A rollback rewrites files underneath us: drop stale diffs, close the
            // editor buffer (it may no longer match disk) and re-read the tree.
            setDiffs([]);
            setActiveDiffIdx(0);
            setSelectedFile(null);
            setEditorContent(null);
            refreshTreeRef.current();
          }}
        />
      )}

      {/* UX_REPORT #2: below 900px the three panes become one, with a switcher. */}
      {isNarrow && (
        <nav className="mobile-switcher" aria-label={t('panel.workspace')}>
          <button
            type="button"
            className={`mobile-switch ${mobileView === 'files' ? 'active' : ''}`}
            onClick={() => setMobileView('files')}
            aria-pressed={mobileView === 'files'}
          ><span aria-hidden="true">📁</span> {t('panel.files')}</button>
          <button
            type="button"
            className={`mobile-switch ${mobileView === 'chat' ? 'active' : ''}`}
            onClick={() => setMobileView('chat')}
            aria-pressed={mobileView === 'chat'}
          ><span aria-hidden="true">💬</span> {t('panel.chat')}</button>
          <button
            type="button"
            className={`mobile-switch ${mobileView === 'workspace' ? 'active' : ''}`}
            onClick={() => setMobileView('workspace')}
            aria-pressed={mobileView === 'workspace'}
          ><span aria-hidden="true">▣</span> {t('panel.workspace')}</button>
        </nav>
      )}

      {!connected && (
        <div className="conn-banner" role="alert">
          <span className="conn-banner-icon" aria-hidden="true">⚠</span>
          <div className="conn-banner-body">
            <strong>{t('conn.bannerTitle')}</strong>
            <p>{connReason.text}</p>
            {connError && (
              <p className="conn-banner-detail">{t('conn.detail')}: <code>{connError}</code></p>
            )}
          </div>
          <div className="conn-banner-actions">
            <button type="button" className="btn btn-sm" onClick={() => socket?.connect()}>{t('conn.retry')}</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => window.location.reload()}>{t('conn.reload')}</button>
          </div>
        </div>
      )}
      <div className={`app-body ${isNarrow ? 'app-body-narrow' : ''}`} ref={appBodyRef}>
        {/* LEFT SIDEBAR: File explorer with project-style tree (toggleable) */}
        {(isNarrow ? mobileView === 'files' : showFiles) && (
          <aside className="files-sidebar" style={isNarrow ? undefined : { width: sidebarWidth, minWidth: sidebarWidth }}>
            <div className="sidebar-header">
              <h2 className="sidebar-title">{t('panel.explorer')}</h2>
              {!isNarrow && (
                <button
                  type="button"
                  className="sidebar-toggle-btn"
                  onClick={() => setShowFiles(false)}
                  title={t('panel.closeExplorer')}
                  aria-label={t('panel.closeExplorer')}
                ><span aria-hidden="true">✕</span></button>
              )}
            </div>
            <FileTree nodes={fileTree} onFileSelect={handleFileSelect} selectedFile={selectedFile} />
          </aside>
        )}
        {!isNarrow && showFiles && <div className="resize-handle" onMouseDown={handleMouseDown('sidebar')} />}
        {!isNarrow && !showFiles && (
          <button
            type="button"
            className="sidebar-show-btn"
            onClick={() => setShowFiles(true)}
            title={t('panel.openExplorer')}
            aria-label={t('panel.openExplorer')}
          ><span aria-hidden="true">☰</span></button>
        )}

        {/* CENTER: Chat (primary) — takes remaining space */}
        {(isNarrow ? mobileView === 'chat' : true) && (
        <div className={`chat-side ${!showWorkspace || isNarrow ? 'chat-side-full' : ''}`}>
          <ChatPanel key={`${activeWs?.type || 'local'}:${workspacePath}`} socket={socket} connected={connected} workspaceOpen={!!activeWs} providerVersion={providerVersion} onToolCallsChange={handleToolCallsChange} onToolsRunning={handleToolsRunning} onFileChanged={handleFileChanged} onFileAboutToChange={snapshotFile} onOpenFile={handleOpenFileInEditor} onOpenPreview={openPreview} />
        </div>
        )}

        {/* RIGHT: Workspace panel (toggleable) */}
        {!isNarrow && showWorkspace && <div className="resize-handle" onMouseDown={handleMouseDown('workspace')} />}
        {(isNarrow ? mobileView === 'workspace' : showWorkspace) && (
          <div className="workspace-side" style={!isNarrow && workspaceWidth > 0 ? { width: workspaceWidth, minWidth: workspaceWidth, flex: 'none' } : undefined}>
            <div className="tab-bar" role="tablist" aria-label={t('panel.workspace')}>
              {([
                ['preview', '🖥️', t('tab.preview')],
                ['code', '📝', t('tab.code')],
                ['tools', '🔧', t('tab.tools')],
                ['explore', '🔍', t('tab.explore')],
                ['memory', '🧠', t('tab.memory')],
                ['learning', '🎓', t('tab.learning')],
                ['trace', '📜', t('tab.trace')],
              ] as [WorkspaceTab, string, string][]).map(([id, icon, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === id}
                  className={`tab ${activeTab === id ? 'active' : ''}`}
                  onClick={() => setActiveTab(id)}
                >
                  <span aria-hidden="true">{icon}</span> {label}
                </button>
              ))}
              {!isNarrow && (
                <button
                  type="button"
                  className="tab tab-close"
                  onClick={() => setShowWorkspace(false)}
                  title={t('panel.closeWorkspacePanel')}
                  aria-label={t('panel.closeWorkspacePanel')}
                ><span aria-hidden="true">✕</span></button>
              )}
            </div>

            <div className="workspace-content">
              {/* Preview */}
              <div style={{ display: activeTab === 'preview' ? 'block' : 'none', height: '100%' }}>
                <PreviewPanel autoUrl={previewUrl} workspaceKey={workspacePath} />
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
                      <button type="button" className="diff-bar-clear" onClick={() => setDiffs([])} title="Clear diffs" aria-label="Clear diffs"><span aria-hidden="true">✕</span></button>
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
                        setSelectedFileIsLfs(false);
                        setDiffs(prev => prev.filter((_, i) => i !== activeDiffIdx));
                        setActiveDiffIdx(0);
                      }}
                      onReject={async () => {
                        // The agent has ALREADY written this file to disk — the diff is
                        // shown after the fact. Rejecting therefore has to restore the
                        // previous content; simply closing the tab (what this used to do)
                        // silently KEPT the change while telling the user it was rejected.
                        const d = diffs[activeDiffIdx];
                        try {
                          const res = await fetch('/api/files/write', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ path: d.path, content: d.oldContent }),
                          });
                          if (!res.ok) {
                            const data = await res.json().catch(() => ({}));
                            window.alert(`${tr('diff.rejectFailed')}: ${data.error || res.status}`);
                            return; // keep the diff open so the user can retry
                          }
                          if (selectedFile === d.path) setEditorContent(d.oldContent);
                          refreshTreeRef.current();
                        } catch (err: any) {
                          window.alert(`${tr('diff.rejectFailed')}: ${err?.message || err}`);
                          return;
                        }
                        setDiffs(prev => prev.filter((_, i) => i !== activeDiffIdx));
                        setActiveDiffIdx(Math.max(0, activeDiffIdx - 1));
                      }}
                    />
                  ) : (
                    <div className="code-editor">
                      {selectedFileIsLfs && (
                        <div className="lfs-readonly-warning" role="status">
                          ⚠️ This file is tracked by Git LFS. The editor shows its pointer and is read-only.
                        </div>
                      )}
                      <EditorPanel
                        filePath={selectedFile}
                        content={editorContent}
                        onSave={handleFileSave}
                        onClose={() => { setSelectedFile(null); setEditorContent(null); }}
                        loading={editorLoading}
                        readOnly={selectedFileIsLfs}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Tools: activity log */}
              {activeTab === 'tools' && (
                <ToolsPanel toolCalls={toolCalls} onClear={() => setToolCalls([])} onOpenFile={handleOpenFileInEditor} />
              )}

              {/* Explore */}
              {activeTab === 'explore' && <ExplorePanel socket={socket} workspacePath={workspacePath} />}

              {/* Memory */}
              {activeTab === 'memory' && <MemoryPanel />}

              {/* Learning */}
              {activeTab === 'learning' && <LearningPanel />}

              {/* Trace (loop observability) */}
              {activeTab === 'trace' && <TracePanel />}
            </div>
          </div>
        )}
        {!isNarrow && !showWorkspace && (
          <button
            type="button"
            className="workspace-show-btn"
            onClick={() => setShowWorkspace(true)}
            title={t('panel.openWorkspacePanel')}
            aria-label={t('panel.openWorkspacePanel')}
          ><span aria-hidden="true">▣</span></button>
        )}
      </div>
    </div>
  );
}

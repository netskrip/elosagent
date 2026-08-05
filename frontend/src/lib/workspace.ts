// Pure workspace-domain helpers and types extracted from App.tsx.
// Kept out of the component so the path/serialization rules can be unit-tested
// without rendering React.

export type WorkspaceTab = 'preview' | 'code' | 'tools' | 'explore' | 'memory' | 'learning';

export interface FileNode {
  name: string;
  path: string;
  type: 'file' | 'directory';
  children?: FileNode[];
  isLfs?: boolean;
}

export type AppScreen = 'workspace' | 'provider-setup' | 'ide';

export interface DiffEntry { path: string; action: 'write' | 'edit'; oldContent: string; newContent: string; ts: number; }

export interface GithubMeta {
  owner: string;
  repo: string;
  branch: string;
  defaultBranch: string;
  usesLfs?: boolean;
  lfsPatterns?: string[];
}

export interface WorkspaceState {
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
  toolCalls: import('../components/ChatPanel').ToolCallDisplay[];
  diffs: DiffEntry[];
  activeDiffIdx: number;
  stagingCount?: number;   // number of changed files in staging
}

let wsCounter = 0;
export function newWsId() { return `ws-${++wsCounter}`; }

// Backend workspace identifier: local = path, github = "owner/repo @ branch"
export function backendWsPath(w: WorkspaceState): string {
  if (w.type === 'github' && w.github) {
    return `${w.github.owner}/${w.github.repo} @ ${w.github.branch}`;
  }
  return w.path;
}

// Fallback display name when none is provided
export function workspaceDisplayName(path: string): string {
  return path.split('\\').pop() || path.split('/').pop() || 'project';
}
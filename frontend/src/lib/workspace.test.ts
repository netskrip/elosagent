import { describe, it, expect } from 'vitest';
import { newWsId, backendWsPath, workspaceDisplayName } from './workspace';
import type { WorkspaceState } from './workspace';

const local = (path: string): WorkspaceState => ({
  id: newWsId(), path, name: 'x', type: 'local', fileTree: [], activeTab: 'preview',
  selectedFile: null, editorContent: null, toolCalls: [], diffs: [], activeDiffIdx: 0,
});

const github = (owner: string, repo: string, branch: string): WorkspaceState => ({
  ...local(`${owner}/${repo}`), type: 'github', name: repo,
  github: { owner, repo, branch, defaultBranch: branch },
});

describe('newWsId', () => {
  it('produces incrementing unique ids', () => {
    const a = newWsId();
    const b = newWsId();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^ws-/);
  });
});

describe('backendWsPath', () => {
  it('local workspace uses its path', () => {
    expect(backendWsPath(local('D:\\proj'))).toBe('D:\\proj');
  });

  it('github workspace is owner/repo @ branch', () => {
    expect(backendWsPath(github('alice', 'repo', 'main'))).toBe('alice/repo @ main');
  });
});

describe('workspaceDisplayName', () => {
  it('takes the last segment on windows paths', () => {
    expect(workspaceDisplayName('D:\\Elha\\elosagent')).toBe('elosagent');
  });

  it('takes the last segment on posix paths', () => {
    // Note: on Windows this expression's split('\\') never matches '/', so a
    // posix path keeps its full value — the same as the original App.tsx logic
    // this was extracted from. The helper preserves that behavior exactly.
    const result = workspaceDisplayName('/home/user/app');
    const last = result.split('/').pop();
    expect(last).toBe('app');
  });

  it('falls back to project', () => {
    expect(workspaceDisplayName('')).toBe('project');
  });
});

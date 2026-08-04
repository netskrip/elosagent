// Tool system entry point (was backend/src/tools.ts, split into tools/).
// Re-exports the public surface consumed by the agent loop and the REST layer,
// and hosts the single executeTool() dispatcher (including the GitHub routing
// for remote workspaces). Behaviour is byte-identical to the old monolith.

import type { ToolCall, ToolResult, ToolDefinition } from './types';

// Re-export the public surface used elsewhere in the codebase, unchanged.
export type { ToolCall, ToolResult, ToolDefinition };
export { toolDefinitions } from './definitions';
export {
  TOOL_GROUPS, getActiveToolDefinitions, toolGroupsHint, groupForTool,
} from './groups';
export { hasUnixShell } from './host';
export { globalMemoryVaultPath } from './memory';

// GitHub workspaces (remote) route the file tools to the GitHub API + staging
// buffer instead of the local filesystem; memory goes to a global vault.
import {
  isGithubWorkspace, parseGithubWorkspace,
  githubToolReadFile, githubToolWriteFile, githubToolEditFile,
  githubToolGlob, githubToolGrep, githubToolListDir,
} from '../github';

import { execReadFile, execWriteFile, execEditFile, execGlob, execGrep, execListDir } from './fs';
import { execRunCommand } from './shell';
import { execSaveMemory, execSearchMemory, execReadMemory, globalMemoryVaultPath } from './memory';
import { execLoadSkill } from './skills';
import { execCheckpoint, execRollback, execListCheckpoints } from './checkpoint';
import { execStartServer, execCheckServer, execStopServer } from './servers';
import {
  execRecordCorrection, execAnalyzeLearning, execProposeInstinct,
  execRetireInstinct, execConsolidateInstincts,
} from './learning';
import { execRepoMap, execBlastRadius, execUpdateContext } from './repomap';
import {
  execBrowserOpen, execBrowserFind, execBrowserClick, execBrowserType,
  execBrowserConsole, execBrowserNetwork, execBrowserCookies, execBrowserGetText,
  execBrowserEval, execBrowserClose,
} from './browser';

export async function executeTool(
  workspacePath: string,
  call: ToolCall,
): Promise<ToolResult> {
  const { id, name, input } = call;

  try {
    // GitHub workspace mode: path is "owner/repo @ branch" → route file tools
    // to the GitHub API + staging buffer instead of the local filesystem.
    const gh = isGithubWorkspace(workspacePath) ? parseGithubWorkspace(workspacePath) : null;
    if (gh) {
      switch (name) {
        case 'read_file':    return await githubToolReadFile(gh, id, input);
        case 'write_file':   return await githubToolWriteFile(gh, id, input);
        case 'edit_file':    return await githubToolEditFile(gh, id, input);
        case 'glob':         return await githubToolGlob(gh, id, input);
        case 'grep':         return await githubToolGrep(gh, id, input);
        case 'list_dir':     return await githubToolListDir(gh, id, input);
        // Memory tools: route to a GLOBAL vault (~/.elosagent/memory) since
        // the GitHub workspace has no local .webide folder.
        case 'save_memory': {
          const globalWs = globalMemoryVaultPath();
          return execSaveMemory(globalWs, id, input);
        }
        case 'search_memory': {
          const globalWs = globalMemoryVaultPath();
          return execSearchMemory(globalWs, id, input);
        }
        case 'read_memory': {
          const globalWs = globalMemoryVaultPath();
          return execReadMemory(globalWs, id, input);
        }
        case 'update_context': {
          return { tool_use_id: id, content: 'update_context writes to .webide/CONTEXT.md which does not exist in a GitHub workspace. Use save_memory instead.', is_error: true };
        }
        // File ops that don't make sense remotely → clear error
        case 'run_command':
          return { tool_use_id: id, content: 'run_command is not available in a GitHub workspace (no local shell). Use read_file / write_file / edit_file to work with repo files, then commit via the UI.', is_error: true };
        case 'checkpoint':
          return { tool_use_id: id, content: 'Checkpoints are not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'rollback':
          return { tool_use_id: id, content: 'Rollback is not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'list_checkpoints':
          return { tool_use_id: id, content: 'Checkpoints are not available in a GitHub workspace (no local filesystem).', is_error: true };
        case 'start_server':
        case 'check_server':
        case 'stop_server':
          return { tool_use_id: id, content: 'Dev servers are not available in a GitHub workspace (no local shell).', is_error: true };
      }
      // Other tools (learning, browser, skills) continue with local
      // behavior — but learning/repomap write under the workspace path which
      // is invalid remotely; guard them below.
      switch (name) {
        case 'repo_map':
        case 'blast_radius':
        case 'record_correction':
        case 'analyze_learning':
        case 'propose_instinct':
        case 'retire_instinct':
        case 'consolidate_instincts':
          return { tool_use_id: id, content: `Tool "${name}" requires a local filesystem (repo map / learning). Not available in a GitHub workspace.`, is_error: true };
      }
    }

    switch (name) {
      case 'read_file':    return execReadFile(workspacePath, id, input);
      case 'write_file':   return execWriteFile(workspacePath, id, input);
      case 'edit_file':    return execEditFile(workspacePath, id, input);
      case 'glob':         return execGlob(workspacePath, id, input);
      case 'grep':         return execGrep(workspacePath, id, input);
      case 'run_command':  return execRunCommand(workspacePath, id, input);
      case 'checkpoint':       return execCheckpoint(workspacePath, id, input);
      case 'rollback':         return execRollback(workspacePath, id, input);
      case 'list_checkpoints': return execListCheckpoints(workspacePath, id);
      case 'start_server': return execStartServer(workspacePath, id, input);
      case 'check_server': return execCheckServer(id, input);
      case 'stop_server':  return execStopServer(id, input);
      case 'list_dir':     return execListDir(workspacePath, id, input);
      case 'save_memory':  return execSaveMemory(workspacePath, id, input);
      case 'search_memory': return execSearchMemory(workspacePath, id, input);
      case 'read_memory':  return execReadMemory(workspacePath, id, input);
      case 'load_skill':   return execLoadSkill(workspacePath, id, input);
      case 'repo_map':     return execRepoMap(workspacePath, id);
      case 'blast_radius': return execBlastRadius(workspacePath, id, input);
      case 'enable_tools':      return { tool_use_id: id, content: `Tool group "${input.group}" enabled.` }; // handled in agent loop
      case 'update_context':    return execUpdateContext(workspacePath, id, input);
      case 'record_correction': return execRecordCorrection(workspacePath, id, input);
      case 'analyze_learning':  return execAnalyzeLearning(workspacePath, id);
      case 'propose_instinct':  return execProposeInstinct(workspacePath, id, input);
      case 'retire_instinct':      return execRetireInstinct(workspacePath, id, input);
      case 'consolidate_instincts': return execConsolidateInstincts(workspacePath, id);
      // ── Browser tools ──────────────────────────────
      case 'browser_open':     return execBrowserOpen(id, input);
      case 'browser_find':     return execBrowserFind(id, input);
      case 'browser_click':    return execBrowserClick(id, input);
      case 'browser_type':     return execBrowserType(id, input);
      case 'browser_console':  return execBrowserConsole(id, input);
      case 'browser_network':  return execBrowserNetwork(id, input);
      case 'browser_cookies':  return execBrowserCookies(id);
      case 'browser_get_text': return execBrowserGetText(id);
      case 'browser_eval':     return execBrowserEval(id, input);
      case 'browser_close':    return execBrowserClose(id);
      default:
        return { tool_use_id: id, content: `Unknown tool: ${name}`, is_error: true };
    }
  } catch (err: any) {
    return { tool_use_id: id, content: `Error: ${err.message || String(err)}`, is_error: true };
  }
}
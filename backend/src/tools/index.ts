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

// Function-index memory: after the agent reads/edits a code file, remember
// where its functions live so the next session/task doesn't re-grep for them.
import { updateIndexFromFile } from '../funcindex';
import { relative, resolve } from 'path';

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

    let result: ToolResult;
    switch (name) {
      case 'read_file':    result = await execReadFile(workspacePath, id, input); break;
      case 'write_file':   result = await execWriteFile(workspacePath, id, input); break;
      case 'edit_file':    result = await execEditFile(workspacePath, id, input); break;
      case 'glob':         result = await execGlob(workspacePath, id, input); break;
      case 'grep':         result = await execGrep(workspacePath, id, input); break;
      case 'run_command':  result = await execRunCommand(workspacePath, id, input); break;
      case 'checkpoint':       result = await execCheckpoint(workspacePath, id, input); break;
      case 'rollback':         result = await execRollback(workspacePath, id, input); break;
      case 'list_checkpoints': result = await execListCheckpoints(workspacePath, id); break;
      case 'start_server': result = await execStartServer(workspacePath, id, input); break;
      case 'check_server': result = await execCheckServer(id, input); break;
      case 'stop_server':  result = await execStopServer(id, input); break;
      case 'list_dir':     result = await execListDir(workspacePath, id, input); break;
      case 'save_memory':  result = await execSaveMemory(workspacePath, id, input); break;
      case 'search_memory': result = await execSearchMemory(workspacePath, id, input); break;
      case 'read_memory':  result = await execReadMemory(workspacePath, id, input); break;
      case 'load_skill':   result = await execLoadSkill(workspacePath, id, input); break;
      case 'repo_map':     result = await execRepoMap(workspacePath, id); break;
      case 'blast_radius': result = await execBlastRadius(workspacePath, id, input); break;
      case 'enable_tools':      result = { tool_use_id: id, content: `Tool group "${input.group}" enabled.` }; break; // handled in agent loop
      case 'update_context':    result = await execUpdateContext(workspacePath, id, input); break;
      case 'record_correction': result = await execRecordCorrection(workspacePath, id, input); break;
      case 'analyze_learning':  result = await execAnalyzeLearning(workspacePath, id); break;
      case 'propose_instinct':  result = await execProposeInstinct(workspacePath, id, input); break;
      case 'retire_instinct':      result = await execRetireInstinct(workspacePath, id, input); break;
      case 'consolidate_instincts': result = await execConsolidateInstincts(workspacePath, id); break;
      // ── Browser tools ──────────────────────────────
      case 'browser_open':     result = await execBrowserOpen(id, input); break;
      case 'browser_find':     result = await execBrowserFind(id, input); break;
      case 'browser_click':    result = await execBrowserClick(id, input); break;
      case 'browser_type':     result = await execBrowserType(id, input); break;
      case 'browser_console':  result = await execBrowserConsole(id, input); break;
      case 'browser_network':  result = await execBrowserNetwork(id, input); break;
      case 'browser_cookies':  result = await execBrowserCookies(id); break;
      case 'browser_get_text': result = await execBrowserGetText(id); break;
      case 'browser_eval':     result = await execBrowserEval(id, input); break;
      case 'browser_close':    result = await execBrowserClose(id); break;
      default:
        return { tool_use_id: id, content: `Unknown tool: ${name}`, is_error: true };
    }

    // Function-index memory: remember where functions live whenever the agent
    // reads or edits a code file — so it doesn't grep twice for the same symbol.
    // Only for local workspaces (GitHub handled above with its own adapters).
    if (!gh && (name === 'read_file' || name === 'write_file' || name === 'edit_file')) {
      try {
        const rel = String(input.path || '');
        const abs = resolve(workspacePath, rel);
        updateIndexFromFile(workspacePath, abs, relative(workspacePath, abs));
      } catch { /* non-fatal — index is best-effort */ }
    }

    return result;
  } catch (err: any) {
    return { tool_use_id: id, content: `Error: ${err.message || String(err)}`, is_error: true };
  }
}
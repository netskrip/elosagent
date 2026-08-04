// Shell tool executor (run_command) plus the destructive-command safety gate.
// Extracted from the old monolithic tools.ts.

import { execSync } from 'child_process';
import { startServer } from '../servers';
import { winShell } from './host';
import type { ToolResult } from './types';

// Patterns that can cause irreversible damage — require explicit confirmation.
const DANGEROUS_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, why: 'recursive force delete (rm -rf)' },
  { re: /\brmdir\s+\/s|\brd\s+\/s/i, why: 'recursive directory delete' },
  { re: /\bdel\s+\/[sq]/i, why: 'recursive/quiet delete (del /s)' },
  { re: /\bformat\b/i, why: 'disk format' },
  { re: /\bgit\s+push\b.*(--force|-f)\b/i, why: 'force push (rewrites remote history)' },
  { re: /\bgit\s+reset\s+--hard\b/i, why: 'hard reset (discards changes)' },
  { re: /\b(sudo|shutdown|reboot|mkfs|dd\s+if=)/i, why: 'privileged/system-level command' },
  { re: />\s*\/dev\/sd|:\(\)\s*\{.*\};/i, why: 'device write / fork bomb' },
  { re: /\bnpm\s+publish\b/i, why: 'publishing a package' },
];

function dangerReason(command: string): string | null {
  for (const p of DANGEROUS_PATTERNS) if (p.re.test(command)) return p.why;
  return null;
}

export async function execRunCommand(ws: string, id: string, input: Record<string, unknown>): Promise<ToolResult> {
  const command = input.command as string;
  const timeout = (input.timeout as number) || 30000;

  // Safety gate (M16): block destructive commands unless explicitly confirmed.
  const danger = dangerReason(command);
  if (danger && input.confirmed !== true) {
    return {
      tool_use_id: id,
      content: `BLOCKED — this command looks destructive (${danger}): \`${command}\`\n` +
        `Do NOT run it silently. Explain to the USER what it does and why, and ask them to confirm. ` +
        `Only if they clearly approve, retry with the same command plus "confirmed": true.`,
      is_error: true,
    };
  }

  // Legacy safety: if a model still passes background:true, route to start_server
  // so the process is tracked (never leak a detached process again).
  if (input.background) {
    const name = `bg-${Date.now().toString(36)}`;
    const r = startServer(ws, name, command);
    return r.ok
      ? { tool_use_id: id, content: `Started "${command}" as tracked server "${name}" (PID ${r.pid}). Use check_server/stop_server. Prefer start_server next time.` }
      : { tool_use_id: id, content: `Error: ${r.error}`, is_error: true };
  }

  try {
    // On Windows with Git Bash: run via bash for Unix command compatibility
    const shellOpts: any = { cwd: ws, encoding: 'utf-8', timeout, maxBuffer: 10 * 1024 * 1024, windowsHide: true, killSignal: 'SIGKILL' };
    if (process.platform === 'win32' && winShell) {
      shellOpts.shell = winShell;
    }
    const output = execSync(command, shellOpts) as string;
    const maxLen = 10000;
    return {
      tool_use_id: id,
      content: output
        ? (output.length > maxLen ? output.slice(0, maxLen) + `\n... (${output.length - maxLen} more chars)` : output)
        : '(completed with no output)',
    };
  } catch (err: any) {
    // Timeout: execSync sets err.code/signal. Kill lingering children by best
    // effort (Windows execSync leaves the process tree) and tell the agent
    // clearly so it does NOT blindly retry the same hanging command.
    if (err?.signal === 'SIGKILL' || err?.signal === 'SIGTERM' || /ETIMEDOUT|timed? ?out/i.test(err?.message || '')) {
      try {
        if (process.platform === 'win32' && err.pid) execSync(`taskkill /PID ${err.pid} /T /F`, { stdio: 'ignore' });
      } catch { /* best effort */ }
      return {
        tool_use_id: id,
        content: `Command TIMED OUT after ${timeout}ms: \`${command}\`\nDo NOT just retry the same command. Either it's a long-running process (use start_server), or it's stuck — diagnose the cause first. Increase timeout only if you're sure it's legitimately slow.`,
        is_error: true,
      };
    }
    const msg = (err.stdout || '') + '\n' + (err.stderr || '');
    const errText = (msg.trim() || err.message).slice(0, 5000);

    // Detect Unix commands on Windows — nudge agent to use Windows equivalents
    let hint = '';
    if (process.platform === 'win32' && /is not recognized as an internal or external command/i.test(errText)) {
      const unixMap: Record<string, string> = {
        'cat': 'type or Get-Content', 'tail': 'Get-Content -Tail N', 'head': 'Get-Content -TotalCount N',
        'grep': 'Select-String or findstr (or use the grep tool)', 'ls': 'dir or Get-ChildItem',
        'rm': 'Remove-Item or del', 'cp': 'Copy-Item or copy', 'mv': 'Move-Item or move',
        'touch': 'New-Item', 'which': 'where', 'sed': 'use the edit_file tool instead',
        'awk': 'use the grep tool or PowerShell', 'curl': 'Invoke-WebRequest or Invoke-RestMethod',
        'wget': 'Invoke-WebRequest', 'chmod': '(not needed on Windows)', 'mkdir': 'mkdir or New-Item -ItemType Directory',
        'find': 'use the glob/grep tool instead', 'xargs': 'use ForEach-Object in PowerShell',
      };
      for (const [unix, win] of Object.entries(unixMap)) {
        if (errText.toLowerCase().includes(`'${unix}'`)) {
          hint = `\n\nHINT: "${unix}" is a Unix command. On Windows use: ${win}. Or better — use your built-in tools (read_file, grep, glob, list_dir) which work cross-platform.`;
          break;
        }
      }
    }

    return { tool_use_id: id, content: `Exit ${err.status}:\n${errText}${hint}`, is_error: true };
  }
}
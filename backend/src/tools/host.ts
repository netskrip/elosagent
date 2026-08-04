// Windows shell: detect Git Bash for Unix command compatibility.
// Extracted from the old tools.ts monolith so both the host setup and the
// run_command executor can share it without a cycle.

import { existsSync } from 'fs';
import { execSync } from 'child_process';

export let winShell: string | null = null;

if (process.platform === 'win32') {
  const candidates = [
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  ];
  for (const p of candidates) {
    if (existsSync(p)) { winShell = p; break; }
  }
  if (!winShell) {
    try { execSync('where bash', { encoding: 'utf-8', windowsHide: true }); winShell = 'bash'; } catch { /* no bash */ }
  }
  if (winShell) console.log(`[tools] Git Bash detected: ${winShell} — Unix commands available`);
  else console.log('[tools] Git Bash not found — using PowerShell (Unix commands may fail)');
}

export function hasUnixShell(): boolean { return !!winShell || process.platform !== 'win32'; }
import { spawn, execSync, ChildProcess } from 'child_process';

// ── Managed background processes (dev servers) ─────
// The old `run_command background:true` used detached+unref → the process
// escaped all tracking and could never be killed (15 node.exe leaked in the
// big dogfood test). This module keeps a registry so servers can be listed,
// stopped by name, and auto-cleaned when the session ends.

interface ManagedServer {
  name: string;
  command: string;
  pid: number;
  startedAt: number;
  logTail: string[]; // last N lines of output, for the agent to inspect
  child: ChildProcess;
}

const servers = new Map<string, ManagedServer>();
const LOG_TAIL_MAX = 40;

/** Kill a process AND its children (Windows: taskkill /T, Unix: process group). */
function killTree(pid: number): void {
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
    } else {
      try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); }
    }
  } catch { /* already dead */ }
}

export function startServer(ws: string, name: string, command: string): { ok: boolean; pid?: number; error?: string } {
  if (servers.has(name)) return { ok: false, error: `A server named "${name}" is already running. Stop it first or use a different name.` };

  const child = spawn(command, [], {
    cwd: ws,
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32', // Unix: own process group for group-kill
  });

  const rec: ManagedServer = {
    name, command, pid: child.pid || -1, startedAt: Date.now(), logTail: [], child,
  };

  const capture = (buf: Buffer) => {
    for (const line of buf.toString().split('\n')) {
      if (!line.trim()) continue;
      rec.logTail.push(line);
      if (rec.logTail.length > LOG_TAIL_MAX) rec.logTail.shift();
    }
  };
  child.stdout?.on('data', capture);
  child.stderr?.on('data', capture);
  child.on('exit', () => { servers.delete(name); });

  servers.set(name, rec);
  return { ok: true, pid: rec.pid };
}

export function stopServer(name: string): { ok: boolean; error?: string } {
  const rec = servers.get(name);
  if (!rec) return { ok: false, error: `No running server named "${name}".` };
  killTree(rec.pid);
  servers.delete(name);
  return { ok: true };
}

export function listServers(): { name: string; command: string; pid: number; uptimeMs: number; logTail: string[] }[] {
  return [...servers.values()].map((s) => ({
    name: s.name, command: s.command, pid: s.pid, uptimeMs: Date.now() - s.startedAt, logTail: s.logTail.slice(-8),
  }));
}

export function getServerLog(name: string): string[] | null {
  const rec = servers.get(name);
  return rec ? rec.logTail : null;
}

/** Stop every managed server — call on socket disconnect / session end. */
export function stopAllServers(): number {
  const n = servers.size;
  for (const rec of servers.values()) killTree(rec.pid);
  servers.clear();
  return n;
}

// Belt-and-suspenders: kill managed servers if the backend itself exits
// (Ctrl-C, tsx watch restart) so nothing leaks across restarts.
let cleanupHooked = false;
export function hookProcessCleanup(): void {
  if (cleanupHooked) return;
  cleanupHooked = true;
  const bye = () => { stopAllServers(); };
  process.on('exit', bye);
  process.on('SIGINT', () => { bye(); process.exit(0); });
  process.on('SIGTERM', () => { bye(); process.exit(0); });
}

// Backend entry point — thin. All wiring lives in app.ts.
import 'dotenv/config';
import { createApp } from './app';
import { loadPersisted } from './provider';
import { loadRecent } from './recent';
import { loadSession } from './session';
import { loadGitHubState } from './github';
import { hookProcessCleanup } from './servers';
import { isConfigured } from './provider';
import { upsertProvider } from './provider';

// ── Load persisted providers / state ────────────────
loadPersisted();
loadRecent();
loadSession();
loadGitHubState();
hookProcessCleanup();

// ── Auto-configure provider from env (if none persisted) ──
const envBaseURL = process.env.OPENAI_BASE_URL;
const envApiKey = process.env.OPENAI_API_KEY;
if (envBaseURL && envApiKey && !isConfigured()) {
  upsertProvider({ name: 'default', baseURL: envBaseURL, apiKey: envApiKey })
    .then(() => console.log('[provider] auto-configured from env'))
    .catch(e => console.log('[provider] env auto-config failed:', e.message));
}

const { httpServer } = createApp();

// ── Start ──────────────────────────────────────────
const PORT = process.env.PORT || 7676;

// A stale backend holding the port used to crash this process with a raw
// `Unhandled 'error' event` stack trace. Explain it in plain language instead.
httpServer.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') throw err;
  const isWin = process.platform === 'win32';
  const W = 65;
  const line = (txt: string) => `│ ${txt.padEnd(W - 2)}│`;
  console.error(`
┌${'─'.repeat(W)}┐
${line(`Port ${PORT} is already in use.`)}
└${'─'.repeat(W)}┘

Another elosagent backend is probably still running from an earlier
session. Close it, then start again.

  Find and stop it:
${isWin
  ? `    netstat -ano | findstr :${PORT}\n    taskkill /PID <PID_from_last_column> /F`
  : `    lsof -ti:${PORT} | xargs kill`}

  Or run this backend on a different port:
${isWin
  ? `    set PORT=7677 && npm run dev`
  : `    PORT=7677 npm run dev`}
`);
  process.exit(1);
});

httpServer.listen(PORT, () => {
  console.log(`[elosagent] backend running on http://localhost:${PORT}`);
});

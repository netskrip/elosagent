// Health / bootstrap / chat-history REST routes.
// Extracted from the old monolithic index.ts.

import { Router } from 'express';
import { getActiveProvider } from '../provider';
import { loadConversationFor } from '../chat-store';
import {
  ALLOWED_ORIGINS, SESSION_TOKEN,
} from '../state';
import { evaluateBootstrapRequest, isTruthyEnv, createBootstrapRejectionLogger } from '../security';

export function healthRoutes(getWorkspace: () => string | null): Router {
  const r = Router();

  // ── Security: bootstrap (public) — hands the frontend its session token ──
  // Unauthenticated by necessity, so it is gated on peer address + fetch metadata
  // + origin instead (see security.ts). Rejections are deliberately opaque to the
  // caller: the reason goes to the server log only.
  const logBootstrapRejection = createBootstrapRejectionLogger(message => console.warn(message));

  r.get('/bootstrap', (req, res) => {
    const origin = req.headers.origin;
    const decision = evaluateBootstrapRequest({
      remoteAddress: req.socket.remoteAddress ?? undefined,
      origin,
      secFetchSite: req.headers['sec-fetch-site'] as string | undefined,
      allowedOrigins: ALLOWED_ORIGINS,
      trustRemote: isTruthyEnv(process.env.ELOS_TRUST_REMOTE_BOOTSTRAP),
    });
    if (!decision.allowed) {
      logBootstrapRejection(decision.reason, origin);
      return res.status(403).json({ error: 'Bootstrap not permitted' });
    }
    // The token must never be cached, by the browser or by anything in between.
    res.set('Cache-Control', 'no-store');
    res.set('Pragma', 'no-cache');
    res.set('Vary', 'Origin, Sec-Fetch-Site');
    res.json({ token: SESSION_TOKEN });
  });

  r.get('/', (_req, res) => {
    res.json({ status: 'ok', workspace: getWorkspace(), provider: getActiveProvider()?.name || null });
  });

  // Load persisted chat history for current workspace
  r.get('/chat/history', (_req, res) => {
    const workspacePath = getWorkspace();
    if (!workspacePath) return res.json({ messages: [] });
    const conv = loadConversationFor(workspacePath);
    // Convert backend conversation format to frontend ChatMessage format
    const messages = conv
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
      .map((m: any) => ({
        role: m.role,
        text: m.content || null,
        toolCalls: [],
        done: true,
        timestamp: m.timestamp || Date.now(),
      }));
    res.json({ messages });
  });

  return r;
}
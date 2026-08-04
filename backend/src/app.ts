// App assembly: Express + Socket.IO + route mounting.
// Replaces the giant index.ts. The entry point (index.ts) stays thin: it starts
// the server. All wiring lives here so the HTTP surface is testable.

import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import { randomUUID } from 'crypto';

import { loadPersisted } from './provider';
import { loadRecent } from './recent';
import { loadSession } from './session';
import { loadGitHubState } from './github';
import { hookProcessCleanup } from './servers';
import { upsertProvider, isConfigured } from './provider';

import { state, originAllowed, SESSION_TOKEN } from './state';
import { tokensMatch } from './security';

import { providerRoutes } from './routes/providers';
import { fileRoutes } from './routes/files';
import { fsBrowseRoutes } from './routes/fs-browse';
import { checkpointRoutes } from './routes/checkpoints';
import { workspaceRoutes, previewRoutes, sessionRoutes } from './routes/workspace';
import { memoryRoutes } from './routes/memory';
import { learningRoutes } from './routes/learning';
import { githubRoutes } from './routes/github';
import { healthRoutes } from './routes/health';
import { attachSocketHandlers } from './socket';

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.use(cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // non-browser (curl) — token still required below
      if (originAllowed(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed by CORS'));
    },
  }));

  // REST auth gate: every /api/* request (except the bootstrap endpoint) must
  // carry the session token. Blocks cross-site calls even if CORS were bypassed.
  app.use('/api', (req, res, next) => {
    if (req.path === '/health/bootstrap') return next();
    const token = req.headers['x-elos-token'] || req.headers['x-session-token'];
    if (!tokensMatch(token, SESSION_TOKEN)) {
      return res.status(401).json({ error: 'Unauthorized — missing/invalid session token' });
    }
    next();
  });

  const getWorkspace = () => state.workspacePath;
  const setWorkspace = (p: string) => { state.workspacePath = p; };

  // ── Mount routes ───────────────────────────────────
  app.use('/api/providers', providerRoutes());
  app.use('/api/files', fileRoutes(getWorkspace));
  app.use('/api/fs', fsBrowseRoutes());
  app.use('/api/checkpoints', checkpointRoutes(getWorkspace));
  app.use('/api/workspace', workspaceRoutes(getWorkspace, setWorkspace));
  app.use('/api/session', sessionRoutes());
  app.use('/api/preview', previewRoutes(getWorkspace));
  app.use('/api/memory', memoryRoutes(getWorkspace));
  app.use('/api/learning', learningRoutes(getWorkspace));
  app.use('/api/github', githubRoutes(getWorkspace));
  app.use('/api/health', healthRoutes(getWorkspace));

  // ── HTTP server + Socket.IO ────────────────────────
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    maxHttpBufferSize: 10 * 1024 * 1024,
    cors: {
      origin: (origin, cb) => cb(null, originAllowed(origin)),
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });
  io.use((socket, next) => {
    const origin = (socket.handshake.headers as any).origin as string | undefined;
    if (!originAllowed(origin)) {
      return next(new Error('Origin not allowed'));
    }
    const token = (socket.handshake.auth as any)?.token;
    if (!tokensMatch(token, SESSION_TOKEN)) {
      return next(new Error('Invalid session token'));
    }
    next();
  });

  attachSocketHandlers(io, {
    getSocketWorkspace: (socketId) => state.socketWorkspaces.get(socketId) || state.workspacePath,
  });

  return { app, httpServer, io };
}

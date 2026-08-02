# ElosAgent Handoff — 2026-08-02

## What this repository is
ElosAgent is a local, single-user web IDE for AI-assisted coding. The product is the harness around an OpenAI-compatible model: streaming chat, local file and shell tools, checkpoints, conversation recovery, memory/learning features, project exploration, and optional GitHub workspaces. It is not a hosted multi-user service.

## Repository layout
- `backend/` — Express + Socket.IO + TypeScript server. `src/index.ts` defines REST/socket transport; `agent.ts` runs the model/tool loop; `tools.ts` executes tools; `github.ts` owns GitHub auth, browsing, staging and commits; `secrets.ts` scans pushes.
- `frontend/` — React/Vite UI. `src/App.tsx` owns workspace/editor state; `src/components/` contains chat, editor and GitHub modals; `src/api.ts` bootstraps REST authentication.
- Root `package.json` — npm workspaces and combined dev/build/test scripts.
- Runtime state — project-local `.webide/` plus user-level `~/.elosagent/` files. There is no database.

## Install, run and verify
```sh
npm install
npm run dev
# frontend: http://localhost:3105
# backend:  http://localhost:7676

npm test
npm run build
```
`npm install` runs the Playwright Chromium postinstall. In constrained environments, `npm install --ignore-scripts` is enough for TypeScript tests/build but does not install that browser. The current focused tests use Node's test runner through `tsx`.

## Request and socket authentication
At backend startup, a random process-local session token is created. The frontend calls unauthenticated `GET /api/health/bootstrap`, stores the returned token in memory, adds `x-elos-token` only to same-origin `/api/*` requests, and supplies the token in Socket.IO auth. REST and sockets also check the request origin. The fetch wrapper deliberately does not touch Vite/HMR, websocket, cross-origin, or other non-API requests and renders the UI even when bootstrap cannot reach the backend.

This is only a local-app guard, not a complete security boundary: bootstrap itself hands the token to any accepted caller, and the origin policy accepts loopback origins on any port. Tightening bootstrap/origin trust is the next security task, not something this build-repair patch redesigns.

## GitHub, Device Flow and LFS
- PAT connection is supported. The raw token is persisted only by the backend in `~/.elosagent/github.json`; browser responses use a token-free public auth shape.
- OAuth Device Flow is optional and appears only when `ELOS_GITHUB_CLIENT_ID` (or `GITHUB_CLIENT_ID`) is set. Each in-memory flow has an opaque ID, expiry and server-enforced poll schedule. Stale flow IDs are rejected; GitHub `slow_down` increases the interval by five seconds. A successful token is validated/persisted by the backend and never returned to the browser.
- GitHub workspaces browse trees/files, stage edits locally, and batch commits through Git's tree API. Push-local performs a secret scan and can add a generated `.gitignore` to the first remote commit only when no such file exists locally or in the collected file list.
- The backend parses ordered root `.gitattributes` LFS rules and marks tree, folder and file responses with `isLfs`. Common basename, anchored, `**`, `*`, `?`, and character-class matching is supported. The frontend keeps LFS pointer content unchanged, shows a separate warning, and disables editor writes and Save.

## Known risks and limitations
- **No sandbox:** agent shell commands run directly on the host with the user's permissions. Command guards/checkpoints reduce mistakes but are not isolation.
- **Bootstrap trust:** `/api/health/bootstrap` is unauthenticated and returns the session token; loopback origins on any port are accepted.
- **No CI:** verification is manual. There are focused unit tests for conversation repair and LFS behavior, but no broad integration/browser test suite.
- Device Flow and GitHub API behavior have not been exercised here with real credentials. Do not log tokens or device codes when adding E2E coverage.
- LFS support recognizes pointers and prevents UI edits; it does not download or upload LFS objects.
- Remote binary/large-file preview is limited. Push-local can leave an empty newly-created repository if a later upload step fails.
- Provider secrets and GitHub auth are local files; review file-permission/encryption requirements before broader distribution.

## Prioritized next work
1. Redesign bootstrap/origin trust so an arbitrary loopback page cannot obtain the process token; preserve practical Vite development and Socket.IO behavior.
2. Add CI for `npm test` and `npm run build`, then expand tests to Device Flow timing/races, abort backoff, API bootstrap, push collection and GitHub routes.
3. Run credentialed GitHub E2E for PAT, all Device Flow terminal states/`slow_down`, staging/commit, push-local exclusions and real LFS repositories.
4. Add a real process/container sandbox or explicit permission model for host shell and file tools.
5. Improve large/binary file handling and implement actual Git LFS object transfer only if product scope requires it.

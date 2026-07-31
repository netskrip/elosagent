# Project Context — auto-generated on open

> Starter brief from manifests (no LLM). The agent will enrich it.

## Overview
- Name: elosagent v0.0.1
- Description: Web IDE lokal untuk vibe coding — canggih, hemat token, gak perlu ngulang
- Monorepo workspaces: ["backend","frontend"]
- Detected stack: TypeScript, Express, socket.io, Playwright, ESM, React, Vite
- Approx code files: 31

## Scripts
- dev: concurrently "npm run dev:backend" "npm run dev:frontend"
- dev:backend: npm run dev -w backend
- dev:frontend: npm run dev -w frontend
- build: npm run build -w backend && npm run build -w frontend
- postinstall: npx playwright install chromium
- [backend] dev, build, start
- [frontend] dev, build, preview

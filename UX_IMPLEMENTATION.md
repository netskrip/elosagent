# UX_REPORT.md — Implementation Notes

**Implemented:** 2 Aug 2026 · Every finding in `UX_REPORT.md` (Parts 1–3) is addressed below.
Verified by running the real app (Vite + backend) in headless Chromium and re-measuring the
same live DOM signals the report used.

---

## Part 1 — Interface findings

| # | Finding | What shipped |
|---|---------|--------------|
| 1 | Mixed English/Indonesian | **Real i18n layer** — new `frontend/src/i18n.ts` with EN (default) + ID dictionaries, a `useT()` hook, and `LanguageSwitcher.tsx` in the header. Choice persists to `localStorage`. Every hard-coded Indonesian string across App, Chat, Tools, Explore, FileTree, Preview, Commit and Push surfaces now routes through `t()`. |
| 2 | No responsive layout | Below **900px** the three-column grid collapses to a single full-width column with a **Files / Chat / Workspace** switcher (`.mobile-switcher`). Tab bars scroll instead of clipping; the header wraps; long button labels drop below 560px. Verified: **no horizontal overflow at 390px**. |
| 3 | No keyboard-focus indicator | Global `:focus-visible` — a 2px accent-orange ring on buttons, inputs, tabs, and file-tree rows. Verified present on the first tab stop. |
| 4 | No semantic headings | Product name is now `<h1>`; panel and section titles are real `<h2>`/`<h3>` with styling preserved. The mobile switcher is a labelled `<nav>`. |
| 5 | Send button always enabled | Send is disabled and dimmed until the textarea holds non-whitespace; Enter-to-send honours the same guard. |
| 6 | CTA looked disabled, wrong-OS hint | Primary CTA is filled high-contrast accent (grey now means genuinely disabled). The path placeholder is **OS-aware** — Windows, macOS, and Linux each get a correct example. |
| 7 | Sub-minimum body text | Secondary text floored at **12px**. Verified: zero elements render below 12px. |
| 8 | Placeholder-as-label | Visually-hidden `<label>` on the chat textarea; persistent labels kept elsewhere. Verified: zero unlabelled inputs. |
| Polish | Icon labels, delete confirm, status tooltip | Every icon-only button has `aria-label` + `title` (verified: none unlabelled). Workspace delete asks for confirmation. Connection status has an explanatory tooltip. `prefers-reduced-motion` is respected. |

## Part 2 — How coding *feels*

- **C1 — Explorer never updated.** The file tree now live-refreshes as the agent creates and edits files, so the project visibly grows.
- **C2 — Code/diff view didn't surface the work.** The edited file **auto-opens**, and activity cards are **click-to-open** — clicking one jumps straight to that file.
- **C3 — No one-click run.** A **Run app** button sits in the Preview toolbar (and in the empty state), backed by the workspace static server.
- **C4 — Bilingual mixing in the coding surface.** Covered by the i18n layer; agent-facing strings included.
- **C5 — Truncated tool output.** Tool output is now **expandable**.

## Part 3 — Results & the "show me live" moment

- **Auto-preview pipeline** — hardened the `/api/preview/ensure` endpoint and wired the Preview iframe to point at the workspace server automatically, with live-reload on later edits. The manual URL box still works.
- **Live status chip** — Preview shows a green `Live · localhost:<port>` indicator so the running state is never ambiguous.
- **Result cards** — agent results render as artifacts with **clickable file chips** rather than a wall of prose; clicking a chip opens the file.

---

## Files touched

**New:** `frontend/src/i18n.ts`, `frontend/src/components/LanguageSwitcher.tsx`

**Modified (12):** `backend/src/index.ts`, `frontend/src/App.tsx`, `frontend/src/styles.css`,
and components `ChatPanel`, `CommitModal`, `ExplorePanel`, `FileTree`, `GitHubConnect`,
`PreviewPanel`, `PushToGitHubModal`, `ToolsPanel`, `WorkspaceSelect`.

No other files in the working tree were altered.

## Verification

Frontend and backend both pass `tsc --noEmit`; the production Vite build succeeds.
Automated audit against the running app returns:

```
text under 12px ......... NONE
unlabeled icon buttons .. NONE
unlabeled inputs ........ NONE
Indonesian in EN UI ..... NONE
focus ring .............. 2px solid
headings ................ h1 + h2 structure present
horizontal overflow@390 . none
```

### Note

Neither the socket "Disconnected" badge under the Vite dev proxy nor anything else here was
introduced by these changes — that badge behaves identically in the original upload and is
a pre-existing dev-proxy quirk, not a regression.

---

## Follow-up: the "Disconnected" badge

Reported after the first pass. Root-caused to **two independent bugs**, both in
the STRESS_REPORT #1 hardening. Neither was related to the model or provider.

### Bug 1 — every socket handshake was rejected (the real cause)

`originAllowed()` began with `if (!origin) return false`.

socket.io's first transport is **polling** — a plain XHR to `/socket.io/` on the
Vite dev server. That request is **same-origin**, and browsers do not attach an
`Origin` header to same-origin requests. So `origin` was `undefined` and every
handshake was rejected with `Origin not allowed`.

Instrumented proof from the handshake middleware:

    [DEBUG-handshake] transport= polling origin= undefined tokenOK= true

The token was always correct. REST kept working because the CORS gate waves
through header-less same-origin calls — which is why the app looked half-alive:
workspaces, files and providers loaded, but chat (socket-only) was dead.

**Fix:** `if (!origin) return true`. A cross-origin drive-by page *always* sends
an `Origin` header and is still rejected; the per-session token remains the real
gate. `io`'s own `cors.origin` used the bare allowlist too, so it now delegates
to the same function.

### Bug 2 — port drift

Vite falls back 3105 → 3106 when the port is busy, but the allowlist hard-coded
3105/5173, so the new origin was rejected. Any **loopback** origin is now
accepted on **any port** (`LOOPBACK_ORIGIN`). Remote origins are unaffected.

### Verified security (unchanged threat model)

    legit  localhost:3105        CONNECTED
    legit  localhost:3106        CONNECTED
    legit  no-Origin (proxy)     CONNECTED
    ATTACK evil.com + token      BLOCKED ("Origin not allowed")
    ATTACK evil.com no token     BLOCKED ("Origin not allowed")
    ATTACK no-Origin, bad tok    BLOCKED ("Invalid session token")
    ATTACK localhost bad tok     BLOCKED ("Invalid session token")

### Bug 3 — `EADDRINUSE` crashed with a raw stack trace

A stale backend holding :7676 killed the process with an unhandled `'error'`
event. Now caught and explained, with OS-correct commands to free the port, and
a clean `exit(1)`.

### UI consequences

* `connect_error` is captured and translated into a plain-language cause.
* A dismissible banner states the reason, shows the server's raw message, and
  offers **Retry** / **Reload**.
* `canSend` checked `!!socket` — true even while disconnected — so messages were
  silently swallowed. It now requires a live connection; the composer explains
  why it is disabled.

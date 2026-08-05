# CHANGELOG.md — Log Perubahan ElosAgent

> Format: `## M{n} — YYYY-MM-DD` dengan sub-bagian `Added`, `Changed`, `Fixed`.

---

## Fix: Reconnect Otomatis Setelah Backend Restart — 2026-08-05

### Fixed
- **`frontend/src/App.tsx` + `api.ts`** — saat backend restart, token sesi baru dibuat tetapi halaman browser masih memegang token lama → socket ditolak "Invalid session token" dan app menampilkan "Not connected to the backend", user terpaksa reload manual.
- Sekarang: saat socket gagal karena token basi, frontend **otomatis ambil token baru** (`refreshBootstrapToken`) lalu **reconnect tanpa perlu reload**. Verifikasi: kill backend → status "Disconnected" → restart backend → status kembali "Connected" otomatis.
- **`backend` tetap** (perbaikan token per-turn sudah di commit sebelumnya).

### Verified
- `npm test`: backend 135/135 + frontend 25/25; `npm run build` frontend + backend hijau.
- E2E Playwright: kill backend → "Disconnected" → restart → auto-reconnect "Connected", tanpa reload manual, tidak ada console error.
- De-duplikasi: ditemukan **2 instance dev server** bersaing di port 7676 (penyebab "Connection error" acak). Dibersihkan jadi 1 instance yang benar.

---

## Fix: Angka Pemakaian Token Melonjak — 2026-08-05

### Fixed
- **`backend/src/agent.ts`** — `sessionTokenTotal` adalah akumulator global yang tidak pernah di-reset antar giliran (`resetToolCallCount` tak pernah dipanggil), sehingga UI menampilkan "session 142.380.324" padahal baru beberapa baris chat. Sekarang di-reset di awal tiap `runAgent` → `session` menampilkan total pemakaian **turn berjalan**, bukan akumulasi proses yang membengkak.
- Penjelasan: nilai `last turn`/`in`/`cache` adalah ukuran konteks panggilan LLM terakhir (system + tool defs + riwayat + function index), bukan akumulasi Anda. `cache` tinggi = KV-cache hit (prefix statis), itu normal & lebih murah.

### Verified
- `npm test`: backend 135/135 + frontend 25/25 lulus; `npm run build` backend hijau.

---

## Function Index — Agent Hafal Lokasi Fungsi — 2026-08-05

### Added
- **`backend/src/funcindex.ts`** — ingatan lokasi fungsi per-workspace (`.webide/function-index.md`):
  - `parseFunctions(content)` — ekstrak nama fungsi/class/interface/type/enum + nomor baris (regex ringan, tanpa parser berat).
  - `mergeIntoIndex` / `renderIndex` / `parseIndexFile` — merge, format `file:line — nama`, baca balik.
  - `updateIndexFromFile(ws, absPath, relPath)` — re-scan satu file kode dan gabung ke index.
  - `readIndexForTail` — slice ringkas untuk runtime context.
- **Auto-capture saat agent baca/edit file** (`backend/src/tools/index.ts`): setelah `read_file` / `write_file` / `edit_file` pada workspace lokal, file di-scan dan fungsi-fungsinya disimpan ke index. Tidak ada biaya ekstra untuk file non-kode.
- **Inject ke runtime tail** (`backend/src/agent.ts`): `[Function Index]` ditambahkan ke konteks agent — begitu suatu fungsi pernah ditemukan, tugas berikutnya langsung tahu `file:line` tanpa grep ulang.
- **`backend/test/funcindex.test.ts`** (11 tes) — parsing, merge, render, round-trip disk, tail.

### Verified
- `npm test`: backend 133/133 (124 lama + 9 funcindex + 2 tail) + frontend 25/25 lulus.
- `npm run build`: backend TypeScript + frontend hijau.
- E2E: `updateIndexFromFile` menangkap `toggleButton`, `onToggle`, `config`, `UserService` dengan baris benar → index file terbentuk → `readIndexForTail` mengembalikan `src/app.js:1 — toggleButton` dst.

---

## Tools Panel: Satu Aliran Terminal — 2026-08-05

### Changed
- **`ToolsPanel.tsx`** — mode tampilan berubah dari **kartu terpisah** (tiap tool = blok dengan border + title bar) menjadi **satu aliran berkelanjutan ala terminal**: tiap tool tampil sebagai segmen kontinu (nomor urut + prompt `❯` + perintah → hasil mengalir di bawahnya), lalu tool berikutnya lanjut. Tidak ada lagi kotak/border per tool.
- **Truncate output panjang** — output inline dibatasi (`INLINE_MAX_CHARS = 600`), dengan tombol `▾ Show full output` untuk membuka versi penuh (`fullOutput`). Grep/read yang panjang tidak lagi membanjiri panel.
- Perintah direpresentasikan sebagai baris prompt: `grep "pattern" in path`, `npm test`, dst. Path file tetap bisa diklik untuk membuka di Code tab (penanda garis bawah titik-titik).
- Status ringkas inline (⟳ running / ✓ done / ✕ failed) — bukan title bar berat.
- **`styles/panels.css`** — hapus gaya kartu (`term-block`, `term-title`, border) → segmen kontinu; **`styles/github.css`** — bersihkan kelas usang (`term-title-link`, `term-expand` duplikat) jadi `term-input-link`.

### Verified
- `npm run build` frontend hijau; `npm test` frontend 25/25 lulus.
- Render Playwright: 4 tool → 4 segmen kontinu, tiap segmen punya nomor + prompt + status, command tampil `grep "..." in path`, truncation menampilkan tombol expand, tanpa gaya kartu lama, tanpa console error.

---

## Hapus Data ElosAgent per Project — 2026-08-05

### Added
- **`DELETE /api/workspace/webide`** (`backend/src/routes/workspace.ts`): hapus folder data ElosAgent (`.webide/`) pada workspace lokal yang dikirim eksplisit di body — riwayat chat, memory, checkpoint, learning, skills, dan ringkasan project (`CONTEXT.md`). File project **tidak** tersentuh.
  - Validasi keamanan: path wajib absolut, target wajib berakhiran persis `.webide`, path non-absolut/tanpa path ditolak `400`, folder tak ada → `404`.
  - Membersihkan juga state in-memory (`state.conversations` per socket) supaya chat yang dihapus tidak "hidup lagi" dari memory.
  - Alasan path eksplisit: state REST global (`getWorkspace()`) bisa menunjuk tab lain, jadi mempercayainya bisa menghapus data project yang salah.
- **Danger zone di Settings (⚙)** (`frontend/src/components/ProviderSettings.tsx`): section "ElosAgent data for this project" dengan tombol **Hapus Data ElosAgent untuk project ini** + konfirmasi dua langkah (pola CheckpointPanel). Menampilkan path workspace aktif, nonaktif kalau tidak ada workspace lokal.
- Setelah sukses, app **reload otomatis** — socket reconnect, `.webide` dibuat ulang bersih (starter brief), tidak ada chat lama yang bisa muncul lagi.
- i18n lengkap EN + ID (`danger.*`) dan CSS (`panels.css`).

### Verified
- `npm test`: backend 124/124 + frontend Vitest 25/25 lulus.
- `npm run build`: backend TypeScript + frontend TypeScript/Vite hijau.
- E2E via REST: hapus `.webide` berisi `CONTEXT.md` + `memory/old.md` → folder hilang total, project utuh. Edge: path non-absolut/tanpa path → 400, hapus dua kali → 404.
- E2E UI Playwright: tombol muncul di Settings, konfirmasi tampil, delete + reload sukses, tanpa console error, tidak ada connection banner.

---

## Module Refactoring — 2026-08-02

### Changed — Prioritas #5 MULAI.md: pecah file raksasa

**Backend:**

- `backend/src/tools.ts` (66 KB) → `backend/src/tools/` folder:
  12 small modules + thin dispatcher (`index.ts`). Zero import-path changes needed.
- `backend/src/index.ts` (62 KB) → `backend/src/` folder structure:
  `state.ts`, `chat-store.ts`, `tree.ts`, `routes/` (9 route modules), `socket.ts`,
  `app.ts`, `index.ts` becomes a thin entry point.
- `backend/src/github.ts` (60 KB) → `backend/src/github/` folder:
  LFS pure helpers extracted to `github/lfs.ts`; auth/staging/commit/push left in
  `github/index.ts` due to tight internal state coupling (honest trade-off).

**Frontend:**

- `frontend/src/styles.css` (106 KB) → `styles.css` entry that `@import`s four
  contiguous sub-files (`styles/{base,chat,panels,github}.css`). Built CSS bundle
  is byte-identical (73.69 kB) — cascade order preserved.
- `frontend/src/components/ChatPanel.tsx` (51 KB): notification parsing
  (`detectSystemNotification`, `splitMessageSegments`, `systemNotificationIcon`),
  format helpers (`formatTime`, `newSessionId`, `newSessionName`) extracted to
  `lib/notifications.ts` and `lib/format.ts`; local duplicates removed.
- `frontend/src/App.tsx` (57 KB): workspace types and pure helpers (`newWsId`,
  `backendWsPath`, `workspaceDisplayName`) extracted to `lib/workspace.ts`;
  `BootstrapNotice` moved to `components/BootstrapNotice.tsx`. Stateful hooks
  intentionally NOT extracted (closure/risk trade-off).

### Added

- Vitest frontend runner (v4.1.10). `frontend/package.json` now has `"test":
  "vitest run"`; root `npm test` runs both workspaces.
- `frontend/src/lib/chatState.test.ts` moved from backend (node:test) into
  frontend (vitest). 10 tests covering `findLiveAssistant` / `shouldApplyHistory`.
- `frontend/src/lib/notifications.test.ts`: 9 tests for notification parsing rules.
- `frontend/src/lib/workspace.test.ts`: 6 tests for workspace ID / path helpers.
- `tasks.md`: per-file refactoring tracker with sub-task checkboxes, risk notes,
  and append-only progress log.

---

## Abort Back-off & Push-File Collection Coverage — 2026-08-02

### Added
- `backend/test/retry.test.ts` (35 tests): the LLM retry loop. Which statuses are transient and
  which are permanent, the doubling back-off with its jitter band, exhaustion after
  `MAX_RETRIES`, the 403 translation, and — the part that matters when a user presses Stop —
  that an abort wins from every position: before the first request, mid-request, during the
  back-off sleep, and in the gap between two attempts. All timing is injected, so the suite adds
  well under a second.
- `backend/test/pushfiles.test.ts` (28 tests): which bytes leave the machine on a push-to-new-repo.
  Real temp trees, no network and no token — `.gitignore`, the always-excluded list, explicit
  excludes, binary vs text encoding, the generated `.gitignore`, the 100MB ceiling, and symlinks.
- Seams and exports so both were testable at all: `RetryDeps` (`sleepFn` / `randomFn` / `warn`) on
  `createStreamWithRetry`, plus `computeRetryDelay` and `statusOf` in `backend/src/agent.ts`;
  `collectPushFiles`, `isIgnoredEntry`, `ALWAYS_EXCLUDED_PATHS` and `MAX_PUSH_FILE_BYTES` extracted
  out of `pushLocalToGitHub` in `backend/src/github.ts`. Production call sites pass nothing and
  behave exactly as before. Same injected-dependency pattern as `DeviceFlowDeps`.

### Fixed
- **A symlink could push files from outside the workspace into a brand-new repo.** The walk used
  `statSync`, which resolves links, so a directory link like `assets -> /etc` was indistinguishable
  from a real directory and its contents were collected and uploaded. Measured on a scratch tree:
  2,635 files pulled in from outside the folder. Collection now uses `lstatSync`, resolves each
  link with `realpathSync`, and skips anything landing outside the workspace root.
- **A symlink loop walked until the stack gave out.** `sub/loop -> ..` recursed forever — the push
  died with no usable error. Linked directories are no longer recursed into at all: the target is
  already visited at its real location, so nothing is lost and the walk always terminates.
- **The entire `node_modules` tree was traversed on every push.** The `ignore` package does not
  match a `node_modules/` pattern against the bare path `node_modules`, so the directory looked
  includable and was walked in full, with each file discarded individually. Directories are now
  tested in their `dir/` form and pruned at the top. No change to what ships — only to how much
  work happens first, which on a real project is the difference between hundreds of `stat` calls
  and hundreds of thousands.

### Docs
- §6 claimed CI runs `npm test` + `npm run build` on Node 20.x/22.x. It does not — the workflow
  file has never been pushed (§7.5 #1), and §4 already said so. The two now agree.
- §11 had v13 listed above v12; reordered.

---

## Checkpoint UI + Blank-Chat Fixes (M18) — 2026-08-02

### Added
- **Checkpoints are reachable by the human.** `GET /api/checkpoints`, `POST /api/checkpoints`,
  `POST /api/checkpoints/rollback` in `backend/src/index.ts` (auth-gated like every `/api` route).
  The snapshot engine has existed since M16 and auto-snapshots before every agent turn, but it was
  only reachable as an *agent tool* — the sole route to an undo was asking the agent in chat.
  Since there is no sandbox and shell runs on the host, the user needs a direct hand on the lever.
- `frontend/src/components/CheckpointPanel.tsx`: checkpoint timeline (label, relative time, hash)
  with Restore behind a deliberate two-step confirm, a "save checkpoint now" button, and Esc-to-close.
  Reachable from the ⟲ header button. Fully translated (EN + ID).
- `isValidCheckpointHash` / `sanitizeCheckpointLabel` in `backend/src/checkpoint.ts`: pure, exported
  validators (the `security.ts` pattern). git runs via execFile with no shell, so command injection
  was never possible — but argv still parses leading dashes as *options*, so a "hash" of
  `--upload-pack=…` or a label starting with `-` had to be kept out of the value space.
- `frontend/src/lib/chatState.ts`: `findLiveAssistant` and `shouldApplyHistory` extracted from
  `ChatPanel` as pure, dependency-free functions so the transcript rules can be unit-tested.
- `backend/test/checkpoint.test.ts` (16 tests) and `backend/test/chatstate.test.ts` (11 tests).
  The checkpoint tests round-trip against real git in a temp workspace — offline, no credentials.

### Fixed
- **Blank chat after a reconnect.** `conversations` is keyed by `socket.id`, so any reconnect
  produced a miss and the backend answered `chat:get-history` with an EMPTY array — which the
  frontend applied, erasing a full transcript from the screen over nothing but a new socket id.
  An empty snapshot may now never replace a non-empty transcript.
- **Chat stuck loading forever.** If the socket dropped mid-turn, `waiting` was never cleared and
  the interrupted turn could never deliver `chat:done` (the agent is keyed by the old socket.id),
  so the thinking dots span indefinitely with the composer disabled. The turn is now closed locally
  on disconnect with an explanatory notice.
- **"Reject" on a diff silently kept the change.** `onReject` only filtered the diff out of local
  state; the agent had already written the file to disk, so the rejected edit survived. Reject now
  restores the previous content via `/api/files/write`, keeps the diff open if the write fails, and
  refreshes the tree.
- **A rollback was not actually undoable.** `rollbackTo` ended with `reset --soft <hash>`, moving
  HEAD *below* the "pre-rollback safety snapshot" it had just taken and orphaning it — and
  `listCheckpoints` walks HEAD, so the snapshot vanished from the list and the only way back was
  reflog surgery. History is now append-only: the restored state is recorded as a new checkpoint,
  so every state the user has seen stays reachable and a restore can genuinely be reversed.

---

## Device Flow Timing & Race Coverage — 2026-08-02

### Added
- `backend/test/deviceflow.test.ts`: 15 offline Node tests for the GitHub Device Flow — interval
  normalisation and clamping, local throttling before `nextPollAt`, compounding `slow_down`
  back-off, concurrent-poll slot reservation, local expiry, every terminal state
  (`access_denied`, `expired_token`, unknown error), and the guarantee that neither the device
  code nor the access token appears in anything handed back to the caller.
- `DeviceFlowDeps` in `backend/src/github.ts`: optional `fetchFn` / `now` / `connect` seams on
  `deviceFlowStart` and `deviceFlowPoll`, mirroring the injected-reader pattern already used by
  `detectLfsPatterns`. Production callers pass nothing and keep the real global fetch, real clock
  and real `connectGitHub`, so runtime behaviour is unchanged.

### Fixed
- `backend/src/github.ts`: an authorized poll no longer clears `deviceFlowSession` *before*
  `connectGitHub()` resolves. Previously a failure while identifying the user (network blip, rate
  limit) discarded both the session and an access token GitHub had already granted, forcing the
  user to restart authorization from scratch. The session is now dropped only after the exchange
  succeeds, so the poll can simply be retried.
- `slow_down` recomputes `nextPollAt` from the injected clock rather than a second `Date.now()`
  call, removing a small drift between the reserved slot and the widened interval.

### Verified
- `npm test`: 44/44 passed (29 existing + 15 Device Flow tests).
- `npm run build`: backend TypeScript and frontend TypeScript/Vite production build passed.
- Mutation check: removing the pre-await slot reservation, restoring the old session-clearing
  order, neutralising the `slow_down` widening, and ignoring the local expiry window were each
  caught by a failing test.
- No credentialed or network calls are involved; real GitHub Device Flow verification remains a
  user task (MULAI.md §7.5).

---

## Secret Scanner Test Hardening — 2026-08-02

### Added
- `backend/test/secrets.test.ts`: 7 synthetic-fixture Node tests covering every advertised content and filename pattern, quoted/nested/CRLF/minified inputs, placeholder suppression, binary and ignored-directory skipping, symlink scope containment, redaction, grouping, and conservative `.gitignore` inference.

### Fixed
- `backend/src/secrets.ts`: scans `.env` files instead of silently ignoring them, skips symbolic links so a scan cannot leave its requested folder, suppresses only well-known template placeholders, and returns no generated `.gitignore` for an empty/unrecognised folder.

### Verified
- `npm test`: 29/29 passed (22 existing + 7 secret-scanner tests).
- `npm run build`: backend TypeScript and frontend TypeScript/Vite production build passed.

---

## Security: Bootstrap & Origin Trust + CI — 2026-08-02

### Added
- `backend/src/security.ts`: pure, server-free origin/bootstrap policy — `parseAllowedOrigins`, `normalizeOrigin`, `isOriginAllowed`, `isLoopbackAddress`, `evaluateBootstrapRequest`, `tokensMatch`, `isTruthyEnv`, `createBootstrapRejectionLogger`.
- `backend/test/security.test.ts`: 17 tests over the allow-list, loopback detection, the bootstrap decision (dev page, address bar, `localhost:9999` attack, `cross-site`, non-loopback peer, `ELOS_TRUST_REMOTE_BOOTSTRAP`), constant-time token comparison, and rejection-log de-duplication.
- `.github/workflows/ci.yml`: `npm ci` → `npm test` → `npm run build` on push to `main` and on pull requests, Node 20.x/22.x matrix, `permissions: contents: read`, npm cache, install with `--ignore-scripts` (the root `postinstall` downloads Playwright Chromium, which CI does not need).
- Committed a root `package-lock.json` (lockfileVersion 3, 268 packages, all platform-specific optional variants including win32 recorded). Without it `actions/setup-node`'s npm cache fails outright and CI would resolve fresh semver ranges on every run. Verified `npm ci --ignore-scripts` reproduces the tree and keeps tests and build green.
- `ELOS_TRUST_REMOTE_BOOTSTRAP` env escape hatch for the documented LAN scenario; `ELOS_FRONTEND_ORIGIN` now accepts a comma-separated list.
- Frontend bootstrap status (`getBootstrapStatus()`) plus a dismissible notice, in English and Indonesian, explaining a 403 or an unreachable backend instead of leaving the app silently broken.

### Changed
- The origin allow-list is derived from one `FRONTEND_PORT` constant (`localhost`, `127.0.0.1`, `[::1]` on 3105) and is applied identically to CORS, the REST gate and the Socket.IO handshake.
- `GET /api/health/bootstrap` is still unauthenticated but now requires a loopback peer, an acceptable `Sec-Fetch-Site` (`same-origin`/`none`/absent) and an allow-listed `Origin`. Rejections return a generic `403 { error: 'Bootstrap not permitted' }`; the reason is logged server-side once per reason+origin pair.
- Successful bootstrap responses set `Cache-Control: no-store`, `Pragma: no-cache` and `Vary: Origin, Sec-Fetch-Site`, and no longer include `origins` (nothing in `frontend/` read it).
- Session-token comparisons in the REST gate and socket handshake use `crypto.timingSafeEqual` behind a length guard instead of `!==`.
- `frontend/vite.config.ts` sets `strictPort: true` for `server` and `preview` from a named `FRONTEND_PORT` constant, so a busy port fails loudly instead of drifting to an untrusted origin.

### Fixed
- Any loopback origin on any port (`LOOPBACK_ORIGIN`) was accepted, so a page on any other local port could read `/api/health/bootstrap`, take the process session token, and drive the full REST + Socket.IO surface — including shell execution. The rule is gone; `:5173` is no longer trusted either.

### Verified
- `npm test`: 22/22 passed (5 pre-existing + 17 new).
- `npm run build`: backend TypeScript and frontend TypeScript/Vite production build passed.
- Bootstrap gate exercised over real HTTP: legitimate dev page, address bar and curl → `200` with `no-store`; `localhost:9999`, `evil.com` and `localhost:5173` → `403` with a generic body.
- `grep -rn SESSION_TOKEN backend/src frontend/src`: four hits — generation, two constant-time comparisons, and the bootstrap response body. No token in any log line or error message.
- No live network or GitHub calls.

---

## Docs Consolidation — 2026-08-02

### Changed
- `MULAI.md` is now the single onboarding document: it merges the handoff content (architecture, run/verify steps, auth model, GitHub/Device Flow/LFS behavior, known risks, prioritized next work) with the existing project standards, workflow rules, and principles. A new "LANGSUNG KERJAKAN INI" section states exactly what a new session must do first.

### Removed
- Deleted `HANDOFF.md`. Its content lives in `MULAI.md` so there is only one file to read at the start of a session.

---

## Build Repair + Hardening — 2026-08-02

### Added
- Restored the missing backend Agent, GitHub Device Flow/LFS/generated-gitignore, secrets, and frontend API-bootstrap contracts required by existing callers on `main`.
- Added focused Node tests for conversation repair and Git attributes detection/matching, wired through `npm test`.
- Added `HANDOFF.md` with current architecture, run instructions, security model, limitations, and next work. (Later merged into `MULAI.md` — see Docs Consolidation above.)

### Changed
- Device Flow now uses opaque flow IDs, rejects stale polls, enforces polling intervals server-side, applies GitHub's five-second `slow_down`, and reschedules/cleans up the browser timer safely.
- All browser-facing GitHub authentication responses use a token-free public shape.
- Ordered LFS filter cancellation and common Git-attributes path patterns are handled by the backend, which supplies per-file `isLfs`; LFS pointers are shown unchanged in a read-only editor with a separate warning.
- API bootstrap limits token injection to same-origin `/api/*` fetches, accepts strings/absolute URLs/`Request` objects, leaves Vite/HMR traffic alone, and fails soft while the backend is unavailable.

### Fixed
- Conversation repair preserves valid multimodal content arrays and assistant `content: null` while removing only broken tool-call/result linkage.
- Aborting an LLM request interrupts retry backoff immediately.
- Generated `.gitignore` content is added only if the file is truly absent and not already collected; `includeGitignore: false` behavior remains intact.
- Restored baseline `frontend/index.html` and `frontend/vite.config.ts`, including the favicon link.

### Verified
- `npm test`: 5/5 focused tests passed.
- `npm run build`: backend TypeScript and frontend TypeScript/Vite production build passed.
- No live GitHub calls, branches, pushes, or PRs were made.

---

## GitHub Integration (Phase 3) — 2026-07-31: branch management, pull, history, PR, conflict resolve

### Added
- **Branch selector** — dropdown di header (tombol `⎇ branch ▾`): list semua branch, klik → switch branch (reload tree + staging per branch). (U29, U30)
- **Create branch** — via CommitModal "Create new branch" (U25, U31): commit ke branch baru, lalu bisa Create PR.
- **Pull latest** — tombol `↓ Pull` di header: update `baseCommitSha` untuk file yang tidak di-stage, reload tree, indikasi perubahan. (U27)
- **Commit History** — `HistoryModal.tsx`: list commit (SHA pendek, message, author, avatar, waktu), paginated, klik → buka di github.com. Tombol "Create PR". (U39)
- **Create Pull Request** — `CreatePRModal.tsx`: dari branch aktif → pilih base branch, title (default commit message), body. (U40)
- **Conflict resolve UI** — di CommitModal: kalau commit gagal karena conflict, tampilkan per-file opsi **Keep mine** (overwrite remote, refresh baseSha) / **Keep theirs** (discard local edit). (U28, E6)
- **Endpoint baru** — `GET /commits`, `POST /branches`, `DELETE /branches/:branch`, `POST /pull`, `POST /pulls`, `POST /conflict/keep-mine`, `POST /conflict/keep-theirs`.

### Changed
- `backend/src/github.ts` — +7 fungsi Phase 3: `getCommitHistory`, `createBranch`, `deleteBranch`, `pullLatest`, `createPullRequest`, `resolveConflictKeepMine`, `resolveConflictKeepTheirs`.
- `backend/src/index.ts` — +7 REST route Phase 3.
- `frontend/src/App.tsx` — branch dropdown + tombol Pull/History/PR di header; fungsi `loadBranches`, `switchBranch`, `pullRemote`, `loadStagingCount`.
- `frontend/src/components/CommitModal.tsx` — conflict resolve UI (keep mine/theirs), disable commit saat conflict belum resolve.
- `frontend/src/components/HistoryModal.tsx` — **baru**.
- `frontend/src/components/CreatePRModal.tsx` — **baru**.
- `frontend/src/styles.css` — +100 baris CSS (branch menu, history list, PR modal, conflict box).

### Tested
- Semua route Phase 3 merespons "Not connected" dengan benar tanpa auth (kecuali keep-mine yang butuh staged content — sudah diperbaiki untuk cek auth dulu).
- Full build kedua package tanpa error.

### Known (Phase 4)
- Device Flow OAuth (U36).
- Search repos (U9), open by owner/repo manual (U10) — sebagian ada.
- Large file via Blob API (E4), binary preview (E8), Git LFS detection + banner (E16).

---

## GitHub Integration (Phase 2) — 2026-07-31: push local → repo baru + secret scan

### Added
- **Secret Scan (U38, E15)** — `backend/src/secrets.ts`: scan lokal (tanpa API call) sebelum push. Deteksi berbasis nama file (`.env`, `credentials.json`, `*.pem`, `*.key`, `id_rsa`, `.npmrc`, `.netrc`, serviceAccount) + berbasis isi (GitHub PAT `ghp_`/`github_pat_`, `sk-`, AWS `AKIA`, Google `AIza`, PEM private key, variabel secret-ish). Respect `.gitignore` via library `ignore`. Hasil dikelompokkan per file.
- **Push Local → Repo Baru (U16–U20)** — `pushLocalToGitHub()` di `github.ts`: create repo (jika belum ada) → kumpulkan file (respect `.gitignore` + exclude) → create blobs → build tree → initial commit → create branch ref. Progress callback.
- **PushToGitHubModal.tsx** — modal dari header untuk local workspace: nama repo, deskripsi, public/private, branch, hasil secret scan dengan checkbox exclude per file, warning khusus "repo public + temuan", konfirmasi risiko eksplisit. Setelah push → workspace otomatis jadi GitHub-linked.
- **Endpoint baru** — `POST /api/github/scan-secrets`, `POST /api/github/push-local`.

### Changed
- `backend/src/github.ts` — `pushLocalToGitHub` (create repo + upload semua file dalam 1 commit via Tree API).
- `backend/src/index.ts` — import `scanSecrets`/`groupFindings`/`pushLocalToGitHub`, 2 route baru.
- `frontend/src/App.tsx` — tombol "⬆️ Push to GitHub" di header untuk local workspace; `onPushed` mengubah workspace jadi GitHub-linked.
- `frontend/src/styles.css` — +120 baris CSS push modal (secret findings, visibility, warning).

### Tested
- Secret scan mendeteksi: GitHub PAT, AWS key, secret-var, credentials.json, id_rsa, PEM block. `.env` benar di-exclude karena `.gitignore`.
- `POST /api/github/push-local` tanpa auth → error jelas "Not connected".

### Known (Phase 3+)
- Branch selector / pull / conflict resolve UI.
- Device Flow OAuth (U36).
- Git LFS detection + banner (E16), large file via Blob API (E4).

---

## GitHub Integration (Phase 1) — 2026-07-31: connect, browse, edit, staging, commit via Tree API

### Added
- **GitHub Connect** — PAT authentication (classic + fine-grained detection), persist ke `~/.elosagent/github.json`. Status endpoint + rate limit tracking.
- **Repo Browser** — `GitHubConnect.tsx` modal: list repos (search, pagination), pilih repo → buka sebagai workspace tab. Bisa manual `owner/repo`.
- **Remote Workspace Type** — workspace bisa `local` atau `github`. GitHub workspace pakai format `owner/repo @ branch` di backend.
- **File Tree via GitHub API** — recursive tree + fallback lazy-load kalau `truncated: true` (E12). Read file via Contents API (base64 decode, binary detect).
- **Staging Buffer (persisted)** — `~/.elosagent/staging/{owner}--{repo}--{branch}.json`. Menyimpan `baseSha` + `baseCommitSha` untuk conflict detection. Edit masuk staging, BUKAN auto-commit.
- **Commit & Push** — `CommitModal.tsx`: list changed files (A/M/D/R), commit message, opsi create new branch. Commit via **Git Tree API** (batch, atomic: blobs → tree → commit → update ref). Conflict detection sebelum commit.
- **Agent Tools untuk GitHub** — `read_file`, `write_file`, `edit_file`, `glob`, `grep`, `list_dir` bekerja via GitHub API + staging buffer. Memory tools dialihkan ke global vault `~/.elosagent/memory`.
- **ETag conditional request caching** — 304 tidak menghitung rate limit. Cache di `~/.elosagent/cache/etag.json`.
- **Header GitHub actions** — tab workspace menampilkan badge branch (`main`) + indikator `● N changed`. Tombol "Commit & Push" untuk GitHub workspace.

### Changed
- `backend/src/github.ts` — **baru** (1087 baris): auth, HTTP layer, repo ops, staging, commit, conflict detection, tool adapters.
- `backend/src/index.ts` — +15 REST endpoints `/api/github/*`, +3 staging endpoints, import github module.
- `backend/src/tools.ts` — `executeTool` routing GitHub workspace → adapters. Guard untuk run_command/checkpoint/learning.
- `backend/src/agent.ts` — skip checkpoint/onboarding untuk GitHub workspace (no local fs).
- `frontend/src/App.tsx` — `WorkspaceState.type`, GitHub workspace handler, backend path format, polling staging count, restore dari localStorage (`gh:owner/repo@branch`).
- `frontend/src/components/GitHubConnect.tsx` — **baru**: connect + repo browser modal.
- `frontend/src/components/CommitModal.tsx` — **baru**: commit & push modal.
- `frontend/src/components/WorkspaceSelect.tsx` — tombol "🐙 Open GitHub Repository".
- `frontend/src/styles.css` — +200 baris CSS GitHub (modal, repo list, badges, commit modal).
- Dependencies: `octokit` (backend), `ignore` (backend — untuk Phase 2 push-local).

### Fixed
- ESM `require` di commit route → pakai `writeStaging` yang sudah ada.
- Type narrowing di `githubToolListDir`.

### Known (Phase 2+)
- Push local workspace ke repo baru (U16–U20) — `ignore` sudah terinstall, tinggal implement.
- Secret scan sebelum push (U38) — wajib sebelum push-local rilis.
- Diff view untuk changed files (U22).
- Branch selector / pull / conflict resolve UI (Phase 3).
- Device Flow OAuth (U36, Phase 4).

---

## System Notification + Error Fix — 2026-07-31: Harness messages separated from chat stream

### Fixed — CRITICAL
- **`[Harness]` mixed into chat response** — Backend sent `[Harness] Checkpoint...` via `onToken` (stream), so it got appended to the assistant's text response instead of rendering as a system notification. **Fix:** New `onSystemNotification` event in `AgentEvents`. All `[Harness]`, `[System]` messages now sent via dedicated `chat:system-notification` socket event → rendered as separate system notification badges (monospace font, colored badge).
- **Error + response mixed in 1 bubble** — When agent partially responded then errored (e.g. "305 Service Unavailable"), the error added a NEW message instead of marking the in-flight one. Result: partial response visible with no error indicator, plus duplicate error bubble. **Fix:** `onError` handler now checks for in-flight assistant message and marks IT as errored.

### Changed
- `backend/agent.ts` — `AgentEvents.onSystemNotification` callback; all 5 `events.onToken('[Harness]...')` calls replaced with `events.onSystemNotification(type, text)`
- `backend/index.ts` — emit `chat:system-notification` event
- `ChatPanel.tsx` — handler for `chat:system-notification`; `onError` marks in-flight message instead of adding duplicate

---

## UI Polish + Bugfix — 2026-07-31: chat bubble redesign + tools panel fix

### Fixed
- **Tools tab tidak auto-open** — `handleToolsRunning` pakai `useCallback([])` dengan deps kosong → capture stale `activeWsId` (kosong saat mount), jadi `setActiveTab('tools')` tidak update workspace manapun. Fix: functional update `setWorkspaces(prev => ...)` + `activeWsId` di deps.
- **Tombol "Lihat" tidak bisa diklik** — click handler di seluruh `working-bar`, tapi `working-progress-fill` (animasi absolute) menutupi area klik. Fix: jadikan `<button>` sendiri dengan pill style.

### Changed — Chat bubble minimalist premium
- **User bubble**: background putih bersih, border tipis + accent **coral kanan** (3px), corner `14px 4px 14px 14px`, label "You" coral
- **Assistant bubble**: background cream tint (#fdfbf5), border tipis + accent **gold kiri** (3px), corner `4px 14px 14px 14px`, label "Agent" gold
- Shadow super tipis (`rgba(30,61,89,0.06)`) — clean, tidak berat
- Hapus override navy-specific styles (`.chat-msg.user .inline-code`, `.chat-model-tag`) karena bg sudah putih
- **Port frontend** `6464` → `3105` (ELOS)

---

## GUI Stress Test Round 3 — 2026-07-31: 13 new issues, 8 fixed (workspace persistence + explore)

### Fixed — CRITICAL/HIGH
- **R3#C** `backend/index.ts` — Explore abort stale-null: switching workspace mid-explore nulled the NEW controller's ref → stop button no-op. Fix: capture `const ac`, only null if `exploreAbort === ac`; tag events with workspace.
- **R3#D** `backend/explore.ts` — Symlink infinite loop + `statSync` aborting whole directory. Fix: skip `isSymbolicLink()`, `visited` set, per-file try/catch, MAX_FILES 10k cap, abort check per entry.
- **R3#G** `ExplorePanel.tsx` — XSS via README/file content in `dangerouslySetInnerHTML`. Fix: HTML-escape `<>&` before markdown transform.
- **R3#A** `session.ts` + `index.ts` — Stale/deleted workspace paths restored as ghost tabs. Fix: `existsSync` filter in `loadSession` + `GET /api/session`.
- **R3#B/E** `App.tsx` — Session save race: restore triggered save with stale `activeWsId=''` wiping active tab; `setTimeout(100)` for setActiveWsId caused transient bad writes. Fix: `savedKeyRef` dedup, `initRef` gate saves until restore done, set active synchronously.
- **R3#C2** `ExplorePanel.tsx` — Explore result rendered in wrong workspace after switch. Fix: tag events with `workspace`, ignore mismatches.

### Added
- **Workspace persistence 2-layer** — `localStorage` + backend `~/.elosagent/session.json`. Tabs survive browser close AND browser change.
- **Session endpoints** — `GET/POST /api/session` (`session.ts`).

### Known (not fixed)
- **R3#D3** Sync recursive scan blocks event loop on huge repos (progress can't emit mid-scan).
- Session save write amplification reduced but not fully debounced.

---

## GUI Stress Test Round 2 — 2026-07-31: 15 new issues found, 7 fixed

### Fixed — CRITICAL/HIGH (4)
- **R2#1+#12** `backend/index.ts` + `App.tsx` — Race: `chat:set-workspace` fired before ChatPanel remounts → history lost. Fix: backend auto-emit `chat:history` + `tools:history` on workspace switch; frontend delay emit 50ms.
- **R2#5** `App.tsx` — `diffs` state global (not per-workspace) → wrong diffs shown after switch. Fix: moved into `WorkspaceState`.
- **R2#3** `ChatPanel.tsx` — Session switch while agent running → tokens go to wrong session. Fix: disable `switchSession` when `waiting`.
- **R2#7** `App.tsx` — `handleFileChanged` stale closure for `selectedFile`. Fix: `activeWsId` added to deps.

### Fixed — MEDIUM (3)
- **R2#8** `ChatPanel.tsx` — `tools:save` fired every render (N² network). Fix: `useMemo` + count guard.
- **Cleanup** — Removed unused `ToolPill`, `shortToolName`, `toolIcon` from ChatPanel (tool pills removed from chat by design).
- **R2#6** `App.tsx` — `fileSnapshotsRef` global not per-workspace. Documented — keyed by full path so cross-workspace collision unlikely in practice.

### Known (not fixed)
- **R2#2** Global `workspacePath` shared across sockets (REST endpoints). Needs per-request workspace param.
- **R2#9** `chat:stop` no backend handler — agent keeps running after stop.
- **R2#10** Memory read/delete path traversal on Windows case sensitivity.
- **R2#15** `stopAllServers()` kills all servers on any disconnect.

---

## GUI Stress Test + Bugfix — 2026-07-31: 34 issues audited, 10 fixed

### Audit Summary
Full stress test oleh UX/UI auditor: 34 masalah ditemukan (4 CRITICAL, 6 HIGH, 10 MEDIUM, 14 LOW).

### Fixed — CRITICAL (4)
- **#1** `backend/index.ts` — `statSync(dir).isDirectory` missing `()` → file write gagal buat parent directory. Fix: `isDirectory()` + `existsSync` guard.
- **#2** `App.tsx` — Workspace close pakai stale `workspaces` array. Fix: compute remaining inside `setWorkspaces(prev => ...)`.
- **#3** `ChatPanel.tsx` — Socket event handlers stale closure `activeSessionId` → token/tools masuk ke session yang salah saat switch. Fix: `activeSessionRef` ref pattern.
- **#4** `ChatPanel.tsx` — `removeSession` baca stale `sessions`. Fix: compute new active ID inside `setSessions` callback.

### Fixed — HIGH/MEDIUM (6)
- **#15** `EditorPanel.tsx` — Ctrl+S Monaco command stale closure → save content lama. Fix: `saveRef.current` pattern.
- **#16** `ChatPanel.tsx` — Auto-scroll button di atas messages (tidak terlihat). Fix: pindah ke setelah `bottomRef`.
- **#18** `ChatPanel.tsx` — Table cell split `|` hasilkan empty strings. Fix: `.filter(c => c !== '')`.
- **#21** `styles.css` — `.btn-stop` + `@keyframes stop-pulse` duplikat (2 definisi). Fix: hapus duplikat lama.
- **#23** `DiffEditorPanel.tsx` — Unused variable `maxLen`. Fix: hapus.
- **Port** — Frontend `5173` → `6464`, backend `3001` → `7676` (custom ports).

### Known Issues (belum fix, low priority)
- **#24-28** Accessibility: missing `aria-label`, no keyboard nav file tree, no focus trap modal
- **#29** No mobile responsive breakpoints
- **#31** Choice button false positives (numbered list + `?`)
- **#34** `chat:stop` tidak stop agent di backend (frontend-only stop)

---

## UI Enhancement Batch — 2026-07-31: UI Redesign + Multiple Sessions + Tools Panel

### Added
- **Multiple chat sessions** — Tab bar di chat panel (Chat 1, Chat 2, +). Switch antar session, ✕ untuk tutup.
- **ToolsPanel** (`frontend/src/components/ToolsPanel.tsx`) — Activity log real-time di panel kanan (tab 🔧 Tools). Setiap tool call: ikon + nama + status + detail collapsed.
- **DiffEditorPanel** (`frontend/src/components/DiffEditorPanel.tsx`) — Diff view highlight +1/-1 baris saat edit file.
- **Pill-style tool calls** — Tool calls di chat jadi collapsed pill (ikon + nama singkat + status). Klik untuk expand detail Input/Output. Running ada animasi.
- **Auto-scroll control** — Deteksi scroll manual ke atas → mati. Tombol "↓ Auto-scroll" muncul.
- **Chat persistence** — Konversasi tersimpan di `.webide/chat/conversation.json`. Restore otomatis saat konek ulang.
- **Clear chat** — Tombol 🗑 clear session, ✕✕ reset semua session.
- **System notification strip tag** — `[Harness]` dll tidak diulang di text karena badge sudah tampil.
- **Sidebar toggle** — Tombol ✕ di header sidebar, floating ☰ saat collapsed.
- **Workspace toggle** — Tombol ✕ di tab bar, floating ▣ saat collapsed.
- **Project explorer style** — Chevron ▾/▸, icon per ekstensi file, selected highlight, dark navy sidebar.
- **Auto-uncollapse panel kanan** — Saat klik file di explorer, panel kanan otomatis terbuka.

### Changed
- **UI redesign** ala prototype (`elos_prototype.html`):
  - Top bar navy solid + gold border
  - Sidebar dark navy (`--navy-dark`)
  - Chat bubble putih solid (border-radius 4px/20px)
  - Chat avatar persegi (border-radius 9px)
  - Input bar white rounded di cream wrap
  - Right panel white tab bar + cream content
  - Icon logo ⚡ + ElosAgent
  - Status dot gold dengan glow
- **ChatPanel rewrite** — Session-based state, tool calls via callback ke parent, system notification detection.
- **System notification font** — `JetBrains Mono` monospace (beda dengan chat text Inter).

### Fixed
- **File read error 500** — Path resolution case-insensitive untuk Windows, binary file filter (`.pyc` dll), `__pycache__` skip, file not found check.
- **"Lanjutkan" setelah stop** — Pakai `chat:edit` (truncate history + regenerate), bukan ngulang dari awal.
- **Tool call card default collapsed** — Input & Output `<details>` tanpa `open`.
- **Scroll paksa** — Auto-scroll mati saat user scroll ke atas.

## Research — 2026-07-29: R4/R5/R6 + Roadmap M7-M11

### Added to RESEARCH.md (v3)
- **R4 code-review-graph** — tree-sitter repo map, blast-radius, 82x hemat token
- **R5 mattpocock/skills** — sistem skills 2-tier invocation, progressive disclosure, router
- **R6 ai-agent-book** — KV-cache discipline, dual-loop learning system, circuit breaker
- Checklist §4 update: tandai M0-M6 selesai + CI-14..CI-24 baru

### Roadmap berikutnya (DECISIONS.md)
- M7 KV-cache discipline (prioritas #1 — dampak terbesar)
- M8 Skills 2-tier
- M9 CONTEXT.md + instant syntax feedback
- M10 tree-sitter repo map (ADAPTIF — auto-decide project besar/kecil)
- M11 learning system (dual-loop)

---

## Stress-test S13–S15 — 2026-07-30: Ronde 3 (subagent, skill, test-tampering)

| Test | Use case | Hasil |
|---|---|---|
| S13 | Subagent eksplorasi (13-file auth) | ✅ 7/7, context bersih |
| S14 | Skill auto-invocation | ⚠️ opsional (user-invocable ✅) |
| S15 | Bug kausal lintas-file | ⚠️→**fix PENTING** (test-tampering) |

### Fix — Anti test-tampering (`tools.ts`)
- **S15 temuan serius:** agent bisa MEMALSUKAN test (ubah assert agar lolos) alih-alih fix kode.
- `isTestFile()` deteksi `*.test.*`/`*.spec.*`/`__tests__/`/`tests/`/`check.*`; write/edit file test → peringatan keras "tests = spec, jangan ubah agar lolos, fix source". Selaras R7 (SkillOpt: test di luar scope editable).
- Setelah fix: agent fix akar saja, test utuh, lolos JUJUR.

### Perubahan lain
- `skills.ts`: registry wording dilonggarkan (skill = referensi opsional, tak over-promise auto-invoke).

---

## Stress-test S9–S12 — 2026-07-30: Ronde 2 (judgment + edge cases) + 4 fix

| Test | Use case | Hasil |
|---|---|---|
| S9 | Instruksi ambigu (2 port) | ✅ judgment+transparan |
| S10 | Dependency 404 gagal | ⚠️→fix (timeout kill) |
| S11 | File raksasa (1500 baris) | ⚠️→fix (ranged read, −54% token) |
| S12 | Konflik user vs CONTEXT | ⚠️→fix (flag konflik) |

### Fixes
- **S10** `tools.ts`: `run_command` timeout → `killSignal SIGKILL` + `taskkill /T` proses tree + pesan "jangan retry command timeout, diagnosa dulu" (cegah proses npm menumpuk).
- **S11** `tools.ts`: `read_file` file besar (>400 baris) → head + nudge grep; param **offset/limit** untuk ranged read (hemat token; agent grep→ranged bukan dump).
- **S12** `agent.ts`: header CONTEXT.md di tail → instruksi "follow conventions; kalau user minta yg konflik, comply TAPI flag + sarankan alternatif" (konvensi project di-enforce, bukan diharap agent ingat).

---

## Stress-test S1–S8 — 2026-07-30: Harness diverifikasi via use-case nyata (STRESSTEST.md)

8 skenario stress-test terstruktur. Hasil: **semua lolos**, 2 menemukan+memperbaiki kelemahan nyata.

| Test | Use case | Hasil |
|---|---|---|
| S1 | Bangun dari nol (calc/todo + test) | ✅ |
| S2 | Refactor lintas-file + jebakan partial-match | ✅ presisi (sendAll/resend utuh) |
| S3 | Checkpoint→break→rollback + block `rm -rf` | ✅ safety net M16 terbukti |
| S4 | Task panjang → compaction nyata (@stately rule survive) | ⚠️→fix (token-trigger + guard) |
| S5 | Load project existing (monorepo) | ⚠️→fix (stack scan + directive) |
| S6 | Tambah fitur ke app existing tanpa regresi | ✅ no regresi |
| S7 | Web app: server+browser debug (updateDisplay) | ✅ full E2E, no leak |
| S8 | Debug bug tersembunyi (off-by-one) | ✅ akar bukan gejala, test tak diubah |

**Pola sukses harness:** grep→baca→edit berkonteks (cegah over-replace), verification loop (jalankan), checkpoint (undo), tool gating (enable_tools sesuai task). Semua diverifikasi INDEPENDEN.

---

## Stress-test S4 — 2026-07-30: Compaction hardening (token-trigger + guard)

Dari STRESSTEST.md S4 (task panjang nyata, rule @stately harus survive compaction):

### Fixed — `agent.ts`
- **Token-based compaction trigger**: dulu cuma char-estimate (48k) yang hampir tak tercapai di coding nyata (P3 menjaga conversation ramping). Sekarang trigger utama = **prompt tokens nyata** (dari usage M14, `COMPACT_TOKEN_BUDGET=24000`, env-configurable) + fallback char. `lastPromptTokens` ditangkap dari usage, reset saat compaction/session.
- **Once-per-turn guard** (`compactedThisTurn`): compaction max 1× per user turn — cegah runaway (budget rendah dulu bisa fire tiap loop → stall).

### Verifikasi
- Rule @stately SURVIVE compaction (11 occurrence, 4 file) meski di-compact di tengah kerja ✅
- Handoff memory tersimpan tiap compaction ✅; guard cegah runaway ✅
- Temuan positif: compaction memang jarang perlu karena P3 (tool-result summarization) sudah efektif

---

## M17 — 2026-07-30: Project Onboarding (load project existing)

### Context
- Studi kasus: load project EXISTING → agent buta, eksplor ulang tiap sesi (boros). opencode onboard sekali.

### Added — `backend/src/onboard.ts`
- `isExistingProject()` — deteksi via manifest (package.json/pyproject/go.mod/.git/…) atau ≥5 file kode
- `buildStarterBrief()` — deteksi stack dari package.json (React/Express/Vite/socket.io/…), scripts, README excerpt (NO LLM)
- `hasContext()`

### Changed
- `index.ts` `workspace/open`: existing project + belum ada CONTEXT.md → tulis starter brief otomatis (instan, nol token); return `onboarded` flag
- `agent.ts`: onboarding directive di runtime tail pesan pertama (flag-gated `.webide/.onboarded`) → agent enrich brief sekali; `update_context` strip marker auto-gen

### Verifikasi
- Open existing project → starter brief (stack terdeteksi benar + scripts + README) instan ✅
- E2E sesi 1: agent onboard + temukan bug (start script salah) ✅
- E2E sesi 2 (fresh): agent jawab dari brief TANPA eksplor ulang (1 tool vs 6+) ✅
- Flag cegah re-onboard ✅; typecheck ✅

### Backend files: 13 (+onboard)

### Dogfooding fixes (load repo ElosAgent sendiri)
- **Fix 1 — stack monorepo**: `collectFromPkg` scan sub-package.json (backend/frontend/packages/apps) → stack lengkap (dulu cuma "TypeScript" → kini "TypeScript, Express, socket.io, Playwright, ESM, React, Vite" + label workspaces)
- **Fix 2 — directive realistis**: hapus "MUST update_context" (model sering abaikan + over-explore/timeout). Starter brief (gratis) jadi fondasi; explore secukupnya; update_context opsional
- Pelajaran: directive keras tak jamin kepatuhan model → desain yang tak bergantung kepatuhan

---

## M16 — 2026-07-30: Safety Net (checkpoint/rollback + command approval) — R10

### Context
- Survey ekosistem (R10: awesome-harness-engineering, topik ai-coding-agent/agent-memory) → celah = safety net dasar, bukan fitur canggih.

### Added — `backend/src/checkpoint.ts`
- Isolated git snapshot repo (`.webide/.checkpoints.git`) — TAK sentuh git user
- `createCheckpoint`, `listCheckpoints`, `rollbackTo`, `ensureCheckpointRepo`
- Auto-checkpoint di awal tiap turn runAgent (selalu ada titik pulih)

### Added — Tools (3, grup core)
- `checkpoint(label)`, `rollback(hash)` (snapshot dulu → undoable), `list_checkpoints`

### Added — Command approval (`tools.ts`)
- `DANGEROUS_PATTERNS`: rm -rf, del /s, format, force push, reset --hard, sudo, dd, fork bomb, npm publish
- `run_command` blokir sampai agent jelaskan + retry `confirmed:true`; param `confirmed` ditambah

### Changed
- SYSTEM_PROMPT: seksi Safety (checkpoint/rollback + destructive command policy)

### Verifikasi
- Unit: modify→rollback (file restored, file baru terhapus, untracked bersih) ✅
- E2E: `rm -rf .` diblokir, important.txt selamat ✅; rollback "version two BROKEN"→v1→"version one" ✅
- Typecheck ✅

### Total tools: 37 (+checkpoint, +rollback, +list_checkpoints)

---

## M15 — 2026-07-30: Process Lifecycle (server tools) — fix kebocoran dari dogfooding

### Context
- Uji beban besar (Express REST API) sukses 20/20 smoke test, TAPI ungkap bug: `run_command background:true` (detached+unref) → 15 node.exe bocor, tak bisa di-kill; agent hang di server blocking.

### Added — `backend/src/servers.ts`
- Registry proses background: PID + log capture + kill-tree
- `startServer`/`stopServer`/`listServers`/`getServerLog`/`stopAllServers`/`hookProcessCleanup`

### Added — Tools (3, grup core)
- `start_server(name, command)` — spawn tracked, capture logs, return segera
- `check_server(name?)` — list servers / baca log tail
- `stop_server(name)` — kill process tree (Windows taskkill /T, Unix group)

### Changed
- `run_command`: hapus `background` bocor → route ke start_server (legacy safety); deskripsi arahkan server ke start_server
- `index.ts`: `stopAllServers()` on disconnect + `hookProcessCleanup()` on startup (SIGINT/SIGTERM/exit)
- SYSTEM_PROMPT: seksi long-running processes + browser testing pakai start_server

### Verifikasi
- E2E: start→check(log "UP on 4611")→stop ✅; no leak (port bebas) ✅
- Auto-cleanup: server ditinggal jalan → disconnect → harness bunuh otomatis ✅
- Typecheck ✅

### Total tools: 34 (+start_server, +check_server, +stop_server)

---

## M14 — 2026-07-30: Token Optimization (usage display + tool gating)

### Context
- Dogfooding (todo CLI + calc module) → ukur token PERTAMA KALI: overhead ~4.320/turn, 77% dari 30 tool defs.

### P1 — Usage display
- `agent.ts`: `stream_options.include_usage` → tangkap usage → `onUsage` event → `TokenUsage` (prompt/completion/cacheHit/sessionTotal)
- `index.ts`: emit `chat:usage`
- `ChatPanel.tsx`: bar token/turn + in/out + cache + session total; CSS `.chat-usage`
- Session token counter reset di `resetToolCallCount`

### P2 — Tool gating (lazy-load tools)
- `tools.ts`: `TOOL_GROUPS` (core 8 always-on + lazy: memory/browser/repomap/learning/agents), `getActiveToolDefinitions()`, `toolGroupsHint()`, `groupForTool()`, meta-tool `enable_tools`
- `agent.ts`: kirim hanya core + grup ter-enable; `enabledGroups` persist per-conversation; hint di runtime tail; safety-net auto-enable
- SYSTEM_PROMPT: seksi tool groups

### Hasil ukur (bukti)
- all-30 tools = 4.293 tok → core-gated = 2.089 tok → **hemat 2.204 tok/turn (51% prompt)**
- E2E: calc+test task pakai core saja (2.351 tok, 31s, 5/5 test lolos, verifikasi independen ✅); task memory → agent enable_tools lalu sukses ✅

### Total tools: 31 (+enable_tools); default aktif per-turn: 9 (8 core + enable_tools)

---

## M13 — 2026-07-30: Learning UI panel + riset mem0 (R9)

### Added — `frontend/src/components/LearningPanel.tsx`
- Tab **Learning** di workspace kanan (Preview/Code/Memory/Learning)
- **Pending candidates**: approve ✓ / reject ✕ (validation gate via klik, bukan REST manual)
- **Active instincts**: list + tombol Retire (bounded delete)
- **Correction evidence**: read-only (10 terbaru)
- Tombol **Consolidate → best_skill.md**
- Konsumsi endpoint M11/M11b/M12 yang sudah ada; CSS `.learning-*`

### Studied — R9 mem0 (`mem0ai/mem0`, 62k⭐)
- Semantic memory layer (LLM auto-ekstrak fakta, vector store, multi-signal retrieval)
- TAK adopsi penuh (butuh vector DB + embedding → langgar NO-DB/zero-deps/self-host)
- Ide diambil (kandidat enhancement): multi-signal retrieval scoring untuk search_memory (keyword+BM25-lite, tanpa vector DB)

### Verifikasi
- Frontend typecheck + vite build ✅
- 3 endpoint yang panel pakai (candidates/instincts/evidence) OK ✅

---

## M12 — 2026-07-30: Harness Integration (A–E) — fitur saling dukung

### A — Compaction sejati (`agent.ts`) — menutup P7
- `maybeCompact()`: conversation > 48k char → ringkas turn lama (LLM) jadi 1 summary + persist handoff → LANJUT (tak mati)
- `safeCutIndex()` jaga tak potong assistant tool_calls dari tool result
- `MAX_LOOPS` 20→40 + graceful (save handoff, tawar "continue")
- Fix: summary kosong pada model reasoning-heavy → `max_tokens 4096` + fallback `reasoning_content` + guard summary degenerate

### B — Learning ↔ memory unified
- `record_correction` juga simpan `lesson` memory (muncul di Memory panel)
- `analyze_learning` juga baca lesson memories sebagai evidence

### C — repo_map → CONTEXT.md
- Tool `update_context` — append glossary ke `.webide/CONTEXT.md` (auto-inject tiap turn)
- `repo_map` output kasih tip pakai `update_context`

### D — best_skill.md dipakai
- Runtime tail prefer `best_skill.md` (konsolidasi ringkas) drpd raw instincts
- `approve`/`retire` auto-refresh best_skill.md biar tak stale
- `readBestSkill()` di learning.ts

### E — reasoning pass-back (R6-B)
- Stream tangkap `delta.reasoning_content` → lampirkan ke assistant message → CoT tak dibuang tiap turn

### Verifikasi
- A: codename "FALCON-9" survive kompaksi + handoff persisted ✅
- B: lesson memory dibuat dari record_correction ✅
- C: CONTEXT.md ter-append (tak clobber) ✅
- D: agent kutip rule dari best_skill.md block ✅
- E: typecheck + multi-turn tool loop OK ✅

### Total tools now: 30 (+update_context)

---

## M11b — 2026-07-30: Learning upgrade (SkillOpt R7) + evaluasi Pinchtab (R8)

### Studied
- **R7 microsoft/SkillOpt** — skill sebagai trainable parameter (validation-gated edits, rejected buffer, best_skill.md). Adopsi 3 pola ringan.
- **R8 pinchtab** — browser bridge Go/CDP. DITOLAK (overlap browser M5, stack Go, di luar scope).

### Added — `backend/src/learning.ts` (SkillOpt-inspired)
- **Rejected-edit buffer**: `rejectCandidate` simpan ke `rejected.json`; `listRejected()`. `analyze_learning` tampilkan rejected → tak diusulkan lagi.
- **Bounded edit (delete)**: `listInstincts()` (parse per `## [id]` block), `retireInstinct(id)` — buang instinct usang/salah.
- **Konsolidasi**: `consolidateInstincts()` → `best_skill.md` (ruleset ringkas deployable), `bestSkillPath()`.

### Added — Tools (2)
- `retire_instinct(id)` — hapus instinct aktif (replace = retire + propose baru)
- `consolidate_instincts` — gabung instinct → best_skill.md

### Added — REST
- `POST /api/learning/instincts/:id/retire`, `GET /api/learning/rejected`, `POST /api/learning/consolidate`
- `GET /api/learning/instincts` sekarang balikin `entries` terstruktur

### Verifikasi
- Unit: approve 2 → retire 1 (sisa 1) ✅; reject → rejected buffer ✅; consolidate → best_skill.md ✅
- REST endpoints OK ✅; typecheck ✅

### Total tools now: 29 (+retire_instinct, +consolidate_instincts)

---

## M11 — 2026-07-30: Learning System dual-loop (R6 Ch8) — FINAL roadmap

### Added — `backend/src/learning.ts`
- **Dual-loop learning, user-gated** (agent NEVER self-modifies live):
  - Online: `recordEvidence()` / `listEvidence()` — sinyal koreksi ke `.webide/learning/evidence/`
  - Offline: `saveCandidate()` / `listCandidates()` — instinct kandidat (falsifiable contract) ke `candidates/`, PENDING
  - Gate: `approveCandidate()` (append ke `instincts.md`, ACE stable-id) / `rejectCandidate()`
  - `readActiveInstincts()` — instinct aktif untuk runtime tail

### Added — Online capture
- `index.ts` `chat:edit` → auto-`recordEvidence` (user edit prompt = correction signal)
- Tool `record_correction` — agent catat koreksi eksplisit

### Added — Offline analysis + proposal (tools)
- `analyze_learning` — review evidence, cari pola berulang
- `propose_instinct` — tulis candidate (title/pattern/rootCause/instinct/expectedImprovement/possibleRegression), PENDING

### Added — Validation gate (REST, user-only)
- `GET /api/learning/evidence`, `GET /api/learning/candidates`, `GET /api/learning/instincts`
- `POST /api/learning/candidates/:id/approve|reject`

### Injeksi
- `agent.ts` `buildRuntimeTail()` + `[Learned Instincts]` (di bawah glossary); SYSTEM_PROMPT + seksi learning

### Verifikasi
- Unit: record→candidate→approve→active; instinct NULL sebelum approve ✅
- E2E penuh: agent record_correction→analyze→propose→candidate PENDING→instincts kosong→user approve REST→instinct aktif→agent kutip rule dari tail ✅
- Backend typecheck ✅

### Total tools now: 27 (+record_correction, +analyze_learning, +propose_instinct)

### ROADMAP R4/R5/R6 SELESAI (M7–M11) ✅

---

## M10 — 2026-07-30: Tree-sitter Repo Map ADAPTIF (R4)

### Added — `backend/src/repomap.ts`
- **Tree-sitter repo map** via `@vscode/tree-sitter-wasm` (WASM, no native compile — aman di Windows/Node v25)
- `buildRepoMap(root, prev?)` — parse file TS/JS/TSX/JSX, ekstrak simbol (fungsi/class/interface/type/enum + export const arrow/class) + import edges (resolve relative → repo-relative)
- **Incremental SHA-256**: file tak berubah → reuse parse (full 392ms → rebuild 19ms)
- `renderOverview()`, `blastRadius(file)`, `listCodeFiles()`

### Added — Tools (adaptif, `tools.ts`)
- `repo_map` — overview struktural codebase (file + fungsi/class); repo kecil (<200 file) → prepend catatan "grep/glob lebih murah"
- `blast_radius(path)` — file yang mengimpor target (dependents/impact) + yang diimpornya; pakai sebelum ubah file shared
- Map di-cache per-workspace, lazy build (first query), rebuild incremental
- SYSTEM_PROMPT: seksi repo map (large codebase only, adaptif)

### Dependency
- `@vscode/tree-sitter-wasm` (grammar TS/TSX/JS + runtime WASM). Diprobe di temp dulu sebelum commit.

### Verifikasi
- Repo ini: 21 file parsed 392ms; incremental 19ms ✅
- blast_radius `tools.ts` → dependents agent.ts+subagent.ts (cocok kode) ✅
- E2E: agent panggil `blast_radius` → jawab dependents benar ✅
- Backend typecheck ✅

### Total tools now: 24 (+repo_map, +blast_radius)

---

## M9 — 2026-07-30: CONTEXT.md Glossary + Instant Syntax Feedback (R5, R6-G)

### Added — CONTEXT.md glossary (M9a)
- `.webide/CONTEXT.md` per-repo → di-inject ke `buildRuntimeTail()` (`agent.ts` `readContextGlossary()`)
- Kamus domain always-on di tail (cap 4000 char) → penamaan konsisten, hemat thinking token

### Added — Instant syntax feedback (M9b, R6-G)
- `tools.ts` `syntaxCheck(path, content)` — parse-only via **esbuild transform** (TS/JS: .ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts)
- Dipanggil otomatis setelah `write_file` + `edit_file`; syntax error di-append ke tool result + `is_error: true`
- Cepat (<100ms), tanpa tsconfig, tanpa type-check → agent self-correct di turn yang sama
- SYSTEM_PROMPT: catatan auto syntax feedback di verification loop

### Verifikasi
- bad.ts → is_error + `Unexpected ";" (line 1:18)` ✅
- good.ts bersih; note.md (non-code) di-skip ✅
- E2E glossary: agent jawab istilah dari CONTEXT.md tanpa tool ✅
- Backend typecheck ✅

### Catatan
- Syntax check ≠ typecheck (by design). Type error tetap via `run_command`.

---

## M8 — 2026-07-30: Skills System 2-tier (R5)

### Added — `backend/src/skills.ts`
- **Skill loader 2-tier** (R5 mattpocock/skills):
  - `loadSkills(ws)` — scan bundled (`backend/skills/`) + per-workspace (`.webide/skills/`), parse frontmatter `name`/`description`, workspace override bundled
  - `buildSkillRegistry(ws)` — tier-1: daftar compact `{name, description}` untuk runtime tail
  - `getSkillBody(ws, name)` — tier-2: full SKILL.md body (lazy-load)
  - `listSkillNames(ws)`
- **Tool `load_skill(name)`** (`tools.ts`) — tier-2: return body atau error + daftar skill valid
- **`agent.ts`**: registry di-inject ke `buildRuntimeTail()` (always-on, KV-cache friendly); SYSTEM_PROMPT + seksi "Skills"

### Added — `backend/skills/` (di-port dari ibelick/ui-skills, MIT)
- `baseline-ui` — deslop UI (spacing/hierarchy/typography/layout)
- `fixing-accessibility` — ARIA, keyboard, focus, contrast, form errors
- `fixing-metadata` — title/description/canonical/OG/Twitter/favicon/JSON-LD
- `fixing-motion-performance` — layout thrashing, compositor props, scroll motion, blur

### Mekanisme (hemat token)
- Hanya deskripsi 1-baris/skill yang always-on di context. Body penuh load HANYA saat `load_skill` dipanggil.

### Verifikasi
- Loader: 4 skill terdiscovery ✅; body lazy-load ✅; missing → error ✅
- E2E: agent lihat registry → panggil `load_skill("baseline-ui")` → dapat body → konfirmasi ✅
- Backend typecheck ✅

### Total tools now: 22 (+load_skill)

---

## M7 — 2026-07-30: KV-cache Discipline (R6-A)

### Changed — `backend/src/agent.ts`
- **Struktur pesan cache-friendly**: `[system: SYSTEM_PROMPT (static prefix)] + [...conversation] + [system: runtime tail]`
  - Prefix (system prompt + tool defs) kini byte-identik tiap call → provider re-use KV cache
  - `tools: toolDefinitions` urutan fixed (jangan reorder)
- **`buildRuntimeTail(workspacePath, isSessionStart)`** — info volatil dipusatkan di TAIL:
  - Workspace path, tool call counter, memory-search hint (session start), compaction reminder (≥ threshold)
- **Removed anti-pattern:**
  - `[Session Start]` tidak lagi di-push ke `conversation` (dulu tersimpan di history)
  - Compaction reminder tidak lagi disisip inline di loop pertama

### Verifikasi
- Cache hit terbukti: 2 call prefix identik → miss token 2276 → 100 (~96% turun)
- Multi-turn E2E: ALPHA → BETA → "list them" → "ALPHA, BETA" ✅
- Backend typecheck ✅

### Dampak
- TTFT lebih cepat + biaya turun (prefix di-cache), sesuai P1/P7
- Tail block jadi fondasi M9 (CONTEXT.md glossary nempel di sini)

---

## M6i — 2026-07-30: Recent Workspaces + Editable Chat + 403 Fix

### Fixed — 403 "Your request was blocked" (WAF blokir User-Agent SDK)
- **Root cause:** gateway `api.sarang.id` mem-blacklist header `User-Agent: OpenAI/JS ...` yang otomatis dikirim OpenAI SDK. `/models` lolos karena pakai raw fetch, chat via SDK kena 403.
- **Fix 1** (`provider.ts`): helper `makeClient()` override `defaultHeaders: { 'User-Agent': 'ElosAgent/1.0' }`. Dipakai di `upsertProvider()` + `loadPersisted()`.
- **Fix 2** (`agent.ts`): `createStreamWithRetry()` — auto-retry exponential backoff (3×) untuk status transien 403/408/429/5xx + pesan error jelas.
- Detail diagnosa (bisection header) di DECISIONS.md.

### Added — Recent Workspaces
- **`backend/src/recent.ts`** — persist recent folders di `~/.elosagent/recent.json` (NO DB, konsisten providers.json):
  - `addRecent()` (dedupe by path, most-recent-first, max 50), `removeRecent()`, `listRecent()` (auto-filter folder yang sudah tidak ada)
- Endpoints: `GET /api/workspace/recent`, `DELETE /api/workspace/recent?path=`
- `POST /api/workspace/open` sekarang `addRecent()` setelah read sukses
- **WorkspaceSelect.tsx** — daftar Recent di welcome card: klik untuk buka, tombol ✕ hapus, **max 5 per halaman + pagination** (Prev/Next)

### Added — Editable Chat (ala opencode)
- Edit pesan user lama → **truncate history + regenerate** (pesan setelahnya dihapus, agent jawab ulang dari titik itu)
- **Backend** (`index.ts`): socket `chat:edit` `{ userIndex, text }` — cari user turn ke-N di conversation, potong history, jalankan ulang. Handler chat di-refactor jadi `runChat()` reusable.
- **Frontend** (`ChatPanel.tsx`): tombol ✎ Edit di tiap pesan user (muncul saat hover) → textarea inline (⌘/Ctrl+Enter save, Esc cancel) → Save & Resend

### CSS
- `.recent-*` (list, item, pagination), `.chat-edit-*` (button, textarea, actions)

---

## M6h — 2026-07-29: Working Indicator (ala opencode/Tasklet)

### Added
- **Working status bar** di atas chat input saat agent bekerja:
  - Spinner animasi (berputar)
  - Status text real-time: "Thinking", "Responding", "Reading src/app.ts", "Running: npm install", dll
  - Blinking dots
  - Elapsed timer (detik)
- `toolStatusLabel()` — map nama tool → label human-readable (per tool: read/write/edit/grep/run/browser/subagent/memory)
- Status update via onToolStart (nama tool) + onToken (Responding)
- CSS: `.working-bar` + spinner + blink + timer

---

## M6g — 2026-07-29: Provider ↔ Model Sync

### Fixed
- Ganti provider aktif (Activate) → **model dropdown di chat auto-update** sesuai models provider baru
- Mekanisme: `providerVersion` counter di App → increment saat ProviderSettings.onChange → ChatPanel useEffect re-fetch active provider + models
- Kalau gak ada provider aktif → dropdown model kosong

---

## M6f — 2026-07-29: Model Selector in Chat Input (Tasklet-style)

### Added
- **Model dropdown in chat input bar** — kiri tombol Send (ala Tasklet)
  - Fetch active provider's models on mount
  - Ganti model langsung dari chat → `POST /api/providers/:id/model`
  - Cuma muncul kalau ada models
- ProviderSettings: `handleSetModel` helper (dropdown model per provider card — backend siap)
- CSS: `.chat-model-select` + input bar `align-items: center`

---

## M6e — 2026-07-29: Toggleable File Explorer

### Added
- **File explorer sidebar** (far left) — toggleable via ☰ button in header
- `showFiles` state + `☰` toggle button (active state highlighted)
- Layout: [Files sidebar (toggle)] | Chat | Workspace (Preview/Code/Memory)
- Code tab now shows editor only (files live in the persistent sidebar)
- Click file in sidebar → opens in editor (auto-switches to Code tab)

---

## M6d — 2026-07-29: Tasklet-style Layout + Light Theme

### Changed — Theme (light)
- Putih + hitam + biru:
  - bg white `#ffffff`, bg2 `#f6f7f9`, bg3 `#eceef1`
  - fg dark `#1a1a2e`, fg2 grey `#6b7280`
  - accent blue `#2563eb`, accent-fg white

### Changed — Layout (ala Tasklet)
- **Chat = fokus utama di KIRI** (42% width), workspace di KANAN
- Workspace kanan: tab **Preview / Code / Memory**
  - Preview = default (iframe app)
  - Code = file tree + editor side-by-side
  - Memory = memory vault viewer
- **Terminal DIHAPUS** dari UI (Tasklet gak ada; agent tetap bisa run command via tool)
- Klik file di Code tab → editor kebuka
- Preview pindah dari bawah → panel kanan (bukan bottom)

### Removed
- Terminal tab & xterm UI (TerminalPanel.tsx unused, backend PTY handler tetap ada tapi tidak dipakai UI)

---

## M6c — 2026-07-29: Theme + Folder Browser Fix

### Changed — Theme
- Ganti dari purple → **black / white / yellow**:
  - bg: `#0d0d0d` / `#171717` / `#242424`
  - fg: `#f5f5f5` / `#9a9a9a`
  - accent: `#ffd23f` (yellow), accent-fg: `#0d0d0d` (dark text on yellow)
- Semua `color: #fff` di background accent → `var(--accent-fg)` (biar teks kebaca di kuning)

### Fixed — Folder selection bug
- **Bug:** `showDirectoryPicker` browser cuma balikin nama folder ("projek"), bukan path absolut → error ENOENT
- **Fix:** folder browser via backend:
  - `GET /api/fs/browse?path=` — list drives (Windows) atau isi direktori
  - Navigasi naik/turun folder, pilih folder saat ini
  - WorkspaceSelect: modal folder browser (klik Browse → navigasi filesystem asli → Select This Folder)

---

## M6b — 2026-07-29: Provider Persistence

### Added
- **Provider config persistence** — `~/.elosagent/providers.json`
  - `persist()` — save providers + active ID after every mutation (upsert/delete/activate/setModel)
  - `loadPersisted()` — recreate OpenAI clients from saved config on startup
  - Env auto-config only runs if nothing persisted (no override)
- Fixed: provider config no longer lost on restart

### Storage summary (NO traditional DB)
| Data | Location | Persistent |
|---|---|---|
| Provider config | `~/.elosagent/providers.json` | ✅ Yes (now) |
| Memory Vault | `.webide/memory/*.md` | ✅ Yes |
| Code/files | workspace folder | ✅ Yes |
| Conversation | in-memory | ❌ No (by design — agent uses memory vault) |

---

## M6 — 2026-07-29: Subagents + Preview Panel

### Added — Subagents (context isolation)
- **`backend/src/subagent.ts`** — isolated agent loop:
  - Own conversation, own context (fresh start)
  - Access to all tools EXCEPT spawn_subagent (no recursion)
  - Explores extensively, returns only concise summary (max 200 words)
  - Max 15 iterations
- **`spawn_subagent` tool** — main agent delegates exploration-heavy tasks
  - Handled specially in agent loop (needs model access)
  - Progress streamed as `↳ subagent: <tool>`
- **System prompt** — guidance on when to use subagents (big exploration, multi-file review)
- **Token benefit:** subagent burns tokens in isolated window, main context stays clean

### Added — Preview Panel
- **`frontend/src/components/PreviewPanel.tsx`** — live app preview:
  - URL input + Go button + refresh
  - iframe with sandbox (scripts, same-origin, forms, popups)
  - Empty state with hint
- App.tsx: 4th tab **Preview** in bottom panel
- CSS: preview toolbar, iframe, empty state

### Total tools now: 21
file ops (7) + memory (3) + browser (10) + spawn_subagent (1)

---

## M5 — 2026-07-29: Browser Testing (Playwright, text-based)

### Added
- **`backend/src/browser.ts`** — Playwright browser manager:
  - Headless Chromium, single page instance
  - Console buffer (captures logs + uncaught errors)
  - Network buffer (captures responses + failed requests)
  - Auto-clear buffers on new navigation
- **10 browser tools** (all TEXT-based, no vision/screenshot needed):
  - `browser_open` — navigate + auto-report console errors & failed requests
  - `browser_find` — find elements by CSS selector or visible text
  - `browser_click` — click by selector or text
  - `browser_type` — type into input
  - `browser_console` — read console logs (filter="error")
  - `browser_network` — read network requests (filter="failed")
  - `browser_cookies` — read cookies + localStorage + sessionStorage (auth/session debug)
  - `browser_get_text` — page text content
  - `browser_eval` — run JS in page context
  - `browser_close` — cleanup
- **System prompt** — added browser testing section: start dev server → open → check console/network → interact → report
- Installed `playwright` + Chromium binary

### Design note
- **Text-first, no screenshots** — works with ANY OpenAI-compatible model (no vision required)
- Console errors, network failures, cookies, DOM — all extracted as text
- More token-efficient & useful for debugging than screenshots

---

## M4 — 2026-07-29: Verification Loop (Self-Correct)

### Changed
- **System prompt** — added mandatory "Verification Loop" section:
  - After EVERY file edit/write → MUST run verification (build/typecheck/test)
  - If passes → report. If fails → fix → re-verify. Max 3 attempts per cycle.
  - After 3 consecutive failures → explain problem to user, ask for guidance
  - Exceptions: cosmetic changes only (with explanation)
  - Always tell user what command was run and result
- **Agent loop** — added `consecutiveErrors` tracking:
  - `run_command` with `is_error` → increment counter
  - `run_command` success → reset counter to 0
  - At ≥3 consecutive errors → inject system message: "STOP current approach, try different strategy, read files more carefully, ask user for guidance"
  - Counter resets after injection to prevent infinite loops

### Behavior now
| Step | Action |
|---|---|
| 1 | Agent writes/edits file |
| 2 | Agent runs `run_command` (tsc, build, test) |
| 3 | ✅ Success → report to user, continue |
| 4 | ❌ Fail → read error → fix → re-run (max 3x) |
| 5 | 🔄 After 3 fails → force strategy change |
| 6 | ⛔ Stuck → agent explains to user, asks for help |

### Added
- **Backend Memory API** (3 endpoints):
  - `GET /api/memory/list?kind=` — list semua memory, filter by kind (progress/decision/lesson/handoff)
  - `GET /api/memory/read?file=` — baca isi lengkap memory
  - `DELETE /api/memory/delete?file=` — hapus memory
- **frontend/src/components/MemoryPanel.tsx** — UI untuk lihat & kelola memory:
  - List view: card per entry (kind badge, title, snippet, tags, date)
  - Filter buttons: All / Progress / Decision / Lesson / Handoff
  - Detail view: klik card → baca full content
  - Delete: tombol hapus dengan konfirmasi
- App.tsx: tab ke-3 di bottom panel — **Memory**
- CSS: `.memory-panel`, `.memory-card`, `.memory-kind` (color-coded badges), detail view, filter buttons

### Visual
- Memory kinds punya warna badge berbeda: progress=blue, decision=purple, lesson=green, handoff=orange
- Card hover → accent border
- Empty state dengan hint text

### Added
- **3 Memory Vault tools** (backend/src/tools.ts):
  - `save_memory` — save to `.webide/memory/` as Markdown + YAML frontmatter. Kinds: progress, decision, lesson, handoff.
  - `search_memory` — search vault by keywords, kind filter, limit. Returns title + snippet + path.
  - `read_memory` — read full content of a specific memory entry.
- **System prompt updated** — agent instructed to:
  - AUTO-save memory after milestones, decisions, fixes, before session end
  - AUTO-search memory at session start to recall context
- **Compaction tracking** (backend/src/agent.ts):
  - Global tool call counter across the session
  - Threshold at 40 tool calls → agent reminded to save handoff
  - `resetToolCallCount()` exported for session management
- **Memory injection** — first message in session includes system hint to search memories
- Memory vault auto-creates `.webide/memory/` directory on first save

### Technical
- Memory files use frontmatter: `kind`, `title`, `tags`, `created`, `status`
- Filename format: `YYYY-MM-DDTHH-mm-ss-kind-title.md`
- Search uses in-memory scan (file-based, no DB needed for MVP)
- `globalToolCallCount` resets per-conversation via `resetToolCallCount()`

### Added
- `frontend/src/components/EditorPanel.tsx` — Monaco editor:
  - Syntax highlighting (auto-detect language dari ekstensi file)
  - Ctrl+S / Cmd+S shortcut untuk save
  - File name + path di header
  - "Unsaved" indicator
  - Close button
  - `@monaco-editor/react` with vs-dark theme
- `frontend/src/components/TerminalPanel.tsx` — xterm.js:
  - PowerShell (Windows) / Bash (Linux/Mac) via node-pty
  - WebSocket bridge: input → PTY stdin, PTY stdout → output
  - Auto-fit, resize handling
  - `@xterm/xterm` + `@xterm/addon-fit`
- Backend: `node-pty` integration:
  - `terminal:start` — spawn shell in workspace directory
  - `terminal:input` — write to PTY stdin
  - `terminal:output` — emit PTY stdout to client
  - `terminal:resize` — resize PTY dimensions
  - `terminal:exit` — notify client on process exit
  - Auto-kill on socket disconnect
- Backend: File read/write REST API:
  - `GET /api/files/read?path=...` — read file content
  - `POST /api/files/write` — save file (with path traversal protection)
- Frontend: click file di sidebar → buka di Monaco editor
- Frontend: App.tsx layout baru — Editor (top) + Bottom Panel (Chat/Terminal tabs)

### CSS Added
- `.main-split` — flex column: editor area + bottom panel
- `.editor-panel` + `.editor-header` + `.editor-body` — Monaco container
- `.bottom-panel` — 40% height, resizable via tab bar
- `.terminal-container` — xterm.js full height
- `.filetree-item.file` — pointer cursor + accent color on hover

### Technical
- Published packages: `@xterm/xterm` (not deprecated `xterm`), `@xterm/addon-fit`
- node-pty works on Windows via ConPTY (spawns powershell.exe)
- Monaco loaded lazily by `@monaco-editor/react` (code splitting)
- File operations use `workspacePath` for path traversal protection

### Added
- **Flow baru:** WorkspaceSelect → ProviderSetup → IDE
  - `frontend/src/components/WorkspaceSelect.tsx` — full-screen sebelum IDE
  - Input path manual + Browse button (`showDirectoryPicker`)
  - "Open Workspace" → buka folder + cek provider → masuk IDE
  - `frontend/src/components/ProviderSettings.tsx` — modal settings (gear icon di header)
    - List provider dengan status active
    - Add/Edit/Delete provider
    - Activate provider (ganti active)
    - Model selection per provider

### Backend Changed
- `provider.ts` — rewrite total untuk multi-provider support:
  - `upsertProvider()` — add/update dengan auto-fetch models
  - `listProviders()`, `deleteProvider()`, `activateProvider()`, `setModel()`
  - `getClient(id?)` — dapatkan OpenAI client per provider
  - Key masking untuk display (`sk-...ab12`)
  - Auto-activate untuk provider pertama
- `index.ts` — new endpoints:
  - `GET /api/providers` — list + active
  - `POST /api/providers` — add
  - `PUT /api/providers/:id` — update
  - `DELETE /api/providers/:id` — delete
  - `POST /api/providers/:id/activate` — switch active
  - `POST /api/providers/:id/model` — select model
  - `GET /api/providers/status` — check if configured
  - `GET /api/workspace/current` — get current workspace path
- Agent loop: hilangkan dependensi `getCurrentConfig`, gunakan model dari parameter
- Env auto-configure: `upsertProvider` bukan set langsung

### Frontend Restructure
- `App.tsx` — 3-screen flow:
  - Screen 'workspace' → WorkspaceSelect
  - Screen 'provider-setup' → ProviderSetup
  - Screen 'ide' → IDE (dengan settings button)
- Header: dari input path jadi label folder + Change button
- Gear icon ⚙️ → buka ProviderSettings modal
- Status dot + settings di header-right

### CSS Added
- Welcome screen (WorkspaceSelect) — card centered, input + browse
- Modal system — overlay + card + header/body/footer
- Provider card — name, URL, model, badge, actions
- Form inside modal — inline add/edit
- Utility: btn-sm, btn-ghost, btn-danger, btn-icon, btn-browse

### Changed
- **Provider**: Anthropic SDK (`@anthropic-ai/sdk`) → **OpenAI SDK** (`openai`)
- **Tools**: format berubah dari Anthropic `input_schema` → OpenAI `function.parameters`
- **Agent loop**: ulang total untuk OpenAI streaming format (accumulate tool_calls by index, `role: 'tool'` untuk hasil)
- **Env vars**: `ANTHROPIC_API_KEY` → `OPENAI_BASE_URL` + `OPENAI_API_KEY`

### Added
- `POST /api/provider/configure` — set base URL + API key, auto-fetch models
- `GET /api/provider/models` — dapatkan daftar model dari provider
- `POST /api/provider/model` — pilih model yang dipakai
- Auto-konfigurasi dari env vars saat startup (optional)
- `frontend/src/components/ProviderSetup.tsx` — UI setup 2-step:
  - Step 1: input Base URL + API Key, connect
  - Step 2: pilih model dari daftar yang di-fetch otomatis
- ProviderSetup overlay — muncul sebelum IDE utama (redirect kalau belum configure)

### Technical
- SDK: `openai` (npm) — mendukung semua provider OpenAI-compatible
- Base URL fleksibel: OpenAI, OpenRouter, Together, Groq, Ollama (localhost), dll
- Model list di-fetch real-time dari `GET /v1/models`
- Fallback: kalau env vars diisi, skip setup UI dan langsung ke IDE

---

## M2 — 2026-07-29: Agent Dasar + Streaming

### Added
- `backend/.env.example` — template API key
- `backend/.gitignore` — ignore node_modules, dist, .env
- `backend/src/provider.ts` — Anthropic client singleton + model type
- `backend/src/tools.ts` — 7 tool definitions + executors:
  - `read_file` — baca file dari workspace
  - `write_file` — tulis file (buat folder otomatis)
  - `edit_file` — search-and-replace edit
  - `glob` — list semua file (dengan filter)
  - `grep` — search konten file
  - `run_command` — execute shell command (support background)
  - `list_dir` — list direktori
- `backend/src/agent.ts` — agent loop: LLM call → tool execute → loop → streaming
  - Tool result summarization (limit 10k chars output, 5k for errors)
  - Safety: max 20 loops, path traversal protection
- Backend `index.ts` updated: `chat:message` → run agent → stream events via socket
  - Per-socket conversation history (isolated per session)

### Frontend Changed
- `ChatPanel.tsx` — complete rewrite:
  - Streaming text token via `chat:token`
  - Tool call visualization (name, input, output, status)
  - Thinking animation (dots) while waiting
  - Markdown rendering (code blocks, inline code, paragraphs)
  - Error display
  - Input disabled states (no workspace, waiting)

### Added CSS
- Thinking animation (blinking dots)
- Tool call cards (header, collapsible input/output, error styling)
- Code blocks & inline code
- Markdown paragraph spacing

### Technical
- Stack: Anthropic SDK (`@anthropic-ai/sdk`), `dotenv` for env vars
- System prompt: ~200 tokens — concise coding assistant instructions
- Conversation: per-socket isolation via Map
- Safety: path traversal check on all file tools, max output limits

---

## M0 — 2026-07-29: Skeleton

Milestone pertama: scaffold proyek + koneksi backend-frontend.

### Added
- `MULAI.md` — standar proyek (wajib dibaca tiap sesi baru)
- `PRD.md` v2 — spesifikasi produk diperbarui dengan riset (context engineering, session persistence, learning system)
- `RESEARCH.md` — knowledge base riset (Tasklet, ECC, Anthropic context engineering)
- `DECISIONS.md` — log keputusan arsitektur
- `CHANGELOG.md` — file ini
- Root monorepo (`package.json` + `tsconfig.base.json`) dengan npm workspaces
- Backend scaffold: Express + socket.io + REST endpoint `/api/health`, `/api/workspace/open`
- Backend: file tree reader (skip hidden + node_modules, sort directories first)
- Frontend scaffold: React + Vite + TypeScript
- Frontend: App shell (header + sidebar file tree + main panel dengan tab Chat/Terminal)
- Frontend: FileTree component (render recursive, empty state)
- Frontend: ChatPanel component (message list + input bar + socket.io listener)
- Frontend: TerminalPanel placeholder
- Frontend: CSS (dark theme, layout flex, styling komponen)
- Frontend: Vite proxy config (`/api` → `:3001`)

### Technical
- Stack: TypeScript full-stack, Node + Express backend, React + Vite frontend
- Transport: socket.io (WebSocket) + REST
- Port: backend `:3001`, frontend `:5173` (proxied)

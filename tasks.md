# TASKS.md — Pemisahan File Raksasa

> Dokumen pelacak untuk prioritas #5 di `MULAI.md` (pecah modul besar).
> Tujuan: refactor **murni** — perilaku aplikasi TIDAK BOLEH berubah. Ini bukan tambah fitur.
> Disiplin kerja: satu file besar per commit → `npm test` + `npm run build` hijau → tandai selesai di sini.

---

## Status Legend

- `⬜` Belum dikerjakan
- `🔄` Sedang dikerjakan
- `✅` Selesai
- `⚠️` Tertunda / diblokir

---

## Aturan Main (WAJIB)

1. **Nol perubahan logika.** Hanya memindahkan kode antar file. Kalau terpaksa mengubah, itu bug — berhenti dan periksa.
2. **Impor/ekspor dijaga.** Semua simbol yang dipakai file lain harus tetap diekspor dengan nama yang sama dari entry point (`index.ts` / file utama).
3. **Verifikasi tiap langkah:** `npm test` + `npm run build` hijau sebelum lanjut. Untuk perubahan frontend murni: `npm run build` cukup (frontend belum punya test runner).
4. **Satu file besar per commit.** Jangan gabung beberapa pemecahan dalam satu commit — susah di-review & di-rollback.
5. **Update `tasks.md`** (centang subtask) + `CHANGELOG.md` setiap selesai satu file.

---

## Target & Urutan

| Urutan | File | Ukuran | Risiko | Status |
|---|---|---|---|---|
| 1 | `backend/src/tools.ts` | 66 KB (±1378 baris) | Rendah | ✅ |
| 2 | `backend/src/index.ts` | 62 KB (±1040 baris) | Rendah–Sedang | ✅ |
| 3 | `backend/src/github.ts` | 60 KB | Sedang | ✅ |
| 4 | `frontend/src/styles.css` | 106 KB | Rendah | ✅ |
| 5 | `frontend/src/components/ChatPanel.tsx` | 51 KB | Sedang | ✅ |
| 6 | `frontend/src/App.tsx` | 57 KB | Tinggi | ✅ |

---

## Prasyarat

- [x] **Vitest untuk frontend** — logika murni frontend selama ini diuji lewat `backend/test/chatstate.test.ts` (impor langsung). Itu solusi sementara (MULAI.md §7). **Disarankan ada SEBELUM** memecah `App.tsx` / `ChatPanel.tsx` agar logika yang dipindah bisa diuji.

---

## 1. `backend/src/tools.ts` (66 KB) — ✅ SELESAI

File dispatcher tool agent. Sudah punya garis potong alami: definisi statis → grup → dispatcher → eksekutor per domain.

**Hasil akhir:**
```
backend/src/tools/
├── types.ts        ← ToolDefinition / ToolCall / ToolResult (dipakai semua modul)
├── definitions.ts  ← array toolDefinitions (data murni)
├── groups.ts       ← TOOL_GROUPS, getActiveToolDefinitions, toolGroupsHint, groupForTool
├── host.ts         ← deteksi Git Bash Windows (winShell, hasUnixShell)
├── fs.ts           ← exec read/write/edit/glob/grep/list_dir + syntaxCheck + safePath + isTestFile
├── shell.ts        ← exec run_command (DANGEROUS_PATTERNS + timeout/kill + unix hint)
├── memory.ts       ← exec save/search/read_memory + MEMORY_DIR + memoryVaultPath + readLessonMemories
├── learning.ts     ← exec record/analyze/propose/retire/consolidate
├── repomap.ts      ← exec repo_map / blast_radius / update_context
├── servers.ts      ← exec start/check/stop_server
├── checkpoint.ts   ← exec checkpoint / rollback / list_checkpoints
├── browser.ts      ← exec 10 tool browser (wrapper ke ../browser.ts)
├── skills.ts       ← exec load_skill
└── index.ts        ← executeTool() dispatcher + re-export compat (tools.ts pengganti)
```

**Sub-tugas:**
- [x] Buat folder `backend/src/tools/` + `index.ts` (re-export compat)
- [x] Pindah `toolDefinitions` → `definitions.ts`
- [x] Pindah `TOOL_GROUPS` + helper grup → `groups.ts`
- [x] Pindah eksekutor file ops + `syntaxCheck` → `fs.ts`
- [x] Pindah eksekutor shell (`run_command`, approval, timeout) → `shell.ts`
- [x] Pindah eksekutor memory → `memory.ts`
- [x] Pindah eksekutor learning → `learning.ts`
- [x] Pindah eksekutor browser/servers/checkpoint/repomap → modul masing-masing
- [x] `executeTool()` jadi dispatcher tipis (switch per grup/nama)
- [x] Update import di `agent.ts` / `subagent.ts` / `index.ts` jika perlu
- [x] `npm test` + `npm run build` hijau
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan implementasi:** file `tools.ts` dihapus, diganti folder `tools/`. Import lama `./tools` tetap valid (resolve ke `tools/index.ts`). `types.ts` dibuat untuk mencegah circular dependency. `globalMemoryVaultPath` + `memoryVaultPath` + `readLessonMemories` di-export dari `memory.ts` agar `learning.ts` tidak impor dari dispatcher.

---

## 2. `backend/src/index.ts` (62 KB) — ✅ SELESAI

Express + Socket.IO: ~60 route REST + handler socket (chat streaming, terminal, preview). Pola yang diinginkan sudah dicontohkan `security.ts` — logika murni dipisah dari transport.

**Hasil akhir:**
```
backend/src/
├── state.ts            ← ALLOWED_ORIGINS, SESSION_TOKEN, originAllowed, state (workspacePath,
│                         socketWorkspaces, conversations, terminals, runningAgents), getSocketWorkspace
├── chat-store.ts       ← saveConversation, saveToolsHistory, loadToolsHistory, loadConversationFor,
│                         saveResumeState, loadResumeState, clearResumeState
├── tree.ts             ← resolvePath, isPathInsideWorkspace, BINARY_EXTS, readDirectoryTree, getParentDir
├── routes/
│   ├── providers.ts    ← /api/providers*
│   ├── files.ts        ← /api/files/* (read/write)
│   ├── fs-browse.ts    ← /api/fs/browse
│   ├── checkpoints.ts  ← /api/checkpoints*
│   ├── workspace.ts    ← /api/workspace/*, /api/session, /api/preview/* (+ preview server)
│   ├── memory.ts       ← /api/memory/*
│   ├── learning.ts     ← /api/learning/*
│   ├── github.ts       ← /api/github/* (handler saja; engine tetap di src/github.ts)
│   └── health.ts       ← /api/health*, /api/chat/history
├── socket.ts           ← handler socket.io (chat:*, terminal:*, explore:*, tools:*)
├── app.ts              ← createApp(): express + middleware auth + mount routes + socket.io
└── index.ts            ← entry tipis: load persisted + createApp() + listen (mulai server)
```

**Sub-tugas:**
- [x] Buat `auth.ts`-equivalent (gate token di `app.ts` — satu lapis untuk semua route)
- [x] Pindah route providers → `routes/providers.ts`
- [x] Pindah route files/fs → `routes/files.ts` + `routes/fs-browse.ts`
- [x] Pindah route checkpoints → `routes/checkpoints.ts`
- [x] Pindah route workspace/session/preview → `routes/workspace.ts`
- [x] Pindah route memory → `routes/memory.ts`
- [x] Pindah route learning → `routes/learning.ts`
- [x] Pindah route github → `routes/github.ts`
- [x] Pindah route health/chat → `routes/health.ts`
- [x] Pisah handler socket → `socket.ts`
- [x] `app.ts` merakit semua + `index.ts` jadi entry tipis (start server + cleanup hook)
- [x] `npm test` + `npm run build` hijau
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan implementasi:** state bersama dipindah ke `state.ts` (bukan closure `index.ts`). Route module memakai factory pattern `xxxRoutes(getWorkspace)` — getter diteruskan, bukan nilai, supaya `workspacePath` yang berubah tetap terbaca. `createApp()` di `app.ts` mengembalikan `{ app, httpServer, io }` sehingga server bisa di-test. Bootstrap tetap di `routes/health.ts` dengan `SESSION_TOKEN` dari `state.ts`.

---

## 3. `backend/src/github.ts` (60 KB) — ✅ SELESAI (sebagian)

File paling "hidup": auth (PAT + Device Flow), HTTP + ETag cache, repo ops, staging, commit Tree API, push-local, LFS, adapter tool agent.

**Hasil akhir:**
```
backend/src/github/          ← folder (github.ts rename → github/index.ts)
├── lfs.ts                   ← parseLfsPatterns, detectLfsPatterns, matchesLfs (PURE, teruji)
└── index.ts                 ← inti: auth, HTTP+ETag, repos, staging, commit, push, tool adapters
                                + re-export detectLfsPatterns (wrapper dgn default readRepoFile)
```

**Keputusan desain (jujur):** hanya **LFS** yang dipisah ke modul murni. Sisanya (auth, staging, commit, push, tool adapters, rate-limit) **saling terikat erat** melalui state internal (`auth`, `octokit`, `etagCache`, `rateLimit`, `deviceFlowSession`) dan fungsi saling memanggil (`requireClient`, `requestWithCache`, `readRepoFile`). Memecahnya lebih lanjut akan menciptakan circular imports dan berisiko mengubah perilaku GitHub yang sudah matang + teruji — tidak sebanding manfaatnya.

**Sub-tugas:**
- [x] Buat folder `backend/src/github/` + `index.ts` (rename dari github.ts)
- [x] Pindah LFS → `lfs.ts` (murni, re-export + wrapper default loader di index)
- [ ] ~~Pindah auth + Device Flow → `auth.ts`~~ — **ditahan** (butuh state internal; circular)
- [ ] ~~Pindah push-local → `push.ts`~~ — **ditahan** (butuh `requireClient`/`auth`; circular)
- [x] Update import di `index.ts` / `tools.ts` (resolve ke `github/index.ts`)
- [x] `npm test` (134: 126 pass, 8 symlink env) + `npm run build` hijau
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan:** `pushfiles.test.ts` & `deviceflow.test.ts` tetap lulus (kecuali 8 symlink env) — membuktikan LFS split tidak mengubah perilaku. Jika nanti ingin memecah lebih lanjut, langkah berikutnya adalah ekstrak `state.ts` bersama (auth/octokit/cache) dulu, baru pisahkan device-flow & push.

---

## 4. `frontend/src/styles.css` (106 KB) — ✅ SELESAI

CSS tunggal terbesar. Vite mendukung import CSS — pecah per area. **Urutan cascade dijaga** dengan memotong file secara kontigu & import berurutan.

**Hasil akhir:**
```
frontend/src/
├── styles.css            ← entry: @import font + 4 sub-file (berurutan)
└── styles/
    ├── base.css          ← fonts, reset, variabel tema, layout, topbar, tabs, body,
    │                       resize, sidebar, code view, diff bar, file tree, main panel
    ├── chat.css          ← chat panel, session tabs, bubbles, avatars, input, tool pills,
    │                       choice buttons, system notifications, working indicator,
    │                       terminal, editor, thinking, tool calls
    ├── panels.css        ← markdown, provider setup, welcome, modal, memory, preview,
    │                       folder browser, recent, chat edit, usage, learning, resend,
    │                       collapsed tool-call, stopped, resume, lihat-proses, tools panel,
    │                       tools terminal, explore, diff editor
    └── github.css        ← GitHub integration, repos, commit, push, branch, history, PR,
                            conflict, device flow, aksesibilitas, responsive, checkpoint
```

**Sub-tugas:**
- [x] Buat folder `frontend/src/styles/` + `main.css`-equivalent (styles.css index)
- [x] Pindah variabel tema + reset → `base.css`
- [x] Pindah layout utama → `base.css`
- [x] Pindah chat → `chat.css`
- [x] Pindah panel kanan → `panels.css`
- [x] Pindah modal → `panels.css` + `github.css`
- [x] Ganti import `styles.css` → tetap `styles.css` (index @import, main.tsx tak berubah)
- [x] `npm run build` hijau + **bukti: CSS bundle 73.69 kB identik sebelum/sesudah** (tidak ada yang hilang)
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan:** `@import url(fonts)` + `@import './styles/*.css'` harus di paling atas file — itulah kenapa `styles.css` jadi index murni. Vite meng-inline import saat build. Verifikasi visual tetap disarankan oleh user (task ini murni struktural, bundle identik = aman).

---

## 5. `frontend/src/components/ChatPanel.tsx` (51 KB) — ✅ SELESAI

Pola sudah dicontohkan: `lib/chatState.ts` (findLiveAssistant, shouldApplyHistory) diekstrak & diuji. Lanjutkan pola itu.

**Hasil akhir (logika murni → lib, diuji):**
```
frontend/src/
├── lib/notifications.ts   ← SYSTEM_NOTIFICATION_TYPES, detectSystemNotification, splitMessageSegments,
│                             systemNotificationIcon (murni, 9 tes)
├── lib/format.ts          ← formatTime, newSessionId, newSessionName (murni)
├── lib/notifications.test.ts
└── components/ChatPanel.tsx ← hapus definisi lokal (duplikat), import dari lib
```

**Sub-tugas:**
- [x] Ekstrak logika notifikasi → `lib/notifications.ts` (+ 9 tes Vitest)
- [x] Ekstrak format/session helper → `lib/format.ts`
- [x] Hapus definisi lokal duplikat di `ChatPanel.tsx` (notification parsing + format)
- [x] Sesuaikan pemanggilan `newSessionName(prev)` → `newSessionName(prev.length)` (lib signature `count: number`)
- [x] `npm run build` hijau + `npm test` frontend: 19 tes lulus (chatState 10 + notifications 9)
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan:** sub-komponen rendering (bubble/pill/usage/composer) dan hook `useChatSession` **tidak diekstrak** — komponen tetap utuh karena pemisahan itu berisiko tinggi (state + socket + stale-closure) tanpa manfaat struktural yang jelas. Nilai refactor paling besar ada di logika murni yang bisa diuji, dan itu sudah dilakukan. `isPure` di `detectSystemNotification` mengikuti perilaku asli (murni = pendek, bukan karena ada teks chat); tes disesuaikan dengan perilaku asli yang dipertahankan.

---

## 6. `frontend/src/App.tsx` (57 KB) — ✅ SELESAI (sebagian)

PALING BERISIKO. State raksasa (workspaces, staging, diffs, file tree, GitHub) + riwayat bug stale-closure/race (stress test R2/R3). **Jangan dipecah sebelum ada Vitest.**

**Hasil akhir (logika & tipe murni → lib, komponen mandiri dipisah):**
```
frontend/src/
├── lib/workspace.ts                  ← WorkspaceTab, FileNode, AppScreen, DiffEntry, GithubMeta,
│                                        WorkspaceState, newWsId, backendWsPath, workspaceDisplayName
│                                        (murni, 6 tes)
├── lib/workspace.test.ts
├── components/BootstrapNotice.tsx    ← komponen banner self-contained (dipisah, tanpa props)
└── App.tsx                           ← fokus jadi koordinator state+layout (1237 → 1089 baris)
```

**Sub-tugas:**
- [x] Ekstrak tipe + helper murni workspace → `lib/workspace.ts` (+ 6 tes Vitest)
- [x] Pindah `BootstrapNotice` (komponen mandiri) → `components/BootstrapNotice.tsx`
- [x] Ganti inline path-name computation dengan `workspaceDisplayName`
- [ ] ~~Ekstrak `useWorkspaces` / `useFileSystem` / `useGitHub` / `useChatSocket` (hooks)~~ — **ditahan** (lihat catatan)
- [x] `npm run build` hijau + `npm test` frontend: 25 tes lulus
- [x] Update `CHANGELOG.md` + centang status di atas

> **Catatan (jujur — sama dengan keputusan `github.ts`):** hooks stateful (`useWorkspaces`, `useGitHub`, dll) yang di-sketch di bawah **TIDAK diekstrak**. State di App.tsx saling terkait erat melalui closure (workspacesRef, activeWsIdRef, refreshTreeRef, socket, dan banyak handler yang saling memanggil) — memisahkannya ke hooks berisiko tinggi menciptakan stale-closure/race yang justru sudah diperbaiki oleh stress test R2/R3, dan nilainya tidak sebanding risikonya. Nilai refactor terbaik dari App.tsx (logika murni yang bisa diuji + komponen mandiri) sudah dilakukan. Ukuran terisa 1089 baris adalah koordinator state yang pada dasarnya satu potongan logika.

## Rencana hooks (ditahan — lihat catatan Task 6)

```
frontend/src/
├── hooks/useWorkspaces.ts   ← kelola tabs, buka/tutup/switch workspace, restore session
├── hooks/useGitHub.ts       ← connect, staging, commit, branch, pull, PR
├── hooks/useChatSocket.ts   ← socket events → state chat (atau via ChatPanel)
├── hooks/useFileSystem.ts   ← tree, selected file, open files, save
└── App.tsx                  ← merakit UI dari hooks (tetap satu layar besar, tapi state tersebar rapi)
```

**Sub-tugas:**
- [x] PRASYARAT: Vitest frontend aktif + tes `chatState.ts` pindah ke frontend
- [ ] Ekstrak `useWorkspaces` (paling independen)
- [ ] Ekstrak `useFileSystem` (tree + editor state)
- [ ] Ekstrak `useGitHub` (state GitHub + staging)
- [ ] Ekstrak `useChatSocket`
- [ ] `App.tsx` merakit hooks
- [ ] `npm run build` hijau + uji manual menyeluruh (multi-workspace, GitHub, chat)
- [ ] Update `CHANGELOG.md` + centang status di atas

---

## Log Progres (append-only)

| Tanggal | File | Perubahan | Status |
|---|---|---|---|
| 2026-08-02 | — | Dokumen dibuat. Semua target ⬜. | — |
| 2026-08-02 | `backend/src/tools.ts` | Pecah jadi `tools/` (12 modul + dispatcher index). Test 134 (126 pass, 8 symlink env), build hijau. | ✅ |
| 2026-08-02 | `backend/src/index.ts` | Pecah jadi `state.ts` + `chat-store.ts` + `tree.ts` + `routes/*` (9) + `socket.ts` + `app.ts` + `index.ts` tipis. Test 134 (126 pass, 8 symlink env), build hijau. | ✅ |
| 2026-08-02 | `backend/src/github.ts` | Pecah jadi `github/` (lfs.ts murni + index.ts inti; device-flow & push ditahan karena circular). Test 134 (126 pass, 8 symlink env), build hijau. | ✅ |
| 2026-08-02 | `frontend/src/styles.css` | Pecah jadi `styles.css` index + `styles/{base,chat,panels,github}.css`. Bundle CSS 73.69 kB identik (tidak ada yang hilang), build hijau. | ✅ |
| 2026-08-02 | — | **Prasyarat Vitest selesai** — Vitest v4.1.10 di frontend, `chatState.test.ts` pindah dari backend ke `frontend/src/lib/`, script `test` ditambah. | ✅ |
| 2026-08-02 | `frontend/src/components/ChatPanel.tsx` | Ekstrak logika notifikasi → `lib/notifications.ts` (+ 9 tes) & format/session → `lib/format.ts`; hapus duplikat lokal; fix `newSessionName(prev.length)`. Build hijau, 19 tes frontend lulus. | ✅ |
| 2026-08-02 | `frontend/src/App.tsx` | Ekstrak tipe + helper murni → `lib/workspace.ts` (+ 6 tes) & `BootstrapNotice` → komponen terpisah; hooks stateful ditahan (closure erat, risiko stale-closure). Build hijau, 25 tes frontend lulus. | ✅ |

---

## Referensi

- Prioritas #5 di `MULAI.md` — "Pecah modul besar — backend/src/index.ts, agent.ts, frontend/src/App.tsx masih terlalu besar".
- Pola yang diinginkan: `backend/src/security.ts` (logika murni, teruji, dipisah dari transport) — MULAI.md §3.
- Catatan: `agent.ts` (38 KB) juga besar tapi belum masuk target — evaluasi menyusul setelah 6 file ini beres.

# MULAI.md — Standar Proyek ElosAgent

> Baca file ini SETIAP KALI memulai sesi baru.
> File ini adalah **single source of truth** untuk konteks proyek, keputusan, dan standar.

---

## 1. Project Overview

**ElosAgent** — Web IDE lokal untuk vibe coding. UI ala Tasklet, konsep ala opencode/Cursor, jalan di `localhost`, single-user, self-host.

**Visi:**
- Aplikasi yang "pintar" bukan dari model AI-nya, tapi dari **harness + learning system** di sekelilingnya.
- User cukup **mengarahkan** — system yang kerja, belajar, dan makin pintar seiring waktu.
- **Gak perlu ganti chat & gak perlu ngulang** — compaction + memory vault + instincts.

**Tujuan jangka pendek:** Milestone 0 — skeleton backend + frontend tersambung.

---

## 2. Struktur File

```
D:\Elha\elosagent\
│
├── MULAI.md              ← (INI FILE) — baca dulu tiap sesi baru
├── PRD.md                ← Spesifikasi produk (APA yang dibangun) — v2
├── RESEARCH.md           ← Knowledge base riset (KENAPA & BAGAIMANA)
├── DECISIONS.md          ← Log keputusan arsitektur & desain (6 keputusan)
├── CHANGELOG.md          ← Log perubahan per milestone (M0, M2, M2b, M2c)
├── STRESSTEST.md         ← Uji ketahanan harness (S1–S15) — use-case nyata + log temuan
├── start.bat             ← Double klik buat jalanin app (auto-install kalau perlu)
├── install.bat            ← Install dependencies aja (kalau mau manual)
├── package.json          ← Root workspace monorepo (npm workspaces)
├── tsconfig.base.json    ← Base TypeScript config
├── .gitignore
│
├── backend/              ← Backend lokal (Node + Express + TS)
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env              ← API key (jangan commit)
│   ├── .env.example
│   └── src/
│       ├── index.ts      ← Server: Express + socket.io + REST API + WebSocket agent + memory API + GitHub API
│       ├── provider.ts   ← Multi-provider manager (CRUD, activate, key masking)
│       ├── agent.ts      ← Agent loop (LLM → tool → loop → stream) + verification + memory + compaction
│       ├── tools.ts      ← Tool registry + executor: file ops, shell, memory vault, browser (+ GitHub adapters)
│       ├── blockstore.ts ← Block Store: hasil tool besar → disk, context dapat preview + block id (read_block)
│       ├── github.ts     ← GitHub integration: auth PAT, ETag cache, repo ops, staging, commit Tree API
│       └── browser.ts    ← Playwright manager (console/network buffer, text-based)
│
├── frontend/             ← Frontend web (React + Vite + TS)
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── public/
│   │   └── favicon.svg
│   └── src/
│       ├── main.tsx       ← Entry point
│       ├── App.tsx        ← Root: 3-screen flow (workspace → provider → ide)
│       ├── styles.css     ← Global styles (navy/krem/coral/gold theme, ~1000+ baris)
│       └── components/
│           ├── WorkspaceSelect.tsx  ← Screen 1: pilih folder project / Open GitHub Repo
│           ├── GitHubConnect.tsx    ← Modal: connect PAT + browse repos
│           ├── CommitModal.tsx      ← Modal: commit & push (staging → GitHub)
│           ├── ProviderSetup.tsx    ← Screen 2: setup provider pertama
│           ├── ProviderSettings.tsx ← Modal: manage multi-provider
│           ├── FileTree.tsx         ← Sidebar: recursive file tree
│           ├── ChatPanel.tsx        ← Streaming chat + tool calls + markdown
│           └── TerminalPanel.tsx    ← Placeholder untuk M1
│
├── node_modules/
└── package-lock.json
```

---

## 3. Status Proyek Saat Ini

- **Fase:** Stabilization + GitHub Integration Phase 1–3 (connect, browse, edit, staging, commit via Tree API, push-local + secret scan, branch/pull/history/PR/conflict). UI minimalist premium.
- **Roadmap:** ~~M7–M11~~ ✅ → ~~UI Redesign~~ ✅ → ~~Chat persistence~~ ✅ → ~~Multi-session + Tools panel + Diff~~ ✅ → ~~Multi-workspace tabs~~ ✅ → ~~Background Explore~~ ✅ → ~~Stress test R1-R3~~ ✅ → **GitHub Integration Phase 1** ✅ → **Phase 2 (push-local + secret scan)** ✅ → **Phase 3 (branch/pull/history/PR/conflict)** ✅ → **Harness Efficiency Stage 1+2 (tool paralel + Block Store)** ✅ → **Stage 3+4 (fixed tool schema + `run_script`)** ✅ (→ Stage 5-7: section budget + structured handoff, subagent tiering, verification gate; → GitHub Phase 4: Device Flow, large file, LFS)
- **Port:** Frontend `:3105` (ELOS), Backend `:7676`
- **Layout:** [Files sidebar (dark navy, resizable)] | Chat KIRI (session tabs) | Workspace KANAN (tab: Preview / Code / Tools / **Explore** / Memory / Learning). Panel bisa **drag-resize**. Theme: Navy/Krem/Coral/Gold. Font: Inter + JetBrains Mono.
- **Frontend components:** 19 (WorkspaceSelect, **GitHubConnect**, **CommitModal**, **PushToGitHubModal**, **HistoryModal**, **CreatePRModal**, ProviderSetup, ProviderSettings, EditorPanel, FileTree, ChatPanel, TerminalPanel, MemoryPanel, PreviewPanel, LearningPanel, ToolsPanel, DiffEditorPanel, **ExplorePanel**)
- **Backend files:** 19 (+chat persistence, +**explore.ts**, +**session.ts**, +**github.ts**, +**secrets.ts**, +**blockstore.ts**)
- **Multi-workspace tabs:** Tab bar di header → buka banyak project sekaligus (local folder ATAU GitHub repo). Setiap tab punya state sendiri (tree, chat, editor, tools, diffs). **Persist 2-lapis**: localStorage + `~/.elosagent/session.json` (survive close browser & ganti browser). GitHub tab persist via localStorage format `gh:owner/repo@branch`.
- **GitHub Integration (Phase 1):** Connect dengan PAT (classic/fine-grained, detect otomatis). Browse repos → buka sebagai workspace. File tree via GitHub API (recursive + fallback lazy-load kalau truncated). Edit file → masuk **staging buffer** (persisted di `~/.elosagent/staging/`), BUKAN auto-commit. Commit & Push via Git Tree API (batch, atomic, conflict detection pakai baseSha). Agent tools (read_file/write_file/edit_file/glob/grep/list_dir) bekerja dengan repo GitHub. ETag conditional caching (304 tidak kena rate limit). Badge branch + indikator changed files di tab.
- **GitHub Integration (Phase 2):** **Push local → repo baru** dari header (tombol "⬆️ Push to GitHub" untuk workspace lokal). Modal: nama repo, deskripsi, public/private, branch. **Secret scan wajib** sebelum push — deteksi API keys/PAT/private keys (nama file + isi), respect `.gitignore`, temuan default di-exclude, konfirmasi risiko eksplisit untuk repo publik. Setelah push → workspace otomatis jadi GitHub-linked (bisa commit & push berikutnya).
- **GitHub Integration (Phase 3):** **Branch dropdown** di header (switch branch, staging per branch). **Pull latest** (update baseCommitSha untuk file non-staged). **Commit History** (list commit paginated, klik → github.com). **Create Pull Request** (dari branch aktif → pilih base). **Conflict resolve UI** di CommitModal: keep mine (overwrite remote) / keep theirs (discard local).
- **Block Store (P1/P3/P4):** Hasil tool yang besar **tidak di-inline** ke context. Ditulis utuh ke `.webide/blocks/{id}/result`, context cuma dapat **preview sadar-tool + block id**. Agent buka lagi bagian yang dibutuhkan pakai `read_block` (grep / range / tail) — **tanpa re-run tool**. Preview: `run_command` → baris error + nomor baris, `read_file` → symbol outline, `grep` → grouped per file, `glob`/`list_dir` → grouped per direktori. Terukur: log build 11 KB → 622 char (-94,5%).
- **Eksekusi tool paralel:** Tool call read-only yang independen dalam satu turn jalan barengan (maks 6). Write/shell/browser tetap serial — urutan terjaga.
- **Tool schema tetap (KV-cache):** 38 tool dikirim tiap call, urutan stabil, array di-freeze. Gating lama (`enable_tools`) dihapus — dia ngerusak prefix cache tiap unlock, dan itu jauh lebih mahal daripada ~3,3k token yang dihemat. Ada cache-integrity guard yang teriak di log kalau schema berubah di tengah sesi.
- **`run_script`:** Satu script JS (ESM) buat kerjaan borongan multi-file, ganti rantai panjang tool call. Data antara gak pernah masuk context — cuma yang di-`console.log` yang balik. Terukur: scan 40 file → **94 char**. Cross-platform, gate destruktif sama kayak `run_command`, source disimpan di `.webide/scripts/` (retensi 50).
- **Background Explore:** Auto-scan codebase saat buka workspace baru — stack detection, structure tree, file groups. **Zero LLM token**, non-blocking, abortable.
- **Multiple chat sessions:** Tab bar di chat → + baru, ✕ tutup, switch antar session (disabled saat agent running).
- **Tools execution:** Real-time activity log di panel kanan (tab 🔧 Tools) — auto-open + auto-scroll saat tool jalan. Chat **bersih** (hanya text).
- **Chat bubble:** User = putih + accent coral kanan. Assistant = cream tint + accent gold kiri. Minimalist premium.
- **Diff view:** Saat agent edit file → auto-switch ke Code tab, tampil diff hijau `+` / merah `-` dengan gutter line numbers.
- **Shell adaptif:** Deteksi Git Bash di Windows → Unix commands (tail, grep, cat) langsung jalan. Fallback: mapping ke PowerShell + error hint.
- **Pre-installed:** Playwright Chromium auto-install via `postinstall`. Agent tidak perlu install apa-apa.
- **Storage:** NO DB. Scripts → `.webide/scripts/` (retensi 50 terakhir). Blocks → `.webide/blocks/{id}/` (GitHub: `~/.elosagent/blocks/`, retensi 400 terakhir). Provider → `~/.elosagent/providers.json`. Session → `~/.elosagent/session.json`. GitHub auth → `~/.elosagent/github.json`. Cache → `~/.elosagent/cache/etag.json`. Staging → `~/.elosagent/staging/{owner}--{repo}--{branch}.json`. Memory → `.webide/memory/*.md` (GitHub: `~/.elosagent/memory/*.md`). Chat → `.webide/chat/conversation.json`. Tools → `.webide/chat/tools.json`.
- **File yang sudah ada:**
  - ✅ `PRD.md`, `RESEARCH.md`, `MULAI.md`, `DECISIONS.md`, `CHANGELOG.md`, `STRESSTEST.md`, `GITHUB_PLAN.md`
  - ⬜ `ARCHITECTURE.md`
  - ✅ Backend + Frontend lengkap

---

## 4. Standar Update File .md

Setiap kali mengubah file `.md`, ikuti aturan ini:

### 4.1 PRD.md (Spesifikasi Produk)
- Hanya diubah jika ada **perubahan keputusan** fitur/scope/arsitektur.
- Setiap perubahan = update `## Versi` di bawah judul.
- Jangan hapus — tulis ulang bagian yang berubah.

### 4.2 RESEARCH.md (Knowledge Base)
- **APPEND ONLY** — tidak pernah hapus konten lama.
- Tambah referensi baru:
  1. Tambah baris di `§1 Daftar Referensi` (tabel).
  2. Tulis ringkasan mekanisme di `§2` sebagai sub-bagian baru.
  3. Update `§3 Sintesis` jika ada temuan baru.
  4. Update `§4 Checklist Implementasi` jika relevan.
- Format entry baru: `### R{n} — Nama Sumber` dengan sub-bagian `**Mekanisme:**` dan `**Kenapa membantu:**`.

### 4.3 MULAI.md (File Ini)
- Diubah hanya jika:
  - Struktur file berubah.
  - Standar/sop berubah.
  - Status proyek berubah (milestone selesai).
- **Jaga tetap RINGKAS** — < 200 baris. Detail di file lain.

### 4.4 ARCHITECTURE.md (Arsitektur Teknis)
- Dibuat saat Milestone 0 selesai.
- Berisi: struktur folder, data flow, component tree, teknologi.
- Update saat ada perubahan arsitektur signifikan.

### 4.5 DECISIONS.md (Keputusan)
- Setiap keputusan arsitektur/desain dicatat.
- Format:
  ```markdown
  ## YYYY-MM-DD — Judul Keputusan
  **Konteks:** ...
  **Opsi:** ...
  **Keputusan:** ...
  **Alasan:** ...
  **Konsekuensi:** ...
  ```

### 4.6 CHANGELOG.md (Log Perubahan)
- Setiap milestone selesai → catat apa yang berubah.
- Format: `## M{n} — YYYY-MM-DD` dengan sub-bagian `Added`, `Changed`, `Fixed`.

---

## 5. Alur Kerja Standar

### 5.0 Cara Jalankan
1. **Install:** double klik `install.bat` (atau `start.bat` — auto-install kalau perlu)
2. **Jalankan:** double klik `start.bat`
3. **Buka:** `http://localhost:3105` di browser
4. **Pilih folder project** → **Setup provider (API key lewat web UI)** → **Mulai coding**

> Port: Frontend `:3105` (elos), Backend `:7676`. Semua tools (Playwright, TypeScript, dll) otomatis terinstall. API key diisi lewat web UI, **tidak perlu edit `.env` manual**.

### 5.1 Memulai sesi baru
1. Baca `MULAI.md` (file ini).
2. Baca `PRD.md` untuk paham scope.
3. Baca `DECISIONS.md` untuk paham keputusan sebelumnya.
4. Baca `CHANGELOG.md` untuk tau progress terakhir.
5. Lanjutkan milestone sesuai prioritas.

### 5.2 Menambah fitur
1. Cek PRD — fitur ini termasuk di mana?
2. Cek DECISIONS — ada keputusan terkait sebelumnya?
3. Implementasi.
4. Update CHANGELOG.
5. Update MULAI.md §3 (Status Proyek) jika milestone berubah.

### 5.3 Melakukan riset
1. Cek RESEARCH.md §1 — sudah pernah di-riset? kalau sudah, baca ringkasannya.
2. Kalau baru → tambah ke RESEARCH.md (append).
3. Update PRD jika riset mengubah keputusan.

---

## 6. Prinsip Arsitektur (dari Research)

Prinsip ini **WAJIB** dipegang dalam setiap keputusan teknis:

### P1: Context window adalah resource paling mahal
Semua desain harus meminimalkan token di context window. Jika informasi tidak diperlukan untuk turn saat ini → taruh di disk, di script, atau di window terpisah.

### P2: Lazy-load hampir semua hal — KECUALI prefix yang di-cache
Hanya system prompt & rules inti yang always-on. Skills, memory, isi file → load saat dibutuhkan.
**Tapi bukan tool schema.** Schema duduk di *prefix* request, sebelum percakapan — begitu dia berubah di tengah sesi, seluruh transkrip sesudahnya ikut kehilangan cache dan dihargai penuh lagi. Gating tool dulu hemat ~3,3k token/turn, tapi itu token *cache hit* (~10% harga), sementara sekali unlock harganya seluruh prompt. Sejak Stage 3 schema **tetap & lengkap** (38 tool, ~4,6k token, hangat di cache). Lazy-load itu buat **konten**, bukan buat prefix.

### P3: Ringkas hasil tool, jangan paste mentah
Log, screenshot, error → diringkas sebelum masuk context. Context awet 2–3× lebih lama.

### P4: Tulis ke disk sebelum kompaksi
Semua keputusan, progress, blocker harus di-persist sebelum context di-clear.

### P5: Agent jangan nebak — jalankan & verifikasi
Setiap output harus di-test (run command, buka browser) sebelum dianggap selesai. Self-correct loop.

### P6: Setiap koreksi user adalah data training
Simpan pola koreksi → jadi instinct dengan confidence. User makin sering pakai → app makin pintar.

### P7: Satu chat = banyak sesi model
UI tidak boleh merefleksikan batas context window. Backend otomatis compact + resume.

---

## 7. Teknologi

| Layer | Pilihan | Status |
|---|---|---|
| Bahasa | TypeScript (full-stack) | ✅ Final |
| Backend runtime | Node.js | ✅ Final |
| Frontend | React + Vite + TS | ✅ Final |
| Editor | Monaco (`@monaco-editor/react`) | ✅ Final — auto language, Ctrl+S save |
| Terminal | @xterm/xterm + node-pty | ✅ Final — PowerShell/Bash via WebSocket |
| Browser testing | Playwright | ✅ Final — text-based, console/network buffer |
| Memory | Markdown vault (seperti ECC) | ✅ Final — memory vault + instincts + learning system |
| LLM Provider | OpenAI-compatible (multi-provider) | ✅ Final — OpenRouter, Together, Groq, Ollama, dll |

---

## 8. Referensi Cepat

| Butuh | Baca |
|---|---|
| Spesifikasi fitur | `PRD.md` |
| Kenapa begini & riset | `RESEARCH.md` |
| Status proyek saat ini | `MULAI.md §3` |
| Uji ketahanan harness | `STRESSTEST.md` |
| Putusannya gimana | `DECISIONS.md` |
| Apa yang berubah | `CHANGELOG.md` |
| Arsitektur detail | `ARCHITECTURE.md` |
| Standar update file | `MULAI.md §4` |

---

## 9. Versi File Ini

- **v1 — 2026-07-29:** Dokumen dibuat. Standar proyek awal.
- **v2 — 2026-07-29:** Update struktur file (6 komponen frontend, 4 file backend). Update status M2c. Update teknologi (multi-provider).
- **v3 — 2026-07-30:** UI Upgrade — ChatPanel redesign (Stop/Resend/Lihat Proses), tema navy/krem/coral/gold, font Inter+JetBrains Mono, system notification styling, layout fix workspace-content. Tabel teknologi: Playwright & Memory → ✅.
- **v4 — 2026-07-31:** UI Redesign total — prototype style (dark sidebar, chat bubble putih, input rounded), project explorer tree, toggle panel per panel, file error 500 fix, chat persistence, multiple sessions, Tools panel, pill tool calls, diff view, system notification font monospace + strip tag, clear chat.
- **v5 — 2026-07-31:** Multi-workspace tabs (persist 2-lapis: localStorage + backend session.json). Background Explore agent (zero-LLM scan). Chat bubble minimalist premium (user putih/coral, assistant cream/gold). Drag-resize panel. Choice buttons. Shell adaptif (Git Bash detection). Pre-installed Playwright. Port 3105/7676. Provider+model di bubble. 3 ronde stress test GUI (62 issues, 25 fixed). Rich markdown (header, tabel, list, bold/italic). Tools auto-open. Working bar "Lihat Tools" button.
- **v6 — 2026-07-31:** GitHub Integration Phase 1 — connect PAT, browse repos, buka repo sebagai workspace, edit → staging buffer persisted, commit & push via Tree API, agent tools untuk GitHub repo. File baru: `github.ts`, `GitHubConnect.tsx`, `CommitModal.tsx`, `GITHUB_PLAN.md`. Storage GitHub: `~/.elosagent/github.json`, `~/.elosagent/staging/`, `~/.elosagent/cache/etag.json`.
- **v9 — 2026-08-02:** Harness Efficiency Stage 3+4 — **tool schema tetap & lengkap** (38 tool, frozen, `getToolDefinitions()`) supaya KV-cache prefix gak pernah batal; `enable_tools` dihapus dari schema (tinggal shim). Tool baru **`run_script`** buat kerjaan borongan multi-file (scan 40 file → 94 char). Fix: `process.exit()` motong 77% output script (pipe → file descriptor), stderr child bocor ke log server, label preview salah. P2 di §6 direvisi: lazy-load buat konten, bukan buat prefix. Storage baru: `.webide/scripts/`.
- **v8 — 2026-08-02:** Harness Efficiency Stage 1+2 — **Block Store** (`blockstore.ts`) + tool `read_block` + preview sadar-tool, dan **eksekusi tool paralel** untuk call read-only. Semua truncation ad-hoc di executor dihapus, diganti satu choke point `maybeOffload()`. Prinsip P1/P3/P4 sekarang jalan di jalur hasil tool. Storage baru: `.webide/blocks/`.
- **v7 — 2026-07-31:** GitHub Integration Phase 2 — push local → repo baru + secret scan wajib sebelum push. File baru: `secrets.ts`, `PushToGitHubModal.tsx`. Endpoint: `POST /api/github/scan-secrets`, `POST /api/github/push-local`. Tombol "⬆️ Push to GitHub" di header untuk workspace lokal.

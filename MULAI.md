# MULAI.md — ElosAgent

> **Baca file ini SETIAP KALI memulai sesi/chat baru. Cukup file ini.**
> Ini satu-satunya sumber kebenaran: apa proyeknya, cara jalanin, kondisi sekarang, risiko, dan apa yang harus dikerjakan berikutnya.
> Update terakhir: 2026-08-02

---

## 0. LANGSUNG KERJAKAN INI

Kalau kamu agent/AI yang baru masuk ke repo ini, urutannya:

1. Baca file ini sampai habis. Jangan mulai edit sebelum paham §5 (auth) dan §6 (risiko).
2. Pastikan baseline hijau dulu:
   ```sh
   npm install --ignore-scripts
   npm test          # harus 5/5 lulus
   npm run build     # harus sukses
   ```
   Kalau salah satu gagal — **perbaiki itu dulu**, jangan tambah fitur.
3. Ambil tugas nomor 1 dari §7 (Prioritas). Jangan lompat kecuali user bilang lain.
4. Sebelum commit: tes + build hijau, update `CHANGELOG.md`, update §4/§7 file ini kalau status berubah.

**Aturan keras:**
- Jangan pernah log / kirim ke browser: GitHub token, device code, provider API key. Respons ke browser wajib pakai bentuk auth tanpa token.
- Setiap perubahan logika = tambah unit test.
- Jangan nebak. Jalankan dan verifikasi (lihat §9 P5).

---

## 1. Apa Ini

**ElosAgent** — Web IDE lokal untuk vibe coding. Single-user, self-host, jalan di `localhost`. Konsep ala opencode/Cursor.

Produknya bukan model AI-nya, tapi **harness** di sekelilingnya: streaming chat, tool file & shell lokal, checkpoint, conversation recovery, memory/learning, project explore, dan GitHub workspace opsional. Bukan layanan hosted multi-user.

**Visi:** user cukup **mengarahkan** — system yang kerja, belajar, dan makin pintar. Gak perlu ganti chat, gak perlu ngulang (compaction + memory vault + instincts).

**Fokus jangka pendek:** stabilisasi, penguatan keamanan lokal, CI, dan pengujian GitHub end-to-end.

---

## 2. Cara Jalankan

**Untuk user (Windows):**
1. Double klik `install.bat` (atau langsung `start.bat` — auto-install).
2. Double klik `start.bat`.
3. Buka `http://localhost:3105`.
4. Pilih folder project → setup provider (API key lewat web UI, **tidak perlu edit `.env`**) → mulai coding.

**Untuk agent / dev:**
```sh
npm install          # termasuk postinstall Playwright Chromium
npm run dev          # frontend :3105, backend :7676
npm test             # Node test runner via tsx — 5 tes fokus
npm run build
```

Di environment terbatas, `npm install --ignore-scripts` cukup untuk test + build TypeScript, tapi Chromium tidak terpasang (fitur browser tool tidak jalan).

**Storage — NO DATABASE.** Semua file:
| Data | Lokasi |
|---|---|
| Provider | `~/.elosagent/providers.json` |
| Session/tab | `~/.elosagent/session.json` |
| GitHub auth | `~/.elosagent/github.json` |
| ETag cache | `~/.elosagent/cache/etag.json` |
| Staging GitHub | `~/.elosagent/staging/{owner}--{repo}--{branch}.json` |
| Memory | `.webide/memory/*.md` (repo GitHub: `~/.elosagent/memory/*.md`) |
| Chat | `.webide/chat/conversation.json` |
| Tools log | `.webide/chat/tools.json` |

---

## 3. Struktur File

```
elosagent/
├── MULAI.md              ← (INI FILE) baca dulu tiap sesi baru — satu-satunya yang wajib
├── CHANGELOG.md          ← log perubahan per milestone
├── PRD.md                ← spesifikasi produk (opsional, kalau butuh detail scope)
├── RESEARCH.md           ← knowledge base riset (append-only)
├── DECISIONS.md          ← log keputusan arsitektur
├── STRESSTEST.md         ← uji ketahanan harness (S1–S15)
├── GITHUB_PLAN.md        ← rencana integrasi GitHub
├── start.bat / install.bat
├── package.json          ← root npm workspaces
├── tsconfig.base.json
│
├── backend/src/
│   ├── index.ts      ← Express + socket.io + REST + WebSocket agent + memory API + GitHub API
│   ├── agent.ts      ← agent loop (LLM → tool → loop → stream) + verification + memory + compaction + abort
│   ├── tools.ts      ← 20 tools: file ops, shell, memory vault, browser, GitHub adapters
│   ├── github.ts     ← auth PAT + Device Flow, ETag cache, repo ops, staging, commit Tree API, LFS attributes
│   ├── secrets.ts    ← secret scan sebelum push
│   ├── provider.ts   ← multi-provider (CRUD, activate, key masking)
│   ├── browser.ts    ← Playwright manager (console/network buffer, text-based)
│   ├── explore.ts    ← background codebase scan (zero LLM token)
│   └── session.ts    ← persist workspace tabs
│
└── frontend/src/
    ├── main.tsx, App.tsx    ← root: 3-screen flow (workspace → provider → ide), state semua tab
    ├── api.ts               ← bootstrap auth REST (lihat §5)
    ├── styles.css           ← tema navy/krem/coral/gold
    └── components/          ← 19 komponen: WorkspaceSelect, GitHubConnect, CommitModal,
                                PushToGitHubModal, HistoryModal, CreatePRModal, ProviderSetup,
                                ProviderSettings, EditorPanel, FileTree, ChatPanel, TerminalPanel,
                                MemoryPanel, PreviewPanel, LearningPanel, ToolsPanel,
                                DiffEditorPanel, ExplorePanel
```

**Catatan:** `backend/src/index.ts`, `agent.ts`, dan `frontend/src/App.tsx` sudah besar. Kalau menyentuhnya, pertimbangkan pecah modul.

---

## 4. Status Sekarang (2026-08-02)

**Fase:** Stabilization. Semua fitur inti + GitHub Phase 1–4 backend selesai. Build & test hijau.

**Sudah selesai:** M7–M11 → UI Redesign → Chat persistence → Multi-session + Tools panel + Diff → Multi-workspace tabs → Background Explore → Stress test R1–R3 → GitHub Phase 1 (PAT, browse, staging, commit Tree API) → Phase 2 (push-local + secret scan) → Phase 3 (branch/pull/history/PR/conflict) → Phase 4 backend (Device Flow + LFS attributes) → Build repair + security hardening.

**Verifikasi terakhir (2026-08-02):** copy bersih di `/tmp` — `npm install --ignore-scripts`, `npm test` (5/5), `npm run build` ✅. **Belum** ada CI, belum ada E2E berkredensial, belum ada suite integrasi/browser.

**Highlight fitur:**
- **Layout:** [Files sidebar navy, resizable] | Chat KIRI (session tabs) | Workspace KANAN (Preview / Code / Tools / Explore / Memory / Learning). Panel drag-resize. Font Inter + JetBrains Mono.
- **Multi-workspace tabs:** banyak project sekaligus (folder lokal atau repo GitHub), state terpisah per tab. Persist 2 lapis: localStorage + `~/.elosagent/session.json`. Tab GitHub format `gh:owner/repo@branch`.
- **GitHub:** connect PAT (classic/fine-grained, auto-detect) + Device Flow opsional. Browse repo → jadi workspace. Edit → **staging buffer** (bukan auto-commit). Commit batch atomic via Tree API dengan conflict detection `baseSha`. Push local → repo baru + secret scan wajib. Branch switch, pull, history, create PR, conflict resolve (keep mine / keep theirs). ETag caching (304 tidak kena rate limit).
- **Background Explore:** auto-scan codebase saat buka workspace — stack detection, structure tree, file groups. Zero LLM token, non-blocking, abortable.
- **Tools panel:** activity log real-time, auto-open + auto-scroll. Chat tetap bersih (teks saja).
- **Diff view:** agent edit file → auto-switch ke Code tab, diff hijau `+` / merah `-`.
- **Shell adaptif:** deteksi Git Bash di Windows → perintah Unix jalan langsung. Fallback mapping PowerShell + error hint.

---

## 5. Model Autentikasi (WAJIB PAHAM SEBELUM EDIT)

Saat backend start, dibuat **session token acak per-proses**. Frontend memanggil `GET /api/health/bootstrap` (tanpa auth), menyimpan token di memori, lalu menambahkan header `x-elos-token` **hanya** untuk request same-origin ke `/api/*`, dan mengirim token itu di Socket.IO auth. REST dan socket juga mengecek origin.

Wrapper fetch **sengaja tidak menyentuh** request Vite/HMR, websocket, cross-origin, atau non-API. UI tetap render walau bootstrap gagal menghubungi backend.

> ⚠️ Ini **hanya penjaga app lokal, bukan security boundary**. Bootstrap menyerahkan token ke pemanggil mana pun yang diterima, dan kebijakan origin menerima loopback di port mana pun. Memperketat ini = tugas prioritas #1.

**GitHub / Device Flow / LFS:**
- PAT: token mentah hanya disimpan backend di `~/.elosagent/github.json`. Respons ke browser pakai bentuk publik tanpa token.
- Device Flow: opsional, muncul hanya kalau `ELOS_GITHUB_CLIENT_ID` (atau `GITHUB_CLIENT_ID`) di-set. Tiap flow punya ID opak, expiry, dan jadwal polling yang dipaksakan server. Flow ID basi ditolak; `slow_down` dari GitHub menambah interval 5 detik. Token hasilnya divalidasi + disimpan backend, **tidak pernah** dikirim ke browser.
- Push-local: secret scan dulu, lalu boleh menambahkan `.gitignore` hasil inferensi **hanya** pada commit remote pertama dan **hanya** kalau belum ada file semacam itu.
- LFS: backend mem-parse aturan `.gitattributes` root secara berurutan dan menandai respons tree/folder/file dengan `isLfs`. Didukung: basename umum, anchored, `**`, `*`, `?`, character class. Frontend membiarkan isi pointer apa adanya, menampilkan peringatan terpisah, dan mematikan tulis + Save di editor.

---

## 6. Risiko & Batasan yang Diketahui

- **Tidak ada sandbox.** Perintah shell agent jalan langsung di host dengan permission user. Command guard + checkpoint mengurangi kesalahan, bukan isolasi.
- **Bootstrap trust lemah.** `/api/health/bootstrap` tanpa auth mengembalikan session token; loopback origin di port mana pun diterima.
- **Tidak ada CI.** Verifikasi manual. Ada unit test fokus untuk conversation repair & LFS, tapi belum ada suite integrasi/browser.
- Device Flow & perilaku GitHub API **belum diuji dengan kredensial asli**. Jangan log token/device code saat menambah E2E.
- LFS hanya mengenali pointer dan mencegah edit di UI — **tidak** download/upload objek LFS.
- Preview file binary/besar dari remote masih terbatas. Push-local bisa meninggalkan repo baru kosong kalau langkah upload berikutnya gagal.
- Provider secret & GitHub auth disimpan sebagai file lokal biasa. Tinjau permission file / enkripsi sebelum distribusi lebih luas.

---

## 7. Prioritas Kerja Berikutnya

1. **Redesign bootstrap & origin trust** — supaya halaman loopback sembarangan tidak bisa mendapat token proses. Jangan rusak Vite dev mode dan Socket.IO.
2. **Tambah CI** untuk `npm test` + `npm run build`, lalu perluas tes: timing/race Device Flow, abort backoff, API bootstrap, pengumpulan file push, route GitHub.
3. **E2E GitHub berkredensial** — PAT, semua terminal state Device Flow + `slow_down`, staging/commit, exclusion push-local, repo LFS asli.
4. **Sandbox / permission model nyata** untuk shell & file tool di host.
5. **Handling file besar/binary** dan transfer objek Git LFS sungguhan — hanya kalau memang masuk scope produk.

---

## 8. Aturan Update Dokumen

| File | Aturan |
|---|---|
| `MULAI.md` (ini) | Update kalau struktur, status, risiko, atau prioritas berubah. **Jaga tetap ringkas.** Ini yang dibaca sesi baru. |
| `CHANGELOG.md` | Setiap milestone/perubahan selesai → catat. Format `## M{n} — YYYY-MM-DD` dengan `Added`, `Changed`, `Fixed`. |
| `PRD.md` | Hanya kalau ada perubahan keputusan fitur/scope. Tulis ulang bagian yang berubah, jangan hapus. Update `## Versi`. |
| `RESEARCH.md` | **APPEND ONLY.** Entry baru `### R{n} — Nama Sumber` dengan `**Mekanisme:**` dan `**Kenapa membantu:**`. Update §1 tabel, §3 sintesis, §4 checklist. |
| `DECISIONS.md` | Setiap keputusan arsitektur/desain. Format: `## YYYY-MM-DD — Judul` + `Konteks`, `Opsi`, `Keputusan`, `Alasan`, `Konsekuensi`. |
| `ARCHITECTURE.md` | Belum dibuat. Isi: struktur folder, data flow, component tree. |

**Alur menambah fitur:** cek PRD → cek DECISIONS → implementasi → tes + build hijau → update CHANGELOG → update §4/§7 file ini.

---

## 9. Prinsip Arsitektur (WAJIB)

- **P1 — Context window adalah resource paling mahal.** Minimalkan token. Info yang tidak dibutuhkan turn ini → taruh di disk/script/window terpisah.
- **P2 — Lazy-load hampir semua hal.** Hanya system prompt & rules inti yang always-on. Tools, skills, workflow → load saat dibutuhkan.
- **P3 — Ringkas hasil tool, jangan paste mentah.** Log, screenshot, error → diringkas dulu. Context awet 2–3× lebih lama.
- **P4 — Tulis ke disk sebelum kompaksi.** Keputusan, progress, blocker harus persist sebelum context di-clear.
- **P5 — Jangan nebak, jalankan & verifikasi.** Setiap output di-test (run command, buka browser) sebelum dianggap selesai.
- **P6 — Setiap koreksi user adalah data training.** Simpan pola koreksi → jadi instinct dengan confidence.
- **P7 — Satu chat = banyak sesi model.** UI tidak boleh merefleksikan batas context window. Backend auto compact + resume.

---

## 10. Teknologi

| Layer | Pilihan |
|---|---|
| Bahasa | TypeScript (full-stack) |
| Backend | Node.js + Express 5 + Socket.IO |
| Frontend | React 19 + Vite |
| Editor | Monaco (`@monaco-editor/react`) — auto language, Ctrl+S save |
| Terminal | @xterm/xterm + node-pty (PowerShell/Bash via WebSocket) |
| Browser testing | Playwright — text-based, console/network buffer |
| Memory | Markdown vault + instincts + learning system |
| LLM Provider | OpenAI-compatible multi-provider (OpenRouter, Together, Groq, Ollama, dll) |
| Port | Frontend `:3105` (ELOS), Backend `:7676` |

---

## 11. Riwayat Versi File Ini

- **v1–v2 (2026-07-29):** dokumen dibuat, standar proyek awal, multi-provider.
- **v3 (2026-07-30):** UI upgrade — ChatPanel redesign, tema navy/krem/coral/gold, font Inter + JetBrains Mono.
- **v4 (2026-07-31):** UI redesign total, project explorer, chat persistence, multiple sessions, Tools panel, diff view.
- **v5 (2026-07-31):** Multi-workspace tabs, Background Explore, drag-resize, shell adaptif, pre-installed Playwright, port 3105/7676, stress test R1–R3.
- **v6 (2026-07-31):** GitHub Phase 1 — PAT, browse, staging buffer, commit Tree API.
- **v7 (2026-07-31):** GitHub Phase 2 — push local + secret scan wajib.
- **v8 (2026-08-02):** GitHub Phase 4 backend (Device Flow + LFS attributes). Build repair: modul hilang dipulihkan, kebocoran token diperbaiki, conversation repair diperbaiki, LFS read-only benar. Tes 5/5 + build hijau.
- **v9 (2026-08-02):** `HANDOFF.md` digabung ke sini. **MULAI.md sekarang satu-satunya file yang wajib dibaca saat memulai sesi baru.**

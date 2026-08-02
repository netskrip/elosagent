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
   npm test          # harus 235/235 lulus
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
npm test             # Node test runner via tsx — 235 tes fokus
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
├── DECISIONS.md          ← log keputusan arsitektur
├── STRESSTEST.md         ← uji ketahanan harness (S1–S15)
├── RESEARCH.md           ← catatan riset (APPEND ONLY, sudah berisi)
├── GITHUB_PLAN.md        ← rencana fase integrasi GitHub
├── UX_IMPLEMENTATION.md  ← catatan implementasi UX
├── .github/workflows/ci.yml  ← CI: npm ci → npm test → npm run build (Node 20.x/22.x)
│                             ⚠ kalau file ini TIDAK ADA di repo, tambahkan manual —
│                             GitHub App tidak punya izin `workflows` untuk push-nya
├── start.bat / install.bat
├── package.json          ← root npm workspaces
├── package-lock.json     ← WAJIB di-commit — CI pakai `npm ci`
├── tsconfig.base.json
│
├── backend/src/
│   ├── index.ts      ← Express + socket.io + REST + WebSocket agent + memory API + GitHub API
│   ├── security.ts   ← allow-list origin, deteksi loopback, gate bootstrap, banding token (murni, teruji)
│   ├── agent.ts      ← agent loop (LLM → tool → loop → stream) + verification + memory + compaction + abort
│   ├── tools.ts      ← 20 tools: file ops, shell, memory vault, browser, GitHub adapters
│   ├── github.ts     ← auth PAT + Device Flow, ETag cache, repo ops, staging, commit Tree API, LFS attributes
│   ├── secrets.ts    ← secret scan sebelum push
│   ├── provider.ts   ← multi-provider (CRUD, activate, key masking)
│   ├── browser.ts    ← Playwright manager (console/network buffer, text-based)
│   ├── explore.ts    ← background codebase scan (zero LLM token)
│   ├── repomap.ts    ← peta struktur repo untuk konteks agent
│   ├── checkpoint.ts ← checkpoint & rollback perubahan file
│   ├── verify.ts     ← verify gate: cek project sendiri jadi syarat "selesai" (M19)
│   ├── llmerror.ts   ← klasifikasi kegagalan provider + kebijakan retry/backoff (M20)
│   ├── learning.ts   ← instincts + pola koreksi user (P6)
│   ├── skills.ts     ← skill/workflow yang di-lazy-load (P2)
│   ├── subagent.ts   ← eksekusi sub-task terisolasi
│   ├── onboard.ts    ← alur perkenalan project baru
│   ├── recent.ts     ← daftar workspace terakhir
│   ├── servers.ts    ← dev-server / proses jangka panjang
│   └── session.ts    ← persist workspace tabs
│
└── frontend/src/
    ├── main.tsx, App.tsx    ← root: 3-screen flow (workspace → provider → ide), state semua tab
    ├── api.ts               ← bootstrap auth REST + status bootstrap (lihat §5)
    ├── i18n.ts              ← kamus `en` + `id`. Setiap string baru WAJIB ditambah di KEDUANYA
    ├── styles.css           ← tema navy/krem/coral/gold
    ├── lib/chatState.ts     ← aturan transkrip (murni, diuji dari backend runner)
    ├── lib/notifications.ts ← parser notifikasi sistem `[Type] …` + ikon/badge (murni, M19)
    └── components/          ← 19 komponen: WorkspaceSelect, GitHubConnect, CommitModal,
                                PushToGitHubModal, HistoryModal, CreatePRModal, ProviderSetup,
                                ProviderSettings, EditorPanel, FileTree, ChatPanel, TerminalPanel,
                                MemoryPanel, PreviewPanel, LearningPanel, ToolsPanel,
                                DiffEditorPanel, ExplorePanel, LanguageSwitcher
```

**Catatan:** `backend/src/index.ts`, `agent.ts`, dan `frontend/src/App.tsx` sudah besar. Kalau menyentuhnya, pertimbangkan pecah modul — `security.ts` adalah contoh pola yang diinginkan (logika murni, teruji, dipisah dari transport).

---

## 4. Status Sekarang (2026-08-02)

**Fase:** Stabilization. Semua fitur inti + GitHub Phase 1–4 backend selesai. Build & test hijau.

**Sudah selesai:** M7–M11 → UI Redesign → Chat persistence → Multi-session + Tools panel + Diff → Multi-workspace tabs → Background Explore → Stress test R1–R3 → GitHub Phase 1 (PAT, browse, staging, commit Tree API) → Phase 2 (push-local + secret scan) → Phase 3 (branch/pull/history/PR/conflict) → Phase 4 backend (Device Flow + LFS attributes) → Build repair + security hardening → Bootstrap/origin trust redesign + CI → Tes timing/race Device Flow (offline, tanpa kredensial) → M18: Checkpoint UI + perbaikan blank-chat → Tes abort back-off + pengumpulan file push (dan perbaikan symlink push) → **M19: Verify Gate (lapis harness)**.

**Verifikasi terakhir (2026-08-02):** copy bersih di `/tmp` — `npm install --ignore-scripts`, `npm test` (235/235: 2 agent + 3 github + 17 security + 7 secret scanner + 15 Device Flow + 17 checkpoint + 10 chat-state + 40 retry/abort + 28 push-file + 33 verify gate + 11 notifikasi UI + 52 klasifikasi error provider), `npm run build` ✅. Verify gate lolos mutation check (21/21). Kebijakan error provider (M20) juga: 9/9 mutasi tertangkap — satu sempat lolos (cek WAF pada 403) dan tesnya ditambah sampai tertangkap. CI **belum aktif di GitHub** — workflow-nya sudah ditulis tapi gagal di-push (GitHub App tidak punya izin `workflows`); lihat §7.5, harus ditambah manual oleh user. **Belum** ada E2E berkredensial, belum ada suite integrasi/browser.

**Highlight fitur:**
- **Layout:** [Files sidebar navy, resizable] | Chat KIRI (session tabs) | Workspace KANAN (Preview / Code / Tools / Explore / Memory / Learning). Panel drag-resize. Font Inter + JetBrains Mono.
- **Multi-workspace tabs:** banyak project sekaligus (folder lokal atau repo GitHub), state terpisah per tab. Persist 2 lapis: localStorage + `~/.elosagent/session.json`. Tab GitHub format `gh:owner/repo@branch`.
- **GitHub:** connect PAT (classic/fine-grained, auto-detect) + Device Flow opsional. Browse repo → jadi workspace. Edit → **staging buffer** (bukan auto-commit). Commit batch atomic via Tree API dengan conflict detection `baseSha`. Push local → repo baru + secret scan wajib. Branch switch, pull, history, create PR, conflict resolve (keep mine / keep theirs). ETag caching (304 tidak kena rate limit).
- **Background Explore:** auto-scan codebase saat buka workspace — stack detection, structure tree, file groups. Zero LLM token, non-blocking, abortable.
- **Tools panel:** activity log real-time, auto-open + auto-scroll. Chat tetap bersih (teks saja).
- **Diff view:** agent edit file → auto-switch ke Code tab, diff hijau `+` / merah `-`. **Reject benar-benar mengembalikan file** (agent sudah menulis ke disk sebelum diff tampil).
- **Checkpoint UI (M18):** tombol ⟲ di header → daftar checkpoint (label, waktu, hash) + Restore dengan konfirmasi dua langkah. Snapshot otomatis sebelum tiap giliran agent; riwayat **append-only** jadi rollback pun bisa dibatalkan.
- **Push local aman:** pengumpulan file menolak symlink yang keluar dari folder workspace (link ke `/etc` dulu ikut ter-upload), tidak pernah recurse ke symlink direktori (loop `sub/loop -> ..` dulu bikin stack habis), dan memangkas direktori yang di-ignore sebelum ditelusuri.
- **Verify Gate (M19):** giliran yang mengedit file tidak bisa selesai sebelum cek milik project sendiri (`typecheck` → `test` → `build`) hijau. Cek dijalankan otomatis, **nol token LLM**; kalau merah, kegagalan dikirim balik ke model sudah dipangkas (~2KB, baris lolos dibuang, rahasia diredaksi) dengan maksimal 3 percobaan perbaikan — dan berhenti lebih awal begitu perbaikan tidak mengubah apa pun (sidik jari kegagalan sama dua kali). Override per-workspace di `.webide/verify.json`, matikan total dengan `ELOS_VERIFY=off`. Workspace GitHub dilewati (tidak ada filesystem lokal).
- **Shell adaptif:** deteksi Git Bash di Windows → perintah Unix jalan langsung. Fallback mapping PowerShell + error hint.

---

## 5. Model Autentikasi (WAJIB PAHAM SEBELUM EDIT)

Saat backend start, dibuat **session token acak per-proses**. Frontend memanggil `GET /api/health/bootstrap` (tanpa token), menyimpan token di memori, lalu menambahkan header `x-elos-token` **hanya** untuk request same-origin ke `/api/*`, dan mengirim token itu di Socket.IO auth. Semua aturan origin/bootstrap ada di `backend/src/security.ts` — fungsi murni, tanpa Express/Socket.IO, supaya bisa di-unit-test (`backend/test/security.test.ts`).

**Allow-list origin (persis, tidak ada lagi "loopback port apa pun"):** diturunkan dari satu konstanta `FRONTEND_PORT = 3105` → `http://localhost:3105`, `http://127.0.0.1:3105`, `http://[::1]:3105`. `:5173` sudah **tidak** dipercaya. Allow-list yang sama dipakai CORS, gate REST, dan handshake socket.

- `ELOS_FRONTEND_ORIGIN` — origin tambahan, boleh **dipisah koma**. Tiap entri di-trim, slash di ujung dibuang, dan divalidasi (scheme + host + port opsional, tanpa path). Entri rusak diabaikan + warning.
- Origin **kosong** (tidak ada header `Origin`) tetap diterima. Ini bukan lubang: browser tidak mengirim `Origin` untuk XHR same-origin lewat proxy Vite dan untuk transport polling socket.io. Menolaknya bikin semua handshake mati. Request cross-origin dari browser **selalu** membawa `Origin` dan ditolak, dan token tetap wajib untuk semua kecuali bootstrap.
- `frontend/vite.config.ts` memakai `strictPort: true` (server + preview). Vite sekarang **gagal keras** kalau 3105 dipakai, bukan diam-diam pindah ke port yang tidak dipercaya backend.

**Gate `/api/health/bootstrap`** (tetap tanpa token — inilah yang membagikan token), harus lolos **semua** lapis, berurutan:
1. **Peer loopback** — `req.socket.remoteAddress` harus `127.0.0.0/8`, `::1`, atau `::ffff:127.0.0.1` (bracket & zone suffix ditangani). Dilewati kalau `ELOS_TRUST_REMOTE_BOOTSTRAP` truthy (skenario LAN + `ELOS_FRONTEND_ORIGIN`).
2. **`Sec-Fetch-Site`** — kalau ada, harus `same-origin` atau `none`. `same-site` & `cross-site` ditolak. Inilah yang memblok `localhost:9999 → localhost:7676`: beda port = same-site tapi cross-origin. Header absen (curl, browser lama) lolos lapis ini dan ditangkap lapis lain.
3. **`Origin`** — kalau ada, wajib ada di allow-list persis.

Ditolak → `403 { error: 'Bootstrap not permitted' }` tanpa alasan/origin (alasan hanya masuk log server, sekali per pasangan reason+origin). Sukses → header `Cache-Control: no-store`, `Pragma: no-cache`, `Vary: Origin, Sec-Fetch-Site`, body cuma `{ token }` (field `origins` sudah dihapus, tidak ada yang memakainya).

Perbandingan token di gate REST dan handshake socket pakai `crypto.timingSafeEqual` (dengan pengecekan panjang), bukan `!==`.

Wrapper fetch **sengaja tidak menyentuh** request Vite/HMR, websocket, cross-origin, atau non-API. UI tetap render walau bootstrap gagal — status bootstrap (`ok` / `forbidden` / `unreachable`) diekspos lewat `getBootstrapStatus()` dan ditampilkan sebagai banner yang menjelaskan supaya app dibuka di `http://localhost:3105`.

> ⚠️ Ini **penjaga app lokal, bukan security boundary**. Lihat §6 untuk batas yang tersisa.

**GitHub / Device Flow / LFS:**
- PAT: token mentah hanya disimpan backend di `~/.elosagent/github.json`. Respons ke browser pakai bentuk publik tanpa token.
- Device Flow: opsional, muncul hanya kalau `ELOS_GITHUB_CLIENT_ID` (atau `GITHUB_CLIENT_ID`) di-set. Tiap flow punya ID opak, expiry, dan jadwal polling yang dipaksakan server. Flow ID basi ditolak; `slow_down` dari GitHub menambah interval 5 detik. Token hasilnya divalidasi + disimpan backend, **tidak pernah** dikirim ke browser.
- Push-local: secret scan dulu, lalu boleh menambahkan `.gitignore` hasil inferensi **hanya** pada commit remote pertama dan **hanya** kalau belum ada file semacam itu.
- LFS: backend mem-parse aturan `.gitattributes` root secara berurutan dan menandai respons tree/folder/file dengan `isLfs`. Didukung: basename umum, anchored, `**`, `*`, `?`, character class. Frontend membiarkan isi pointer apa adanya, menampilkan peringatan terpisah, dan mematikan tulis + Save di editor.

---

## 6. Risiko & Batasan yang Diketahui

- **Tidak ada sandbox.** Perintah shell agent jalan langsung di host dengan permission user. Command guard + checkpoint mengurangi kesalahan, bukan isolasi.
- **Bootstrap masih bisa di-curl dari mesin yang sama.** Proses lokal tanpa header browser (`Origin`/`Sec-Fetch-Site` absen) lolos gate dan dapat token. Ini **batas yang diterima**: proses semacam itu sudah bisa membaca `~/.elosagent/*` langsung. Yang sudah ditutup adalah jalur *browser* dari halaman loopback port lain.
- **Belum ada E2E/integrasi.** Tes masih unit-level — belum ada suite integrasi/browser. Perlu diingat: **CI belum jalan sama sekali** (workflow belum ter-push, §7.5 #1), jadi tiap commit harus diverifikasi manual dengan `npm test` + `npm run build`.
- Device Flow & perilaku GitHub API **belum diuji dengan kredensial asli**. Jangan log token/device code saat menambah E2E.
- LFS hanya mengenali pointer dan mencegah edit di UI — **tidak** download/upload objek LFS.
- Preview file binary/besar dari remote masih terbatas. Push-local bisa meninggalkan repo baru kosong kalau langkah upload berikutnya gagal.
- Provider secret & GitHub auth disimpan sebagai file lokal biasa. Tinjau permission file / enkripsi sebelum distribusi lebih luas.

---

## 7. Prioritas Kerja Berikutnya

> **Update terbaru (2026-08-02, M19):** arah produk dipertegas — ElosAgent adalah **harness yang
> membuat model murah berperilaku seperti model mahal**, dan bisa membuktikannya (lihat
> `DECISIONS.md` 2026-08-02 dan `RESEARCH.md` R12). Konsekuensinya prioritas di bawah ditambah tiga
> item baru (#3 routing per-fase, #4 eval harness, #5 verifier independen) dengan urutan yang
> disengaja: **yang paling murah dulu**. Verify Gate (item pertama dari arah ini) sudah **selesai**
> sesi ini — 178 tes. Yang sengaja **tidak** dibangun: lapis graph/DAG orchestrator; buktinya paling
> lemah dan paling tidak relevan untuk IDE lokal satu pengguna, di mana manusia adalah control flow.
>
> **Update sebelumnya (2026-08-02):** prioritas #2 (perluas tes) berlanjut — sekarang **134 tes**.
> Sesi ini menutup abort back-off dan pengumpulan file push, dan menemukan tiga bug nyata di
> jalur push (symlink keluar workspace ikut ter-upload, loop symlink bikin stack habis,
> `node_modules` ditelusuri penuh). Item "checkpoint belum punya UI" sudah **selesai**.
> Prioritas #1 (E2E GitHub berkredensial) **masih terbuka** dan tetap milik user (§7.5 #2).
> Catatan utang baru: frontend belum punya test runner sendiri — logika murni frontend diuji lewat
> `backend/test/chatstate.test.ts` yang mengimpor `frontend/src/lib/chatState.ts` langsung.
> Itu solusi sementara; menambah Vitest di frontend adalah kandidat kuat untuk sesi berikutnya.

1. **E2E GitHub berkredensial** — PAT, semua terminal state Device Flow + `slow_down`, staging/commit, exclusion push-local, repo LFS asli. Jangan log token/device code.
2. **Perluas tes** di luar unit security — **sisa** yang belum: route GitHub (handler REST-nya
   sendiri) dan tes integrasi HTTP untuk gate bootstrap/REST.
   ✅ *Sudah selesai:* timing/race Device Flow (`backend/test/deviceflow.test.ts`, 15 tes offline —
   throttle interval, `slow_down` berlipat, poll konkuren, expiry lokal, terminal state, dan
   jaminan token/device code tidak bocor ke pemanggil).
   ✅ *Sudah selesai:* abort back-off (`backend/test/retry.test.ts`, 35 tes — status transient vs
   permanen, jadwal back-off + jitter, exhaustion, dan abort menang dari tiap posisi) dan
   pengumpulan file push (`backend/test/pushfiles.test.ts`, 28 tes — .gitignore, exclude,
   biner vs teks, plafon 100MB, symlink).
   ⚠ Tes integrasi HTTP butuh backend hidup; `node-pty` perlu native build, jadi di environment
   agent (`--ignore-scripts`) ini biasanya **tidak bisa dijalankan** — lihat §7.5 no. 3.
3. **Routing per-fase (`PLAN` / `EXECUTE` / `VERIFY`)** — generalisasi "reasoning sandwich" (R12)
   yang cocok untuk IDE multi-provider: bukan cuma menukar reasoning effort, tapi menukar
   **model**-nya. Model kuat di PLAN dan VERIFY (sedikit token, leverage tinggi), model murah/lokal
   di EXECUTE (mayoritas token, leverage rendah — rencananya sudah jadi, dan Verify Gate yang
   menangkap kesalahannya). Mapper murni `(phase, providerCaps) → requestParams` dengan pola
   `security.ts`; probe kapabilitas + strip-and-retry sekali kalau provider menolak field
   `reasoning`. Tampilkan biaya per fase di Tools panel. Selisih harga antar-model jauh lebih besar
   daripada antar-effort, jadi ini penghematan token terbesar yang tersedia.
4. **Eval harness** — 10–20 tugas nyata dengan cek deterministik, runner yang mencatat pass rate +
   token + jumlah giliran ke `.webide/evals/`. Metrik utamanya adalah klaim produk itu sendiri:
   *model murah + harness penuh* vs *model frontier telanjang*. Tanpa ini, item #3 dan #5 cuma
   tebakan; dengan ini tiap perubahan harness bisa diukur pada kode sendiri, bukan pada benchmark
   orang lain.
5. **Verifier LLM independen** — hanya untuk yang tidak bisa dilihat tes: apakah perubahan benar
   sesuai permintaan, dan apakah ia curang (menghapus fitur/melemahkan assertion) supaya gate
   hijau. Jalan **hanya setelah** Verify Gate hijau, konteks bersih lewat `subagent.ts`, input =
   task + diff + output gate (bukan riwayat chat pembuatnya — independensi itu seluruh nilainya),
   tool read-only dipaksa di level registry. Verdict tak terbaca = `fail`, tidak pernah `pass`.
6. **Sandbox / permission model nyata** untuk shell & file tool di host.
7. **Handling file besar/binary** dan transfer objek Git LFS sungguhan — hanya kalau memang masuk scope produk.
8. **Pecah modul besar** — `backend/src/index.ts`, `agent.ts`, `frontend/src/App.tsx` masih terlalu besar.

### 7.5 Yang HARUS dikerjakan user (agent tidak bisa)

Jangan buang waktu/kredit mencoba ini sendiri — laporkan saja ke user kalau belum beres:

1. **Tambah `.github/workflows/ci.yml` secara manual.** File sudah ditulis dan ada di §3,
   tapi GitHub App tidak punya izin `workflows` sehingga push-nya selalu ditolak. Sampai
   user menambahkannya lewat web/git biasa, CI tidak jalan dan tiap perubahan harus
   diverifikasi manual (`npm test` + `npm run build`).
2. **Uji GitHub berkredensial di mesin user.** Connect PAT + Device Flow, commit kecil,
   push local, buka repo LFS. Agent tidak punya kredensial GitHub user, jadi ini jauh
   lebih murah dikerjakan user lalu melaporkan apa yang rusak.
3. **Cek visual di browser.** Backend butuh native build `node-pty`, jadi agent sering
   tidak bisa menjalankan server atau melihat UI. Perubahan UI perlu dilihat user.

### 7.6 Kalau kredit user terbatas

- Kerjakan **satu** item prioritas per sesi, jangan gabung.
- Dahulukan yang murah tapi berdampak: unit test modul security-critical, perbaikan bug
  yang terbukti dari tes. Tunda yang besar (sandbox shell, pecah modul, E2E).
- Verifikasi cukup **sekali** di akhir (`npm test` + `npm run build`), jangan berulang.
- Tetap di satu chat selama satu tugas. Chat baru = baca ulang semuanya dari nol.

---

## 8. Aturan Update Dokumen

| File | Aturan |
|---|---|
| `MULAI.md` (ini) | Update kalau struktur, status, risiko, atau prioritas berubah. **Jaga tetap ringkas.** Ini yang dibaca sesi baru. |
| `CHANGELOG.md` | Setiap milestone/perubahan selesai → catat. Format `## M{n} — YYYY-MM-DD` dengan `Added`, `Changed`, `Fixed`. |
| `PRD.md` | Hanya kalau ada perubahan keputusan fitur/scope. Tulis ulang bagian yang berubah, jangan hapus. Update `## Versi`. |
| `DECISIONS.md` | Setiap keputusan arsitektur/desain. Format: `## YYYY-MM-DD — Judul` + `Konteks`, `Opsi`, `Keputusan`, `Alasan`, `Konsekuensi`. |
| `ARCHITECTURE.md` | Belum dibuat. Isi: struktur folder, data flow, component tree. |
| `RESEARCH.md` | **Sudah ada** (dokumen hidup, ±727 baris). **APPEND ONLY**, entry `### R{n} — Nama Sumber` dengan `**Mekanisme:**` dan `**Kenapa membantu:**`. Jangan tulis ulang isi lama. |

**Alur menambah fitur:** cek PRD → cek DECISIONS → implementasi → tes + build hijau → update CHANGELOG → update §4/§7 file ini.

**Kalau menambah/mengubah dependency:** commit ulang `package-lock.json` (jalankan `npm install`, jangan edit manual). CI pakai `npm ci` dan akan gagal kalau lock tidak sinkron dengan `package.json`.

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
- **v10 (2026-08-02):** Redesign bootstrap & origin trust (`backend/src/security.ts`, allow-list persis, gate 3 lapis, `strictPort`, timing-safe token) + CI GitHub Actions + `package-lock.json` di-commit (CI pakai `npm ci`). Tes 22/22, build hijau. §3 dirapikan agar sesuai isi repo sebenarnya, §5 & §6 ditulis ulang, §7 dinomori ulang.
- **v11 (2026-08-02):** Tes scanner rahasia ditambah (pattern, redaksi, traversal/symlink, dan `.gitignore`); perbaikan scanner untuk `.env`, placeholder, dan scope symlink. Tes 29/29, build hijau.
- **v12 (2026-08-02):** Koreksi dokumen: jumlah tes di §0/§3 disamakan jadi 29, klaim
  "CI sudah ada" di §4 diperbaiki (workflow belum ter-push), dan ditambah §7.5 (tugas
  yang hanya bisa dikerjakan user) + §7.6 (cara kerja kalau kredit terbatas).
- **v13 (2026-08-02):** Tes timing/race Device Flow (15 tes offline) + seam injeksi
  `DeviceFlowDeps` (fetch/clock/connect) di `backend/src/github.ts`; perbaikan: sesi Device Flow
  tidak lagi dibuang sebelum `connect()` sukses, sehingga otorisasi yang sudah diberikan tidak
  hilang kalau identifikasi user gagal. Tes 44/44, build hijau. Koreksi §3 (dokumen yang benar-benar
  ada) dan §8 (`RESEARCH.md` ternyata sudah berisi).
- **v14 (2026-08-02):** **M18 — Checkpoint UI + perbaikan blank-chat.** Checkpoint yang sejak M16
  hanya bisa diakses agent kini punya REST endpoint + panel UI (tombol ⟲) dengan Restore
  berkonfirmasi. Validator murni `isValidCheckpointHash`/`sanitizeCheckpointLabel` menjaga input
  REST tetap di ruang nilai (argv git menerima flag walau tanpa shell). Perbaikan: (1) snapshot
  kosong tidak lagi menghapus transkrip saat reconnect — penyebab "chat blank", (2) socket putus
  di tengah giliran tidak lagi mengunci composer selamanya — penyebab "loading blank",
  (3) tombol Reject pada diff kini benar-benar mengembalikan file, (4) `rollbackTo` tidak lagi
  meng-orphan safety snapshot-nya sendiri (riwayat jadi append-only) sehingga rollback benar-benar
  bisa dibatalkan. Tes 71/71, build hijau. Utang baru: frontend belum punya test runner sendiri.
- **v15 (2026-08-02):** Tes abort back-off (35) + pengumpulan file push (28) → **134 tes**,
  semua lolos mutation check (21/21). Seam `RetryDeps` di `agent.ts` dan ekstraksi
  `collectPushFiles`/`isIgnoredEntry` dari `pushLocalToGitHub`. Tiga perbaikan di jalur push:
  (1) symlink direktori ke luar workspace dulu ikut ter-upload ke repo baru — terbukti menarik
  2.635 file dari luar folder saat diukur, sekarang ditolak lewat `lstatSync` + `realpathSync`;
  (2) loop symlink (`sub/loop -> ..`) dulu recurse sampai stack habis, sekarang symlink direktori
  tidak pernah ditelusuri (target aslinya sudah dikunjungi); (3) `node_modules` dulu ditelusuri
  penuh karena pola `node_modules/` tidak cocok dengan path `node_modules` tanpa slash — kini
  direktori diuji dalam bentuk `dir/` dan dipangkas di depan. Koreksi §6 (klaim CI jalan padahal
  belum) dan urutan v12/v13 di §11.
- **v16 (2026-08-02):** **M19 — Verify Gate.** Cek milik project sendiri (`typecheck`/`test`/`build`)
  kini punya hak veto atas kata "selesai": dijalankan otomatis setelah giliran yang mengedit file,
  nol token LLM, dan kalau merah kegagalannya dikirim balik ke model sudah dipangkas + diredaksi,
  maksimal 3 percobaan, berhenti lebih awal kalau sidik jari kegagalan tidak berubah. Bagian
  keputusan seluruhnya fungsi murni (pola `security.ts`); satu-satunya bagian tak-murni adalah
  `runChecks()` dengan `exec` yang bisa diinjeksi. Prompt "Verification Loop (MANDATORY)" yang lama
  hanya *meminta* model memverifikasi diri — sekarang jadi struktural, dan prompt-nya diturunkan
  jadi saran kerja + larangan eksplisit menghapus/melemahkan tes. Tes 235/235, build hijau.
  §7 ditambah tiga item (routing per-fase, eval harness, verifier independen) mengikuti arah baru
  di `DECISIONS.md`; graph/DAG orchestrator secara sadar **tidak** dibangun.

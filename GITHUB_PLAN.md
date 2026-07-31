# GITHUB_PLAN.md — GitHub Integration untuk ElosAgent (v2)

> Dokumen perencanaan fitur GitHub integration.
> Semua kemungkinan kebutuhan user, flow, edge cases, dan keputusan desain.

---

## 0. Changelog v1 → v2

- **Staging jadi persisted ke disk** (`~/.elosagent/staging/{owner}--{repo}--{branch}.json`), bukan in-memory. E10 ditulis ulang supaya konsisten.
- **`StagingBuffer` menyimpan `baseSha` + `baseCommitSha`** — ini prasyarat conflict detection (U28/E6).
- **U28/E6 diturunkan janjinya:** tidak ada 3-way merge. Resolusi cuma *keep mine* / *keep theirs* / diff side-by-side + edit manual.
- **Alasan memilih PAT di §6 diperbaiki.** Localhost redirect URI *diizinkan* GitHub, dan Device Flow tidak butuh callback. Alasan sebenarnya memilih PAT: kecepatan implementasi. Device Flow masuk Phase 4, auth layer wajib token-agnostic dari awal.
- **U7 (lihat scope) diperbaiki:** deteksi jenis token dari prefix; fine-grained PAT tidak mengirim `x-oauth-scopes`, jadi jangan tampilkan scope palsu.
- **E12 diperbaiki:** Git Trees API `?recursive=1` tidak paginated. Masalah sebenarnya adalah flag `truncated: true`.
- **Batch commit via Git Tree API pindah ke Phase 1.** Single-file commit jadi kasus khusus dari batch, bukan jalur kode terpisah.
- **ETag / conditional request caching pindah ke Phase 1** dan jadi solusi akar untuk rate limit (E3), bukan sekadar retry.
- **Secret scan sebelum push (U38 + E15) masuk Phase 2**, wajib sebelum fitur push-local dirilis.
- **User story baru:** Device Flow (U36), sisa kuota API (U37), secret scan (U38), commit history (U39), create PR (U40), delete file (U41), rename/move file (U42).
- **Edge case baru:** GitHub Push Protection menolak push (E15), Git LFS tidak didukung (E16), rebutan tulis Monaco vs agent (E17).
- **Section baru:** §1.1 Batasan yang Diterima, §2.5 Operasi File, §5.6 State Multi-Workspace, §5.7 Caching & Rate Limit, §5.8 Tree Loading, §5.9 Concurrency & Autosave, §5.10 Secret Scan.
- **Endpoint baru di §5.1:** delete file, commit history, create PR, compare/conflict check, rate limit status, scan secrets.
- **Dependency baru:** `ignore` (parsing `.gitignore`) — jangan tulis parser sendiri.

---

## 1. Visi

User bisa bekerja dengan **repo GitHub langsung dari ElosAgent** — tanpa perlu git CLI, tanpa clone, tanpa setup. Dua arah:
- **GitHub → ElosAgent:** buka repo existing, edit, commit & push.
- **ElosAgent → GitHub:** push project lokal ke repo baru di GitHub.

---

## 1.1 Batasan yang Diterima

Ini bukan pengganti git. Kita pakai REST API murni, jadi ada hal-hal yang memang **tidak akan** bisa. Ditulis eksplisit di sini supaya tidak jadi scope creep dan tidak jadi bug report.

| Batasan | Konsekuensi praktis |
|---|---|
| **Tidak ada 3-way merge** | Conflict hanya bisa diselesaikan manual: keep mine / keep theirs / edit di diff view. Tidak ada auto-merge, tidak ada marker `<<<<<<<`. |
| **Git LFS tidak didukung** | Repo yang pakai LFS akan menampilkan pointer file (teks kecil berisi `oid sha256:...`), bukan konten asli. Jangan diedit. |
| **Submodule tidak didukung** | Entry submodule tampil di tree sebagai node read-only, tidak bisa dibuka. |
| **File >100MB tidak didukung** | Batas hard GitHub API. Di bawah 100MB pakai Blob API (lihat E4). |
| **Tidak ada operasi history** | Tidak ada rebase, cherry-pick, revert commit, amend, reset, stash, tag. Kalau butuh itu, pakai git CLI. |
| **Tidak ada interop dengan `.git` lokal** | Kita tidak membaca atau menulis folder `.git`. Workspace lokal yang punya `.git` diperlakukan sebagai folder biasa (lihat E14). |
| **Tidak ada blame / diff antar commit arbitrer** | Diff hanya antara staging buffer lokal vs versi remote yang jadi base. |

---

## 2. User Stories & Kebutuhan

### 2.1 Koneksi & Autentikasi

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U1 | **Connect ke GitHub** dengan paste token | PAT (Personal Access Token) — jalur tercepat untuk Phase 1 |
| U2 | **Lihat status koneksi** | Indikator "Connected as @username" atau "Not connected" |
| U3 | **Disconnect dari GitHub** | Hapus token, putus link. File lokal tetap ada |
| U4 | **Token tersimpan aman** | Persist di `~/.elosagent/github.json`, tidak hilang setelah tutup browser |
| U5 | **Token expired / invalid → notifikasi jelas** | "Token expired, silakan generate ulang di GitHub Settings" + link |
| U6 | **Ganti token** | Kalau user punya token baru (misal scope berubah) |
| U7 | **Lihat kemampuan token** | Deteksi jenis token dari prefix: `ghp_` = classic, `github_pat_` = fine-grained. **Classic:** baca scope dari response header `x-oauth-scopes` → tampilkan "Token ini punya akses: repo, read:user". **Fine-grained:** header itu tidak dikirim GitHub — jangan menebak dan jangan tampilkan daftar scope palsu. Tampilkan "Fine-grained token — permission diatur per-repo, cek di GitHub Settings" + link, lalu andalkan error 403 yang informatif (E1) saat operasi ditolak |
| U36 | **Connect tanpa paste token** | OAuth **Device Flow**: user buka `github.com/login/device`, masukkan kode 8 karakter, selesai. Tidak ada callback, tidak ada 6 langkah navigasi di Settings. Phase 4. PAT tetap dipertahankan sebagai opsi untuk self-host / CI / user yang sudah punya token |
| U37 | **Lihat sisa kuota API** | Baca header `x-ratelimit-remaining` dan `x-ratelimit-reset` dari response terakhir, tampilkan kecil di footer/status bar (misal "API: 4832/5000"). Warning kalau <10% |

### 2.2 Buka Repo GitHub (GitHub → ElosAgent)

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U8 | **Browse daftar repo saya** | List repo (nama, deskripsi, public/private, last updated). Paginated |
| U9 | **Search repo by nama** | Ketik "elosagent" → filter |
| U10 | **Buka repo orang lain** | Input `owner/repo` manual — untuk repo publik atau yang user punya akses |
| U11 | **Pilih branch** | Default branch auto-selected, bisa ganti ke branch lain |
| U12 | **Lihat file tree dari repo** | Recursive tree di sidebar, sama seperti workspace lokal. Wajib cek flag `truncated` (E12) |
| U13 | **Buka & edit file** | Klik file → buka di editor (Monaco). Edit seperti biasa. Simpan `baseSha` blob saat file dibaca |
| U14 | **Agent bisa baca & edit file GitHub** | Tools `read_file`, `write_file` bekerja dengan GitHub repo. Aturan siapa yang menang kalau editor & agent tulis file yang sama: lihat E17 dan §5.9 |
| U15 | **Buka repo sebagai tab workspace** | Multi-workspace: bisa buka repo GitHub + folder lokal bersamaan. Tiap workspace punya staging, branch aktif, dan link status sendiri (§5.6) |

### 2.3 Push Project Lokal ke GitHub (ElosAgent → GitHub)

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U16 | **Push workspace lokal ke repo baru** | Dari dalam IDE (bukan balik ke WorkspaceSelect) |
| U17 | **Isi nama repo, deskripsi, public/private** | Modal form sebelum push |
| U18 | **Pilih file mana yang di-push** | Respect `.gitignore` (pakai library `ignore`, lihat E11). Bisa exclude file/folder tertentu |
| U19 | **Lihat progress upload** | "Uploading 23/50 files..." — karena bisa banyak file |
| U20 | **Setelah push, workspace otomatis linked** | Tombol berubah jadi "Commit & Push" |
| U38 | **Diperingatkan kalau ada secret sebelum push** | Scan **sebelum** repo dibuat dan sebelum file dikirim: file berisiko (`.env`, `.env.*`, `credentials.json`, `*.pem`, `*.key`, `id_rsa`, `serviceAccount*.json`) + pattern token hardcoded di isi file (`ghp_`, `github_pat_`, `sk-`, `AKIA[0-9A-Z]{16}`, `AIza[0-9A-Za-z\-_]{35}`, `-----BEGIN * PRIVATE KEY-----`, string base64 panjang di variabel bernama `secret`/`token`/`password`). Hasil scan ditampilkan sebagai daftar dengan opsi exclude per file, dan **tidak boleh** dilewati tanpa konfirmasi eksplisit. Ini gap dengan severity tertinggi di dokumen ini: repo publik + API key bocor adalah kerusakan yang tidak bisa di-undo (rotasi key wajib, history tetap ada) |

### 2.4 Sync & Commit (Setelah Linked)

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U21 | **Lihat file mana yang berubah** | Indikator "● 3 changed" di header. Sumber datanya staging buffer di disk (§5.5) |
| U22 | **Review perubahan sebelum commit** | Diff view: apa yang berubah per file (hijau/merah). Base-nya versi remote saat file dibaca (`baseSha`) |
| U23 | **Tulis commit message** | Modal dengan textarea. Default message opsional |
| U24 | **Commit & Push** | Satu tombol — commit + push ke branch aktif. Selalu lewat Git Tree API, walau cuma 1 file |
| U25 | **Commit ke branch baru** | Opsi "Create new branch" sebelum commit — supaya tidak langsung ke main |
| U26 | **Batalkan perubahan (discard)** | Revert file ke versi terakhir dari GitHub = hapus entry file itu dari staging file di disk, lalu re-fetch blob |
| U27 | **Pull perubahan terbaru** | Kalau ada orang lain yang push ke repo yang sama. Update `baseCommitSha` + `baseSha` untuk file yang tidak sedang di-stage |
| U28 | **Deteksi conflict** | Saat commit, bandingkan `baseSha` tiap file dengan blob SHA remote sekarang. Beda → conflict, commit dibatalkan sebelum apa pun dikirim. **Resolusi manual saja** — tanpa git tidak ada 3-way merge: pilih *keep mine* (overwrite remote), *keep theirs* (buang edit lokal file itu), atau buka diff side-by-side dan gabungkan sendiri lalu commit lagi |
| U39 | **Lihat commit history** | List commit untuk branch aktif (SHA pendek, message, author, waktu, avatar), paginated. Klik commit → buka di github.com. Murah: 1 endpoint |
| U40 | **Buat Pull Request** | Setelah commit ke branch baru (U25), tawari "Create Pull Request" langsung: pilih base branch, judul (default = commit message), body opsional. Tanpa ini user tetap harus buka github.com untuk menyelesaikan alurnya |

### 2.5 Operasi File

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U41 | **Delete file / folder** | Dari context menu di file tree. Masuk staging sebagai `deleted`, baru hilang di remote setelah commit. Folder = semua file di bawahnya masuk `deleted`. Konfirmasi sebelum eksekusi |
| U42 | **Rename / move file** | Di Tree API, rename = `delete` path lama + `add` path baru dalam **satu commit** (bukan dua). UI: inline rename di tree (F2 / context menu) dan drag-drop antar folder. Di daftar changed files tampil sebagai satu baris `R  src/old.ts → src/new.ts`, bukan dua baris D+A, supaya review-nya masuk akal. Kalau file punya edit yang belum di-commit, edit-nya ikut pindah ke path baru di staging |

### 2.6 Branch Management

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U29 | **Lihat semua branch** | Dropdown di header |
| U30 | **Switch branch** | Ganti branch → file tree reload dari branch baru. Staging branch lama tetap tersimpan di disk (file per branch), jadi balik ke branch itu perubahannya masih ada |
| U31 | **Buat branch baru** | Dari branch saat ini |
| U32 | **Delete branch** | Dengan konfirmasi. Tolak kalau branch itu punya staging yang belum di-commit, kecuali user konfirmasi kedua |

### 2.7 Disconnect & Unlink

| # | Sebagai user, saya ingin... | Detail |
|---|---|---|
| U33 | **Disconnect GitHub (global)** | Hapus token. Semua linked workspace jadi lokal-only. Staging file di disk tidak dihapus otomatis — kasih info kalau masih ada perubahan belum di-commit |
| U34 | **Unlink satu workspace** | Putus link workspace ini dari repo, tapi token tetap aktif |
| U35 | **Re-link workspace ke repo lain** | Pindah link dari repo A ke repo B. Staging repo A tidak dibawa ke repo B (`baseSha`-nya tidak valid di sana) |

### 2.8 Error & Edge Cases

| # | Situasi | Yang harus terjadi |
|---|---|---|
| E1 | **Token tidak punya akses yang dibutuhkan** | Error jelas dan spesifik per jenis token. Classic: "Token perlu scope `repo` untuk akses repository". Fine-grained: "Token ini tidak punya permission Contents: Read and write untuk repo ini" — ambil detail dari message 403 GitHub, jangan generic "Forbidden" |
| E2 | **Repo private, user tidak punya akses** | "Tidak punya akses ke repo ini" |
| E3 | **Rate limit GitHub API** | Akar masalahnya dibereskan dengan **conditional request**: simpan ETag per resource, kirim `If-None-Match`, response 304 **tidak menghitung kuota** (§5.7). Selain itu: selalu baca `x-ratelimit-remaining` dan tampilkan (U37); kalau kena 403/429 → hormati `retry-after` / `x-ratelimit-reset` dengan backoff, bukan retry membabi buta |
| E4 | **File terlalu besar (>1MB via Contents API)** | Otomatis pakai Blob API. Kalau >100MB → "File terlalu besar, tidak didukung" |
| E5 | **Network error saat push** | Retry dengan backoff + "Push gagal, coba lagi?". Staging tetap utuh di disk, jadi retry aman |
| E6 | **Conflict saat commit** | Blob SHA remote ≠ `baseSha` → batalkan commit **sebelum** ada perubahan terkirim, tampilkan daftar file yang bentrok. Pilihan: *keep mine* (overwrite), *keep theirs* (buang edit lokal), atau diff side-by-side + edit manual lalu commit ulang. Tidak ada auto-merge |
| E7 | **Repo kosong (baru dibuat, belum ada commit)** | Tidak ada base commit dan tidak ada base tree → buat commit pertama tanpa `parents`, tree dibangun dari nol. Jangan asumsikan default branch sudah ada; buat ref `refs/heads/main` setelah commit pertama |
| E8 | **Binary files (gambar, pdf)** | Tampil di tree, preview kalau bisa, tidak bisa diedit sebagai teks. Bisa upload/download. Di staging disimpan sebagai base64 + flag `encoding` |
| E9 | **Folder kosong** | GitHub API tidak support empty folders — skip atau buat `.gitkeep` |
| E10 | **User tutup browser / browser crash saat ada perubahan atau push sedang jalan** | Staging ada di disk (§5.5), jadi tidak ada yang hilang. Saat workspace dibuka lagi: perubahan yang belum di-commit muncul kembali apa adanya. Kalau ada push yang tidak selesai, catatan `pendingCommit` di file staging terbaca → tawari "Push sebelumnya tidak selesai. Cek status atau coba lagi?". Karena commit lewat Tree API itu atomik (ref baru di-update di langkah terakhir), state remote pasti salah satu dari dua: belum berubah, atau commit sudah masuk penuh. Cek `baseCommitSha` vs ref remote untuk menentukan yang mana, lalu bersihkan staging kalau ternyata sudah masuk |
| E11 | **`.gitignore` tidak ada atau rumit** | Kalau tidak ada: tawari buat `.gitignore` default berdasarkan stack yang terdeteksi. Kalau ada: parse pakai library `ignore` (npm), **jangan tulis parser sendiri** — negasi `!`, `**`, anchoring `/`, dan `.gitignore` nested di subfolder itu semantik yang gampang salah, dan salahnya berbahaya (file yang seharusnya di-exclude jadi ke-push) |
| E12 | **Repo dengan banyak file** | Git Trees API `?recursive=1` **tidak paginated** — dia mengembalikan `"truncated": true` dan data tidak lengkap tanpa error. Jadi: selalu cek flag `truncated`. Kalau `true` → fallback ke lazy-load per folder via Contents API (fetch subfolder saat node di-expand) dan tandai di UI bahwa tree dimuat bertahap. Repo di atas ~100k entry tidak bisa pakai recursive tree sama sekali, harus lazy-load dari awal |
| E13 | **Token revoked di GitHub** | Detect 401 → "Token sudah tidak valid, silakan generate ulang". Jangan hapus staging |
| E14 | **Workspace lokal sudah punya `.git`** | Tanyakan: "Folder ini sudah punya git. Tetap push ke repo baru, atau link ke remote existing?". Kita tidak membaca isi `.git` (§1.1) — kalau user pilih link ke remote existing, dia isi `owner/repo` sendiri. `.git/` selalu di-exclude dari push |
| E15 | **GitHub Push Protection menolak push** | Kalau ada secret yang lolos scan lokal, GitHub menolak dengan error yang membingungkan (GH013 / "push cannot contain secrets", muncul sebagai 422 dari API). Parse pesannya, tampilkan file + jenis secret yang terdeteksi, arahkan ke U38 (exclude file lalu commit ulang). Jangan tawarkan bypass URL GitHub sebagai jalan pintas |
| E16 | **Repo pakai Git LFS** | Tidak didukung (§1.1). Deteksi `.gitattributes` yang mengandung `filter=lfs` → banner: "Repo ini pakai Git LFS. File LFS akan tampil sebagai pointer, jangan diedit dari sini". File pointer ditandai read-only di editor |
| E17 | **Editor Monaco dan agent (`write_file`) menulis file yang sama** | Aturan eksplisit: **tulisan terakhir menang, tapi tidak boleh silent.** Agent menulis file yang sedang terbuka & ada unsaved buffer di editor → editor di-reload ke isi baru dan tampil toast "File diubah oleh agent" + opsi Undo (buffer lama disimpan 1 langkah). Editor sedang punya autosave in-flight saat agent menulis → tulisan editor di-flush dulu (debounce 500ms dipaksa selesai), baru tulisan agent diterapkan, jadi urutannya deterministik. Detail: §5.9 |

---

## 3. UI Layout

### 3.1 WorkspaceSelect (tambahan)

```
┌──────────────────────────────────────────────┐
│              Welcome to ElosAgent             │
│                                              │
│  ┌──────────────────────────────────────┐    │
│  │  📁 Open Local Workspace             │    │  ← sudah ada
│  └──────────────────────────────────────┘    │
│                                              │
│  ┌──────────────────────────────────────┐    │
│  │  🐙 Open GitHub Repository           │    │  ← BARU
│  └──────────────────────────────────────┘    │
│                                              │
│  Recent Workspaces:                          │
│  ├── 📁 D:\projects\myapp        (local)    │
│  ├── 🐙 netskrip/elosagent      (github)   │  ← repo GitHub juga muncul di recent
│  └── 📁 D:\fix\other            (local)    │
└──────────────────────────────────────────────┘
```

### 3.2 Header IDE (setelah workspace GitHub terbuka / linked)

```
┌─────────────────────────────────────────────────────────────────┐
│ [Tab1] [Tab2]              ElosAgent              [⚙️ Settings] │
├─────────────────────────────────────────────────────────────────┤
│ GitHub: netskrip/elosagent                                      │
│ [main ▾]  [● 3 changed]  [↓ Pull]  [Commit & Push]  [⚙️ ▾]    │
│                                        │              │         │
│                              commit message modal    menu:      │
│                                                  - Change Branch│
│                                                  - Pull Latest  │
│                                                  - History      │
│                                                  - Create PR    │
│                                                  - View on GitHub│
│                                                  - Unlink       │
│                                                  - Disconnect   │
├─────────────────────────────────────────────────────────────────┤
│ ...                                          API: 4832/5000  ⓘ │  ← U37
└─────────────────────────────────────────────────────────────────┘
```

### 3.3 Header IDE (workspace lokal, BELUM linked)

```
┌─────────────────────────────────────────────────────────────────┐
│ [Tab1] [Tab2]              ElosAgent              [⚙️ Settings] │
├─────────────────────────────────────────────────────────────────┤
│ Local: D:\fix\elosagent                                         │
│                                              [⬆️ Push to GitHub]│
└─────────────────────────────────────────────────────────────────┘
```

### 3.4 Modal: Connect GitHub

```
┌──────────────────────────────────────┐
│         Connect to GitHub            │
│                                      │
│  Personal Access Token:              │
│  ┌──────────────────────────────┐    │
│  │ ghp_xxxxxxxxxxxxxxxxxxxx     │    │
│  └──────────────────────────────┘    │
│                                      │
│  ℹ️ Generate token di:               │
│  GitHub → Settings → Developer       │
│  settings → Personal access tokens   │
│  → Tokens (classic)                  │
│  Scope yang dibutuhkan: ☑️ repo      │
│                                      │
│  Fine-grained token (github_pat_)    │
│  juga bisa: permission Contents      │
│  = Read and write per repo           │
│                                      │
│         [Cancel]  [Connect]          │
└──────────────────────────────────────┘
```

Setelah connect, status koneksi menampilkan hasil deteksi token (U7):

```
┌──────────────────────────────────────┐
│  ✅ Connected as @netskrip           │
│                                      │
│  Token: classic (ghp_…)              │
│  Akses: repo, read:user              │
│                                      │
│  — atau —                            │
│                                      │
│  Token: fine-grained (github_pat_…)  │
│  Akses: permission diatur per-repo,  │
│  cek di GitHub Settings ↗            │
│                                      │
│      [Change Token]  [Disconnect]    │
└──────────────────────────────────────┘
```

### 3.5 Modal: Pilih Repository

```
┌──────────────────────────────────────────┐
│         Select Repository                │
│                                          │
│  🔍 [Search repos...              ]      │
│                                          │
│  ┌──────────────────────────────────┐    │
│  │ 🔒 netskrip/elosagent           │    │
│  │    Web IDE for vibe coding       │    │
│  │    ⭐ 2 · Updated 2h ago        │    │
│  ├──────────────────────────────────┤    │
│  │ 🌐 netskrip/my-website          │    │
│  │    Personal website              │    │
│  │    ⭐ 0 · Updated 3d ago        │    │
│  ├──────────────────────────────────┤    │
│  │ ...                              │    │
│  └──────────────────────────────────┘    │
│                                          │
│  ── Or enter manually ──                 │
│  ┌──────────────────────────────────┐    │
│  │ owner/repo                       │    │
│  └──────────────────────────────────┘    │
│                                          │
│  Branch: [main ▾]                        │
│                                          │
│         [Cancel]  [Open Repository]      │
└──────────────────────────────────────────┘
```

### 3.6 Modal: Push to GitHub

```
┌──────────────────────────────────────┐
│       Push to GitHub                 │
│                                      │
│  Repository name:                    │
│  ┌──────────────────────────────┐    │
│  │ my-project                    │    │  ← default: nama folder
│  └──────────────────────────────┘    │
│                                      │
│  Description (optional):             │
│  ┌──────────────────────────────┐    │
│  │                               │    │
│  └──────────────────────────────┘    │
│                                      │
│  Visibility:                         │
│  ○ Public    ● Private               │
│                                      │
│  ☑️ Add .gitignore (node)            │
│  ☑️ Include all files (respect       │
│     .gitignore if exists)            │
│                                      │
│  Files to push: 47 files             │
│  ⚠️ Excluded: node_modules/, .env    │
│                                      │
│  ┌── 🔴 Secret scan: 2 temuan ───┐   │
│  │ ☑️ exclude  .env               │   │
│  │            (5 var, 1 = API key)│   │
│  │ ☑️ exclude  src/config.ts:12   │   │
│  │            hardcoded sk-…      │   │
│  │ Repo PUBLIC → key bocor tidak  │   │
│  │ bisa di-undo. Rotasi wajib.    │   │
│  └────────────────────────────────┘   │
│                                      │
│         [Cancel]  [Create & Push]    │
└──────────────────────────────────────┘
```

`[Create & Push]` disabled selama masih ada temuan yang tidak di-exclude dan belum dikonfirmasi eksplisit ("Saya tahu risikonya").

### 3.7 Modal: Commit & Push

```
┌──────────────────────────────────────┐
│       Commit & Push                  │
│                                      │
│  Branch: main                        │
│  ☐ Create new branch: [          ]   │
│                                      │
│  Changed files (4):                  │
│  ┌──────────────────────────────┐    │
│  │ ✅ M  src/index.ts           │    │  ← M = modified
│  │ ✅ A  src/new-file.ts        │    │  ← A = added
│  │ ✅ D  src/old-file.ts        │    │  ← D = deleted
│  │ ✅ R  src/a.ts → src/b.ts    │    │  ← R = renamed
│  └──────────────────────────────┘    │
│  [Select All] [Deselect All]         │
│                                      │
│  Commit message:                     │
│  ┌──────────────────────────────┐    │
│  │ feat: add github integration  │    │
│  └──────────────────────────────┘    │
│                                      │
│         [Cancel]  [Commit & Push]    │
└──────────────────────────────────────┘
```

Kalau ada file yang `baseSha`-nya sudah beda dengan remote, baris file diberi tanda `⚠️ changed on remote` dan tombol commit mengarah ke modal 3.8 dulu.

### 3.8 Modal: Resolve Conflict

```
┌────────────────────────────────────────────────┐
│   Conflict — 2 file diubah juga di remote      │
│                                                │
│  Tidak ada auto-merge. Pilih per file:         │
│                                                │
│  src/index.ts                                  │
│   ○ Keep mine (overwrite remote)               │
│   ○ Keep theirs (buang edit lokal)             │
│   ● Edit manual  [Open diff ↗]                 │
│                                                │
│  README.md                                     │
│   ● Keep mine (overwrite remote)               │
│   ○ Keep theirs (buang edit lokal)             │
│   ○ Edit manual  [Open diff ↗]                 │
│                                                │
│  ┌── Diff: src/index.ts ──────────────────┐    │
│  │ MINE                 │ THEIRS          │    │
│  │ - const a = 1        │ - const a = 1   │    │
│  │ + const a = 2        │ + const a = 3   │    │
│  └──────────────────────┴─────────────────┘    │
│                                                │
│              [Cancel]  [Apply & Commit]        │
└────────────────────────────────────────────────┘
```

### 3.9 Panel: Commit History & Create PR

```
┌──────────────────────────────────────────────┐
│  History — netskrip/elosagent @ main         │
│                                              │
│  ● a3f9c21  feat: add github integration     │
│    @netskrip · 2h ago                        │
│  ● 8b2e740  fix: tree truncated fallback     │
│    @netskrip · 5h ago                        │
│  ● 1c7d9aa  chore: init                      │
│    @netskrip · 3d ago                        │
│                                              │
│  [Load more]                                 │
└──────────────────────────────────────────────┘

┌──────────────────────────────────────┐
│        Create Pull Request           │
│                                      │
│  From: feat/github-integration       │
│  Into: [main ▾]                      │
│                                      │
│  Title:                              │
│  ┌──────────────────────────────┐    │
│  │ feat: add github integration  │    │  ← default: commit message
│  └──────────────────────────────┘    │
│                                      │
│  Description (optional):             │
│  ┌──────────────────────────────┐    │
│  │                               │    │
│  └──────────────────────────────┘    │
│                                      │
│         [Skip]  [Create PR]          │
└──────────────────────────────────────┘
```

---

## 4. Prioritas Implementasi

Prinsip phasing di v2: **jangan bangun jalur kode yang sudah pasti dibuang.** Dua hal yang menyentuh semua request dan semua commit — caching dan Tree API — ditarik ke Phase 1, karena retrofit-nya jauh lebih mahal daripada mengerjakannya di awal.

### Phase 1 — MVP (fungsional dasar)
- [ ] P1.1 PAT authentication (connect/disconnect, persist token), deteksi jenis token (U7). **Auth layer token-agnostic** dari awal: satu interface `getToken()` + `authKind`, supaya Device Flow nanti cuma implementasi baru, bukan bongkar
- [ ] P1.2 HTTP layer dengan **ETag / conditional request caching** (G6, §5.7). Ini yang pertama dibangun karena semua request lewat sini; menambahkannya belakangan berarti menyentuh semua call site
- [ ] P1.3 Baca `x-ratelimit-remaining` / `x-ratelimit-reset`, simpan, tampilkan di status bar (U37). Backoff dasar saat 403/429
- [ ] P1.4 Browse & open repo (list repos, pilih, file tree) + handle `truncated` dengan fallback lazy-load (E12)
- [ ] P1.5 Read file dari GitHub (buka di editor), simpan `baseSha` + `baseCommitSha`
- [ ] P1.6 **Commit lewat Git Tree API** (create blobs → create tree → create commit → update ref). Commit 1 file adalah kasus khusus dari batch, bukan jalur terpisah. Contents API dan Tree API itu dua jalur kode yang berbeda total — kalau Phase 1 pakai Contents API, Phase 2 harus membuangnya. Tree API juga satu-satunya cara yang benar untuk delete (U41) dan rename (U42), jadi dia dibutuhkan cepat atau lambat
- [ ] P1.7 Staging buffer **persisted ke disk** (§5.5) — dibangun sekarang karena bentuk state-nya menentukan bentuk semua fitur sync setelahnya
- [ ] P1.8 Agent tools bekerja dengan GitHub workspace (`read_file`, `write_file`) + aturan concurrency editor vs agent (E17, §5.9)

### Phase 2 — Staging, Push Lokal & Keamanan
- [ ] P2.1 **Secret scan sebelum push (U38, E15)** — wajib, dan harus selesai **sebelum** P2.2 dirilis. Ini bukan polish: push repo publik yang membawa API key tidak bisa di-undo
- [ ] P2.2 Push workspace lokal ke repo baru (U16–U20), termasuk parsing `.gitignore` pakai library `ignore` (E11)
- [ ] P2.3 Diff view untuk changed files (U22)
- [ ] P2.4 Discard changes (U26) — hapus entry dari staging + re-fetch blob
- [ ] P2.5 Delete file (U41) dan rename/move (U42) via Tree API
- [ ] P2.6 Resume / recovery push yang tidak selesai (E10)

### Phase 3 — Branch, Sync & Kolaborasi
- [ ] P3.1 Branch selector (switch branch), staging per branch (U29, U30)
- [ ] P3.2 Create new branch (U31), commit ke branch baru (U25)
- [ ] P3.3 Pull latest dari remote (U27)
- [ ] P3.4 Conflict detection via `baseSha` + UI resolve manual (U28, E6) — keep mine / keep theirs / diff manual
- [ ] P3.5 Delete branch (U32)
- [ ] P3.6 Commit history (U39)
- [ ] P3.7 Create Pull Request (U40)

### Phase 4 — Polish & Auth Lanjutan
- [ ] P4.1 Search repos (U9)
- [ ] P4.2 Open repo by `owner/repo` manual (U10)
- [ ] P4.3 **OAuth Device Flow** (U36) — plug ke auth layer dari P1.1
- [ ] P4.4 Large file support via Blob API (E4)
- [ ] P4.5 Binary file handling (E8), deteksi LFS + banner read-only (E16)
- [ ] P4.6 `.gitignore` auto-detection & generation berdasarkan stack (E11)
- [ ] P4.7 Re-link workspace ke repo lain (U35)
- [ ] P4.8 Multi-workspace polish: indikator per-tab (changed count, branch), restore session lengkap (U15, §5.6)

---

## 5. Technical Notes

### 5.1 Backend API Endpoints

```
POST   /api/github/connect          ← simpan PAT, validasi, return user info + authKind
DELETE /api/github/disconnect        ← hapus PAT
GET    /api/github/status            ← connected? username? avatar? authKind? scopes?
GET    /api/github/rate-limit        ← remaining, limit, reset (U37)
POST   /api/github/device/start      ← Device Flow: minta user_code + verification_uri (Phase 4)
POST   /api/github/device/poll       ← Device Flow: tukar device_code jadi token (Phase 4)

GET    /api/github/repos             ← list repos (paginated, search)
POST   /api/github/repos             ← create new repo
GET    /api/github/repos/:owner/:repo/tree     ← file tree (recursive; response bawa flag truncated)
GET    /api/github/repos/:owner/:repo/contents ← isi satu folder (fallback lazy-load, E12)
GET    /api/github/repos/:owner/:repo/file     ← read file content + blobSha + commitSha
POST   /api/github/repos/:owner/:repo/commit   ← batch commit via Tree API
                                                 (add / modify / delete / rename dalam 1 commit;
                                                  single file = batch berisi 1 entry)
POST   /api/github/repos/:owner/:repo/compare  ← cek baseSha vs blob SHA remote sekarang
                                                 (dipakai sebelum commit untuk deteksi conflict)
GET    /api/github/repos/:owner/:repo/commits  ← commit history, paginated (U39)
GET    /api/github/repos/:owner/:repo/branches ← list branches
POST   /api/github/repos/:owner/:repo/branches ← create branch
DELETE /api/github/repos/:owner/:repo/branches/:branch ← delete branch
POST   /api/github/repos/:owner/:repo/pulls    ← create pull request (U40)

POST   /api/github/push-local        ← push local workspace ke repo baru
POST   /api/github/scan-secrets      ← scan folder lokal, return temuan (U38) — lokal, tanpa API call

GET    /api/staging/:workspaceId     ← baca staging buffer dari disk
PUT    /api/staging/:workspaceId     ← tulis/update entry staging
DELETE /api/staging/:workspaceId/*   ← discard satu file atau seluruh staging (U26)
```

Catatan: tidak ada endpoint "write single file" terpisah. Semua tulisan ke remote lewat `/commit` (Tree API). Menyimpan file di editor hanya menulis ke staging, bukan ke GitHub.

### 5.2 Storage

```
~/.elosagent/
├── github.json        ← { token, authKind, username, avatar, connectedAt }
├── providers.json     ← (sudah ada)
├── session.json       ← (sudah ada) — tambah field githubRepo per workspace
├── cache/
│   └── etag.json      ← { "<method> <url>": { etag, body, fetchedAt } }  (§5.7)
└── staging/
    ├── netskrip--elosagent--main.json
    └── netskrip--elosagent--feat-github.json
```

Nama file staging: `{owner}--{repo}--{branch}.json`. Karakter yang tidak aman untuk nama file (`/`, `\`, `:`) di nama branch diganti `-`; simpan nama branch aslinya di dalam file supaya tidak ambigu.

### 5.3 Dependencies (baru)

```
backend:
  + octokit            ← GitHub REST API SDK (official, TypeScript-native)
  + ignore             ← parsing .gitignore (negasi !, **, anchoring, nested).
                         JANGAN tulis parser sendiri: salah parse = file rahasia ke-push
```

### 5.4 Workspace Type

Workspace sekarang punya 2 type:

```typescript
type WorkspaceType = 'local' | 'github';

interface Workspace {
  id: string;                      // stabil, dipakai sebagai key staging & state
  type: WorkspaceType;
  path: string;                    // lokal: "D:\fix\elosagent", github: "netskrip/elosagent"
  github?: {
    owner: string;
    repo: string;
    branch: string;
    defaultBranch: string;
    baseCommitSha: string;         // commit SHA saat tree terakhir di-load
    usesLfs: boolean;              // dari .gitattributes (E16)
    treeTruncated: boolean;        // true → mode lazy-load per folder (E12)
  };
}
```

### 5.5 Staging Buffer (persisted)

Staging **disimpan ke disk**, bukan in-memory. Alasannya: user bisa mengedit 10 file selama dua jam sebelum commit; kalau browser crash atau tab ketutup dan semua itu hilang, itu **data loss**, bukan "belum penting". VS Code tidak pernah kehilangan edit yang belum di-commit, dan ekspektasi user di sini sama. Biayanya kecil — satu file JSON per repo+branch.

```typescript
type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

interface StagedFile {
  kind: ChangeKind;
  path: string;                 // path sekarang
  oldPath?: string;             // hanya untuk 'renamed'
  content: string | null;       // null untuk 'deleted'
  encoding: 'utf-8' | 'base64'; // base64 untuk binary (E8)
  baseSha: string | null;       // blob SHA saat file dibaca. null = file baru
  baseCommitSha: string;        // commit SHA saat tree di-load
  updatedAt: string;            // ISO, untuk urutan & debug
  writtenBy: 'editor' | 'agent';// untuk E17 / §5.9
}

interface StagingBuffer {
  owner: string;
  repo: string;
  branch: string;               // nama branch asli (bukan versi yang di-sanitize)
  baseCommitSha: string;        // commit SHA saat tree di-load
  files: Record<string, StagedFile>;  // key = path sekarang
  pendingCommit?: {             // dipakai untuk recovery (E10)
    message: string;
    startedAt: string;
    paths: string[];
    targetBranch: string;
  };
}
```

**Bagaimana ini jadi conflict detection (U28/E6).** `baseSha` adalah jawaban untuk "versi apa yang jadi basis edit user". Tanpa itu kita tidak bisa membedakan "remote berubah setelah user mulai edit" dari "remote memang begitu dari awal". Alurnya:

1. File dibaca → simpan blob SHA-nya sebagai `baseSha`, dan commit SHA tree sebagai `baseCommitSha`.
2. Sebelum commit → ambil blob SHA remote sekarang untuk setiap path yang di-stage (`/compare`).
3. `baseSha === blobShaRemote` → aman, lanjut. Beda → **conflict**, batalkan commit sebelum ada apa pun yang dikirim.
4. `baseSha === null` (file baru) tapi path-nya sudah ada di remote → juga conflict.
5. `kind === 'deleted'` tapi blob remote sudah berubah → conflict, jangan hapus perubahan orang.

Resolusinya manual: *keep mine* (kirim isi lokal, set `baseSha` ke SHA remote terbaru), *keep theirs* (hapus entry dari staging, re-fetch), atau buka diff side-by-side dan gabungkan sendiri. **Tidak ada 3-way merge** dan tidak ada auto-merge di mana pun — kita tidak punya git, jadi tidak punya common ancestor content untuk melakukannya dengan benar.

Commit lewat Tree API itu atomik: blob dan tree dibuat dulu (tidak mengubah apa pun yang terlihat), `PATCH refs/heads/{branch}` adalah langkah terakhir. Kalau proses mati di tengah, remote belum berubah. Ini yang membuat recovery di E10 sederhana.

### 5.6 State Multi-Workspace

U15 (buka repo GitHub + folder lokal + repo lain sekaligus) adalah sumber bug paling umum di IDE multi-tab: state global yang diam-diam dipakai oleh workspace yang salah. Aturannya: **tidak ada state GitHub yang global kecuali token dan cache.**

```typescript
interface AppState {
  // global — satu untuk seluruh app
  auth: {
    connected: boolean;
    authKind: 'pat-classic' | 'pat-fine-grained' | 'device-flow' | null;
    username?: string;
    scopes?: string[];            // hanya untuk pat-classic (U7)
  };
  rateLimit: { remaining: number; limit: number; resetAt: string } | null;

  // per-workspace — tidak boleh di-hoist ke global
  workspaces: Record<string, WorkspaceState>;
  activeWorkspaceId: string;
}

interface WorkspaceState {
  workspace: Workspace;
  linkStatus: 'local-only' | 'linked' | 'linking' | 'unlinked';
  activeBranch: string;           // per workspace, BUKAN global
  staging: StagingBuffer | null;  // per workspace + per branch
  openFiles: string[];
  treeMode: 'recursive' | 'lazy'; // hasil cek truncated (E12)
  busy: null | 'loading-tree' | 'committing' | 'pulling' | 'pushing';
}
```

Aturan turunan:
- Semua aksi (commit, pull, switch branch, discard) **wajib** membawa `workspaceId` eksplisit. Tidak ada fungsi yang membaca "workspace aktif" dari dalam.
- Dua workspace boleh menunjuk repo yang sama dengan branch berbeda. Staging-nya file berbeda (`{owner}--{repo}--{branch}.json`), jadi tidak bentrok.
- Dua workspace dengan repo **dan** branch sama tidak diizinkan — fokuskan ke tab yang sudah terbuka.
- Indikator di header (branch, "● 3 changed", tombol Pull/Push) selalu dibaca dari `workspaces[activeWorkspaceId]`, tidak pernah dari state global.
- Operasi long-running di workspace non-aktif tetap jalan; progress-nya tampil di tab-nya sendiri, bukan di tab yang sedang dilihat.

### 5.7 Caching & Rate Limit

Rate limit 5000 request/jam terdengar banyak sampai kamu buka repo 300 file: itu 300 request kalau tanpa cache, dan tiap reload mengulangnya. Solusi akarnya bukan retry setelah kena limit, tapi **conditional request**:

- Simpan `ETag` (dan `Last-Modified` kalau ada) per resource di `~/.elosagent/cache/etag.json`, bareng body-nya.
- Request berikutnya kirim `If-None-Match: <etag>`.
- Response **304 Not Modified** → pakai body dari cache. **304 tidak menghitung kuota rate limit.**
- Cache di-invalidate untuk repo terkait setelah commit sukses, karena tree dan ref-nya pasti berubah.
- Blob content di-key oleh blob SHA, yang immutable → cache-nya tidak perlu expiry sama sekali.

Selain itu, di setiap response: baca `x-ratelimit-remaining`, `x-ratelimit-limit`, `x-ratelimit-reset` → simpan ke `state.rateLimit`, tampilkan (U37). Saat 403/429 dengan `x-ratelimit-remaining: 0`, tunggu sampai `reset` dengan backoff dan beri tahu user berapa lama, jangan retry membabi buta. Secondary rate limit (abuse detection) mengirim `retry-after` — hormati header itu.

### 5.8 Tree Loading

```
GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1
```

Endpoint ini **tidak paginated**. Kalau treenya terlalu besar, response tetap 200 tapi berisi `"truncated": true` dan daftar entry-nya tidak lengkap — gagal secara silent kalau tidak diperiksa.

```typescript
const res = await getTree(sha, { recursive: true });
if (res.truncated) {
  workspaceState.treeMode = 'lazy';   // fallback: Contents API per folder
} else {
  workspaceState.treeMode = 'recursive';
}
```

Mode `lazy`: fetch `GET /repos/{owner}/{repo}/contents/{path}` saat folder di-expand, cache per path (§5.7), tampilkan hint di sidebar bahwa tree dimuat bertahap. Repo di atas ~100k entry tidak bisa memakai recursive tree sama sekali — untuk repo seperti itu, mulai langsung dari mode `lazy`.

### 5.9 Concurrency: Editor vs Agent

Monaco (user mengetik, autosave) dan agent (`write_file`) bisa menyentuh file yang sama. Tanpa aturan eksplisit, yang terjadi adalah edit hilang tanpa jejak.

Aturan:
1. **Semua tulisan masuk lewat satu pintu:** satu fungsi `stageWrite(workspaceId, path, content, source)`. Editor dan agent tidak menulis staging langsung.
2. **Last write wins, tapi tidak silent.** Agent menulis file yang sedang terbuka → editor reload ke isi baru + toast "File diubah oleh agent" dengan opsi Undo (buffer sebelumnya disimpan satu langkah).
3. **Autosave debounce 500ms.** Sebelum tulisan agent diterapkan, autosave yang masih pending di-flush dulu, jadi urutan penulisan deterministik dan tidak ada write yang menimpa write yang lebih baru.
4. **Per-path lock singkat** selama `stageWrite` berjalan, supaya tidak ada dua penulis yang membaca-modifikasi-menulis file staging JSON yang sama secara bersamaan.
5. **Selama `busy === 'committing'`, staging di-freeze.** Tulisan baru masuk queue dan diterapkan setelah commit selesai — supaya isi commit sama dengan apa yang di-review user.
6. `writtenBy` di `StagedFile` dicatat untuk keperluan debug dan untuk pesan di UI.

### 5.10 Secret Scan

Jalan **lokal** (tanpa API call), sebelum repo dibuat dan sebelum blob dikirim.

- **Berdasarkan nama file:** `.env`, `.env.*`, `credentials.json`, `serviceAccount*.json`, `*.pem`, `*.key`, `*.p12`, `id_rsa`, `.npmrc`, `.netrc`, `*.keystore`.
- **Berdasarkan isi file:** `ghp_[A-Za-z0-9]{36}`, `github_pat_[A-Za-z0-9_]{60,}`, `sk-[A-Za-z0-9]{20,}`, `AKIA[0-9A-Z]{16}`, `AIza[0-9A-Za-z\-_]{35}`, `-----BEGIN [A-Z ]*PRIVATE KEY-----`, plus string panjang yang di-assign ke variabel bernama `secret|token|password|api_?key`.
- Skip file binary dan path yang sudah di-exclude `.gitignore`.
- Hasil: daftar temuan (path, baris, jenis) → UI 3.6. Default semua temuan **di-exclude**; user harus konfirmasi eksplisit untuk memasukkannya, dan untuk repo public teksnya lebih keras.
- Kalau tetap lolos dan GitHub Push Protection menolak (E15), parse error 422/GH013 dan arahkan balik ke daftar exclude — jangan tawarkan bypass URL.

---

## 6. Keputusan Desain

| Keputusan | Pilihan | Alasan |
|---|---|---|
| Auth method Phase 1 | PAT (Personal Access Token) | **Kecepatan implementasi**, bukan karena OAuth tidak mungkin. Tidak ada app registration, tidak ada polling, tidak ada state — satu field input dan satu validasi. Cocok juga untuk self-host / CI / user yang sudah punya token |
| Auth method Phase 4 | OAuth Device Flow | UX jauh lebih baik: user buka `github.com/login/device`, masukkan kode 8 karakter, selesai — vs 6 langkah navigasi di GitHub Settings untuk bikin PAT. Device Flow tidak butuh callback sama sekali. Catatan faktual: `http://localhost:<port>` **memang diizinkan** GitHub sebagai redirect URI (dikecualikan dari aturan HTTPS), jadi OAuth biasa pun sebenarnya mungkin di localhost |
| Bentuk auth layer | Token-agnostic sejak Phase 1 | Semua request ambil kredensial dari satu interface (`getToken()` + `authKind`). Menambah Device Flow nanti = implementasi baru di balik interface itu, bukan bongkar semua call site |
| Auto-commit? | TIDAK — explicit commit only | User harus kontrol kapan perubahan masuk GitHub. Commit history tetap bersih |
| Git clone di backend? | TIDAK — pure API | Tidak perlu git CLI. Lebih portable. Tidak perlu disk space untuk clone. Konsekuensinya jujur ditulis di §1.1 |
| Staging | **Persisted ke disk** (`~/.elosagent/staging/{owner}--{repo}--{branch}.json`) | Edit yang belum di-commit adalah kerja user. Hilang karena browser crash = data loss, bukan tradeoff yang bisa diterima. Biayanya satu file JSON. Bonus: discard (U26) jadi operasi yang jelas (hapus entry), dan recovery push (E10) jadi mungkin |
| Jalur tulis ke remote | Git Tree API saja, sejak Phase 1 | Satu commit untuk banyak file. Single file = batch berisi 1 entry. Contents API adalah jalur kode yang berbeda total dan akan dibuang di Phase 2 kalau dipakai sekarang. Tree API juga satu-satunya cara benar untuk delete dan rename |
| Conflict resolution | Manual saja (keep mine / keep theirs / diff manual) | Tanpa git tidak ada common ancestor content, jadi 3-way merge tidak bisa dilakukan dengan benar. Lebih baik jujur daripada auto-merge yang salah |
| Caching | ETag + `If-None-Match`, sejak Phase 1 | 304 tidak menghitung kuota rate limit — ini solusi akar untuk E3. Retrofit caching menyentuh semua call site, jadi harus di awal |
| Parsing `.gitignore` | Library `ignore` (npm) | Semantik gitignore (negasi, `**`, anchoring, nested file) rumit dan salahnya berbahaya: file rahasia ke-push |
| Secret scan | Wajib, lokal, sebelum push | Repo publik + API key bocor tidak bisa di-undo. Selain itu Push Protection GitHub akan menolak push dengan error yang membingungkan (E15) |
| Git LFS / submodule / >100MB | Di luar scope, ditulis eksplisit di §1.1 | Supaya tidak jadi bug report dan tidak jadi scope creep |

---

## 7. Versi

- **v1 — 2026-07-31:** Dokumen dibuat. 35 user stories, 14 error/edge cases, 4 phase implementasi, UI mockups, technical notes.
- **v2 — 2026-07-31:** Staging jadi persisted ke disk (E10 tidak lagi kontradiktif dengan §6). `StagingBuffer` menyimpan `baseSha` + `baseCommitSha` sebagai dasar conflict detection; janji U28/E6 diturunkan jadi resolusi manual (tidak ada 3-way merge). Alasan memilih PAT diperbaiki (kecepatan implementasi, bukan keterbatasan OAuth di localhost); Device Flow masuk Phase 4 dengan auth layer token-agnostic sejak Phase 1. U7 memperhitungkan fine-grained PAT yang tidak mengirim `x-oauth-scopes`. E12 diperbaiki: `truncated: true`, bukan pagination. Batch commit via Tree API dan ETag caching ditarik ke Phase 1; secret scan jadi syarat rilis Phase 2. Tambahan 7 user story (U36–U42: Device Flow, sisa kuota, secret scan, commit history, create PR, delete file, rename/move) dan 3 edge case (E15–E17: Push Protection, LFS, rebutan tulis editor vs agent). Section baru: §1.1 Batasan yang Diterima, §2.5 Operasi File, §5.6 State Multi-Workspace, §5.7 Caching & Rate Limit, §5.8 Tree Loading, §5.9 Concurrency, §5.10 Secret Scan.

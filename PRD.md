# PRD — ElosAgent (Web IDE Lokal untuk Vibe Coding)

> **Status:** Draft v2 (updated with research findings)
> **Owner:** Elha
> **Terakhir diperbarui:** 2026-07-29

---

## 1. Ringkasan (TL;DR)

ElosAgent adalah **Web IDE lokal** untuk *vibe coding* — mirip **opencode / Cursor / Kilo Code**, tapi antarmukanya berbasis **web (browser)** dengan UX ala **Tasklet**. Aplikasi berjalan **lokal di mesin pengguna** (self-host, single-user), **tanpa sandbox/Docker**. Command (`npm`, `git`, run test) dieksekusi langsung di shell mesin pengguna.

**Tesis inti (dari riset):** kualitas output agent bukan fungsi dari kepintaran model, tapi dari **kualitas context window**. Prinsip tunggal: *"temukan himpunan token TERKECIL yang bersinyal-tinggi yang memaksimalkan peluang hasil yang diinginkan."* Semakin kecil & bersih context window → semakin akurat & hemat biaya.

**Pembeda utama:**
1. **Context engineering** — lazy-load tools, ringkas hasil tool, system prompt minimal. Context awet 2–3× lebih lama.
2. **Session persistence** — compaction otomatis + memory vault → **gak perlu ganti chat & gak perlu ngulang**. Satu halaman chat, backend otomatis ngatur segalanya.
3. **Learning system** — belajar dari koreksi user, pola codebase, dan keputusan arsitektur. Makin sering dipakai → makin pintar.
4. **Verification loop** — agent menjalankan & menguji hasilnya sendiri (termasuk buka app di browser via Playwright), self-correct sebelum lapor.
5. **Fresh-context review** — reviewer jalan di window terpisah, lihat diff bukan reasoning. Nangkap bug lebih banyak.

**Bukan** produk SaaS. **Bukan** multi-tenant. Ini tool pribadi yang di-run di `localhost`.

---

## 2. Masalah & Motivasi

### 2.1 Masalah nyata: "Context habis, ganti chat, ngulang dari awal"
Semua tools coding yang ada saat ini (Claude Code, opencode, Cursor) punya masalah fundamental: **1 chat = 1 context window model**. Ketika context penuh:
- Model mulai "lupa" informasi di tengah (context rot).
- User dipaksa buat chat baru.
- Di chat baru, semua konteks lenyap → harus jelasin ulang dari awal.
- Pola kerja, preferensi, keputusan arsitektur — hilang setiap kali reset.

Ini bukan masalah model. Ini masalah **arsitektur harness** yang tidak punya persistence layer.

### 2.2 Insight inti dari riset (Tasklet + ECC + Anthropic)
Tiga sumber independen konvergen ke kesimpulan yang sama. Kualitas output tidak ditentukan oleh model, tapi oleh **context engineering**:

**Dari Anthropic (sumber primer):**
- **Context rot:** makin banyak token → akurasi recall model TURUN di semua model.
- **Attention budget:** transformer n token = n² relasi pairwise. Model punya "working memory" terbatas.
- **Prinsip emas:** *"the smallest set of high-signal tokens that maximize the likelihood of your desired outcome."*
- Solusi: compaction, structured note-taking (memory), sub-agent architectures.

**Dari ECC (implementasi nyata):**
- **Lazy-load berlapis:** hanya rules yang always-on. Skills/agents/hooks/instincts di-load on-demand.
- **Hooks di luar model:** cek deterministik (format, typecheck) jalan di script, cost 0 token.
- **Fresh-context review:** reviewer window terpisah → lihat diff, bukan reasoning → nangkap lebih banyak bug + gak bawa bloat.
- **Continuous learning:** koreksi berulang jadi instinct + confidence score. Makin sering dipakai → makin pintar.

**Dari Tasklet (infrastruktur eksekusi):**
- Persistent filesystem, subagents (context isolation), sandbox, browser testing sebagai verification loop.
- Filesystem + memory SQL → agent "ingat" tanpa bebani context.

### 2.3 Kenapa dibangun sendiri
- opencode/Cursor bagus tapi **TUI/desktop**; pengguna ingin **UI web ala Tasklet** yang jalan lokal.
- Ingin **mengontrol harness** sendiri — termasuk **learning system & memory vault** yang tidak dimiliki tools lain.
- Tidak ada tools yang menggabungkan **context engineering disiplin + session persistence + learning system** dalam satu paket web IDE lokal.

---

## 3. Tujuan & Non-Tujuan

### 3.1 Tujuan (Goals)
- G1: Web IDE yang jalan di `localhost`, mengedit file di folder project pengguna secara langsung.
- G2: Chat agent dengan **context engineering disiplin** — lazy-load tools, ringkas hasil tool, system prompt minimal.
- G3: **Session persistence** — compaction otomatis + memory vault. **Satu halaman chat, gak perlu ganti & gak perlu ngulang.**
- G4: **Browser testing** via Playwright — agent membuka app, berinteraksi, screenshot, baca console error, lapor ke chat.
- G5: **Harness berkualitas**: subagents (context isolasi), persistent workspace, skills (lazy-load workflow).
- G6: **Learning system** — belajar dari koreksi user, pola codebase, dan keputusan arsitektur. Makin sering dipakai → makin pintar.
- G7: **Multi-provider** model via router (OpenAI-compatible). Support OpenAI, OpenRouter, Together, Groq, Ollama, dll.
- G8: Pengalaman streaming real-time (respons & tool call terlihat langsung).

### 3.2 Non-Tujuan (Non-Goals)
- N1: **Bukan** SaaS / multi-tenant / multi-user. Tidak ada auth kompleks, billing, org/workspace sharing.
- N2: **Tanpa sandbox/Docker.** Eksekusi langsung di host. (Isolasi keamanan bukan prioritas karena single-user pribadi.)
- N3: Tidak menjalankan agent di cloud saat laptop tertutup (bukan "24x7 teammate" ala Tasklet).
- N4: Tidak ada integrasi 3000+ app bisnis (Gmail/Slack/CRM). Fokus **coding**.
- N5: Bukan kolaborasi real-time multi-cursor (fase jauh, opsional).
- N6: **BUKAN** AI model sendiri. Model tetap dari provider (Opus, Sonnet, dll). Yang "pintar" adalah harness + learning system di sekeliling model.

---

## 4. Target Pengguna & Skenario

**Pengguna:** Satu orang (pemilik), developer, self-host di mesin sendiri.

**Skenario utama:**
1. Buka `localhost:xxxx` → pilih folder project → mulai chat.
2. "Bikin fitur login" → agent baca struktur project, edit file, jalankan `npm install`, run dev server.
3. Agent **buka app di browser** (Playwright), test flow login, screenshot, baca error console → lapor ke chat.
4. Ada error → agent analisa log → perbaiki → test ulang. Loop sampai beres.
5. "Commit perubahan" → agent jalankan `git`.

---

## 5. Kebutuhan Awal (Setup) & Model Eksekusi

### 5.1 Prasyarat mesin pengguna
- **Node.js** terpasang (untuk menjalankan IDE **dan** app yang dibuat).
- **Git** (opsional, untuk fitur git).
- Browser (untuk mengakses UI web IDE).
- Playwright akan meng-install browser engine-nya sendiri saat setup.

### 5.2 "Apakah perlu install NPM dll?" — Ya, tapi di mesin ini
Karena berjalan **lokal tanpa sandbox**, "environment" = **mesin pengguna langsung**. Tidak ada virtual OS.
- `npm install` / `pip install` yang dijalankan agent → ter-install di folder project pengguna. Sekali install, permanen.
- App yang dibuat berjalan di `localhost` mesin pengguna.
- Ini sama persis seperti ngoding manual — bedanya agent yang mengetikkan command.

### 5.3 Testing app (pengganti "virtual OS" Tasklet)
Tasklet pakai virtual OS cloud + browser headless. Versi lokal ini:
- **Preview panel** — menampilkan `localhost:app` di dalam IDE (iframe).
- **Browser automation (Playwright)** — agent mengendalikan browser (headless/headed): navigasi, klik, isi form, **screenshot**, baca **console/network errors** → hasilnya dikirim ke chat untuk dianalisa. **Inilah fitur "coba app & report" ala Tasklet, versi lokal.**

| Aspek | Tasklet (cloud) | ElosAgent (lokal) |
|---|---|---|
| Environment | Virtual OS cloud | Mesin pengguna langsung |
| Install deps | Sandbox cloud | Folder project pengguna |
| Run & test app | Browser headless cloud | Playwright di mesin pengguna |
| Report ke chat | Screenshot + log | Sama: screenshot + log |

---

## 6. Fitur & Ruang Lingkup

### 6.1 MVP (Fase 1)
| ID | Fitur | Deskripsi |
|---|---|---|
| F1 | Workspace lokal | Pilih & buka folder project; baca struktur file. |
| F2 | Editor code | Editor web (Monaco/CodeMirror) untuk lihat & edit file. |
| F3 | Chat agent (streaming) | Chat dengan agent, respons & tool-call streaming real-time. |
| F4 | Tool: file ops | Agent bisa read/write/edit/glob/grep file di workspace. |
| F5 | Tool: run command | Agent jalankan command di shell host (terminal xterm.js tampil live). |
| F6 | Terminal panel | Terminal interaktif di UI (xterm.js) terhubung ke shell host. |
| F7 | Preview panel | Tampilkan `localhost:app` (iframe) di dalam IDE. |
| F8 | **Browser testing (Playwright)** | Agent buka app, interaksi, screenshot, baca console/network error, lapor ke chat. |
| F9 | Multi-provider manager | Tambah/edit/delete/activate provider (OpenAI-compatible). Settings UI. |
| F10 | Persistent workspace files | File hasil kerja agent tersimpan di disk (harness). |
| F11 | Verification loop | Agent otomatis menjalankan/menguji hasil & mengoreksi diri. |

### 6.2 Fase 2 (Harness lanjutan)
| ID | Fitur | Deskripsi |
|---|---|---|
| F12 | Subagents | Task besar dipecah ke subagent dengan context terisolasi. |
| F13 | Memory (SQLite) | DB persisten agent: progres, anti-duplikasi, catatan lintas sesi. |
| F14 | Skills | Playbook prosedur berulang yang bisa dijalankan konsisten. |
| F15 | Git integration UI | Diff viewer, stage/commit dari UI. |
| F16 | Checkpoint/undo | Snapshot perubahan agent agar bisa di-rollback. |

### 6.3 Fase 3 (Nice-to-have)
- Custom instructions per-project (mirip `AGENTS.md`).
- MCP server support.
- Multi-project tabs.

---

## 7. Arsitektur (Ringkas)

### 7.1 Diagram Komponen

```
┌────────────────────────────────────────────────────┐
│  BROWSER (Frontend Web — React + TS)                │
│  - Editor (Monaco)   - Chat UI (streaming)          │
│  - Terminal (xterm)  - Preview (iframe)              │
│  - File tree         - Screenshot viewer             │
└──────────────▲─────────────────────────────────────┘
               │ WebSocket (streaming) + REST (actions)
┌──────────────┴─────────────────────────────────────┐
│  BACKEND (Node + TS) — jalan di host                │
│                                                     │
│  ┌─────────────────┐  ┌─────────────────────────┐   │
│  │ Agent Engine     │  │ Session Manager         │   │
│  │ - LLM router     │  │ - compaction trigger    │   │
│  │ - tool call loop │  │ - handoff protocol      │   │
│  │ - stream         │  │ - context budget check  │   │
│  └────────┬────────┘  └───────────┬─────────────┘   │
│           │                       │                  │
│  ┌────────▼───────────────────────▼──────────────┐   │
│  │ Tool Executor                                  │   │
│  │ - fs (read/write/edit/glob/grep)               │   │
│  │ - shell (spawn, interactive)                    │   │
│  │ - playwright (browser automation)               │   │
│  └────────▲───────────────────────────────────────┘   │
│           │                                           │
│  ┌────────┴───────────────────────────────────────┐   │
│  │ Memory & Learning System                        │   │
│  │ - Memory Vault (.webide/memory/ — Markdown)     │   │
│  │ - Instinct Engine (confidence + decay)          │   │
│  │ - Pattern Recognition (koreksi → skill)         │   │
│  │ - Observer hooks (100% capture)                 │   │
│  └────────▲───────────────────────────────────────┘   │
│           │                                           │
│  ┌────────┴───────────────────────────────────────┐   │
│  │ Three-Tier Storage                              │   │
│  │ Tier 1: Context window (ephemeral)              │   │
│  │ Tier 2: Project filesystem (persistent)         │   │
│  │ Tier 3: Memory vault (durable, searchable)      │   │
│  └─────────────────────────────────────────────────┘   │
└──────────────▲─────────────────────────────────────────┘
               │ akses langsung host
        ┌──────┴────────┐   ┌──────────────────┐
        │ Filesystem    │   │ Shell host       │
        │ (folder project)│   │ (npm/git/dev)    │
        └───────────────┘   └──────────────────┘
```

### 7.2 Prinsip Arsitektur (P1–P7)
*Prinsip ini WAJIB dipegang dalam setiap keputusan teknis.*

| ID | Prinsip | Implementasi |
|---|---|---|
| **P1** | **Context window adalah resource paling mahal** | Semua desain meminimalkan token. Info tdk diperlukan → taruh di disk/script/window terpisah. |
| **P2** | **Lazy-load hampir semua hal** | Hanya system prompt & rules inti yang always-on. Tools/skills/workflow load saat dibutuhkan. |
| **P3** | **Ringkas hasil tool, jangan paste mentah** | Log, screenshot, error → diringkas sebelum masuk context. Context awet 2–3× lebih lama. |
| **P4** | **Tulis ke disk sebelum kompaksi** | Keputusan/progress/blocker di-persist sebelum context di-clear. |
| **P5** | **Agent jangan nebak — jalankan & verifikasi** | Setiap output harus di-test (run command, buka browser) sebelum dianggap selesai. |
| **P6** | **Setiap koreksi user adalah data training** | Simpan pola koreksi → instinct + confidence. User makin sering pakai → app makin pintar. |
| **P7** | **Satu chat = banyak sesi model** | UI tidak boleh merefleksikan batas context window. Backend otomatis compact + resume. |

**Sumber:** Prinsip-prinsip ini berasal dari riset terhadap Tasklet, ECC, dan artikel Anthropic tentang context engineering. Lihat `RESEARCH.md` untuk detail.

---

## 8. Tech Stack (Keputusan)

| Layer | Pilihan | Alasan |
|---|---|---|
| Bahasa | **TypeScript (full-stack)** | Ekosistem agent-coding paling matang (Cursor/opencode/Cline semua TS); tool-calling & AI SDK first-class; frontend IDE (Monaco/xterm) native JS. |
| Backend runtime | **Node.js** (opsi: Bun) | Standar, kompatibel Playwright & AI SDK. |
| Agent/LLM | **Vercel AI SDK** atau SDK provider langsung | Abstraksi streaming + tool-calling + multi-provider. |
| Provider (MVP) | **OpenAI-compatible** | OpenAI, OpenRouter, Together, Groq, Ollama — base URL + key configurable. Multi-provider via settings UI. |
| Frontend | **React + Vite + TypeScript** | Cepat, ekosistem komponen IDE lengkap. |
| Editor | **Monaco** (atau CodeMirror 6) | Monaco = engine VS Code; fitur lengkap. |
| Terminal | **xterm.js** + `node-pty` | Terminal web terhubung shell host. |
| Browser testing | **Playwright** | Standar automation; screenshot + console/network capture. |
| Memory (fase 2) | **SQLite** (better-sqlite3) | Lokal, tanpa server DB. |
| Transport | **WebSocket** (chat/stream) + **REST** | Real-time + operasi diskrit. |

> Catatan: "Cepat" untuk IDE web = **latency streaming + DX**, bukan raw compute. Compute berat (build/test) berjalan sebagai proses shell host; bahasa harness tidak jadi bottleneck.

---

## 9. Alur Utama (Agent Loop + Verification)

```
User prompt
  → Router pilih provider/model
  → LLM merencanakan + memanggil tools
      • fs.read / grep untuk paham konteks
      • fs.write/edit untuk ubah code
      • shell.run untuk npm install / run dev / test
      • playwright.open → interaksi → screenshot + baca error
  → Hasil tool (output/log/screenshot) masuk ke context
  → LLM menganalisa: berhasil? ada error?
      • jika error → perbaiki → ulangi (verification loop)
      • jika oke → lapor ke user
  → Streaming setiap langkah ke UI
```

Kunci kualitas: **agent tidak menebak** — ia menjalankan, melihat hasil (termasuk visual via screenshot), lalu mengoreksi. Ini inti "kenapa Tasklet bagus".

---

## 10. Metrik Keberhasilan

- M1: Agent bisa menyelesaikan task multi-langkah (edit → run → test → fix) **tanpa intervensi manual** di ≥70% task sederhana.
- M2: Latency streaming token pertama < 2 dtk.
- M3: Browser testing menghasilkan screenshot + error report yang benar & bisa dipakai agent untuk self-correct.
- M4: Setup awal (dari clone sampai jalan) < 5 menit di mesin dengan Node terpasang.

---

## 11. Risiko & Mitigasi

| Risiko | Dampak | Mitigasi |
|---|---|---|
| Eksekusi di host tanpa sandbox | Command berbahaya bisa merusak sistem | Single-user pribadi; tambahkan **konfirmasi** untuk command destruktif (rm, dll). |
| Context window membengkak | Kualitas turun, biaya naik | Harness: lazy-load, ringkas hasil tool, compaction, subagents. **Ini fokus utama desain.** |
| Compaction hilangkan konteks penting | Progress hilang, user frustrasi | Structured note-taking sebelum kompaksi. JANGAN kompak di tengah implementasi. |
| Learning system overfit | Pola salah jadi "kebiasaan" | Confidence + decay threshold. Review berkala. User bisa hapus instinct. |
| Memory vault membesar tak terkendali | Storage + search lambat | Batas entry per scope. Archive otomatis yang status `superseded`. |
| Playwright flaky | Testing tidak reliabel | Retry + wait strategy; screenshot on failure. |
| Multi-provider drift | Perilaku beda antar model | Abstraksi tool-calling seragam; test per provider. |

---

## 12. Roadmap Bertahap

### Fase 1: Fondasi (Minggu 1–4)
| Milestone | Fitur | Prioritas | Dampak |
|---|---|---|---|
| **M0** | Skeleton: backend + frontend + WebSocket tersambung, buka folder, file tree | 🔴 Tertinggi | Infrastructure |
| **M1** | Editor (Monaco/CodeMirror) + Terminal (xterm.js + node-pty) | 🔴 Tertinggi | UX dasar |
| **M2** | Agent dasar: chat streaming + tools (fs ops, shell.run) + OpenAI-compatible provider | 🔴 Tertinggi | AI loop |
| **M2a** | ⚡ Tool result summarization — log/error/screenshot diringkas sebelum masuk context | 🔴 Tertinggi | Context hemat 2–3× |

### Fase 2: Session Persistence (Minggu 4–8)
| Milestone | Fitur | Prioritas | Dampak |
|---|---|---|---|
| **M3** | Structured note-taking: agent otomatis tulis `NOTES.md`/progress ke disk | 🔴 Tertinggi | Gak perlu ngulang |
| **M3a** | Compaction otomatis: trigger di threshold (80% context window / 50 tool calls) | 🟡 Tinggi | Sesi tak terbatas |
| **M3b** | Memory vault: `.webide/memory/` dengan Markdown searchable | 🟡 Tinggi | Knowledge lintas sesi |
| **M4** | Verification loop: agent run command + baca output untuk self-correct | 🟡 Tinggi | Kualitas output |

### Fase 3: Canggih (Minggu 8–12)
| Milestone | Fitur | Prioritas | Dampak |
|---|---|---|---|
| **M5** | Browser testing (Playwright): open/interact/screenshot/console → lapor ke chat | 🟡 Tinggi | Visual verification |
| **M6** | Subagents: context isolasi, model murah (haiku) untuk eksplorasi | 🟢 Sedang | Hemat token |
| **M6a** | Fresh-context review: reviewer window terpisah lihat diff, bukan reasoning | 🟢 Sedang | Kualitas review |
| **M7** | Multi-provider router + preview panel | 🟢 Sedang | Fleksibilitas |

### Fase 4: Learning System (Minggu 12+)
| Milestone | Fitur | Prioritas | Dampak |
|---|---|---|---|
| **M8** | Instinct engine basic: simpan koreksi user sebagai pola + confidence | 🔵 Nanti | Makin pintar |
| **M9** | Learn dari codebase: deteksi konvensi (indent, naming, imports) | 🔵 Nanti | Auto-adapt |
| **M10** | Pattern recognition: "bug ini mirip yang dulu" + proactive suggestion | 🔵 Nanti | Preventive |
| **M11** | Skill evolution: pola berulang → skill reusable | 🔵 Nanti | Efisiensi |

**Catatan:** Prioritas dan urutan bisa berubah berdasarkan feedback selama development. Tapi **M0–M2a adalah fondasi wajib** sebelum apapun.

---

## 13. Pertanyaan Terbuka (dibawa ke implementasi)

| Pertanyaan | Status | Keputusan sementara |
|---|---|---|
| Monaco vs CodeMirror 6? | ⬜ Belum diputuskan | Mulai dengan Monaco (fitur lengkap). Evaluasi bundle size nanti. |
| Approval-gate command destruktif? | ⬜ MVP atau Fase 2? | Tunda ke Fase 2. Single-user, resiko rendah. |
| Preview panel: iframe vs jendela terpisah? | ⬜ Belum diputuskan | Mulai dengan iframe. Ganti ke jendela terpisah jika ada masalah CORS/security. |
| Format memory: Markdown vs SQLite vs keduanya? | ⬜ Belum diputuskan | Mulai dengan Markdown (ECC pattern). Tambah SQLite untuk search nanti. |

# DECISIONS.md — Log Keputusan Arsitektur & Desain

> Setiap keputusan penting dicatat di sini dengan konteks, opsi, alasan, dan konsekuensi.
> Format: `YYYY-MM-DD — Judul`

---

## 2026-07-29 — Stack & Arsitektur Awal

**Konteks:** Memilih fondasi teknologi untuk Web IDE lokal.

**Opsi yang dipertimbangkan:**
1. Python + FastAPI backend + React frontend
2. TypeScript full-stack (Node backend + React/Vite frontend)
3. Go backend + React frontend

**Keputusan:** TypeScript full-stack (Node + Express + React/Vite).

**Alasan:**
- Ekosistem agent-coding paling matang (Cursor, opencode, Cline, ECC — semua TS).
- AI SDK & tool-calling first-class di TS.
- Frontend IDE components (Monaco, xterm) native JS/TS — tidak ada context-switch.
- Monorepo dengan npm workspaces untuk backend & frontend.

**Konsekuensi:**
- Setup lebih cepat (satu bahasa untuk semua).
- Resiko: bundle size frontend bisa besar (Monaco).
- Mitigasi: evaluasi CodeMirror 6 untuk fase produksi.

---

## 2026-07-29 — Transport: WebSocket (socket.io)

**Konteks:** Butuh real-time streaming untuk chat response & tool output.

**Opsi:**
1. socket.io — auto-reconnect, fallback, matang
2. ws (raw WebSocket) — ringan, lebih kontrol
3. SSE — simpler untuk satu arah

**Keputusan:** socket.io.

**Alasan:**
- Chat streaming dua arah (user → server, server → user).
- Auto-reconnect penting untuk dev experience.
- Fallback ke long-polling jika WebSocket terblokir.

**Konsekuensi:**
+ Mudah untuk MVP.
- Overhead kecil dibanding raw ws — acceptable untuk single-user lokal.

---

## 2026-07-29 — Eksekusi Langsung Host (No Sandbox/Docker)

**Konteks:** Agent perlu jalankan command (npm, git, test).

**Opsi:**
1. Docker container per project — isolasi tapi butuh OS virtual
2. Eksekusi host langsung — simpel tapi tidak aman untuk multi-user
3. Sandbox terisolasi — kompleks, overkill

**Keputusan:** Eksekusi host langsung (no sandbox/Docker).

**Alasan:**
- Single-user pribadi — resiko keamanan minimal.
- Tidak perlu install OS virtual.
- File project langsung di disk user — fast, zero sync.

**Konsekuensi:**
+ Setup minimal (cuma perlu Node).
- Tidak aman untuk multi-user (tidak relevan).
- Perlu approval gate untuk command destruktif (rm, force push) — ditunda ke Fase 2.

---

## 2026-07-29 — Session Persistence via Memory Vault (Markdown)

**Konteks:** Biar gak perlu ngulang saat ganti sesi. Harus durable, searchable, human-readable.

**Opsi:**
1. SQLite — query bagus, tapi tidak visible
2. Markdown files (ECC pattern) — visible, append-only, git-friendly
3. JSON/JSONL — machine-friendly tapi tidak readable
4. Hybrid: Markdown untuk human, SQLite untuk search

**Keputusan:** Mulai dengan Markdown files (ECC pattern). Tambah SQLite untuk search nanti jika diperlukan.

**Alasan:**
- File Markdown bisa dibaca & diedit user langsung.
- Append-only → history tidak hilang.
- frontmatter YAML untuk metadata (tags, status, links).
- Folder `.webide/memory/` di root project — transparan.

**Konsekuensi:**
+ Sederhana, transparan, user bisa edit manual.
- Search kurang efisien untuk banyak entry — SQLite bisa ditambah nanti.
- Perlu format standar sejak awal biar tidak migrasi repot.

---

## 2026-07-29 — OpenAI-compatible Provider (instead of Anthropic-specific)

**Konteks:** Awalnya pakai Anthropic SDK karena referensi Opus 4.8. Tapi user minta multi-provider & pilih OpenAI-compatible.

**Opsi:**
1. Tetap Anthropic SDK — spesifik, tool format beda
2. OpenAI SDK — kompatibel dengan 90%+ provider (OpenAI, OpenRouter, Together, Groq, Ollama)
3. Vercel AI SDK — abstraksi multi-provider, tapi tambah dependensi

**Keputusan:** OpenAI SDK dengan configurable base URL.

**Alasan:**
- Format OpenAI-compatible adalah standar de facto — hampir semua provider support.
- User bisa pakai OpenAI, OpenRouter, Together, Groq, Ollama, dll tanpa ganti kode.
- Vercel AI SDK menambah kompleksitas tanpa manfaat signifikan untuk single-user lokal.

**Konsekuensi:**
+ Fleksibel: ganti provider cukup ubah base URL + key.
+ Model auto-fetch dari endpoint `/v1/models` — user tinggal pilih.
- Tool calling format OpenAI beda dengan Anthropic (fungsi parameters vs input_schema) — agent loop disesuaikan.
- Streaming format beda (tool_calls by index, perlu accumulation).

---

## 2026-07-29 — Multi-Provider + Workspace-First Flow

**Konteks:** User ingin: (1) pilih folder project dulu sebelum masuk IDE, (2) bisa simpan & ganti-ganti provider.

**Opsi workspace:**
1. Input path manual + Browse button (showDirectoryPicker)
2. Drop zone — drag & drop folder
3. Recent projects list

**Keputusan:** Input manual + Browse button.

**Alasan:** Browse via showDirectoryPicker cepat & native. Input manual sebagai fallback untuk yang tidak support. Recent projects bisa ditambah nanti.

**Opsi multi-provider:**
1. Provider config disimpan di file JSON di folder app
2. In-memory saja (hilang saat restart)
3. Disimpan di backend state + ekspor/impor

**Keputusan:** In-memory dulu (hilang saat restart). Tambah persistensi JSON nanti.

**Konsekuensi:**
+ Flow jelas: Welcome → pilih folder → setup provider → IDE
+ Multi-provider: bisa add OpenAI + OpenRouter + Ollama, tinggal activate
+ Env vars auto-config untuk yang malas setup manual
- Provider config hilang saat restart (belum persist)
- showDirectoryPicker hanya di Chromium (fallback ke input manual)

---

## 2026-07-29 — Roadmap Implementasi Berikutnya (dari riset R4/R5/R6)

**Konteks:** Riset 3 repo baru (code-review-graph, mattpocock/skills, ai-agent-book) menghasilkan ide-ide baru. Perlu urutan implementasi.

**Urutan (by dampak ÷ effort):**

| # | Fitur | Sumber | Effort | Kenapa urutan ini |
|---|---|---|---|---|
| **M7** | **KV-cache discipline** | R6 | Ringan | Dampak token/latency TERBESAR. System prompt + tool defs = static prefix (jangan diubah). Info volatil (git status, cwd, tool counter) append di TAIL. Urutan tool fixed. |
| **M8** | **Skills system (2-tier)** | R5 | Sedang | `.webide/skills/<name>/SKILL.md`. Registry `{name,description}` always-on, body lazy-load. Router skill. |
| **M9** | **CONTEXT.md glossary + Instant syntax feedback** | R5, R6 | Ringan | Kamus domain per-repo. Auto typecheck/lint habis write_file → inline. |
| **M10** | **Tree-sitter repo map (ADAPTIF)** | R4 | Berat | **Agent auto-decide:** project besar (>N file / >N token) → pakai graph. Kecil → skip (grep/glob cukup). JANGAN paksa tree-sitter untuk project kecil (overhead > manfaat). |
| **M11** | **Learning system (dual-loop)** | R6 Ch8 | Berat | Online rekam evidence; offline diagnosa + validation gate. "Makin pintar". |

**Keputusan penting M10 (tree-sitter adaptif):**
- Web IDE harus **menentukan sendiri** kapan pakai tree-sitter.
- Heuristik: hitung jumlah file / token codebase saat buka workspace.
- Kecil (< ~200 file) → agentic search (grep/glob) — sudah cukup, hemat.
- Besar (> ~200 file / monorepo) → build graph, pakai blast-radius.
- Bisa juga: build graph lazy (saat agent butuh multi-hop query pertama kali).

**Alasan urutan:** M7 dulu karena dampak terbesar + effort terkecil (banyak agent salah di sini). M8-M9 memperkuat context engineering. M10 hanya relevan project besar (adaptif). M11 paling kompleks, terakhir.

---

## 2026-07-29 — Compaction Otomatis (Dual Signal)

**Opsi:**
1. Single signal: token count threshold
2. Single signal: tool call count
3. Dual signal: token count (80% window) + tool call count (>50)
4. AI-decided: model sendiri yang decide kapan compact

**Keputusan:** Dual signal (token count + tool call count). AI-decided sebagai future enhancement.

**Alasan:**
- Token count preventif → compact sebelum penuh.
- Tool call count untuk task dengan banyak langkah pendek.
- Tidak compact di tengah implementasi (state parsil hilang).

**Konsekuensi:**
+ Reliabel, deterministic.
- Threshold perlu tuning (bisa jadi env var).
- Masih perlu "jangan compact mid-implement" logic.

---

## 2026-07-30 — LESSON: 403 "Your request was blocked" (WAF blokir User-Agent SDK)

**Konteks:** Web IDE gagal saat chat ke agent, error `403 Your request was blocked`. Provider `api.sarang.id` (OpenAI-compatible, Claude backend). Gejala membingungkan: `GET /models` sukses, chat minimal sukses, tapi agent loop 403.

**Diagnosa (bisection):**
- Isolasi payload: system prompt penuh, 21 tool defs, `stream:true`, `max_tokens:8192`, tool result besar, konten HTML/SQL → SEMUA lolos (200) via raw `fetch`.
- Payload identik lewat **OpenAI SDK** → 403. Lewat **raw fetch** → 200. Pada window waktu sama.
- Isolasi header satu per satu: pemicunya **`User-Agent: OpenAI/JS ...`** yang otomatis dikirim SDK. Header `x-stainless-*` aman.
- Bukti: `PLAIN`→200, `UA_OPENAI`→403, `x-stainless-lang` saja→200.

**Root cause:** WAF/gateway provider mem-blacklist User-Agent yang mengandung `OpenAI/JS`. `/models` lolos karna pakai raw fetch (bukan SDK).

**Keputusan:**
1. Override `User-Agent` → `ElosAgent/1.0` via `defaultHeaders` saat buat `new OpenAI()`. Helper `makeClient()` di `provider.ts` dipakai di `upsertProvider()` + `loadPersisted()`.
2. Tambah auto-retry exponential backoff (3×) untuk status transien 403/408/429/5xx di `agent.ts` (`createStreamWithRetry`). Pesan error jelas kalau tetap gagal.

**Alasan:** UA netral menghindari blok WAF. Retry menambah ketahanan thd error gateway transien (selaras P5).

**Konsekuensi:**
+ Chat agent jalan stabil (E2E 2/2 → DONE).
+ Robust thd blip gateway.
- Kalau provider lain justru butuh UA "OpenAI/JS" untuk routing, override ini harus dibuat konfigurable (belum diperlukan).

---

## 2026-07-30 — M7: KV-cache discipline (R6-A)

**Konteks:** Roadmap #1. Prinsip R6: prefix `[system prompt] + [tool defs]` harus byte-identik tiap call agar provider re-use KV cache (TTFT 0.5s vs 3-5s, ~2x lebih murah). 1 karakter berubah di prefix → invalidate seluruh cache.

**Masalah di kode lama (`agent.ts`):**
1. `[Session Start]` di-push sebagai `system` message ke DALAM `conversation` → tersimpan di history, ikut di-serialize tiap turn.
2. Compaction reminder disisip ke `messages` di loop pertama (posisi tak konsisten).
3. Tidak ada blok info volatil (cwd, tool counter) yang terstruktur.

**Keputusan:** Struktur pesan jadi 3 bagian tegas:
```
[0]        system: SYSTEM_PROMPT   ← static prefix, TIDAK PERNAH berubah
[1..n]     ...conversation          ← history murni (user/assistant/tool)
[n+1]      system: RUNTIME_TAIL     ← semua info volatil, SELALU di tail
```
- `buildRuntimeTail(workspacePath, isSessionStart)` merakit: workspace path, tool call counter, memory-search hint (saat session start), compaction reminder (saat ≥ threshold).
- `tools: toolDefinitions` urutan fixed (import statis, tak pernah reorder).
- Info volatil **tidak lagi disimpan** di `conversation` (tail dibangun fresh tiap loop).

**Verifikasi (bukti cache):** 2 call prefix identik → cache hit call#1 896 vs call#2 3072, miss 2276 → 100 (~96% turun). Multi-turn E2E: ALPHA→BETA→"list them"→"ALPHA, BETA" ✅.

**Alasan:** Selaras P1 (context = resource mahal) + P7. Effort ringan, dampak token/latency terbesar.

**Konsekuensi:**
+ Prefix stabil → cache hit → TTFT & biaya turun.
+ Info volatil terpusat di 1 tail block, mudah di-extend (M9 CONTEXT.md nanti nempel di sini).
- Cache TTL/eviction tetap milik provider (di luar kendali) — hit tak dijamin 100%, tapi polanya benar.

---

## 2026-07-30 — M8: Skills system 2-tier (R5)

**Konteks:** Roadmap #2. Perlu simpan workflow reusable tanpa membengkakkan context (R5 mattpocock/skills + referensi struktur `ibelick/ui-skills`).

**Keputusan desain (2 pertanyaan kunci):**
1. **Registry tier-1 di RUNTIME TAIL** (bukan static prefix). Alasan: konsisten dgn M7 — daftar `{name, description}` bisa berubah (skill ditambah) tanpa invalidate prefix. Tail memang tempat info volatil.
2. **Skill bundled global + per-workspace**. Bundled di `backend/skills/<name>/SKILL.md` (ikut app, selalu ada). Per-workspace di `<ws>/.webide/skills/<name>/SKILL.md` (user tambah). Loader gabung; workspace override bundled kalau nama sama.

**Arsitektur 2-tier (jantung hemat token, R5):**
| Tier | Isi | Biaya |
|---|---|---|
| 1 — Registry | `{name, description}` di tail, always-on | 1 baris/skill tiap turn |
| 2 — Body | Full SKILL.md via tool `load_skill(name)` | 0 sampai dipanggil |

**Implementasi:**
- **`backend/src/skills.ts`** — `loadSkills()` (scan 2 dir, parse frontmatter `name`/`description`), `buildSkillRegistry()` (tier-1), `getSkillBody()` (tier-2), `listSkillNames()`.
- **`agent.ts`** — registry di-inject ke `buildRuntimeTail()`; SYSTEM_PROMPT dpt seksi "Skills" (load saat task cocok, jangan spekulatif).
- **`tools.ts`** — tool `load_skill(name)` → return body / error + daftar skill valid.
- **`backend/skills/`** — 4 skill di-port dari ui-skills (MIT): baseline-ui, fixing-accessibility, fixing-metadata, fixing-motion-performance.

**Verifikasi:** loader 4 skill ✅; registry compact ✅; E2E: agent lihat registry → `load_skill("baseline-ui")` → body → konfirmasi ✅.

**Alasan:** Selaras P1/P2 (lazy-load, context mahal). Trigger-rich `description` bikin auto-invocation reliable.

**Konsekuensi:**
+ Workflow reusable tanpa bengkak — hanya deskripsi 1-baris/skill yg always-on.
+ Extensible: user drop folder di `.webide/skills/` → langsung kepakai.
- Belum ada router untuk user-invoked skill (semua model-invoked dulu). `disable-model-invocation` belum didukung.
- `improve-ui` (punya `references/`) belum di-port — butuh progressive-disclosure multi-file (M8 lanjutan / nanti).

---

## 2026-07-30 — M9: CONTEXT.md glossary + Instant syntax feedback (R5, R6-G)

**Konteks:** Roadmap #3, effort ringan. Dua fitur kecil berdampak.

**M9a — CONTEXT.md glossary:** kamus domain per-repo di `.webide/CONTEXT.md` → di-inject ke runtime tail (nempel di `buildRuntimeTail()`, konsisten M7/M8). Cap 4000 char biar tail tak bengkak. Manfaat: penamaan konsisten, hemat thinking token (agent tak nebak istilah domain).

**M9b — Instant syntax feedback (R6-G):** setelah `write_file`/`edit_file` file TS/JS (.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts), auto parse-only check via **esbuild `transform`** (bukan tsc penuh).

**Keputusan desain (M9b — cakupan):** pilih **per-file cepat, TS/JS saja** (esbuild transform, parse-only):
- Deteksi **syntax error** seketika, <100ms, TANPA tsconfig, tanpa type-check.
- Ditolak: full `tsc --noEmit` tiap write (10-30s, berisik kalau project belum bersih).
- Hasil error di-append ke tool result + `is_error: true` → agent self-correct di turn yang sama (selaras P5).
- Type error tetap butuh verify command manual (syntax check ≠ typecheck).

**Implementasi:**
- `agent.ts` — `readContextGlossary()` + inject ke tail; SYSTEM_PROMPT dpt catatan auto syntax feedback.
- `tools.ts` — `syntaxCheck(path, content)` (esbuild transform, map ext→loader); dipanggil di `execWriteFile` + `execEditFile`.

**Verifikasi:** bad.ts → is_error + `Unexpected ";" (line 1:18)` ✅; good.ts bersih ✅; note.md di-skip ✅; E2E glossary: agent jawab istilah dari CONTEXT.md tanpa tool ✅.

**Konsekuensi:**
+ Syntax error ketangkap instan → loop koreksi lebih pendek, hemat turn.
+ Glossary bikin agent paham istilah domain repo.
- Hanya syntax, bukan type/semantic (by design — kecepatan). Type check tetap via `run_command`.
- CONTEXT.md > 4000 char dipotong (harus ringkas).

---

## 2026-07-30 — M10: Tree-sitter repo map ADAPTIF (R4)

**Konteks:** Roadmap #4, effort BERAT. Agent paham codebase besar tanpa baca semua file (R4 code-review-graph: blast-radius, 82x median hemat token). Kunci: **adaptif** — jangan paksa untuk project kecil (overhead > manfaat, grep menang).

**Keputusan desain (2 pertanyaan kunci):**
1. **Parser: tree-sitter (AST akurat)** — via **`@vscode/tree-sitter-wasm`** (WASM, BUKAN native bindings). Alasan: Node v25 + Windows → native `tree-sitter` berisiko gagal compile (node-gyp/VS). WASM self-contained, ship grammar TS/TSX/JS + runtime. **Diprobe dulu di temp** sebelum commit — parse TS OK (fungsi/class/import terekstrak).
2. **Trigger: lazy on first query** — map dibangun saat tool `repo_map`/`blast_radius` pertama dipanggil, bukan saat buka workspace. Project kecil yang tak butuh → tak pernah bayar cost.

**Arsitektur (`backend/src/repomap.ts`):**
- `buildRepoMap(root, prev?)` — scan file TS/JS, parse AST, ekstrak `symbols` (fungsi/class/interface/type/enum + `export const = arrow/class`) + `imports` (resolve relative spec → repo-relative path).
- **Incremental via SHA-256**: file tak berubah → reuse parse lama. Terbukti: full 392ms → rebuild 19ms.
- `renderOverview()` (file + top simbol) & `blastRadius(file)` (dependents + imports).

**Adaptive gate (`tools.ts`):**
- `SMALL_REPO_THRESHOLD = 200` file. `repo_map` pada repo kecil → prepend catatan "grep/glob lebih murah".
- Map di-cache per-workspace (Map in-memory), rebuild incremental tiap query.
- 2 tool baru: `repo_map` (overview), `blast_radius(path)` (impact sebelum ubah file shared).

**Verifikasi:** parse repo ini (21 file, 392ms) ✅; blast_radius `tools.ts` → dependents `agent.ts`+`subagent.ts`, imports `repomap/skills/browser` (cocok kode) ✅; incremental 19ms ✅; E2E agent panggil `blast_radius` → jawab benar ✅.

**Konsekuensi:**
+ Codebase besar: orientasi & impact-analysis tanpa baca banyak file (R4).
+ WASM = zero native dependency, jalan pasti di Windows/Node v25.
+ Adaptif: project kecil tak dipaksa bayar overhead.
- Grammar WASM nambah ~ukuran node_modules (@vscode/tree-sitter-wasm).
- Blast-radius saat ini level-FILE (siapa import file), belum level-simbol (caller fungsi spesifik) — cukup untuk MVP.
- Import eksternal (npm) di-skip; hanya edge relative.

---

## 2026-07-30 — M11: Learning system dual-loop (R6 Ch8) — FINAL roadmap

**Konteks:** Roadmap #5, terakhir & paling kompleks. Pembeda "app makin pintar" (P6: koreksi user = training data). WAJIB: dual-loop, agent **JANGAN self-modify live**, ada **validation gate**.

**Keputusan desain (2 pertanyaan kunci):**
1. **Validation gate = USER approval.** Candidate instinct ditampilkan; user approve/reject. Human = gate (single-user IDE tanpa held-out test suite). Sesuai R6 "batas editable di luar scope agent".
2. **Evidence dari chat:edit + tool.** Auto-rekam saat user edit prompt (sinyal koreksi, sudah ada M6i) + tool `record_correction` untuk agent catat eksplisit.

**Arsitektur (`backend/src/learning.ts`) — 3 tahap terpisah:**
```
.webide/learning/
  evidence/<id>.json    ← ONLINE: sinyal koreksi (auto chat:edit + record_correction)
  candidates/<id>.json  ← OFFLINE: instinct kandidat (falsifiable contract) — PENDING
  instincts.md          ← GATED: approved, AKTIF, di-inject ke runtime tail (ACE stable-id)
```
- **Online:** `chat:edit` (index.ts) auto-`recordEvidence`; tool `record_correction`.
- **Offline:** tool `analyze_learning` (review evidence) → `propose_instinct` (tulis candidate + falsifiable contract: pattern, rootCause, instinct, expectedImprovement, possibleRegression). **Candidate TIDAK aktif.**
- **Gate:** endpoint `POST /api/learning/candidates/:id/approve|reject` (user). Approve → append ke instincts.md (stable-id, tak rewrite wholesale).
- **Injeksi:** `readActiveInstincts()` → `buildRuntimeTail()` di bawah `[Learned Instincts]`.

**Prinsip R6 yang dipatuhi:**
- Dual-loop: online cuma rekam, offline diagnosa, rilis setelah gate. ✅
- Agent tak pernah self-modify: promosi = user, di luar scope tool agent. ✅
- Falsifiable change contract per candidate. ✅
- ACE: instincts.md entry ber-ID stabil, append (tak rewrite blok menciut). ✅

**Verifikasi:** unit store (record→candidate→approve→active; instinct null sebelum approve) ✅; E2E penuh: agent `record_correction`→`analyze_learning`→`propose_instinct`→candidate PENDING→instincts kosong sebelum approve→user approve via REST→instinct aktif→**agent kutip rule dari runtime tail** ✅.

**Konsekuensi:**
+ Loop belajar aman: makin sering dipakai + dikoreksi → makin banyak instinct (kalau user setujui).
+ Semua tahap transparan & reversible (file-based, no DB).
- Belum ada UI panel learning (approve via REST/tool dulu). Frontend panel = enhancement.
- "Clustering" pola masih dikerjakan LLM (agent), belum algoritmik — cukup untuk single-user.
- Belum ada auto-trigger analyze (user/agent panggil manual).
- Confidence/decay & RPA script-generation (R6 metode 3) belum — future.

---

## 2026-07-30 — M11b: Learning upgrade (adopsi SkillOpt R7) + evaluasi Pinchtab (R8)

**Konteks:** Pelajari 2 repo yang user temukan: microsoft/SkillOpt (R7) & pinchtab (R8).

**Pinchtab (R8) — DITOLAK:** overlap penuh dgn browser tools M5 (Playwright, sudah jalan), ditulis Go (langgar stack tunggal TS), fokus stealth/scraping di luar scope. Tak ada gain. Dicatat di RESEARCH.md.

**SkillOpt (R7) — adopsi subset:** SkillOpt = "skill sebagai trainable parameter" (validation-gated edits, rejected-edit buffer, best_skill.md artifact). M11 kita ternyata = SkillOpt versi ringan human-gated. Ambil **3 pola ringan** (full SkillOpt = riset-grade Python, overkill single-user):

1. **Rejected-edit buffer** — `rejectCandidate` sekarang simpan pattern ke `rejected.json`; `analyze_learning` expose daftar rejected → agent tak usulkan pola sama lagi.
2. **Bounded edit ops (delete)** — `retire_instinct` tool + `retireInstinct()`: hapus instinct usang/salah dari instincts.md (parse per `## [id]` block). Replace = retire + propose baru. Anti-bloat (ACE).
3. **Konsolidasi artifact** — `consolidate_instincts` tool + `consolidateInstincts()`: gabung instinct aktif → `best_skill.md` ringkas (deployable ruleset).

**Implementasi:** `learning.ts` +`listRejected`/`listInstincts`/`retireInstinct`/`consolidateInstincts`/`bestSkillPath`. 2 tool baru (`retire_instinct`, `consolidate_instincts`) → total 29 tools. Endpoints: `/api/learning/instincts/:id/retire`, `/rejected`, `/consolidate`.

**Verifikasi:** unit — approve 2 → retire 1 (sisa 1) ✅; reject → masuk rejected buffer ✅; consolidate → best_skill.md ✅. REST endpoints OK ✅. Typecheck ✅.

**Konsekuensi:**
+ Learning loop lebih matang: tak ulangi usulan ditolak, bisa buang instinct usang, punya artifact deploy.
+ Sejalan bukti SkillOpt (skill terlatih naikin akurasi nyata).
- Masih human-gated (bukan held-out score otomatis) — by design untuk single-user.
- best_skill.md belum di-inject/dipakai otomatis (baru artifact); pemakaian = enhancement. → DIPERBAIKI di M12 (D).

---

## 2026-07-30 — M12: Harness Integration (A–E) — fitur saling dukung

**Konteks:** Audit harness: fitur canggih (M4–M11b) sudah ada, tapi beberapa jalan sendiri-sendiri / ada bolong. Tujuan user: harness terintegrasi → end-product bagus, hemat token, konsisten lintas ganti-provider. Diperbaiki 5 sambungan:

**A — Compaction sejati (menutup P7 "satu chat = banyak sesi"):**
- Dulu: `COMPACT_THRESHOLD` cuma REMINDER; `MAX_LOOPS=20` → agent MATI dengan error.
- Sekarang: `maybeCompact()` — kalau conversation > `COMPACT_CHAR_BUDGET` (48k char), ringkas turn lama (LLM call) → 1 system summary di depan conversation + persist handoff ke memory vault, lalu LANJUT. `safeCutIndex` jaga tak memotong assistant tool_calls dari tool result. `MAX_LOOPS` naik 40 + graceful (save handoff, tawarkan "continue", bukan error).
- **Bug ditemukan saat verifikasi:** model reasoning-heavy habiskan `max_tokens` untuk reasoning → summary kosong → history hilang. Fix: `max_tokens 4096` + fallback `reasoning_content` + guard tolak summary < 40 char (keep history kalau gagal). E2E: codename "FALCON-9" survive kompaksi ✅.

**B — Satukan learning ↔ memory:** `record_correction` sekarang JUGA simpan `lesson` memory (muncul di Memory panel + searchable). `analyze_learning` JUGA baca lesson memories sbg evidence. Dua silo → satu sistem belajar.

**C — repo_map → CONTEXT.md:** tool `update_context` (append glossary ke `.webide/CONTEXT.md`, auto-inject tiap turn). `repo_map` output kasih tip pakai `update_context` untuk vocab durable.

**D — best_skill.md dipakai:** tail kini prefer `best_skill.md` (konsolidasi ringkas) drpd raw instincts kalau ada. `approve`/`retire` auto-`refreshBestSkillIfExists` biar tak stale. E2E: agent kutip rule dari blok "[Learned Rules — consolidated best_skill.md]" ✅.

**E — reasoning pass-back (R6-B):** stream tangkap `delta.reasoning_content` → dilampirkan ke assistant message di tool loop → CoT tak dibuang tiap turn (agent tak ulang hipotesis).

**Verifikasi:** A codename survive ✅; B lesson memory dibuat ✅; C CONTEXT.md ter-append ✅; D best_skill di tail ✅; E typecheck+multi-turn ✅. Total tools: 30 (+update_context).

**Konsekuensi:**
+ Harness benar-benar saling dukung: 1 hub tail (M7) menyalurkan skill+glossary+instincts+best_skill; compaction jaga sesi hidup; learning↔memory satu; reasoning tak terbuang.
+ Provider-agnostic tetap: semua di conversation backend + OpenAI-compatible format → ganti model mid-chat aman.
- Compaction pakai 1 LLM call (biaya kecil) tiap lewat budget — trade-off wajar demi P7.
- best_skill.md meng-override instincts di tail; keduanya dijaga sinkron via auto-refresh.

---

## 2026-07-30 — M13: Learning UI panel + riset mem0 (R9)

**Konteks:** M11 learning gate cuma bisa via REST/tool. User minta panel UI. Plus riset mem0.

**M13 — LearningPanel.tsx:** tab ke-4 di workspace kanan. Approve/reject candidate, retire instinct, consolidate → best_skill.md, lihat evidence — semua via klik. Konsumsi endpoint yang sudah ada (M11/M11b/M12), murni frontend. Verifikasi: vite build ✅.

**mem0 (R9) — TAK adopsi penuh:** memory layer semantic (vector DB + embedding). Langgar NO-DB/zero-deps/self-host/single-user. Ambil 1 ide sbg kandidat enhancement: **multi-signal retrieval scoring** (keyword + BM25-lite) untuk `search_memory` yang sekarang cuma substring — tanpa vector DB. Detail di RESEARCH.md R9.

**Konsekuensi:**
+ Learning loop kini punya UI penuh — gate lebih mudah dipakai.
- Retrieval upgrade (dari mem0) belum diimplement; dicatat sbg enhancement.

---

## 2026-07-30 — M14: Token Optimization (usage display + tool gating) — BERBASIS UKUR

**Konteks:** Setelah dogfooding (bangun todo CLI + calc module nyata), diukur token beneran (pertama kali). Temuan: overhead ~4.320 token/turn, **77% dari itu = 30 tool defs (~3.320)**. Semua tool dikirim tiap turn walau task cuma butuh 3-4. Klaim "hemat token" belum terukur & belum optimal.

**P1 — Usage display:** dulu `usage` dari provider DIBUANG. Sekarang: `stream_options.include_usage` → tangkap usage chunk → `onUsage` event → `chat:usage` socket → ChatPanel tampilkan token/turn + in/out + cache + session total. **"Hemat token" kini terukur, bukan slogan.**

**P2 — Tool gating (lazy-load tools, P2 diterapkan ke tools):**
- Ironi: skills sudah lazy (M8) tapi tools belum. Tools jauh lebih mahal (3.320 vs ratusan token).
- **CORE always-on (8 tool):** read/write/edit/glob/grep/run_command/list_dir/load_skill.
- **Lazy groups:** memory(3), browser(10), repomap(2), learning(6), agents(1) — di-load via `enable_tools(group)`.
- `getActiveToolDefinitions(enabledGroups)` rakit tool list per-turn; hint grup tersedia di runtime tail; safety-net auto-enable kalau model panggil tool ter-gate.
- enabledGroups persist per-conversation (`__enabledGroups`).

**Hasil ukur (bukti):** all-30 = 4.293 tok → core-gated = 2.089 tok. **Hemat 2.204 token/turn (51% prompt).** E2E: task normal (calc+test) jalan pakai core saja (2.351 tok, 31s, 5/5 test lolos, diverifikasi independen); task perlu memory → agent `enable_tools("memory")` lalu sukses.

**Alasan:** Langsung kena tujuan utama harness (hemat token) berdasarkan DATA, bukan tebakan. Menyederhanakan default context.

**Konsekuensi:**
+ ~51% prompt token turun untuk mayoritas turn (task file/shell biasa).
+ User bisa LIHAT token → keputusan berbasis fakta.
+ KV-cache tetap: core tools urutan tetap; enable_tools memperpanjang di akhir list (cache prefix core aman).
- Tambah 1 hop (`enable_tools`) saat task butuh grup non-core — trade-off wajar (bayar token cuma saat perlu).
- Kalau grup di-enable, prefix tool berubah → cache re-warm sekali (jarang, dalam 1 sesi).

---

## 2026-07-30 — M15: Process lifecycle (server tools) — dari dogfooding beban besar

**Konteks:** Uji beban besar (Express REST API) berhasil (20/20 smoke test PASS), TAPI mengungkap kelemahan nyata: `run_command background:true` pakai `detached+unref` → proses **lepas total, tak bisa di-kill, tak tercatat**. 15 node.exe bocor; agent juga muter-muter ~15 tool call karena `server.listen()` blocking bikin turn hang.

**Keputusan:** modul `servers.ts` — registry proses background dengan PID + log capture + kill-tree.
- **`start_server(name, command)`** — spawn tracked, capture stdout/stderr (log tail), return segera.
- **`check_server(name?)`** — list server / baca log tail (bisa lihat "UP on port X").
- **`stop_server(name)`** — kill **process tree** (Windows `taskkill /T /F`, Unix process-group).
- **Auto-cleanup:** `stopAllServers()` di socket disconnect + `hookProcessCleanup()` (SIGINT/SIGTERM/exit) → nol kebocoran lintas restart.
- `run_command` deskripsi diubah: "servers → pakai start_server"; `background:true` legacy di-route ke start_server (tak pernah detach lagi).
- 3 tool masuk grup **core** (server umum di coding). SYSTEM_PROMPT: seksi long-running processes.

**Verifikasi:** E2E — agent start_server→check_server(baca log "UP on 4611")→stop_server ✅; port bebas setelah stop (no leak) ✅; **auto-cleanup**: agent tinggalkan server jalan → disconnect → harness bunuh otomatis (port bebas) ✅. Typecheck ✅.

**Konsekuensi:**
+ Kelemahan terakhir dari dogfooding tertutup: tak ada proses bocor, agent punya pola server yang benar.
+ Log capture bikin agent bisa verifikasi server hidup (dulu detached = buta).
- Server hidup selama sesi socket; ganti workspace tak auto-stop (hanya disconnect/stop_server). Cukup untuk sekarang.

**Total tools: 34** (+start_server, +check_server, +stop_server).

---

## 2026-07-30 — M16: Safety net (checkpoint/rollback + command approval) — dari survey R10

**Konteks:** Survey ekosistem (R10) → celah nyata ElosAgent bukan "kurang canggih" tapi **kurang safety net dasar**: agent otonom bisa (a) merusak kode tanpa undo, (b) jalankan perintah destruktif. Dua pilar `awesome-harness-engineering` (git-safety, permissions) yang belum ada.

**M16a — Checkpoint/rollback (`checkpoint.ts`):**
- **Isolated git** di `.webide/.checkpoints.git` (--git-dir terpisah, --work-tree = workspace). TAK sentuh git user (tak ada .git di root project, tak utak-atik commit mereka).
- Auto-checkpoint di AWAL tiap turn runAgent (sebelum agent bertindak) → selalu ada titik pulih.
- Tools: `checkpoint(label)`, `rollback(hash)` (snapshot dulu sebelum rollback → rollback pun undoable), `list_checkpoints`.
- Rollback: read-tree + checkout-index + clean → restore tracked + hapus file baru + bersihkan untracked.

**M16b — Command approval:**
- `DANGEROUS_PATTERNS` (rm -rf, del /s, format, force push, reset --hard, sudo, dd, fork bomb, npm publish) → `run_command` BLOKIR sampai agent jelaskan ke user + retry dgn `confirmed:true`.
- Agent tak bisa bypass; user = gate.

**Verifikasi:** unit checkpoint (modify→rollback: file restored, file baru terhapus, untracked dibersihkan) ✅; E2E: `rm -rf .` diblokir → important.txt selamat ✅; rollback E2E: notes "version two BROKEN" → rollback v1 → "version one" ✅. Typecheck ✅.

**Konsekuensi:**
+ Agent otonom kini aman: kerusakan selalu bisa di-undo; perintah bahaya perlu approval.
+ Isolated git → tak ganggu workflow git user.
- Auto-checkpoint tiap turn = commit kecil (isolated repo, ringan). Node_modules/dll di-exclude.
- Pattern danger bisa false-negative (regex); guardrail dasar, bukan sandbox penuh. Cukup untuk single-user lokal.

**Total tools: 37** (+checkpoint, +rollback, +list_checkpoints).

---

## 2026-07-30 — M17: Project Onboarding (load project existing)

**Konteks:** Studi kasus user: "kalau load project EXISTING, apa yang terjadi?" Jawaban: **tak ada apa-apa** — web IDE cuma baca file tree, agent BUTA. Tiap sesi baru agent eksplor ulang (list_dir/read_file/grep) → boros token & lambat. opencode/Cursor melakukan onboarding sekali. Celah nyata.

**Keputusan desain (2 pertanyaan):** auto saat pesan pertama + ringkas/murah.

**Implementasi dua lapis:**
1. **Backend auto-brief (GRATIS, tanpa LLM)** — `onboard.ts`: saat `workspace/open`, kalau `isExistingProject()` (ada package.json/pyproject/go.mod/.git/dll atau ≥5 file kode) DAN belum ada CONTEXT.md → `buildStarterBrief()` deteksi stack dari package.json (React/Express/Vite/dll), scripts, README excerpt → tulis ke `.webide/CONTEXT.md`. Instan, nol token. Runtime tail (M9) langsung inject.
2. **Onboarding directive (sekali, flag-gated)** — di pesan PERTAMA project existing, runtime tail kasih directive: agent explore ringkas (repo_map kalau besar) + `update_context` enrich brief. Fire SEKALI via flag file `.webide/.onboarded` (bukan cek konten — agent bisa write_file & keep marker → flag lebih andal).

**Verifikasi:** open existing project → starter brief (stack React/Express/Vite/TS/socket.io/ESM terdeteksi benar, scripts, README) instan ✅. E2E sesi 1: agent onboard + temukan bug nyata (start script salah path). Sesi 2 (fresh): agent jawab stack **langsung dari brief, tak eksplor ulang** (1 tool vs 6+) ✅. Flag mencegah re-onboard ✅.

**Konsekuensi:**
+ Load project existing kini setara opencode: agent langsung "kenal" project.
+ Onboarding sekali → tersimpan di CONTEXT.md → sesi berikutnya hemat token (sekali bayar).
+ Starter brief gratis (tanpa LLM) sudah cukup untuk pertanyaan dasar.
- Directive menyuruh agent eksplor sekali (biaya di sesi pertama) — trade-off wajar, hasil tersimpan.
- Deteksi stack terbatas ke manifest umum (bisa ditambah).

**Backend files: 13** (+onboard).

**Dogfooding M17 (load repo ElosAgent sendiri sbg project existing) — 2 bug nyata + fix:**
1. **Stack dangkal untuk monorepo** — root package.json tak punya deps (ada di backend/frontend). Brief cuma "TypeScript". → FIX: `collectFromPkg` scan sub-package.json (backend/frontend/packages/*/apps/*) → deteksi lengkap "TypeScript, Express, socket.io, Playwright, ESM, React, Vite" + label monorepo workspaces.
2. **Directive "MUST update_context" tak reliable** — model sering ABAIKAN, jawab ke user tapi tak simpan brief → enrichment hilang. Untuk project besar malah OVER-EXPLORE (17 tool, timeout) sebelum simpan. → FIX (keputusan jujur): **jangan andalkan agent menyimpan.** Starter brief (gratis, kini lengkap) = fondasi cukup. Directive dilonggarkan: "brief sudah cukup, explore secukupnya, update_context OPSIONAL". Tak berjanji sesuatu yang model langgar.

**Pelajaran:** directive keras ("MUST") ke model tak menjamin kepatuhan. Lebih baik desain yang **tak bergantung kepatuhan** (starter brief deterministik) + hint lembut. Dogfooding project nyata (monorepo besar) ungkap ini; test project kecil sintetis tidak.

---

## 2026-08-02 — Arah Produk: Harness yang Bikin Model Murah Jadi Pintar (+ Verify Gate)

**Konteks:** Dua tujuan user digabung jadi satu: *hemat token* dan *model apa pun bisa jadi pintar*.
Itu sebenarnya tujuan yang sama, dan sudah jadi kalimat pembuka §1 dokumen ini sejak awal —
"produknya bukan model AI-nya, tapi **harness** di sekelilingnya". Yang kurang cuma urutan kerja
dan bukti. Riset lapangan (R12) memberi keduanya: eksperimen terkontrol yang menaikkan Terminal-Bench
2.0 dari 52.8% ke 66.5% **dengan model dikunci** — seluruh kenaikan datang dari rekayasa di sekitar
model.

**Opsi yang dipertimbangkan:**
1. **Verifier LLM independen dulu** — agent kedua mereview pekerjaan agent pertama.
2. **Lapis graph/DAG orchestrator** — bikin alur kerja jadi graph eksplisit.
3. **Verify gate deterministik dulu** — cek milik project sendiri jadi syarat "selesai".

**Keputusan:** Opsi 3 lebih dulu, lalu routing per-fase, lalu eval harness, baru verifier LLM.
Graph orchestrator **tidak** dibangun.

**Alasan:**
- **Yang paling murah harus dulu.** Verifier LLM adalah bentuk verifikasi paling mahal yang bisa
  dibeli: satu panggilan model tambahan tiap giliran. `npm test` dan `tsc` sudah dimiliki project,
  menangkap mayoritas kesalahan model lemah, dan harganya **nol token**. Membeli yang mahal sebelum
  memakai yang gratis itu urutan terbalik.
- **Mode gagal model murah bukan "tidak bisa coding", tapi "percaya diri mengirim kode rusak".**
  Compiler yang menolak memperbaiki tepat mode gagal itu. Di situlah "model apa pun jadi pintar"
  benar-benar terjadi — harness menguatkan kompetensi, dan gate ini menaikkan lantainya.
- **Ini persis pelajaran keputusan M17 sebelumnya**, yang sudah dicatat di dokumen ini: *directive
  keras "MUST" ke model tak menjamin kepatuhan; lebih baik desain yang tak bergantung kepatuhan.*
  Prompt lama sudah punya bagian "Verification Loop (MANDATORY)" — dan tetap saja model bisa
  berhenti sambil meninggalkan build merah, karena prompt cuma **meminta**. Gate ini memindahkan
  aturan yang sama dari permintaan jadi struktur.
- **Graph ditolak** karena buktinya paling lemah dari tiga lapis yang beredar (satu post viral, bukan
  eksperimen), dan paling tidak relevan untuk IDE lokal satu pengguna — di sini manusia *adalah*
  control flow-nya. Membangunnya akan memakan anggaran yang dibutuhkan tiga item lain.

**Implementasi (`backend/src/verify.ts`, dipanggil dari `runAgent`):**
- Deteksi profil hanya dari script yang **sudah** didefinisikan project (`typecheck` → `test` →
  `build`, gagal termurah dulu). Tidak pernah mengarang perintah — gate yang menjalankan sesuatu
  yang tidak disetujui user adalah gate yang akan dimatikan user.
- Hanya giliran yang benar-benar mengubah file yang kena gate. Pertanyaan dan eksplorasi tetap gratis.
- Umpan balik kegagalan dipangkas ke ~2KB (baris lolos dibuang, baris berulang diringkas, jendela
  head 60% / tail 40% supaya error pertama **dan** ringkasan sama-sama selamat) lalu diredaksi.
- **Aturan tanpa-kemajuan:** sidik jari kegagalan dinormalisasi (durasi, timestamp, path, hex, port
  dibuang) — kalau dua percobaan gagal dengan sidik jari sama, loop berhenti saat itu juga. Model
  sedang berputar, bukan konvergen, dan percobaan ketiga membeli pelajaran yang sama.
- Semua keputusan = fungsi murni yang diuji (pola `security.ts`); satu-satunya bagian tak murni
  `runChecks()` dengan `exec` injectable. 33 tes, tanpa workspace nyata, tanpa shell.

**Konsekuensi:**
+ Selesai-dengan-kode-rusak berhenti jadi kemungkinan pada project yang punya cek.
+ Nol token saat hijau; token hanya keluar saat gagal sungguhan, pada payload kecil, dengan plafon.
+ Menutup sebagian celah prioritas "sandbox/permission model" (§7 #6) dengan biaya jauh lebih murah:
  checker yang boleh bilang tidak adalah pengganti parsial untuk isolasi.
- Giliran yang mengedit file jadi lebih lambat (harus menunggu tes project).
  Mitigasi: fail-fast, timeout per cek, `.webide/verify.json`, dan `ELOS_VERIFY=off`.
- Project tanpa script cek tidak dapat manfaat apa pun. Sengaja: profil kosong dilaporkan
  `enabled: false`, dan `runChecks` pada daftar kosong **bukan** hijau — supaya perubahan yang tak
  terverifikasi tidak pernah tercuci jadi terverifikasi.
- Model masih bisa curang dengan menghapus/melemahkan tes agar hijau. Prompt melarangnya eksplisit,
  tapi larangan prompt persis hal yang keputusan ini bilang tidak bisa diandalkan — penutup
  sesungguhnya adalah verifier independen (§7 #5), yang justru jadi murah karena hanya jalan
  **setelah** gate gratis ini hijau.

**Backend files: 15** (+verify).

### Catatan lanjutan (2026-08-02) — gate harus kelihatan

Pertanyaan user setelah PR dibuka: *"verifikasi ini ditampilkan ke user atau tidak?"* Jawabannya
"ya, tapi salah render" — dan itu menunjukkan cacat desain kecil yang layak dicatat.

Backend mengirim `onSystemNotification('verify', …)`, tapi renderer di `ChatPanel.tsx` memakai
daftar tipe yang **ditulis tangan dan diduplikasi di dua regex**. Tipe `verify` tidak ada di daftar
itu, jadi status gate bocor ke transkrip sebagai teks mentah `[Verify] …` di dalam bubble chat.
Fungsional, tapi terlihat seperti bug — dan memang bug.

Perbaikannya bukan sekadar menambah satu kata ke daftar. Pola `[Type]` sekarang **diturunkan dari**
`SYSTEM_NOTIFICATION_TYPES`, dan parsernya dipindah ke `frontend/src/lib/notifications.ts` supaya
bisa diuji sama sekali (pola yang sama dengan `chatState.ts`: modul murni, tanpa dependensi,
diimpor langsung oleh runner backend). Ada drift guard: satu tes menegaskan **setiap** tipe yang
dideklarasikan pasti dikenali dan punya ikon. Menambah tipe notifikasi baru sekarang satu baris,
dan kalau lupa, tesnya merah — bukan UI-nya yang diam-diam jelek.

Prinsip yang dikonfirmasi ulang: **daftar yang ditulis tangan di dua tempat akan menyimpang.**
Sama seperti M17 (directive "MUST" tak menjamin kepatuhan), solusinya struktural, bukan disiplin.

Batasan yang disepakati soal apa yang ditampilkan: user melihat **verdict**, bukan seluruh output
perintah. Output mentah (sudah dipangkas + diredaksi) dikirim ke model karena model yang harus
memperbaikinya; user cukup tahu gate hijau/merah, cek mana yang jatuh, dan — kalau tetap merah —
banner peringatan di pesan akhir plus tombol Restore dari M18. Menumpahkan ribuan baris log tes ke
chat akan mengubur jawaban asisten, dan itu justru merusak alasan gate ini ada.

---

## 2026-08-02 — Kegagalan Provider: Klasifikasi Dulu, Baru Retry (M20)

**Pertanyaan user:** "kalau provider error — akun habis, kredit kurang, dsb — ada auto retry?
berapa lama? bikin best practice-nya."

**Temuan saat audit kode lama.** Retry sudah ada (`RETRYABLE_STATUS` = 403/408/429/5xx, 3 percobaan,
0.5s/1s/2s + jitter), abort-nya rapi dan teruji. Tapi ada empat lubang:

1. **Dua kebijakan retry jalan bersamaan.** `provider.ts` tidak pernah menyetel `maxRetries`, dan
   SDK OpenAI default-nya **2**. Jadi setiap satu percobaan kita = sampai 3 request HTTP; total
   4 × 3 = **12 request** per panggilan, dan jadwal back-off yang kita tulis di komentar tidak
   pernah benar-benar terjadi. Ini bug diam-diam yang tak terlihat dari kode kita sendiri.
2. **429 diperlakukan sebagai satu hal.** Padahal 429 berarti dua hal yang berlawanan: "pelan-pelan"
   (menunggu berhasil) dan "kredit habis" (menunggu sia-sia). Kasus kedua justru yang paling sering
   ditemui user. Hasil lama: 12 request, ~3,5 detik hening, lalu string mentah provider di chat.
3. **Error jaringan tidak di-retry sama sekali** — tidak punya status HTTP, jadi kebijakan berbasis
   status tidak melihatnya. Ini justru kegagalan paling umum untuk model lokal (server mati/restart),
   yang notabene target utama produk ini.
4. **`Retry-After` diabaikan.** Provider bilang "tunggu 30 detik", kita tunggu 2 detik lalu menyerah.

**Keputusan.** Status HTTP **mempersempit**, isi pesan **memutuskan**. Klasifikasi ke 12 jenis
(`llmerror.ts`, murni + teruji), masing-masing dengan anggaran percobaan sendiri. Yang fatal
(kredit habis, API key salah, model tidak ada, prompt kelewat panjang, request invalid) dapat
**nol** retry — gagal cepat dengan instruksi, bukan kode status. Yang transien dapat jadwal yang
sesuai penyebabnya: rate limit sabar (4s/12s/30s/45s), gateway hiccup cepat (0.5s/1.5s/4s).

**Batas waktu.** Maksimum 45 detik per tidur, 75 detik total per panggilan. `Retry-After` dihormati
tapi **hanya ke atas** — provider yang minta 1 detik tidak boleh membuat kita menggedor endpoint
yang sedang throttled. Permintaan tunggu yang melebihi batas **dilaporkan**, bukan dipotong diam-diam:
"provider minta 6 menit" jauh lebih berguna daripada spinner.

**Yang ditolak:** *auto-failover* ke provider lain saat kredit habis. Menarik, dan infrastrukturnya
sudah ada (multi-provider CRUD), tapi memindahkan beban biaya ke akun lain tanpa persetujuan eksplisit
adalah keputusan uang, bukan keputusan teknis. Untuk sekarang pesan errornya menyebut berapa provider
lain yang tersedia dan menyuruh ganti di Settings. Kalau nanti dibangun, harus opt-in per provider.

**Yang berubah dari tes lama.** `RETRYABLE_STATUS`, `MAX_RETRIES`, `computeRetryDelay` dihapus, dan
tes yang mengunci jadwal 0.5/1/2s ditulis ulang. Ini **bukan** pelemahan tes: perilakunya memang
sengaja diganti, dan jumlah tes untuk area ini naik dari 35 → 92. Seluruh tes abort dipertahankan
apa adanya, karena perilaku abort tidak berubah sedikit pun.

**Mutation check: 9/9 tertangkap — setelah perbaikan.** Awalnya 8/9: menghapus cek WAF pada 403
lolos, karena tidak ada kasus uji di mana pesan WAF juga mengandung kata izin. Ditambahkan
(`"Access denied | Cloudflare Ray ID"` → harus tetap transien), dan mutasinya tertangkap. Ini
persis alasan mutation check dijalankan: suite hijau 235/235 pada percobaan pertama adalah alasan
untuk curiga, bukan untuk percaya diri.

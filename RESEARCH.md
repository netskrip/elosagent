# RESEARCH — Membangun Web IDE yang Canggih & Hemat Token

> **Dokumen hidup.** Terus di-append seiring kita menemukan referensi baru.
> **Tujuan:** Web IDE (vibe coding, ala opencode/Cursor, UI ala Tasklet, jalan lokal) yang:
> 1. **Hemat token** — biaya rendah.
> 2. **Hasil canggih** — output berkualitas tinggi meski model sama.
> 3. **Memory bagus** — pengguna tidak perlu menjelaskan bertele-tele; sistem mengingat konteks.
>
> **Terakhir diperbarui:** 2026-07-29

---

## 0. TL;DR — Tesis Inti (baca ini dulu)

Semua riset menuju satu kesimpulan yang sama:

> **Kualitas output agent = fungsi dari kualitas context window, bukan kepintaran model.**
> **Prinsip tunggal:** temukan **himpunan token TERKECIL yang bersinyal-tinggi** yang memaksimalkan peluang hasil yang diinginkan.

Konsekuensi praktis (dijadikan hukum proyek ini):

> **Kalau sebuah informasi tidak dibutuhkan untuk _turn saat ini_ → taruh di DISK, di SCRIPT, atau di WINDOW TERPISAH. Jangan di context utama.**

Kenapa "hemat token" dan "hasil canggih" itu **tujuan yang sama, bukan trade-off**:
- Context window besar → **context rot** (makin banyak token, makin turun akurasi recall model).
- Transformer: n token → n² relasi pairwise → attention "melar" → fokus turun.
- Model punya **attention budget** terbatas (seperti working memory manusia). Tiap token baru menguras budget itu.
- Jadi: window kecil & bersih = **murah DAN akurat sekaligus**.

Sumber utama sejauh ini: **Tasklet** (infra eksekusi), **ECC** (disiplin context), **Anthropic** (teori context engineering). Ketiganya konvergen → prinsipnya valid.

---

## 1. Sumber Riset (Daftar Referensi)

| # | Sumber | Jenis | Fokus | Status |
|---|---|---|---|---|
| R1 | Tasklet.ai (`tasklet.ai/learn/guide`) | Produk komersial | Infra eksekusi agent (filesystem, sandbox, subagents, browser) | ✅ Selesai dibaca |
| R2 | ECC (`github.com/affaan-m/ECC`, `ecc.tools`) | OSS harness | Disiplin context window, lazy-load, hooks, instincts | ✅ Selesai dibaca |
| R3 | Anthropic — "Effective context engineering for AI agents" (2025-09-29) | Artikel engineering resmi | Teori: context rot, attention budget, compaction, note-taking, subagents | ✅ Selesai dibaca |
| R4 | code-review-graph (`github.com/tirth8205/code-review-graph`) | OSS tool (tree-sitter + MCP) | Repo map hemat token (blast-radius, 82x median reduction) | ✅ Selesai dibaca |
| R5 | mattpocock/skills (`github.com/mattpocock/skills`) | OSS skill collection | Sistem "skills" 2-tier invocation, progressive disclosure, router | ✅ Selesai dibaca |
| R6 | ai-agent-book (`github.com/bojieli/ai-agent-book`) | Buku teknis + 93 eksperimen | Harness engineering, KV-cache, learning system (dual-loop) | ✅ Selesai dibaca |
| R7 | SkillOpt (`github.com/microsoft/SkillOpt`) | Riset Microsoft + paper (arXiv 2605.23904) | Skill sebagai "trainable parameter": edit tervalidasi, rejected-edit buffer, best_skill.md | ✅ Dipelajari (adopsi subset) |
| R8 | Pinchtab (`github.com/pinchtab/pinchtab`) | OSS (Go) browser bridge | Browser automation via CDP + stealth; MCP wrapper "12x hemat token" | ✅ Dipelajari (DITOLAK — overlap M5) |
| R9 | mem0 (`github.com/mem0ai/mem0`) | OSS memory layer (Python, 62k⭐) | Semantic memory: LLM ekstrak fakta, vector store, multi-signal retrieval | ✅ Dipelajari (ambil 1 ide: retrieval scoring) |
| R10 | awesome-harness-engineering + topik ai-coding-agent/agent-memory | Kurasi + survey ekosistem | Pilar harness: tools, memory, permissions, observability, git-safety, sandbox | ✅ Disurvey (ambil: git checkpoint + permission gate) |
| R11 | GitHub REST API + Tasklet.ai GitHub flow | Integrasi remote workspace | Edit file GitHub langsung via API, staging buffer, explicit commit | ✅ Riset selesai |

> **Cara menambah:** temukan referensi → tambahkan baris di tabel ini → tulis ringkasan mekanisme di §2 → update §3 (sintesis) & §4 (checklist implementasi) kalau relevan.

### Ide sumber yang masih perlu dicari (backlog riset)
- [x] ~~Monaco vs CodeMirror 6~~ → pakai Monaco (M1 selesai)
- [x] ~~xterm.js + node-pty~~ → implemented (M1)
- [x] ~~tree-sitter repo map~~ → **R4 code-review-graph** (belum diimplementasi, lihat §4)
- [x] ~~Anthropic multi-agent~~ → R3 + dibaca (M6 subagents)
- [ ] Cursor / Windsurf / Cline / Kilo Code — pola apply-diff mereka.
- [ ] **Model Context Protocol (MCP)** — kapan pakai, kapan hindari (pajak token).
- [ ] Pola **diff/patch apply** yang reliable (search-replace vs unified diff vs whole-file).

---

## 2. Ringkasan per Sumber (Mekanisme, bukan sekadar fitur)

### R1 — Tasklet.ai: Infrastruktur Eksekusi Agent

**Peran:** menjawab **"DI MANA & BAGAIMANA agent bekerja"**.

| Mekanisme | Cara kerja | Kenapa membantu |
|---|---|---|
| **Persistent filesystem** | Agent nulis hasil ke disk, bukan numpuk di context. Baca lagi saat perlu. | Context tetap bersih; bisa kerja dengan file besar & lintas sesi. |
| **Subagents** | Task besar dipecah; tiap subagent context terpisah, lapor hasil ringkas. | Isolasi noise; konsisten di task panjang; hemat biaya. |
| **Memory (SQL DB)** | DB persisten per-agent: progres, anti-duplikasi, catatan lintas sesi. | Agent "ingat" tanpa membebani context. |
| **Sandbox (Linux)** | Tiap agent punya komputer cloud: run code, install deps, ffmpeg/python. | Verifikasi nyata; heavy work di luar context. |
| **Browser (Playwright-like)** | Agent buka app, klik, isi form, **screenshot**, baca error → lapor ke chat. | "Mata" agent; test app nyata, self-correct dari hasil visual. |
| **Skills** | Playbook prosedur berulang, di-load saat relevan. | Konsistensi; tidak mengulang instruksi tiap prompt. |
| **Triggers (schedule/event)** | Jalan otomatis (cloud) tanpa laptop nyala. | *Tidak relevan untuk IDE lokal kita — SKIP.* |

**Inti pelajaran:** fitur canggih (sandbox, browser) itu penting, TAPI yang membuatnya berhasil adalah **hasilnya di-ringkas & disimpan ke disk**, bukan di-paste mentah ke context.

---

### R2 — ECC: Disiplin Context Window

**Peran:** menjawab **"APA yang model lihat & SEBERAPA DISIPLIN"**.
**Tagline:** *"Optimize the context window. Persist everything else."*
**Loop:** `plan → test → implement → review → verify → remember → improve`

**Perilaku context tiap komponen (INI JANTUNGNYA):**

| Komponen | Di-load KAPAN | Biaya token | Catatan |
|---|---|---|---|
| **Rules** | SELALU (always-on) | tetap/permanen | Buat **sekecil mungkin**; ini satu-satunya pajak tetap. |
| **Skills** | hanya saat task memicu | ~0 sampai dipakai | Workflow reusable, lazy-load. |
| **Agents** | saat delegasi (context isolasi + tools terbatas) | terisolasi | Planning/implement/review dipisah window. |
| **Hooks** | on event (PreToolUse, PostToolUse, Stop, SessionStart) | **~0 (di LUAR model)** | Cek deterministik: format, typecheck, secret-scan, blokir `rm`. |
| **Instincts** | ≤6, confidence ≥0.7 | dibatasi | Pattern hasil belajar; sisanya decay/dihapus. |

**Mekanisme kunci lain:**
- **Fresh-context review:** reviewer jalan di window terpisah, cuma lihat diff (bukan reasoning penulis). Nangkap bug lebih banyak + gak bawa bloat. *Dua untung sekaligus: kualitas + token.*
- **Iterative retrieval berbatas:** max 3 siklus. Dispatch → Evaluate (skor relevansi 0–1) → Refine (belajar terminologi codebase, mis. "rate limit" → repo pakai "throttle") → stop begitu dapat 3 file ≥0.7. Bukan dump seluruh tree.
- **Hooks = zero-token enforcement:** apa pun yang bisa diputuskan script, JANGAN habiskan turn model. "Jangan lupa typecheck" di prompt = pajak tiap turn + bisa lupa. Hook = 0 token + 100% reliable.
- **MCP/tool = pajak permanen:** tiap definisi tool = token tiap turn. Rule: <10 MCP, <80 tools. Prefer CLI (`gh`, `git`) — CLI cuma makan token saat dipanggil.
- **Subagent di model murah** (haiku): "baca 20 file, balikin ringkasan doang."
- **Instincts (continuous learning):** koreksi/fix berulang → instinct + confidence score → yang sering muncul naik jadi skill → yang nganggur decay. Injeksi ≤6, threshold ≥0.7.
- **Strategic compaction:** compact di breakpoint LOGIS (habis riset, sebelum implement, habis milestone). **JANGAN di tengah implement** (hilang nama variabel/path).
- **Knob konkret (untuk Claude Code, tapi prinsipnya universal):** default sonnet bukan opus, subagent haiku, thinking budget dipangkas, compact lebih awal, cap instinct injection.

---

### R3 — Anthropic: Teori Context Engineering (SUMBER PRIMER)

**Peran:** menjelaskan **KENAPA** semua di atas bekerja (fondasi teoretis).

**Konsep fundamental:**
- **Context engineering > prompt engineering.** Bukan lagi "cari kata yang pas", tapi "kurasi himpunan token optimal selama inference" (system prompt + tools + MCP + history + data eksternal).
- **Context rot:** makin banyak token → akurasi recall model TURUN. Muncul di SEMUA model.
- **Attention budget:** transformer → n token = n² relasi pairwise → attention melar. Model punya "working memory" terbatas. Tiap token menguras budget.
- **Prinsip emas:** *"the smallest set of high-signal tokens that maximize the likelihood of your desired outcome."*

**Panduan per komponen:**
- **System prompt:** "right altitude" — jangan terlalu kaku (if-else hardcoded, rapuh), jangan terlalu vague. Minimal ≠ pendek; cukup untuk arahkan perilaku. Pakai section (`<background>`, `<instructions>`, `## Tool guidance`).
- **Tools:** token-efficient, minim overlap. **Failure mode #1: tool set membengkak.** "Kalau engineer manusia gak bisa pastikan tool mana yang dipakai, agent apalagi."
- **Examples:** kurasi contoh kanonik yang beragam, JANGAN jejalkan semua edge case.

**Just-in-time retrieval (SANGAT relevan untuk IDE):**
- Jangan pre-load semua data. Simpan **identifier ringan** (file path, query, link), load on-demand via tool.
- Claude Code: pakai `glob`/`grep`/`head`/`tail` — navigasi & ambil file just-in-time, hindari index basi.
- **Metadata sebagai sinyal:** nama file, folder hierarki, timestamp → petunjuk relevansi. `test_utils.py` di `tests/` beda makna dengan di `src/core_logic/`.
- **Progressive disclosure:** agent temukan konteks bertahap lewat eksplorasi. Rakit pemahaman lapis demi lapis, simpan hanya yang perlu di working memory.
- **Hybrid:** sebagian data di-load awal untuk kecepatan (mis. `CLAUDE.md`), sisanya eksplorasi on-demand. Claude Code pakai ini.

**Teknik long-horizon (task panjang > context window):**
1. **Compaction:** ringkas history mendekati limit → mulai window baru dengan ringkasan. Simpan keputusan arsitektur, bug belum kelar, detail implementasi; buang tool output redundan. **Tool-result clearing** = compaction paling aman (hasil tool lama gak perlu dilihat ulang).
2. **Structured note-taking (agentic memory):** agent nulis catatan ke disk (mis. `NOTES.md`, to-do list), ditarik lagi nanti. Contoh: Claude main Pokémon — ingat progres ribuan langkah lewat catatan. Ada **memory tool** file-based (Sonnet 4.5).
3. **Sub-agent architecture:** subagent context bersih, eksplorasi pakai puluhan ribu token, tapi **balikin ringkasan 1.000–2.000 token doang**. Main agent fokus sintesis. Terbukti jauh lebih baik dari single-agent di task riset kompleks.

**Kapan pakai yang mana:**
- **Compaction** → task butuh bolak-balik ekstensif (percakapan panjang).
- **Note-taking** → development iteratif dengan milestone jelas.
- **Multi-agent** → riset/analisis kompleks dengan eksplorasi paralel.

**Filosofi penutup Anthropic:** *"do the simplest thing that works."* Model makin pintar → makin sedikit kurasi manual yang perlu. Tapi **context tetap resource langka & berharga**.

---

### R4 — code-review-graph: Tree-sitter Repo Map (Hemat Token Radikal)

**Peran:** menjawab **"gimana agent paham codebase besar tanpa baca semua file"**.

**Masalah yang dipecahkan:** AI coding tool sering baca ulang sebagian besar codebase untuk tugas review/paham. Boros token.

| Mekanisme | Cara kerja | Kenapa membantu |
|---|---|---|
| **Tree-sitter AST → graph** | Parse codebase jadi node (function, class, import) + edge (call, inheritance, test coverage) | Struktur codebase jadi peta, bukan teks mentah |
| **Blast-radius analysis** | File berubah → telusuri semua caller, dependent, test yang terpengaruh | Agent baca **hanya file relevan**, bukan seluruh project |
| **Incremental update** | Diff file berubah via SHA-256 → re-parse yang berubah aja | 2900 file re-index < 2 detik |
| **Minimal context query** | Query graph → balikin ~100-3500 token targeted, bukan 200k+ | **82x median token reduction** (max 528x) |
| **Storage** | SQLite lokal di `.code-review-graph/` | Gak perlu server DB |
| **Semantic search (opsional)** | Vector embedding via OpenAI-compatible endpoint | Cari by intent |

**Angka kunci:** repo fastapi — 951.071 token korpus → 2.169 token graph query = **528x lebih hemat**. Median 82x lintas 6 repo.

**Kelemahan (jujur diakui):** untuk edit 1 file kecil, overhead graph > baca file langsung. Bagus untuk pertanyaan multi-hop (impact, caller-of-caller), gak untuk lookup 1-hop (grep menang).

**Inti pelajaran:** untuk codebase besar, **peta struktural (graph) jauh lebih hemat dari baca file**. Ini jawaban untuk OQ dari riset awal.

---

### R5 — mattpocock/skills: Sistem Skills (2-Tier Invocation)

**Peran:** menjawab **"gimana simpan workflow reusable tanpa membengkakkan context"**.

**Konsep skill:** folder berisi `SKILL.md` (YAML frontmatter + body Markdown) + file referensi opsional.
```yaml
---
name: tdd
description: Test-driven development. Use when user wants test-first, mentions "red-green-refactor"...
disable-model-invocation: true   # opsional → user-only
---
# body: steps (tiap step punya completion criterion) atau reference
```

**Mekanisme kunci — 2-tier invocation (INI JANTUNG HEMAT TOKEN):**

| Mode | Discovery | Biaya token |
|---|---|---|
| **Model-invoked** | Agent panggil otomatis; deskripsi always-on | `description` (1 baris) di context **tiap turn** |
| **User-invoked** (`disable-model-invocation`) | Cuma user ketik `/name` | **0 token** (tapi user harus ingat) |

→ Cuma **deskripsi 1-baris skill model-invoked** yang permanen di context. **Body penuh SKILL.md load HANYA saat dipanggil.**

**Progressive disclosure:** body skill pendek. Reference berat (`tests.md`, glossary) di file terpisah, di-load cuma saat pointer "See tests.md" kena. Lazy-load berlapis.

**Router skill:** karena user-invoked gak bisa di-discover agent, ada 1 skill router (`ask-matt`) yang petakan semua skill lain + kapan pakai. Solusi "user lupa skill ada" tanpa bayar context tiap turn.

**Pattern lain berharga:**
- **Trigger-rich description** — "Use when… mentions…" (bukan deskripsi identitas). Ini yang bikin auto-invocation reliable.
- **Completion criteria per step** — tiap step punya done-condition yang bisa dicek → cegah "premature completion".
- **One-way composition** — orchestrator panggil primitive, primitive gak pernah panggil orchestrator (cegah cycle).
- **`CONTEXT.md` glossary** — kamus domain per-repo → penamaan konsisten → hemat thinking token.

**Inti pelajaran:** skill = lazy-load workflow. Registry kecil `{name, description}` always-on, body di-load on-demand. Persis prinsip ECC tapi lebih rapi & bisa langsung ditiru.

---

### R6 — ai-agent-book (Bojie Li): Harness Engineering & Learning System

**Peran:** **buku referensi paling lengkap** — dari context engineering sampai learning system. Punya 93 eksperimen runnable (reference implementation).

**Tesis:** `Agent = Model + Harness`, Harness = Context + Tools + Constraints + Verification + Correction. **Harness = the moat**, bukan model.

**Teknik kunci per kategori:**

**A. KV-Cache discipline (hemat token/latency TERBESAR):**
- System prompt + tool defs = **static prefix, JANGAN pernah diubah**. 1 karakter berubah (mis. inject "Current time:") → invalidate seluruh KV cache → TTFT 0.5s→3-5s, biaya 2x.
- Semua info volatil (git status, cwd, tool counter) → **append di TAIL**, bukan di system prompt.
- Urutan tool definitions **fixed** — jangan reorder.
- **Anti-pattern:** dynamic system prompt, sliding-window (buang tool result yang masih diperlukan → loop), flatten `USER:/ASSISTANT:`.

**B. Thinking = state, bukan sampah:**
- Industri geser dari buang CoT lama → **wajib pass-back `reasoning_content`** di tool loop. CoT bawa "kenapa tool ini, hipotesis mana yang udah dicoret". Buang → agent ulang kesalahan tiap turn.

**C. Multi-agent — kapan berguna (aturan tegas):**
- Pertanyaan penentu: *"Apakah kolaborasi kasih info yang agent tunggal gak bisa dapat?"*
- Reviewer baca ulang diri sendiri = **No = sia-sia**.
- Reviewer yang **jalankan test / screenshot / verifikasi tool** = **Yes = gain besar** (WebGen 26%→52%).
- → **Reviewer subagent cuma worth kalau dia run test/lint, bukan cuma baca diff.**

**D. Circuit breaker (dari data nyata):**
- Compaction gagal 3x berturut → nyerah. (1 sesi pernah gagal 3000x, ~250k API call sia-sia/hari global.)
- Tiap recovery path WAJIB punya ceiling. Loop detection pada repeated identical tool call.

**E. Completion = "tests pass", bukan "code written":**
- Cara #1 agent malas = skip run test. Workflow: baca docs → design doc (titik intervensi murah) → implement → test-fix loop → self-review → sync docs.

**F. Learning System (Chapter 8 — INI PEMBEDA "makin pintar"):**
- **Preserving ≠ learning.** Simpan 100 trajectory di vector store = bisa retrieve, TAPI bukan belajar. Belajar = evaluate → compare → generalize → validate.
- **Dual-loop (WAJIB):** online agent **cuma kerjain task + rekam evidence**; offline loop **agregasi trajectory, diagnosa, generate candidate change, rilis cuma setelah lolos validation gate**. Online agent **JANGAN pernah self-modify langsung**.
- **4 metode update** (pilih by medium yang paling pas):
  1. **Experience knowledge base** — pola berulang → Markdown doc retrievable (promote kalau ≥2 trajectory non-fail).
  2. **Prompt/Skill (System Prompt Learning)** — "tinggalin catatan buat diri sendiri di masa depan". Generate **minimal diff** dari cluster failure, scope + regression-test.
  3. **Program/Harness (RPA)** — trajectory berulang → script parameterized (8-13x speedup, no per-step LLM).
  4. **Model params** — post-training.
- **Falsifiable change contract:** tiap self-modification rekam: failure evidence, root cause, komponen, candidate change, expected improvement, possible regression, test buat dua-duanya.
- **ACE pattern:** context sebagai entry ber-ID stabil; update incremental (jangan rewrite blok teks yang makin menciut — "make it briefer" berulang menghapus detail penting).
- **Batas editable:** evaluator, permission boundary, held-out test **selalu di luar scope yang bisa diedit** agent.

**G. Tool patterns:**
- Instant syntax feedback: tool layer auto-run linter/typecheck habis write file, balikin inline.
- Parallel tool calls dengan fault boundary (1 gagal gak abort yang lain).
- File path sebagai universal interface antar agent (pass path, bukan isi).
- Persistent terminal session (preserve cwd/env/venv).

**Inti pelajaran:** R6 = **peta jalan lengkap** untuk semua yang kita bangun + yang belum (learning system). Chapter 8 = blueprint "app makin pintar" yang aman (dual-loop + validation gate).

---

### R7 — Microsoft SkillOpt: Skill sebagai Trainable Parameter

**Peran:** validasi ilmiah + penyempurnaan untuk learning system kita (M11). Paper Microsoft Research (arXiv 2605.23904), 15.3k⭐, MIT.

**Tesis:** *"latih skill document seperti latih neural network"* — skill (`best_skill.md`) = trainable state dari **frozen LLM** (bobot tak disentuh). Optimizer model ubah scored rollouts → bounded **add/delete/replace edits** pada 1 skill doc.

**Mekanisme kunci:**
- **Validation-gated update:** candidate edit diterima HANYA kalau strictly improve **held-out validation score**. (Kita: gate = user approval, karena single-user tanpa benchmark.)
- **Rejected-edit buffer:** edit yang ditolak diingat → tak diusulkan lagi. ← **DIADOPSI (M11b)**
- **Bounded edit ops (add/delete/replace)** + textual learning-rate budget → training stabil, anti-bloat. ← **DIADOPSI sebagian (retire_instinct = delete)**
- **`best_skill.md` artifact:** 300–2000 token, deploy ke model unchanged, **zero inference-time cost**. ← **DIADOPSI (consolidate_instincts)**
- **SkillOpt-Sleep:** engine offline nightly (harvest → mine → replay → consolidate behind gate). = versi otomatis penuh dari dual-loop kita.

**Hasil:** +23.5 poin akurasi (GPT-5.5 direct chat) hanya dari markdown terlatih. Transfer lintas model & harness.

**Kenapa TAK diimplement penuh:** butuh training loop + benchmark + scored rollouts + held-out set (riset-grade, Python). Overkill untuk IDE single-user lokal. **Yang diambil: 3 pola ringan** (rejected buffer, bounded delete, konsolidasi artifact) yang memperkuat M11 tanpa infra berat.

**Inti pelajaran:** M11 kita = SkillOpt versi ringan, human-gated. Arah sudah benar; SkillOpt kasih 3 penyempurnaan gratis + bukti bahwa "skill terlatih" beneran naikin akurasi.

---

### R8 — Pinchtab: Browser Bridge (CDP + Stealth)

**Peran:** dievaluasi untuk browser testing; **ditolak**.

**Apa:** orchestrator multi-instance Chrome via CDP (Go), stealth injection, dashboard. Ada MCP wrapper klaim "12x hemat token vs automation naif" + Claude Code skill.

**Kenapa DITOLAK untuk ElosAgent:**
- **Overlap penuh** dengan `browser.ts` (Playwright, 10 tool text-based, M5) yang sudah jalan & terverifikasi.
- Ditulis **Go** → langgar prinsip stack tunggal (full-TS/Node).
- Fokus stealth/anti-bot scraping → di luar scope IDE lokal single-user.
- "12x hemat" itu vs automation naif; kita sudah text-based (sudah hemat token).

**Kapan relevan (future):** kalau butuh test app dengan **Chrome asli + login session persist** (bukan headless). Belum diperlukan.

**Inti pelajaran:** kapabilitas browser sudah tercukupi M5. Menambah Pinchtab = duplikasi + kompleksitas runtime kedua tanpa gain nyata.

---

### R9 — mem0: Universal Memory Layer (semantic)

**Peran:** dibandingkan dengan memory vault kita (M4). 62k⭐, Apache-2.0, Python.

**Apa:** "memory layer" — LLM **auto-ekstrak fakta** dari percakapan → simpan di **vector store** → retrieve by semantic + keyword + entity. Multi-level (User/Session/Agent).

**Algoritma baru (Apr 2026):**
- **Single-pass ADD-only extraction** — 1 LLM call, tak overwrite (accumulate). = semangat ACE/instincts kita.
- **Entity linking** — entity di-extract, embed, link antar memori.
- **Multi-signal retrieval** — semantic + BM25 keyword + entity, di-fuse & ranked. ← **ide yang diambil**
- **Temporal reasoning** — retrieval sadar waktu.
- Benchmark: LongMemEval 94.4, ~6.8K token, ~1s.

**Bandingkan dgn ElosAgent memory (M4):**
| Aspek | ElosAgent | mem0 |
|---|---|---|
| Storage | Markdown `.webide/memory/` | Vector DB (Qdrant) |
| Retrieve | keyword substring scan | semantic+BM25+entity fused |
| Deps | NOL (file) | embedding model + vector DB |

**Kenapa TAK adopsi penuh:** Python + butuh embedding model + vector DB → langgar prinsip NO-DB + stack tunggal + zero-deps + self-host/privacy. Overkill single-user.

**Yang diambil:** **multi-signal retrieval scoring** (keyword + BM25-lite term-frequency ranking) untuk `search_memory` — tanpa embedding/vector DB. Upgrade retrieval murah. (Belum diimplement; kandidat enhancement.)

**Inti pelajaran:** mem0 = validasi "memory layer penting" (sudah kita punya) + 1 ide upgrade retrieval murah. Vector DB tak sepadan untuk single-user lokal.

---

### R10 — Survey ekosistem (harness engineering): apa yang kita KURANG

**Peran:** setelah 15 milestone, survey topik `ai-coding-agent`, `agent-memory`, `awesome-harness-engineering` (ai-boost) untuk cari **celah nyata**, bukan fitur hype.

**Pola dominan 2026:**
- Memory berbasis **vector DB / knowledge graph** (cognee, supermemory, letta, memU). → Kita TOLAK (langgar NO-DB/self-host; sudah putuskan di R9).
- Skills marketplace (claude-skills 23k⭐) → sudah punya (M8).
- Multi-agent orchestration / kanban (agent-kanban, h5i) → overkill single-user.

**Yang ElosAgent SUDAH setara/lebih lengkap:** context engineering, KV-cache, skills, memory, learning, compaction, repo-map, tool-gating, process lifecycle. Sudah di atas mayoritas repo.

**Celah NYATA yang ketemu (dari pilar `awesome-harness-engineering`: permissions, git-safety, observability):**
1. **Git safety / checkpoint-rollback** — h5i "auditable worktrees". Kita TAK punya undo → bahaya kalau agent merusak kode. → **DIADOPSI (M16a)**, isolated git (tak sentuh git user).
2. **Permission/approval gate** — pilar "permissions". `run_command` kita bebas total. → **DIADOPSI (M16b)**, blokir perintah destruktif sampai user approve.
3. Observability (abtop "htop for agents") — sebagian sudah (token M14); session timeline = enhancement nanti.

**Yang DITOLAK:** vector memory (prinsip), multi-agent/kanban (overkill), knowledge-graph (berat).

**Inti pelajaran:** harness kita sudah matang; yang kurang bukan "lebih canggih" tapi **safety net dasar** (undo + guardrail). R10 = konfirmasi arah + 2 penutup celah keamanan.

---

### R11 — GitHub Integration: Remote Workspace via API

**Peran:** menjawab **"gimana user edit file di GitHub langsung tanpa clone repo"** — seperti Tasklet.ai.

**Masalah yang dipecahkan:** user punya repo di GitHub, ingin langsung edit tanpa `git clone` ke lokal. Cukup connect → pilih repo → edit → commit & push — semua dari browser.

**Mekanisme:**

| Mekanisme | Cara kerja | Kenapa membantu |
|---|---|---|
| **PAT Authentication** | User generate Personal Access Token di GitHub Settings → paste di ElosAgent. Disimpan encrypted di `~/.elosagent/github.json` | Self-host localhost = tidak bisa OAuth callback. PAT paling simpel & aman untuk single-user |
| **Repo Browser** | Panggil GitHub API `GET /user/repos` → tampilkan list repo. User pilih → jadi workspace | User tidak perlu ingat URL/path. Browse & klik |
| **File Tree via API** | `GET /repos/:owner/:repo/git/trees/:sha?recursive=1` → recursive file tree | Tampil di sidebar persis seperti workspace lokal |
| **File Read via API** | `GET /repos/:owner/:repo/contents/:path` → decode base64 content | Agent & user bisa baca file GitHub langsung |
| **Staging Buffer** | Edit disimpan di memory (Map) dulu, BELUM commit. User bisa edit banyak file | Tidak auto-commit setiap edit. User tetap kontrol |
| **Explicit Commit** | User klik "Commit & Push" → `PUT /repos/:owner/:repo/contents/:path` per file (atau Git Tree API untuk batch) | Perubahan masuk GitHub hanya saat user sengaja commit |
| **Branch Support** | Default branch auto-detected. User bisa pilih/buat branch baru sebelum commit | Aman — tidak langsung push ke main |

**SDK:** `octokit` (official GitHub SDK for JS/TS, 7k⭐). Sudah TypeScript-native, cocok dengan stack kita.

**Flow lengkap:**
```
1. User klik tombol GitHub (di bawah chat input)
2. Modal muncul → paste PAT → Connect
3. List repo muncul → pilih repo + branch
4. File tree dari GitHub tampil di sidebar
5. User/Agent edit file → masuk staging buffer
6. User klik "Commit & Push" → tulis commit message → push ke GitHub
```

**Batasan yang diterima:**
- **Tidak real-time sync** — ini bukan git client penuh. Kalau ada conflict, user harus resolve manual.
- **Satu branch per session** — simpel, tidak perlu merge UI.
- **File size limit** — GitHub API limit 100MB per file, 1MB via Contents API (>1MB harus pakai Blob API).

**Kenapa BUKAN git clone + local:**
- User mungkin di device tanpa git (tablet, Chromebook, cloud VM).
- Tidak perlu disk space untuk clone.
- Langsung edit & push tanpa setup git config.
- Cocok untuk quick fix / review tanpa full dev environment.

**Inti pelajaran:** GitHub integration = **remote workspace** yang melengkapi local workspace. Bukan pengganti, tapi opsi tambahan. Flow: connect → browse → edit (staging) → commit (explicit). PAT auth paling cocok untuk self-host single-user.

---

## 3. Sintesis — Bagaimana Semua Terhubung

Tiga sumber, tiga lapisan yang saling melengkapi:

```
┌─────────────────────────────────────────────────────────────┐
│  R3 ANTHROPIC — TEORI (kenapa)                               │
│  Context rot, attention budget, "smallest high-signal set"   │
│  → Ini HUKUM fisika-nya. Semua di bawah patuh ke ini.        │
├─────────────────────────────────────────────────────────────┤
│  R2 ECC — DISIPLIN (apa yang model lihat)                    │
│  Lazy-load, fresh review, hooks, instincts, iterative        │
│  retrieval → menjaga window kecil & bersih.                  │
├─────────────────────────────────────────────────────────────┤
│  R1 TASKLET — INFRA (di mana agent kerja)                    │
│  Filesystem, subagents, sandbox, browser testing, memory     │
│  → memberi agent kemampuan nyata + tempat menyimpan hasil.   │
└─────────────────────────────────────────────────────────────┘
```

**Analogi:**
- **Tasklet** = bengkel lengkap (mesin, alat, komputer sendiri).
- **ECC** = disiplin "cuma pegang alat yang lagi dipakai; sisanya di rak".
- **Anthropic** = hukum fisika: "meja berantakan = kerja gak presisi."

> **Bengkel canggih + meja berantakan = hasil tetap berantakan.** Butuh dua-duanya.

**Konvergensi (bukti prinsip valid):** ketiga sumber independen sampai ke ide yang sama:
- Subagent balikin **ringkasan**, bukan raw. (R1 ✓ R2 ✓ R3 ✓)
- Persist ke **disk**, jangan di context. (R1 ✓ R2 ✓ R3 ✓)
- Tool set **minimal**. (R2 ✓ R3 ✓)
- **Kompaksi/summary** untuk sesi panjang. (R2 ✓ R3 ✓)

---

## 4. Implikasi untuk Web IDE Kita (Checklist Implementasi)

Diurutkan **dampak-token tertinggi → terendah**. Ini yang membuat IDE "hemat token, hasil canggih, memory bagus".

Status: ✅ sudah diimplementasi | 🔜 direkomendasikan berikutnya | ⬜ nanti

### SUDAH DIIMPLEMENTASI (M0-M6)
- [x] **CI-3 Subagent balikin RINGKASAN** — `spawn_subagent` (M6) ✅
- [x] **CI-4 Ringkas hasil tool** — tool output limit 10k, dll (M2a) ✅
- [x] **CI-7 Structured note-taking / memory** — Memory Vault `.webide/memory/` (M3) ✅
- [x] **CI-11 Browser testing** — Playwright text-based (M5) ✅
- [x] **CI-verify Verification loop** — self-correct + circuit breaker 3x (M4) ✅
- [x] **CI-2 System prompt minimal** — ~sedang (M2) ✅

### GITHUB INTEGRATION (R11 — Phase 1 selesai)
- [x] **CI-25 GitHub Integration Phase 1** *(R11)* — PAT auth, browse repos, buka repo sebagai workspace, file tree via API, edit → staging persisted, commit via Tree API, agent tools untuk repo GitHub, ETag caching. ✅
- [x] **CI-26 Push local → repo baru (U16–U20)** — Phase 2. Create repo + upload semua file dalam 1 commit via Tree API, respect `.gitignore` (library `ignore`). ✅
- [x] **CI-27 Secret scan sebelum push (U38)** — Phase 2.1, wajib sebelum push-local rilis. Deteksi nama file + isi, respect `.gitignore`, temuan default di-exclude, konfirmasi risiko eksplisit. ✅
- [ ] **CI-28 Branch/pull/conflict resolve UI (U28-E6)** — Phase 3.
- [ ] **CI-29 OAuth Device Flow (U36)** — Phase 4, auth layer sudah token-agnostic.

### 🔜 REKOMENDASI BERIKUTNYA (dari R4/R5/R6 — dampak besar)
- [ ] **CI-14 KV-cache discipline** *(R6-A, dampak TERBESAR, infra ringan)* — system prompt + tool defs = static prefix, JANGAN diubah. Info volatil (git status/cwd) append di TAIL. Urutan tool fixed. **Ini penghematan token/latency paling besar & belum kita lakukan.**
- [ ] **CI-15 Skills system (2-tier)** *(R5)* — folder `.webide/skills/<name>/SKILL.md` + frontmatter. Registry `{name, description}` always-on, body lazy-load. Router skill. **Ini "lazy-load workflow" yang bener.**
- [ ] **CI-16 Tree-sitter repo map** *(R4)* — parse codebase jadi graph (blast-radius). Untuk codebase besar: 82x hemat token. Tool `get_impact_radius`, `query_graph`. Kompleks tapi dampak besar.
- [ ] **CI-17 Reasoning pass-back** *(R6-B)* — pass `reasoning_content` di tool loop (jangan buang CoT).
- [ ] **CI-18 Instant syntax feedback** *(R6-G)* — auto typecheck/lint habis write_file, balikin inline.
- [ ] **CI-19 CONTEXT.md glossary** *(R5)* — kamus domain per-repo, dibaca agent → penamaan konsisten, hemat thinking token.

### 🔜 LEARNING SYSTEM (R6 Ch8 — pembeda "makin pintar", kompleks)
- [ ] **CI-20 Dual-loop learning** — online agent rekam evidence; offline loop diagnosa + generate change + validation gate. **Online JANGAN self-modify langsung.**
- [ ] **CI-21 Experience knowledge base** — pola berulang → Markdown doc, promote kalau ≥2 trajectory non-fail.
- [ ] **CI-22 System Prompt Learning** — minimal diff ke AGENTS.md dari cluster failure, regression-test.
- [ ] **CI-23 Falsifiable change contract** — tiap self-modif rekam evidence + root cause + expected + regression test.

### ⬜ NANTI / OPSIONAL
- [ ] **CI-8 Compaction di breakpoint logis** (sebagian di M3 via handoff).
- [ ] **CI-5 Fresh-context review** (subagent reviewer YANG RUN TEST — R6-C: cuma worth kalau verifikasi, bukan baca diff).
- [ ] **CI-12 Hooks runtime** (cek deterministik di luar model).
- [ ] **CI-24 Trajectory JSONL checkpoint** — crash recovery / session resume *(R6)*.

### Yang di-SKIP untuk IDE lokal
- Triggers cloud / always-on (Tasklet) — tidak relevan untuk IDE lokal single-user.
- Multi-tenant, billing, org sharing.
- Multi-agent debate (R6: no info gain, 15x cost).
- Model fine-tuning (R6 Ch7: infra berat, salah medium untuk per-project learning).

---

## 5. Pertanyaan Terbuka (untuk dijawab riset berikutnya)

- OQ1: Editor — **Monaco** (engine VS Code, berat) vs **CodeMirror 6** (ringan, modular)? Trade-off untuk web IDE?
- OQ2: Strategi **apply-diff** paling reliable? (search-replace block vs unified diff vs whole-file rewrite)
- OQ3: Perlu **embedding/RAG** untuk codebase besar, atau cukup agentic search (grep/glob) ala Claude Code?
- OQ4: Bangun **hook-runner** sendiri sejak awal, atau tunda? (trade-off: hemat token besar vs kompleksitas infra)
- OQ5: Format **memory** — Markdown (ECC vault) vs SQLite (Tasklet) vs keduanya? Mana yang bikin "user gak perlu jelasin ulang"?
- OQ6: **Compaction otomatis** — pakai model buat ringkas, atau rule-based? Kapan triggernya?
- OQ7: Peta codebase — **tree-sitter repo map** (Aider) worth it untuk hemat token?

---

## 6. Catatan / Log Perubahan Dokumen

---

## 7. Solusi "Context Habis, Ganti Chat Tapi Gak Perlu Ngulang"

> **Masalah:** coding di IDE, chat panjang → context penuh → buat chat baru → harus jelasin dari awal lagi. FRUSTRASI.
>
> **Mimpi:** sekali buka halaman chat, gak perlu ganti-ganti. Backend otomatis ngatur semua.

### 7.1 Kenapa ini terjadi?

Context window itu terbatas (200k token typical). Setelah terisi:
- Model mulai **"lupa"** informasi di tengah (context rot).
- Token makin mahal.
- Akhirnya: **force compact** atau **buat chat baru**.

Masalahnya: pas buat chat baru, **semua lenyap**. Tidak ada sistem yang otomatis bawa konteks dari sesi sebelumnya.

### 7.2 Arsitektur "Single Chat, Infinite Session"

Kuncinya: **pisahkan UI chat dari context window model.** Di mata user, ini satu halaman chat yang terus lanjut. Di belakang layar, backend memotong sesi model menjadi beberapa segmen yang terhubung.

```
┌─────────────────────────────────────────────────────────┐
│  USER INTERFACE (satu halaman chat, gak pernah ganti)    │
│  Pesan 1 ... Pesan 50 ... Pesan 200 ... scroll ke atas  │
└───────────────────────┬─────────────────────────────────┘
                        │
┌───────────────────────┴─────────────────────────────────┐
│  BACKEND ENGINE                                        │
│                                                        │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  │
│  │ MODEL SESSION 1│  │ MODEL SESSION 2│  │ MODEL SESSION 3│  │
│  │ (window 200k) │→│ (window 200k) │→│ (window 200k) │  │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  │
│         │                 │                 │           │
│         ▼                 ▼                 ▼           │
│  ┌──────────────────────────────────────────────────┐   │
│  │  DISK / MEMORY VAULT                              │   │
│  │  - Ringkasan sesi 1 → dibaca sesi 2              │   │
│  │  - Instincts & pattern (bertahan selamanya)      │   │
│  │  - Artifact files (plan, test, review)            │   │
│  │  - Session log (buat debug, ringan)              │   │
│  └──────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────┘
```

### 7.3 Teknik Konkret (dari riset)

#### A. Three-tier storage (sumber: ECC + Anthropic)

| Tier | Contoh | Isi | Hilang saat reset? |
|---|---|---|---|
| **Ephemeral** | Context window model | Percakapan saat ini, file yang baru dibaca, reasoning | ✅ YA |
| **Persistent** | File system project | File code, test, git state | ❌ TIDAK |
| **Vault** | .ecc/memory/ | Ringkasan sesi, keputusan arsitektur, pola belajar | ❌ TIDAK |

> **Prinsip:** semua yang penting harus ada di Tier 2 atau 3 SEBELUM context di-reset.

#### B. Strategic compaction (sumber: ECC)

Bukan nunggu context penuh baru panik. Tapi **kompak di momen yang tepat**:

| Waktu | Kompak? | Alasan |
|---|---|---|
| Habis research → planning | ✅ **Ya** | Research bulky, plan adalah intisari |
| Habis planning → implement | ✅ **Ya** | Plan sudah di file; kosongkan untuk coding |
| **TENGAH implementasi** | ❌ **JANGAN!** | Hilang nama variabel, path file, state parsial |
| Habis debug → fitur baru | ✅ **Ya** | Traces debug kotor; mulai bersih |
| Habis testing → review | ⚠️ Mungkin | Keep jika masih butuh konteks test |

**Pemicu kompaksi** (dual signal):
- **Ukuran context** — mendekati 80% dari batas window (misal 160k dari 200k)
- **Jumlah tool call** — setiap 50 panggilan alat

**Apa yang selamat vs hilang saat kompaksi:**

| ✅ SELAMAT | ❌ HILANG |
|---|---|
| File di disk | Percakapan perantara |
| Memory vault entries | Reasoning analisis |
| `NOTES.md` / task list | File contents yang sudah dibaca |
| Git state | Tool call history |
| Instincts (pola belajar) | Nuansa preferensi yang diucapkan lisan |

#### C. Memory Vault — Jembatan antar sesi (sumber: ECC)

Ini yang bikin user **gak perlu ngulang**. Sistem punya folder `.ecc/memory/` dengan file Markdown:

```
.ecc/memory/
├── project/         # Konteks spesifik proyek (dilindungi .gitignore)
│   ├── context_01.md   # "Sedang migrasi auth, progress 70%, test lulus"
│   ├── decision_02.md  # "Pakai JWT instead of session — alasan: stateless"
│   └── lesson_03.md    # "Error X muncul karena Y — catatan buat next time"
├── team/            # Bisa di-version-control (setelah review)
└── user/            # Preferensi pribadi lintas proyek
```

**Format memory:**
```markdown
---
schema: "memory.v1"
kind: "decision"          # context | decision | lesson | progress
scope: "project"
status: "active"
tags: ["auth", "migration"]
links: ["mem_001"]
---

# Pilihan JWT untuk Auth
- Pakai JWT karena client perlu stateless auth
- Token expiry: 24 jam, refresh token: 7 hari
- Lihat file: src/auth/jwt.ts
```

**Cara kerja:**
- Agent **menulis** memory otomatis: saat milestone selesai, saat ada keputusan penting, saat kompaksi.
- Agent **membaca** memory di awal sesi: search tag relevan → inject ringkasan → lanjut kerja.
- Memory **immutable** (create-only). Update = entry baru + `links:` ke yang lama.

#### D. Handoff — Transfer konteks eksplisit (sumber: ECC)

Saat context mau di-reset, agent buat **handoff document** yang isinya:
1. **Objective** — apa yang lagi dikerjakan
2. **Current state** — progress sekarang (file apa yang diubah, test mana yang lulus/gagal)
3. **Evidence** — command yang sudah dijalankan, hasilnya
4. **Files involved** — file mana yang relevan
5. **Blockers** — apa yang menghambat
6. **Next action** — langkah konkret selanjutnya

Formatnya 1–2k token, bukan dump seluruh percakapan.

#### E. Session adapters (sumber: ECC 2.0)

Layer yang **melacak work across multiple sessions**:
- Session history: apa yang terjadi di tiap segmen
- Changes tracking: file apa yang berubah
- Blocker tracking: apa yang terblokir
- Task orchestration: handoff tracking antar segmen

#### F. Continuous learning (sumber: ECC)

**Instincts = pola yang bertahan selamanya.** Bukan ringkasan yang perlu di-re-read, tapi pola atomik yang langsung dipahami model.

Cara kerja:
1. **Hook** menangkap tiap tool call + hasilnya (100% reliable, bukan probabilistic).
2. **Observer agent** (model murah, background) baca observations → deteksi pola.
3. Pola jadi **instinct** dengan confidence score.
4. Instinct yang sering muncul → naik jadi **skill** (lazy-load, bukan pajak permanen).
5. Instinct yang jarang dipakai → **decay**, dibuang kalau confidence di bawah threshold.

Contoh: user sering koreksi "pakai 2 space indent" → jadi instinct `indent-2-spaces` → confidence naik tiap kali user gak koreksi → setelah confidence ≥0.7, auto-applied.

### 7.4 Alur Lengkap: Satu Sesi Chat Tak Terbatas

```
USER buka halaman chat (pertama kali atau lanjutan)
  → Backend cek: ada memory vault untuk project ini?
  → YA → search memory → inject ringkasan ke model
  → TIDAK → mulai dari awal

USER tulis prompt
  → Agent loop: tool call + hasil
  → Hasil tool DIRINGKAS sebelum masuk context
  → (background) Hook catat observations

Context mendekati 80% batas
  → System trigger compaction:
    1. Agent tulis CURRENT STATE ke memory vault
    2. Agent buat HANDOFF document
    3. Lakukan kompaksi (simpan keputusan penting, buang reasoning)
    4. Lanjutkan dengan context segar + ringkasan

MILESTONE tercapai (test lulus, fitur selesai)
  → Agent tulis LESSON / DECISION ke memory vault
  → Kalau ada pola berulang → update instinct confidence

USER tutup browser, besok buka lagi
  → Backend search memory vault
  → Inject: progress terakhir, keputusan arsitektur, blocker
  → "Lanjutkan di mana kemarin?" tanpa user perlu jelasin

--- INI YANG BIKIN "GAPERLU GANTI CHAT & GAPERLU NGULANG" ---
```

### 7.5 Checklist untuk Web IDE

Dari semua riset, ini fitur yang bikin user **tidak perlu ngulang**:

**MVP (dampak paling besar, effort terkecil):**
- [ ] S7.1 **Structured note-taking:** agent otomatis tulis `NOTES.md` / progress ke disk. Pas kompaksi, NOTULENYA yang dibaca.
- [ ] S7.2 **Compaction di breakpoint:** bukan nunggu penuh, tapi kompak pas logical boundary (setelah plan, setelah fix, sebelum ganti fitur).
- [ ] S7.3 **Ringkasan hasil tool:** log, screenshot, error → diringkas. Gak full paste ke context.

**Fase 2 (foundational):**
- [ ] S7.4 **Memory vault:** folder `.webide/memory/` dengan file Markdown per topik. Searchable, create-only.
- [ ] S7.5 **Handoff protocol:** format standar buat transfer konteks antar sesi. Agent generate otomatis pas kompaksi.
- [ ] S7.6 **Dual-signal compaction trigger:** ukuran context (token) + jumlah tool call. Bukan tebak-tebakan.

**Fase 3 (advanced):**
- [ ] S7.7 **Continuous learning:** extract atomic patterns dari interaksi user. Confidence + decay.
- [ ] S7.8 **Session adapters:** history tracking, changes tracking, blocker tracking.
- [ ] S7.9 **Checkpoint/rollback:** snapshot state sebelum kompaksi, bisa balik kalau ada yang ilang.

### 7.6 Perbandingan Teknik (mana yang paling tepat untuk web IDE lokal)

| Teknik | Dampak ke "gak perlu ngulang" | Kompleksitas | Rekomendasi |
|---|---|---|---|
| Structured note-taking | **Sangat tinggi** — agent tau progress | Rendah | ✅ Langsung |
| Tool result summarization | **Tinggi** — context awet lebih lama | Rendah | ✅ Langsung |
| Compaction di breakpoint | **Tinggi** — gak perlu tunggu penuh | Rendah | ✅ Langsung |
| Memory vault | **Sangat tinggi** — antar sesi | Sedang | ✅ Fase 2 |
| Handoff protocol | **Tinggi** — transfer eksplisit | Sedang | ✅ Fase 2 |
| Dual-signal trigger | Sedang — penyempurnaan timing | Rendah | ✅ Fase 2 |
| Continuous learning | **Tinggi** — makin sering makin pintar | Tinggi | Fase 3 |
| Checkpoint/rollback | Sedang — safety net | Tinggi | Fase 3 |

---

## 8. Pertanyaan Terbuka (untuk dijawab riset berikutnya)

- OQ1: Editor — **Monaco** (engine VS Code, berat) vs **CodeMirror 6** (ringan, modular)? Trade-off untuk web IDE?
- OQ2: Strategi **apply-diff** paling reliable? (search-replace block vs unified diff vs whole-file rewrite)
- OQ3: Perlu **embedding/RAG** untuk codebase besar, atau cukup agentic search (grep/glob) ala Claude Code?
- OQ4: Bangun **hook-runner** sendiri sejak awal, atau tunda? (trade-off: hemat token besar vs kompleksitas infra)
- OQ5: Format **memory** — Markdown (ECC vault) vs SQLite (Tasklet) vs keduanya? Mana yang bikin "user gak perlu jelasin ulang"?
- OQ6: **Compaction otomatis** — pakai model buat ringkas, atau rule-based? Kapan triggernya?
- OQ7: Peta codebase — **tree-sitter repo map** (Aider) worth it untuk hemat token?

---

## 9. Catatan / Log Perubahan Dokumen

- **2026-07-29 v1** — Dokumen dibuat. Ditambahkan R1 (Tasklet), R2 (ECC), R3 (Anthropic context engineering). Sintesis 3-lapisan + checklist implementasi awal.
- **2026-07-29 v2** — Ditambahkan §7 (Solusi "Context Habis, Ganti Chat Tapi Gak Perlu Ngulang"). Sumber: R2 (ECC memory vault, compaction, instincts, handoff) + R3 (Anthropic multi-agent, compaction, note-taking). Ditambahkan alur lengkap satu sesi tak terbatas + perbandingan teknik + prioritas implementasi.
- **2026-07-29 v3** — Ditambahkan **R4 code-review-graph** (tree-sitter repo map, 82x hemat token), **R5 mattpocock/skills** (2-tier invocation, progressive disclosure, router), **R6 ai-agent-book** (KV-cache discipline, dual-loop learning system, circuit breaker). Update §4 checklist: tandai yang sudah diimplementasi (M0-M6) + tambah CI-14 s/d CI-24 (rekomendasi berikutnya + learning system). Prioritas #1 berikutnya: **KV-cache discipline (CI-14)** — dampak token/latency terbesar, infra ringan.
- **2026-07-31 v4** — Ditambahkan **R11 GitHub Integration** (remote workspace via GitHub API). Riset flow edit-staging-commit, PAT auth, Octokit SDK. Update §4 checklist: tambah CI-25 GitHub Integration.

---

### R12 — Harness / Loop / Graph: Rekayasa di Sekitar Model

**Peran:** menjawab **"kalau model dikunci, seberapa besar sisa ruang perbaikan?"** — dan urutan
mengerjakannya.

**Temuan inti (LangChain, Feb 2026, Terminal-Bench 2.0, model dikunci di `gpt-5.2-codex`):**
52.8% → 66.5% murni dari rekayasa harness. Baseline 52.8% itu **sudah** harness yang berfungsi
(`deepagents-cli`), jadi 13.7 poin adalah *harness lumayan → harness disetel*, bukan *tanpa harness →
harness*. Nilai sesungguhnya dari "semua yang di sekitar model" hampir pasti lebih besar dari itu;
eksperimen ini tidak mengukurnya.

**Angka yang paling berguna justru yang turun:** reasoning maksimum di **semua** langkah = 53.9%.
Reasoning maksimum hanya di **dua titik** (planning & verification, pola `xhigh`–`high`–`xhigh`) =
66.5%. Berpikir keras di tengah eksekusi bukan cuma mahal, tapi lebih buruk.

| Lapis | Isi | Kekuatan bukti |
|---|---|---|
| **Harness** | tool, konteks, format hasil, alokasi reasoning, verifikasi | **Kuat** — eksperimen terkontrol di atas |
| **Loop** | orkestrasi subagent, memori, disiplin planning (Osmani, Juni 2026) | Sedang — esai + kesaksian praktisi |
| **Graph** | alur kerja sebagai graph eksplisit; "siklus adalah fitur" | **Lemah** — sebatas post viral |

**Catatan kritis (kenapa taksonomi ini tidak ditelan bulat-bulat):**
- Bukti terdistribusi sangat timpang. Judul tulisan sumbernya sendiri adalah "Improving Deep Agents
  with **Harness** Engineering" — studi kasusnya memvalidasi satu dari tiga lapis, bukan taksonominya.
- Lapisnya tumpang tindih (verifikasi dan memori muncul di lebih dari satu lapis). Yang lapisnya
  berbagi komponen itu diagram Venn, bukan tangga.
- Klaim "top 30 → top 5" adalah gerakan peringkat, fungsi kepadatan leaderboard. Angka persennya
  yang jujur.
- `n=1`: satu benchmark, satu model, satu stack. Arahnya kredibel, besarannya tidak bisa dipinjam.
  Untuk ElosAgent yang multi-provider OpenAI-compatible, semantik reasoning tiap provider berbeda —
  makanya angka sendiri (§7 #4, eval harness) lebih berharga daripada angka orang lain.
- Taksonominya juga **tidak punya lapis untuk belajar**, padahal `learning.ts` + memory vault sudah
  ada di sini. Kerangka rapi tiga kotak tidak boleh menghapus sesuatu yang sudah jalan.

**Konvergensi yang paling kuat lintas praktisi:** blok yang belum selesai adalah **verifikasi
independen** — checker yang bukan pembuatnya, dan yang boleh bilang tidak.

**Yang diambil untuk ElosAgent (lihat `DECISIONS.md` 2026-08-02):**
1. Urutan bangun **harness → loop**, dan verifikasi termurah lebih dulu: cek deterministik project
   (nol token) sebelum verifier LLM (mahal). → **M19, selesai.**
2. Belanjakan reasoning di sambungan, bukan di tengah — digeneralisasi jadi menukar **model** per
   fase, bukan cuma effort, karena selisih harga antar-model jauh lebih besar. → §7 #3.
3. Ukur sendiri sebelum percaya. → §7 #4.
4. Beli blok yang boleh bilang tidak. → §7 #5.
5. Lapis graph: **tidak dibangun** (lihat DECISIONS untuk alasannya).

**Yang tetap berlaku:** tidak satu pun dari ini menggantikan prompt & context engineering. Prompt
lemah di dalam harness bagus tetap prompt lemah.

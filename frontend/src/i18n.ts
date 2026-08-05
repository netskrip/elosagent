// ── i18n ──────────────────────────────────────────────────────────────
// UX_REPORT.md #1: the UI used to mix English and Indonesian inside a single
// screen. This is a small, dependency-free i18n layer so every string comes
// from one dictionary and the whole UI speaks ONE language at a time.
//
// Default is English (widest audience); Indonesian is a first-class,
// complete translation the user can switch to from the header.
import { useEffect, useState } from 'react';

export type Lang = 'en' | 'id';

export const LANGS: { code: Lang; label: string; flag: string }[] = [
  { code: 'en', label: 'English', flag: 'EN' },
  { code: 'id', label: 'Bahasa Indonesia', flag: 'ID' },
];

const STORAGE_KEY = 'elos-lang';

type Dict = Record<string, string>;

const en: Dict = {
  // ── Brand / global ──
  'app.name': 'ElosAgent',
  'app.tagline': 'A local web IDE — powerful, token-thrifty, no repeating yourself',

  // ── Welcome screen ──
  'welcome.selectFolder': 'Select project folder',
  'welcome.pathLabel': 'Project folder path',
  'welcome.browse': 'Browse',
  'welcome.browseHint': 'Click Browse to navigate, or paste the full path',
  'welcome.open': 'Open Workspace',
  'welcome.opening': 'Opening…',
  'welcome.orGithub': 'Or work on GitHub',
  'welcome.openGithub': 'Open GitHub repository',
  'welcome.githubHint': 'Connect with a Personal Access Token, browse your repos, edit and commit — without cloning.',
  'welcome.recent': 'Recent workspaces',
  'welcome.remove': 'Remove from recent',
  'welcome.removeConfirm': 'Remove this workspace from the recent list?',
  'welcome.removeYes': 'Remove',
  'welcome.removeNo': 'Keep',
  'welcome.prev': '← Prev',
  'welcome.next': 'Next →',
  'welcome.selectFolderModal': 'Select folder',
  'welcome.thisPc': 'This PC',
  'welcome.noSubfolders': '(no subfolders)',
  'welcome.selectDrive': 'Select a drive',
  'welcome.selectThisFolder': 'Select this folder',
  'welcome.failedOpen': 'Failed to open workspace',
  'welcome.connectionFailed': 'Connection failed',

  // ── Header ──
  'header.connected': 'Connected',
  'header.disconnected': 'Disconnected',
  'header.connectedTip': 'Connected to the ElosAgent backend — the agent can run tools.',
  'header.disconnectedTip': 'Not connected to the ElosAgent backend — start it and this will reconnect.',
  'header.reconnecting': 'Reconnecting…',
  'conn.bannerTitle': 'Not connected to the backend',
  'conn.reasonOrigin': 'The backend rejected this page\u2019s address. It is running, but it does not recognise the port this UI is served from. Restart the backend so it picks up the new port.',
  'conn.reasonToken': 'This page\u2019s session key no longer matches the backend. The backend was probably restarted — reload the page to get a fresh one.',
  'conn.reasonDown': 'The backend is not responding. Start it with npm run dev, then this will reconnect on its own.',
  'conn.reasonOther': 'The connection was refused.',
  'conn.detail': 'Reported reason',
  'conn.reload': 'Reload page',
  'conn.retry': 'Retry now',
  'bootstrap.forbiddenTitle': 'The backend refused to start a session for this page',
  'bootstrap.forbiddenBody': 'Open the app at http://localhost:3105 — that is the only address the backend trusts. If the dev server refused to start, another program is using port 3105; free it and try again.',
  'bootstrap.unreachableTitle': 'Could not reach the backend',
  'bootstrap.unreachableBody': 'The app is running without a session key, so its features stay unavailable. Start the backend with npm run dev, then reload.',
  'bootstrap.customOrigin': 'Serving the UI from another address? Set',
  'chat.placeholderDisconnected': 'Reconnect to the backend to send messages…',
  'header.settings': 'Settings',
  'header.openWorkspace': 'Open another workspace',
  'header.closeWorkspaceTab': 'Close this workspace tab',
  'header.language': 'Language',
  'header.pushToGithub': 'Push to GitHub',
  'header.pushToGithubTip': 'Push this local workspace to a new GitHub repository',
  'header.switchBranch': 'Switch branch',
  'header.pull': 'Pull',
  'header.pullTip': 'Pull the latest changes from the remote',
  'header.history': 'History',
  'header.historyTip': 'Commit history',
  'header.commitPush': 'Commit & Push',
  'header.commitTip': 'Commit {n} changed file(s)',
  'header.commitNone': 'No changes to commit',
  'header.loading': 'Loading…',
  'header.changedFiles': '{n} changed file(s)',

  // ── Layout / panels ──
  'panel.explorer': 'Explorer',
  'panel.closeExplorer': 'Close explorer',
  'panel.openExplorer': 'Open explorer',
  'panel.openWorkspacePanel': 'Open workspace panel',
  'panel.closeWorkspacePanel': 'Close workspace panel',
  'panel.workspace': 'Workspace',
  'panel.chat': 'Chat',
  'panel.files': 'Files',
  'tab.preview': 'Preview',
  'tab.code': 'Code',
  'tab.tools': 'Tools',
  'tab.explore': 'Explore',
  'tab.memory': 'Memory',
  'tab.learning': 'Learning',
  'tree.empty': 'Open a workspace to see files',
  'tree.emptyDir': 'This workspace is empty — ask the agent to create a file',

  // ── Chat ──
  'chat.placeholder': 'Message Elos…',
  'chat.placeholderNoWorkspace': 'Open a workspace first…',
  'chat.placeholderWorking': 'Agent is working…',
  'chat.label': 'Message to the agent',
  'chat.hint': 'Elos shows its activity and code live as it works.',
  'chat.send': 'Send message',
  'chat.stop': 'Stop the agent',
  'chat.emptyHint': 'Ask Elos to build, explain, or fix something.',
  'chat.you': 'You',
  'chat.agent': 'Agent',
  'chat.edit': 'Edit',
  'chat.editMessage': 'Edit message',
  'chat.saveResend': 'Save & resend',
  'chat.cancel': 'Cancel',
  'chat.editHint': '⌘/Ctrl+Enter to save · Esc to cancel',
  'chat.stoppedByUser': 'Stopped by you',
  'chat.continue': 'Continue',
  'chat.resumeText': 'A previous turn was interrupted (the connection dropped).',
  'chat.resume': 'Resume',
  'chat.dismiss': 'Dismiss',
  'chat.stopping': 'Stopping…',
  'chat.resuming': 'Resuming…',
  'chat.resumingFromTool': 'Resuming from the last tool: {tool}',
  'chat.thinking': 'Thinking',
  'chat.responding': 'Responding',
  'chat.seeTools': 'See tools',
  'chat.workingTip': 'Click to see the details in the Tools panel',
  'chat.newChat': 'New chat',
  'chat.closeChat': 'Close chat',
  'chat.clearChat': 'Clear the current chat',
  'chat.clearAll': 'Close all chats and start fresh',
  'chat.autoscroll': 'Auto-scroll',
  'chat.openWorkspaceFirst': 'Open a workspace first',
  'chat.model': 'Model',

  // ── Result card (UX_REPORT Part 3, R1–R3) ──
  'result.title': 'Result',
  'result.filesChanged': '{n} file(s) changed',
  'result.openPreview': 'Open preview',
  'result.openFile': 'Open {file} in the Code tab',

  // ── Tools / activity ──
  'tools.empty': 'Tools will appear here as the agent works',
  'tools.title': 'Agent activity',
  'tools.clear': 'Clear',
  'tools.running': 'running…',
  'tools.done': 'done',
  'tools.failed': 'failed',
  'tools.showMore': 'Show full output',
  'tools.showLess': 'Show less',
  'tools.openFile': 'Open this file in the Code tab',
  'tool.read': 'Read file {path}',
  'tool.write': 'Write file {path}',
  'tool.edit': 'Edit file {path}',
  'tool.glob': 'Find files (glob)',
  'tool.grep': 'Search for "{q}"',
  'tool.listDir': 'List folder {path}',
  'tool.run': 'Run command {cmd}',
  'tool.saveMemory': 'Save to memory',
  'tool.searchMemory': 'Search memory',
  'tool.readMemory': 'Read memory',
  'tool.browserOpen': 'Open browser {url}',
  'tool.browserFind': 'Browser: find element',
  'tool.browserClick': 'Browser: click',
  'tool.browserType': 'Browser: type',
  'tool.browserConsole': 'Browser: read console',
  'tool.browserNetwork': 'Browser: check network',
  'tool.browserCookies': 'Browser: read cookies',
  'tool.browserText': 'Browser: read page text',
  'tool.browserEval': 'Browser: run JS',
  'tool.browserClose': 'Browser: close',
  'tool.subagent': 'Run sub-agent',
  'tool.enableTools': 'Enable tools {group}',

  // ── Preview ──
  'preview.url': 'Preview URL',
  'preview.go': 'Go',
  'preview.refresh': 'Reload the preview',
  'preview.empty': 'Your app appears here the moment the agent writes it',
  'preview.emptyHint': 'Or enter a URL above and press Go to preview a server you started yourself.',
  'preview.run': 'Run app',
  'preview.runTip': 'Start a local server for this workspace and preview it',
  'preview.starting': 'Starting…',
  'preview.live': 'Live',
  'preview.liveTip': 'A local preview server is serving this workspace',
  'preview.failed': 'Could not start the preview server',
  'preview.openExternal': 'Open in a new browser tab',

  // ── Explore ──
  'explore.click': 'Click',
  'explore.toScan': 'to scan the codebase',
  'explore.desc': 'The agent explores your files, detects the stack, and builds an overview — no LLM, no tokens.',

  // ── Misc ──
  'common.close': 'Close',
  // ── Checkpoints (M18) ──
  'cp.title': 'Checkpoints',
  'cp.hint': 'A snapshot is saved automatically before every agent turn. Restoring rewrites your files — a safety snapshot of the current state is taken first, so a restore can itself be undone.',
  'cp.saveNow': '+ Save checkpoint now',
  'cp.saving': 'Saving…',
  'cp.refresh': 'Refresh',
  'cp.loading': 'Loading checkpoints…',
  'cp.empty': 'No checkpoints yet — one is saved before the next agent turn.',
  'cp.restore': 'Restore',
  'cp.restoring': 'Restoring…',
  'cp.confirmText': 'Overwrite current files?',
  'cp.confirmYes': 'Yes, restore',
  'cp.cancel': 'Cancel',
  'cp.manualLabel': 'manual checkpoint',
  'cp.loadFailed': 'Could not load checkpoints',
  'cp.saveFailed': 'Could not save checkpoint',
  'cp.restoreFailed': 'Could not restore checkpoint',
  'diff.rejectFailed': 'Could not revert the file',
  'chat.lostMidTurn': 'Connection lost during this turn — it was interrupted. Your last message may not have completed.',

  'common.pullOk': 'Pull complete — new changes were downloaded.',
  'common.pullUpToDate': 'Already up to date.',
  'common.pullFailed': 'Pull failed',
  'commit.noAutoMerge': 'No auto-merge. Choose per file:',
  'push.gitignoreMissing': '({name}) — not in this folder yet',
  'github.orConnect': 'Or connect without pasting a token',
  'github.orPat': 'or use a PAT',
  'github.alsoWorks': 'also works: permission',

  // ── Danger zone (delete ElosAgent data for a project) ──
  'danger.title': 'ElosAgent data for this project',
  'danger.desc': 'This deletes the ElosAgent data folder (.webide) in {path} — chat history, memory, checkpoints, learning and the project brief (CONTEXT.md). Your project files are NOT touched. The folder is recreated automatically the next time you open the project.',
  'danger.noWorkspace': 'Open a local project to clear its ElosAgent data.',
  'danger.button': 'Delete ElosAgent data for this project',
  'danger.confirm': 'This permanently deletes the .webide folder (chat history, memory, checkpoints, learning, CONTEXT.md). Your project files are safe. Continue?',
  'danger.confirmYes': 'Yes, delete',
  'danger.cancel': 'Cancel',
  'danger.deleting': 'Deleting…',
  'danger.done': 'ElosAgent data for this project has been deleted.',
};

const id: Dict = {
  'app.name': 'ElosAgent',
  'app.tagline': 'Web IDE lokal — canggih, hemat token, gak perlu ngulang',

  'welcome.selectFolder': 'Pilih folder proyek',
  'welcome.pathLabel': 'Path folder proyek',
  'welcome.browse': 'Telusuri',
  'welcome.browseHint': 'Klik Telusuri untuk memilih folder, atau tempel path lengkapnya',
  'welcome.open': 'Buka Workspace',
  'welcome.opening': 'Membuka…',
  'welcome.orGithub': 'Atau kerjakan repo GitHub',
  'welcome.openGithub': 'Buka repositori GitHub',
  'welcome.githubHint': 'Hubungkan dengan Personal Access Token, jelajahi repo, edit & commit — tanpa clone.',
  'welcome.recent': 'Workspace terakhir',
  'welcome.remove': 'Hapus dari daftar',
  'welcome.removeConfirm': 'Hapus workspace ini dari daftar terakhir?',
  'welcome.removeYes': 'Hapus',
  'welcome.removeNo': 'Batal',
  'welcome.prev': '← Sebelumnya',
  'welcome.next': 'Berikutnya →',
  'welcome.selectFolderModal': 'Pilih folder',
  'welcome.thisPc': 'Komputer ini',
  'welcome.noSubfolders': '(tidak ada subfolder)',
  'welcome.selectDrive': 'Pilih drive',
  'welcome.selectThisFolder': 'Pilih folder ini',
  'welcome.failedOpen': 'Gagal membuka workspace',
  'welcome.connectionFailed': 'Koneksi gagal',

  'header.connected': 'Terhubung',
  'header.disconnected': 'Terputus',
  'header.connectedTip': 'Terhubung ke backend ElosAgent — agent bisa menjalankan tools.',
  'header.disconnectedTip': 'Tidak terhubung ke backend ElosAgent — jalankan backend-nya, nanti tersambung lagi.',
  'header.reconnecting': 'Menyambungkan ulang…',
  'conn.bannerTitle': 'Tidak terhubung ke backend',
  'conn.reasonOrigin': 'Backend menolak alamat halaman ini. Backend-nya jalan, tapi tidak mengenali port tempat UI ini disajikan. Mulai ulang backend agar mengenali port baru.',
  'conn.reasonToken': 'Kunci sesi halaman ini tidak cocok lagi dengan backend. Backend kemungkinan baru di-restart — muat ulang halaman untuk mendapat kunci baru.',
  'conn.reasonDown': 'Backend tidak merespons. Jalankan dengan npm run dev, nanti tersambung sendiri.',
  'conn.reasonOther': 'Koneksi ditolak.',
  'conn.detail': 'Alasan dari server',
  'conn.reload': 'Muat ulang halaman',
  'conn.retry': 'Coba lagi',
  'bootstrap.forbiddenTitle': 'Backend menolak membuat sesi untuk halaman ini',
  'bootstrap.forbiddenBody': 'Buka aplikasi di http://localhost:3105 — hanya alamat itu yang dipercaya backend. Kalau dev server gagal start, port 3105 sedang dipakai program lain; bebaskan dulu lalu coba lagi.',
  'bootstrap.unreachableTitle': 'Backend tidak bisa dihubungi',
  'bootstrap.unreachableBody': 'Aplikasi jalan tanpa kunci sesi, jadi fiturnya belum bisa dipakai. Jalankan backend dengan npm run dev, lalu muat ulang.',
  'bootstrap.customOrigin': 'Menyajikan UI dari alamat lain? Set',
  'chat.placeholderDisconnected': 'Sambungkan ulang ke backend untuk mengirim pesan…',
  'header.settings': 'Pengaturan',
  'header.openWorkspace': 'Buka workspace lain',
  'header.closeWorkspaceTab': 'Tutup tab workspace ini',
  'header.language': 'Bahasa',
  'header.pushToGithub': 'Push ke GitHub',
  'header.pushToGithubTip': 'Push workspace lokal ini ke repositori GitHub baru',
  'header.switchBranch': 'Ganti branch',
  'header.pull': 'Pull',
  'header.pullTip': 'Ambil perubahan terbaru dari remote',
  'header.history': 'Riwayat',
  'header.historyTip': 'Riwayat commit',
  'header.commitPush': 'Commit & Push',
  'header.commitTip': 'Commit {n} file yang berubah',
  'header.commitNone': 'Tidak ada perubahan untuk di-commit',
  'header.loading': 'Memuat…',
  'header.changedFiles': '{n} file berubah',

  'panel.explorer': 'Explorer',
  'panel.closeExplorer': 'Tutup explorer',
  'panel.openExplorer': 'Buka explorer',
  'panel.openWorkspacePanel': 'Buka panel workspace',
  'panel.closeWorkspacePanel': 'Tutup panel workspace',
  'panel.workspace': 'Workspace',
  'panel.chat': 'Chat',
  'panel.files': 'File',
  'tab.preview': 'Preview',
  'tab.code': 'Kode',
  'tab.tools': 'Tools',
  'tab.explore': 'Jelajah',
  'tab.memory': 'Memori',
  'tab.learning': 'Belajar',
  'tree.empty': 'Buka workspace untuk melihat file',
  'tree.emptyDir': 'Workspace ini masih kosong — minta agent membuat file',

  'chat.placeholder': 'Tulis pesan ke Elos…',
  'chat.placeholderNoWorkspace': 'Buka workspace dulu…',
  'chat.placeholderWorking': 'Agent sedang bekerja…',
  'chat.label': 'Pesan untuk agent',
  'chat.hint': 'Elos menampilkan aktivitas & kode secara langsung selagi bekerja.',
  'chat.send': 'Kirim pesan',
  'chat.stop': 'Hentikan agent',
  'chat.emptyHint': 'Minta Elos membangun, menjelaskan, atau memperbaiki sesuatu.',
  'chat.you': 'Kamu',
  'chat.agent': 'Agent',
  'chat.edit': 'Edit',
  'chat.editMessage': 'Edit pesan',
  'chat.saveResend': 'Simpan & kirim ulang',
  'chat.cancel': 'Batal',
  'chat.editHint': '⌘/Ctrl+Enter untuk simpan · Esc untuk batal',
  'chat.stoppedByUser': 'Dihentikan oleh kamu',
  'chat.continue': 'Lanjutkan',
  'chat.resumeText': 'Ada pekerjaan yang terputus (koneksi sempat hilang).',
  'chat.resume': 'Lanjutkan',
  'chat.dismiss': 'Abaikan',
  'chat.stopping': 'Menghentikan…',
  'chat.resuming': 'Melanjutkan…',
  'chat.resumingFromTool': 'Melanjutkan dari tool terakhir: {tool}',
  'chat.thinking': 'Berpikir',
  'chat.responding': 'Menjawab',
  'chat.seeTools': 'Lihat Tools',
  'chat.workingTip': 'Klik untuk melihat detail di panel Tools',
  'chat.newChat': 'Chat baru',
  'chat.closeChat': 'Tutup chat',
  'chat.clearChat': 'Bersihkan chat ini',
  'chat.clearAll': 'Tutup semua chat & mulai baru',
  'chat.autoscroll': 'Gulir otomatis',
  'chat.openWorkspaceFirst': 'Buka workspace dulu',
  'chat.model': 'Model',

  'result.title': 'Hasil',
  'result.filesChanged': '{n} file berubah',
  'result.openPreview': 'Buka preview',
  'result.openFile': 'Buka {file} di tab Kode',

  'tools.empty': 'Tools akan tampil di sini saat agent bekerja',
  'tools.title': 'Aktivitas Agent',
  'tools.clear': 'Bersihkan',
  'tools.running': 'berjalan…',
  'tools.done': 'selesai',
  'tools.failed': 'gagal',
  'tools.showMore': 'Tampilkan output penuh',
  'tools.showLess': 'Tampilkan lebih sedikit',
  'tools.openFile': 'Buka file ini di tab Kode',
  'tool.read': 'Baca file {path}',
  'tool.write': 'Tulis file {path}',
  'tool.edit': 'Edit file {path}',
  'tool.glob': 'Cari file (glob)',
  'tool.grep': 'Cari teks "{q}"',
  'tool.listDir': 'Lihat folder {path}',
  'tool.run': 'Jalankan perintah {cmd}',
  'tool.saveMemory': 'Simpan ke memori',
  'tool.searchMemory': 'Cari di memori',
  'tool.readMemory': 'Baca memori',
  'tool.browserOpen': 'Buka browser {url}',
  'tool.browserFind': 'Browser: cari elemen',
  'tool.browserClick': 'Browser: klik',
  'tool.browserType': 'Browser: ketik',
  'tool.browserConsole': 'Browser: baca console',
  'tool.browserNetwork': 'Browser: cek network',
  'tool.browserCookies': 'Browser: baca cookies',
  'tool.browserText': 'Browser: baca teks halaman',
  'tool.browserEval': 'Browser: jalankan JS',
  'tool.browserClose': 'Browser: tutup',
  'tool.subagent': 'Jalankan sub-agent',
  'tool.enableTools': 'Aktifkan tools {group}',

  'preview.url': 'URL preview',
  'preview.go': 'Buka',
  'preview.refresh': 'Muat ulang preview',
  'preview.empty': 'Aplikasimu muncul di sini begitu agent menulisnya',
  'preview.emptyHint': 'Atau masukkan URL di atas lalu tekan Buka untuk melihat server yang kamu jalankan sendiri.',
  'preview.run': 'Jalankan app',
  'preview.runTip': 'Jalankan server lokal untuk workspace ini dan tampilkan preview-nya',
  'preview.starting': 'Menjalankan…',
  'preview.live': 'Live',
  'preview.liveTip': 'Server preview lokal sedang melayani workspace ini',
  'preview.failed': 'Gagal menjalankan server preview',
  'preview.openExternal': 'Buka di tab browser baru',

  'explore.click': 'Klik',
  'explore.toScan': 'untuk memindai codebase',
  'explore.desc': 'Agent menjelajahi file, mendeteksi stack, dan menyusun ringkasan — tanpa LLM, tanpa token.',

  'common.close': 'Tutup',
  // ── Checkpoint (M18) ──
  'cp.title': 'Checkpoint',
  'cp.hint': 'Snapshot otomatis disimpan sebelum setiap giliran agent. Memulihkan akan menimpa file kamu — snapshot keadaan sekarang diambil dulu, jadi pemulihan pun bisa dibatalkan.',
  'cp.saveNow': '+ Simpan checkpoint sekarang',
  'cp.saving': 'Menyimpan…',
  'cp.refresh': 'Muat ulang',
  'cp.loading': 'Memuat checkpoint…',
  'cp.empty': 'Belum ada checkpoint — satu akan dibuat sebelum giliran agent berikutnya.',
  'cp.restore': 'Pulihkan',
  'cp.restoring': 'Memulihkan…',
  'cp.confirmText': 'Timpa file saat ini?',
  'cp.confirmYes': 'Ya, pulihkan',
  'cp.cancel': 'Batal',
  'cp.manualLabel': 'checkpoint manual',
  'cp.loadFailed': 'Gagal memuat checkpoint',
  'cp.saveFailed': 'Gagal menyimpan checkpoint',
  'cp.restoreFailed': 'Gagal memulihkan checkpoint',
  'diff.rejectFailed': 'Gagal mengembalikan file',
  'chat.lostMidTurn': 'Koneksi terputus di tengah giliran — proses dihentikan. Pesan terakhirmu mungkin belum selesai.',

  'common.pullOk': 'Pull berhasil — ada perubahan baru.',
  'common.pullUpToDate': 'Sudah up-to-date.',
  'common.pullFailed': 'Pull gagal',
  'commit.noAutoMerge': 'Tidak ada auto-merge. Pilih per file:',
  'push.gitignoreMissing': '({name}) — belum ada di folder ini',
  'github.orConnect': 'Atau connect tanpa menempel token',
  'github.orPat': 'atau pakai PAT',
  'github.alsoWorks': 'juga bisa: permission',

  // ── Danger zone (hapus data ElosAgent untuk satu project) ──
  'danger.title': 'Data ElosAgent untuk project ini',
  'danger.desc': 'Ini menghapus folder data ElosAgent (.webide) di {path} — riwayat chat, memori, checkpoint, learning, dan ringkasan project (CONTEXT.md). File project kamu TIDAK tersentuh. Folder dibuat ulang otomatis saat project dibuka lagi.',
  'danger.noWorkspace': 'Buka project lokal untuk menghapus data ElosAgent-nya.',
  'danger.button': 'Hapus Data ElosAgent untuk project ini',
  'danger.confirm': 'Ini akan menghapus permanen folder .webide (riwayat chat, memori, checkpoint, learning, CONTEXT.md). File project kamu aman. Lanjutkan?',
  'danger.confirmYes': 'Ya, hapus',
  'danger.cancel': 'Batal',
  'danger.deleting': 'Menghapus…',
  'danger.done': 'Data ElosAgent untuk project ini sudah dihapus.',
};

const DICTS: Record<Lang, Dict> = { en, id };

function detectInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'id') return saved;
  } catch { /* ignore */ }
  return 'en'; // one consistent default — never a half-translated screen
}

let currentLang: Lang = detectInitialLang();
const listeners = new Set<(l: Lang) => void>();

export function getLang(): Lang { return currentLang; }

export function setLang(lang: Lang) {
  if (lang === currentLang) return;
  currentLang = lang;
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* ignore */ }
  document.documentElement.lang = lang;
  listeners.forEach(fn => fn(lang));
}

/** Translate a key, interpolating {placeholders}. Falls back to English, then the key. */
export function t(key: string, params?: Record<string, string | number>): string {
  const raw = DICTS[currentLang][key] ?? en[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (m, p) => (params[p] !== undefined ? String(params[p]) : m));
}

/** Subscribe a component to language changes. Returns the active language. */
export function useLang(): Lang {
  const [lang, setLangState] = useState(currentLang);
  useEffect(() => {
    const fn = (l: Lang) => setLangState(l);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);
  return lang;
}

/** `t` bound to the current language and re-rendered on change. */
export function useT() {
  useLang();
  return t;
}

// Keep <html lang> honest from the first paint (screen readers use it).
if (typeof document !== 'undefined') document.documentElement.lang = currentLang;

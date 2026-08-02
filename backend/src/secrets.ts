import { readdirSync, statSync, lstatSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import ignore from 'ignore';

// ── Secret Scan (U38, E15, plan §5.10) ─────────────
// Local scan (NO API calls) run BEFORE a repo is created and before any
// blob is uploaded. Purpose: prevent API keys / private keys from leaking
// into a (possibly public) GitHub repo — that damage is not undoable.

export interface SecretFinding {
  path: string;      // relative path (forward slashes)
  line: number;      // 1-indexed; 0 = filename-based match
  type: string;      // e.g. "env-file", "github-token", "aws-key", ...
  sample: string;    // short redacted sample for display
  reason: string;    // human-readable explanation
}

// ── Filename-based risky files ─────────────────────
const RISKY_FILENAMES: { re: RegExp; type: string; reason: string }[] = [
  { re: /(^|\/)(\.env|\.env\.[^/]+)$/i, type: 'env-file', reason: 'Environment file — often contains API keys & secrets' },
  { re: /(^|\/)credentials\.json$/i, type: 'credentials', reason: 'Credential file' },
  { re: /(^|\/)serviceAccount[^/]*\.json$/i, type: 'service-account', reason: 'Service account key file' },
  { re: /\.(pem|key|p12|pfx|keystore)$/i, type: 'private-key', reason: 'Private key / certificate file' },
  { re: /(^|\/)id_rsa$/i, type: 'ssh-key', reason: 'SSH private key' },
  { re: /(^|\/)\.npmrc$/i, type: 'npmrc', reason: 'npm config — may contain auth tokens' },
  { re: /(^|\/)\.netrc$/i, type: 'netrc', reason: 'netrc — may contain plaintext credentials' },
];

// ── Content-based secret patterns ──────────────────
const CONTENT_PATTERNS: { re: RegExp; type: string; reason: string }[] = [
  { re: /\bghp_[A-Za-z0-9]{36}\b/, type: 'github-token', reason: 'GitHub classic PAT' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/, type: 'github-token', reason: 'GitHub fine-grained PAT' },
  { re: /\bsk-[A-Za-z0-9]{20,}\b/, type: 'openai-key', reason: 'OpenAI/Anthropic-style API key' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, type: 'aws-key', reason: 'AWS Access Key ID' },
  { re: /\bAIza[0-9A-Za-z\-_]{35}\b/, type: 'gcp-key', reason: 'Google API key' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, type: 'private-key', reason: 'PEM private key block' },
];

// Variable assignment to secret-ish names
const SECRET_VAR_RE = /(secret|token|password|passwd|api[_-]?key|access[_-]?key|auth[_-]?key|client[_-]?secret)\s*[:=]\s*["']?([A-Za-z0-9_\-\.\/+]{16,})/i;

// Binary detection: null bytes in first 8KB
function isBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

const MAX_FILE_SIZE = 2 * 1024 * 1024; // skip files > 2MB (unlikely secrets, avoids memory)

// Values used in templates and setup guides are not credentials. Keep this narrow:
// broad substring checks would create bypass-inducing noise for real values.
function isObviousPlaceholder(value: string): boolean {
  return /^(?:your[_-]?(?:api[_-]?)?key(?:[_-]?here)?|your[_-]?token|changeme|xxx+|<[^>]+>)$/i.test(value);
}

/**
 * Walk a folder recursively, respecting .gitignore (via the `ignore` lib),
 * and return all secret findings. Respects .gitignore negation / ** / anchoring.
 */
export function scanSecrets(folder: string): SecretFinding[] {
  const findings: SecretFinding[] = [];

  // Load .gitignore chain (root + nested) — the `ignore` lib handles nesting
  // semantics via multiple instances (one per directory level is overkill;
  // we approximate with root .gitignore + common patterns).
  const ig = ignore();
  const gitignorePath = join(folder, '.gitignore');
  try {
    if (statSync(gitignorePath).isFile()) {
      const rules = readFileSync(gitignorePath, 'utf-8');
      ig.add(rules);
    }
  } catch { /* no .gitignore */ }

  // Always exclude heavy / sensitive dirs
  ig.add(['node_modules/', '.git/', 'dist/', 'build/', '.next/', '.webide/']);

  const walk = (dir: string) => {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }

    for (const name of entries) {
      const full = join(dir, name);
      let stat: any;
      try {
        // Never follow links: a workspace can contain a link to an arbitrary
        // location, and scanning it would both escape scope and leak its paths.
        stat = lstatSync(full);
      } catch { continue; }
      if (stat.isSymbolicLink()) continue;

      const rel = relative(folder, full).replace(/\\/g, '/');
      if (ig.ignores(rel)) continue;

      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!stat.isFile()) continue;

      // Filename-based checks
      for (const rule of RISKY_FILENAMES) {
        if (rule.re.test(rel)) {
          findings.push({ path: rel, line: 0, type: rule.type, sample: '(filename)', reason: rule.reason });
          break;
        }
      }

      // Content-based checks
      try {
        if (stat.size > MAX_FILE_SIZE) continue;
        const buf = readFileSync(full);
        if (isBinary(buf)) continue;
        const text = buf.toString('utf-8');

        for (const rule of CONTENT_PATTERNS) {
          const lines = text.split('\n');
          for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(rule.re);
            if (m) {
              // Redact the matched secret
              const fullMatch = m[0];
              const sample = fullMatch.length > 12
                ? fullMatch.slice(0, 6) + '…' + fullMatch.slice(-4)
                : '(redacted)';
              findings.push({ path: rel, line: i + 1, type: rule.type, sample, reason: rule.reason });
              break; // one finding per pattern per file
            }
          }
        }

        // Secret-var assignment
        const varLines = text.split('\n');
        for (let i = 0; i < varLines.length; i++) {
          const m = varLines[i].match(SECRET_VAR_RE);
          if (m && !isObviousPlaceholder(m[2])) {
            const val = m[2];
            const sample = val.length > 12 ? val.slice(0, 4) + '…' + val.slice(-4) : '(redacted)';
            findings.push({
              path: rel, line: i + 1, type: 'secret-var',
              sample, reason: `Variable "${m[1]}" assigned a secret-looking value`,
            });
          }
        }
      } catch { /* unreadable file — skip */ }
    }
  };

  walk(folder);
  return findings;
}

/** Group findings by path — used by the UI to show per-file exclude options. */
export function groupFindings(findings: SecretFinding[]): { path: string; items: SecretFinding[] }[] {
  const map = new Map<string, SecretFinding[]>();
  for (const f of findings) {
    if (!map.has(f.path)) map.set(f.path, []);
    map.get(f.path)!.push(f);
  }
  return Array.from(map.entries()).map(([path, items]) => ({ path, items }));
}

/** Infer a conservative starter .gitignore for a local project with none. */
export function suggestGitignore(folder: string): { name: string; content: string } | null {
  const existing = join(folder, '.gitignore');
  try { if (statSync(existing).isFile()) return null; } catch { /* absent */ }

  let names: string[] = [];
  try { names = readdirSync(folder); } catch { throw new Error('Cannot read project folder'); }
  const has = (name: string) => names.includes(name);
  const hasEnvironmentFile = names.some(name => name === '.env' || name.startsWith('.env.'));
  const hasProjectMarker = hasEnvironmentFile || [
    'package.json', 'vite.config.ts', 'vite.config.js', 'coverage', 'vitest.config.ts',
    'jest.config.js', 'tsconfig.json', 'requirements.txt', 'pyproject.toml', 'Pipfile',
    'Cargo.toml', 'go.mod',
  ].some(has);
  if (!hasProjectMarker) return null;

  const lines = ['# Dependencies', 'node_modules/', '', '# Environment and local editor files', '.env', '.env.*', '!.env.example', '.webide/', '.DS_Store'];
  if (has('package.json') || has('vite.config.ts') || has('vite.config.js')) lines.push('', '# Build output', 'dist/', 'build/');
  if (has('coverage') || has('vitest.config.ts') || has('jest.config.js')) lines.push('', '# Test coverage', 'coverage/');
  if (has('tsconfig.json')) lines.push('', '# TypeScript build metadata', '*.tsbuildinfo');
  if (has('requirements.txt') || has('pyproject.toml') || has('Pipfile')) lines.push('', '# Python', '__pycache__/', '*.py[cod]', '.venv/', 'venv/');
  if (has('Cargo.toml')) lines.push('', '# Rust', 'target/');
  if (has('go.mod')) lines.push('', '# Go', 'bin/');
  return { name: '.gitignore', content: `${lines.join('\n')}\n` };
}

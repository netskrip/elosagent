// All credential-shaped values below are synthetic test data, assembled locally.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupFindings, scanSecrets, suggestGitignore, type SecretFinding } from '../src/secrets';

// Windows only allows symlink creation with Developer Mode / an elevated shell.
// Probe once and skip symlink-dependent tests cleanly where the OS refuses.
const symlinkSupported = (() => {
  try {
    const probe = mkdtempSync(join(tmpdir(), 'elos-symlink-probe-'));
    try {
      symlinkSync(join(probe, 'target'), join(probe, 'link'));
      return true;
    } catch {
      return false;
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  } catch {
    return false;
  }
})();

const root = mkdtempSync(join(tmpdir(), 'elos-secrets-'));
const makeDir = (name: string) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const write = (dir: string, path: string, content: string | Buffer) => {
  const file = join(dir, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
};
const find = (dir: string, type: string, path?: string) => scanSecrets(dir)
  .find(f => f.type === type && (!path || f.path === path));

after(() => rmSync(root, { recursive: true, force: true }));

test('scanSecrets detects every advertised content pattern with redacted samples', () => {
  const dir = makeDir('patterns');
  const values = {
    githubClassic: `ghp_${'a'.repeat(36)}`,
    githubFine: `github_pat_${'a'.repeat(60)}`,
    openai: `sk-${'a'.repeat(20)}`,
    aws: `AKIA${'A'.repeat(16)}`,
    gcp: `AIza${'a'.repeat(35)}`,
  };
  write(dir, 'keys.txt', [values.githubClassic, values.githubFine, values.openai, values.aws, values.gcp,
    '-----BEGIN TEST PRIVATE KEY-----', `api_key = "${'v'.repeat(24)}"`].join('\n'));

  const findings = scanSecrets(dir);
  for (const type of ['github-token', 'github-token', 'openai-key', 'aws-key', 'gcp-key', 'private-key', 'secret-var']) {
    assert.equal(findings.filter(f => f.type === type).length > 0, true, `missing ${type}`);
  }
  for (const value of Object.values(values)) {
    assert.equal(JSON.stringify(findings).includes(value), false, 'a full raw secret must never be returned');
  }
  assert.equal(JSON.stringify(findings).includes('v'.repeat(24)), false);
});

test('scanSecrets detects every advertised risky filename', () => {
  const dir = makeDir('filenames');
  for (const name of ['.env', 'credentials.json', 'serviceAccount-prod.json', 'server.pem', 'id_rsa', '.npmrc', '.netrc']) write(dir, name, '{}');
  const types = new Set(scanSecrets(dir).filter(f => f.line === 0).map(f => f.type));
  for (const type of ['env-file', 'credentials', 'service-account', 'private-key', 'ssh-key', 'npmrc', 'netrc']) assert.equal(types.has(type), true);
});

test('scanSecrets covers quoted env values, nested paths, CRLF, and long minified lines', () => {
  const dir = makeDir('edge-cases');
  const generic = 'q'.repeat(24);
  const github = `ghp_${'b'.repeat(36)}`;
  write(dir, '.env.local', `API_KEY='${generic}'\r\n`);
  write(dir, '.env.production', `TOKEN="${'p'.repeat(24)}"\n`);
  write(dir, 'nested/deeper/config.ts', `const api_key = '${'n'.repeat(24)}';\n`);
  write(dir, 'bundle.min.js', `${'x'.repeat(20)};${github};${'y'.repeat(20)}`);
  const findings = scanSecrets(dir);
  assert.ok(findings.some(f => f.path === '.env.local' && f.type === 'secret-var' && f.line === 1));
  assert.ok(findings.some(f => f.path === '.env.production' && f.type === 'secret-var'));
  assert.ok(findings.some(f => f.path === 'nested/deeper/config.ts' && f.type === 'secret-var'));
  assert.ok(findings.some(f => f.path === 'bundle.min.js' && f.type === 'github-token'));
});

test('scanSecrets ignores obvious placeholders and empty assignments', () => {
  const dir = makeDir('placeholders');
  write(dir, 'config.ts', [
    'API_KEY="YOUR_API_KEY_HERE"', 'TOKEN=xxx', 'PASSWORD=changeme', 'AUTH_KEY=<token>', 'API_KEY=""',
  ].join('\n'));
  assert.deepEqual(scanSecrets(dir), []);
});

test('scanSecrets stays in scope and skips ignored directories, binary files, and external symlinks', { skip: !symlinkSupported && 'symlinks unavailable on this platform' }, () => {
  const dir = makeDir('scope');
  const outside = makeDir('outside');
  const token = `ghp_${'z'.repeat(36)}`;
  write(dir, 'visible.txt', 'nothing to see');
  for (const path of ['node_modules/key.txt', '.git/key.txt', 'dist/key.txt']) write(dir, path, token);
  write(dir, 'binary.dat', Buffer.concat([Buffer.from('prefix'), Buffer.from([0]), Buffer.from(token)]));
  write(outside, 'outside.txt', token);
  symlinkSync(outside, join(dir, 'external-link'));
  assert.deepEqual(scanSecrets(dir), []);
});

test('groupFindings groups paths in insertion order and preserves item order', () => {
  const one: SecretFinding = { path: 'a.txt', line: 1, type: 'one', sample: 'x', reason: 'one' };
  const two: SecretFinding = { path: 'b.txt', line: 2, type: 'two', sample: 'y', reason: 'two' };
  const three: SecretFinding = { path: 'a.txt', line: 3, type: 'three', sample: 'z', reason: 'three' };
  assert.deepEqual(groupFindings([one, two, three]), [{ path: 'a.txt', items: [one, three] }, { path: 'b.txt', items: [two] }]);
  assert.deepEqual(groupFindings([]), []);
});

test('suggestGitignore is conservative and avoids an existing gitignore', () => {
  const empty = makeDir('gitignore-empty');
  assert.equal(suggestGitignore(empty), null);

  const envProject = makeDir('gitignore-env');
  write(envProject, '.env.local', `API_KEY=${'r'.repeat(24)}`);
  const suggestion = suggestGitignore(envProject);
  assert.ok(suggestion);
  assert.equal(suggestion.content.includes('\n.env\n'), true);

  const existing = makeDir('gitignore-existing');
  write(existing, '.env', `API_KEY=${'s'.repeat(24)}`);
  write(existing, '.gitignore', '.env\n');
  assert.equal(suggestGitignore(existing), null);
});

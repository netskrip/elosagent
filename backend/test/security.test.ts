import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRONTEND_PORT, parseAllowedOrigins, isOriginAllowed, isLoopbackAddress,
  evaluateBootstrapRequest, tokensMatch, isTruthyEnv, normalizeOrigin,
  createBootstrapRejectionLogger,
} from '../src/security';

const BASE = [
  `http://localhost:${FRONTEND_PORT}`,
  `http://127.0.0.1:${FRONTEND_PORT}`,
  `http://[::1]:${FRONTEND_PORT}`,
];

test('parseAllowedOrigins builds the exact base list from FRONTEND_PORT', () => {
  assert.deepEqual(parseAllowedOrigins({}), BASE);
  // The old vite fallback port is no longer trusted.
  assert.equal(parseAllowedOrigins({}).includes('http://localhost:5173'), false);
});

test('parseAllowedOrigins accepts a comma-separated ELOS_FRONTEND_ORIGIN and normalises it', () => {
  const origins = parseAllowedOrigins({
    ELOS_FRONTEND_ORIGIN: ' https://ide.example.com/ , http://192.168.1.10:8080 ,, ',
  });
  assert.deepEqual(origins, [...BASE, 'https://ide.example.com', 'http://192.168.1.10:8080']);
});

test('parseAllowedOrigins ignores malformed entries and warns once each', () => {
  const warnings: string[] = [];
  const origins = parseAllowedOrigins({
    ELOS_FRONTEND_ORIGIN: 'http://ok.example.com,not-a-url,ftp://x.example.com,http://a.example.com/path',
  }, message => warnings.push(message));
  assert.deepEqual(origins, [...BASE, 'http://ok.example.com']);
  assert.equal(warnings.length, 3);
  assert.equal(warnings.every(w => !w.includes('http://ok.example.com')), true);
});

test('parseAllowedOrigins de-duplicates entries that repeat a base origin', () => {
  const origins = parseAllowedOrigins({ ELOS_FRONTEND_ORIGIN: `http://localhost:${FRONTEND_PORT}/` });
  assert.deepEqual(origins, BASE);
});

test('normalizeOrigin rejects paths, credentials, queries and odd schemes', () => {
  assert.equal(normalizeOrigin('http://localhost:3105'), 'http://localhost:3105');
  assert.equal(normalizeOrigin('http://LOCALHOST:3105/'), 'http://localhost:3105');
  assert.equal(normalizeOrigin('http://user:pw@localhost:3105'), null);
  assert.equal(normalizeOrigin('http://localhost:3105/app'), null);
  assert.equal(normalizeOrigin('http://localhost:3105?q=1'), null);
  assert.equal(normalizeOrigin('file:///etc/passwd'), null);
  assert.equal(normalizeOrigin(''), null);
});

test('isOriginAllowed matches the allow-list exactly', () => {
  assert.equal(isOriginAllowed('http://localhost:3105', BASE), true);
  assert.equal(isOriginAllowed('http://127.0.0.1:3105', BASE), true);
  // No Origin header: same-origin XHR through the Vite proxy and socket.io
  // polling. The session token is still required everywhere but bootstrap.
  assert.equal(isOriginAllowed(undefined, BASE), true);
  // The attack this whole change exists to stop.
  assert.equal(isOriginAllowed('http://localhost:9999', BASE), false);
  assert.equal(isOriginAllowed('http://127.0.0.1:5173', BASE), false);
  assert.equal(isOriginAllowed('http://localhost:5173', BASE), false);
  assert.equal(isOriginAllowed('http://evil.com', BASE), false);
  assert.equal(isOriginAllowed('http://localhost:3105.evil.com', BASE), false);
  assert.equal(isOriginAllowed('https://localhost:3105', BASE), false);
  assert.equal(isOriginAllowed('null', BASE), false);
});

test('isLoopbackAddress recognises every local form the socket can report', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('[::1]'), true);
  assert.equal(isLoopbackAddress('::1%lo0'), true);
  assert.equal(isLoopbackAddress('127.0.0.53'), true);
  assert.equal(isLoopbackAddress('192.168.1.5'), false);
  assert.equal(isLoopbackAddress('10.0.0.4'), false);
  assert.equal(isLoopbackAddress('::2'), false);
  assert.equal(isLoopbackAddress('127.0.0.999'), false);
  assert.equal(isLoopbackAddress(undefined), false);
  assert.equal(isLoopbackAddress(''), false);
});

test('evaluateBootstrapRequest allows the legitimate dev page', () => {
  assert.deepEqual(evaluateBootstrapRequest({
    remoteAddress: '::ffff:127.0.0.1',
    origin: 'http://localhost:3105',
    secFetchSite: 'same-origin',
    allowedOrigins: BASE,
  }), { allowed: true });
});

test('evaluateBootstrapRequest allows a direct address-bar hit (no Origin)', () => {
  assert.deepEqual(evaluateBootstrapRequest({
    remoteAddress: '127.0.0.1',
    secFetchSite: 'none',
    allowedOrigins: BASE,
  }), { allowed: true });
});

test('evaluateBootstrapRequest rejects the localhost:9999 token-theft attempt', () => {
  const decision = evaluateBootstrapRequest({
    remoteAddress: '127.0.0.1',
    origin: 'http://localhost:9999',
    secFetchSite: 'same-site',
    allowedOrigins: BASE,
  });
  assert.equal(decision.allowed, false);
});

test('evaluateBootstrapRequest rejects cross-site fetch metadata', () => {
  const decision = evaluateBootstrapRequest({
    remoteAddress: '127.0.0.1',
    origin: 'https://evil.com',
    secFetchSite: 'cross-site',
    allowedOrigins: BASE,
  });
  assert.equal(decision.allowed, false);
});

test('evaluateBootstrapRequest rejects a disallowed origin even without fetch metadata', () => {
  const decision = evaluateBootstrapRequest({
    remoteAddress: '127.0.0.1',
    origin: 'http://localhost:9999',
    allowedOrigins: BASE,
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.reason.includes('origin'), true);
});

test('evaluateBootstrapRequest rejects a non-loopback peer', () => {
  const decision = evaluateBootstrapRequest({
    remoteAddress: '192.168.1.5',
    secFetchSite: 'none',
    allowedOrigins: BASE,
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.reason.includes('loopback'), true);
});

test('ELOS_TRUST_REMOTE_BOOTSTRAP lifts only the loopback-peer requirement', () => {
  assert.deepEqual(evaluateBootstrapRequest({
    remoteAddress: '192.168.1.5',
    origin: 'http://192.168.1.10:8080',
    secFetchSite: 'same-origin',
    allowedOrigins: [...BASE, 'http://192.168.1.10:8080'],
    trustRemote: true,
  }), { allowed: true });
  // Still not a free pass: the origin must be allow-listed.
  assert.equal(evaluateBootstrapRequest({
    remoteAddress: '192.168.1.5',
    origin: 'http://evil.com',
    allowedOrigins: BASE,
    trustRemote: true,
  }).allowed, false);
});

test('isTruthyEnv treats the usual "off" spellings as false', () => {
  assert.equal(isTruthyEnv('1'), true);
  assert.equal(isTruthyEnv('true'), true);
  assert.equal(isTruthyEnv('yes'), true);
  assert.equal(isTruthyEnv(undefined), false);
  assert.equal(isTruthyEnv(''), false);
  assert.equal(isTruthyEnv('0'), false);
  assert.equal(isTruthyEnv('false'), false);
  assert.equal(isTruthyEnv(' OFF '), false);
});

test('tokensMatch is exact and safe for wrong lengths and non-strings', () => {
  const token = 'a'.repeat(32);
  assert.equal(tokensMatch(token, token), true);
  assert.equal(tokensMatch('a'.repeat(31), token), false);
  assert.equal(tokensMatch('a'.repeat(33), token), false);
  assert.equal(tokensMatch('b'.repeat(32), token), false);
  assert.equal(tokensMatch('', token), false);
  assert.equal(tokensMatch(undefined, token), false);
  assert.equal(tokensMatch(['x'], token), false);
  assert.equal(tokensMatch(token, ''), false);
});

test('rejection logger fires once per distinct reason+origin pair', () => {
  const lines: string[] = [];
  const log = createBootstrapRejectionLogger(message => lines.push(message));
  log('origin not allow-listed', 'http://localhost:9999');
  log('origin not allow-listed', 'http://localhost:9999');
  log('sec-fetch-site same-site', 'http://localhost:9999');
  log('origin not allow-listed', undefined);
  assert.equal(lines.length, 3);
});

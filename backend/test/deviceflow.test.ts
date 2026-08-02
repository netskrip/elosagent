import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceFlowAvailable, deviceFlowPoll, deviceFlowStart, type GitHubAuth } from '../src/github';

/**
 * Device Flow timing / race coverage.
 *
 * Everything here is offline: fetch, the clock and connectGitHub are injected, so
 * no GitHub credentials and no network are involved. Credentialed end-to-end
 * checking stays a user task (MULAI.md §7.5).
 */

const CLIENT_ENV = 'ELOS_GITHUB_CLIENT_ID';
process.env[CLIENT_ENV] = 'test-client-id';

const DEVICE_CODE = 'dc_SUPER_SECRET_DEVICE_CODE';

type Reply = { ok?: boolean; status?: number; body: unknown };

function fakeFetch(replies: Reply[]) {
  const calls: { url: string; body: string }[] = [];
  const queue = [...replies];
  const fn = (async (url: unknown, init: any) => {
    calls.push({ url: String(url), body: String(init?.body ?? '') });
    const next = queue.shift();
    if (!next) throw new Error('unexpected extra request to GitHub');
    return {
      ok: next.ok ?? true,
      status: next.status ?? 200,
      json: async () => next.body,
    };
  }) as unknown as typeof fetch;
  return { fn, calls };
}

function clock(start = 1_700_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

const startBody = (over: Record<string, unknown> = {}) => ({
  device_code: DEVICE_CODE,
  user_code: 'ABCD-1234',
  verification_uri: 'https://github.com/login/device',
  interval: 5,
  expires_in: 900,
  ...over,
});

const fakeAuth = (token: string): GitHubAuth => ({
  token,
  authKind: 'pat-classic',
  username: 'octocat',
  avatar: null,
  scopes: ['repo'],
  connectedAt: 1,
});

test('deviceFlowAvailable follows the configured OAuth client id', () => {
  assert.equal(deviceFlowAvailable(), true);
  const saved = process.env[CLIENT_ENV];
  const savedAlt = process.env.GITHUB_CLIENT_ID;
  delete process.env[CLIENT_ENV];
  delete process.env.GITHUB_CLIENT_ID;
  try {
    assert.equal(deviceFlowAvailable(), false);
  } finally {
    process.env[CLIENT_ENV] = saved;
    if (savedAlt !== undefined) process.env.GITHUB_CLIENT_ID = savedAlt;
  }
});

test('deviceFlowStart normalises interval/expiry and never returns the device code', async () => {
  const c = clock();
  const net = fakeFetch([{ body: startBody({ interval: undefined, expires_in: undefined }) }]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });

  assert.equal(started.interval, 5, 'missing interval falls back to 5s');
  assert.equal(started.expiresIn, 900, 'missing expiry falls back to 900s');
  assert.equal(started.userCode, 'ABCD-1234');
  assert.ok(started.flowId.length > 0);

  // Hard rule (MULAI.md §0): the device code must never travel to the browser.
  assert.ok(
    !JSON.stringify(started).includes(DEVICE_CODE),
    'device code must not be part of the start response',
  );
  assert.ok(net.calls[0].body.includes('client_id=test-client-id'));
});

test('deviceFlowStart clamps a hostile or nonsensical interval to at least one second', async () => {
  const c = clock();
  const net = fakeFetch([{ body: startBody({ interval: -30 }) }]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  assert.equal(started.interval, 1);
});

test('deviceFlowStart reports the GitHub error description', async () => {
  const c = clock();
  const net = fakeFetch([{ ok: false, status: 401, body: { error_description: 'client is unknown' } }]);
  await assert.rejects(
    () => deviceFlowStart({ fetchFn: net.fn, now: c.now }),
    /client is unknown/,
  );
});

test('deviceFlowPoll rejects an empty, unknown or stale flow id', async () => {
  const c = clock();
  const net = fakeFetch([{ body: startBody() }]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });

  await assert.rejects(() => deviceFlowPoll('', { fetchFn: net.fn, now: c.now }), /flowId required/);
  await assert.rejects(
    () => deviceFlowPoll(`${started.flowId}-other`, { fetchFn: net.fn, now: c.now }),
    /stale or no longer active/,
  );
});

test('deviceFlowPoll honours the interval and does not contact GitHub while throttled', async () => {
  const c = clock();
  const net = fakeFetch([{ body: startBody({ interval: 5 }) }]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });

  const early = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(early.status, 'pending');
  assert.equal(early.retryAfter, 5);
  assert.equal(net.calls.length, 1, 'throttled poll must stay local');

  c.advance(4_000);
  const stillEarly = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(stillEarly.retryAfter, 1);
  assert.equal(net.calls.length, 1);
});

test('deviceFlowPoll returns pending once GitHub reports authorization_pending', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { error: 'authorization_pending' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  const result = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(result.status, 'pending');
  assert.equal(result.interval, 5);
  assert.equal(net.calls.length, 2);
  assert.ok(net.calls[1].body.includes('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code'));
});

test('slow_down widens the interval by five seconds and defers the next request', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody({ interval: 5 }) },
    { body: { error: 'slow_down' } },
    { body: { error: 'slow_down' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });

  c.advance(5_000);
  const first = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(first.status, 'pending');
  assert.equal(first.interval, 10, '5s + 5s');

  // The widened interval must actually be enforced locally.
  const throttled = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(throttled.retryAfter, 10);
  assert.equal(net.calls.length, 2, 'no request may go out during the back-off');

  c.advance(10_000);
  const second = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(second.interval, 15, 'repeated slow_down compounds');
  assert.equal(net.calls.length, 3);
});

test('concurrent polls reserve the slot so only one request reaches GitHub', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { error: 'authorization_pending' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  const [a, b] = await Promise.all([
    deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now }),
    deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now }),
  ]);

  assert.equal(net.calls.length, 2, 'one start + exactly one poll');
  assert.deepEqual([a.status, b.status], ['pending', 'pending']);
  // Exactly one of the two was served from the local throttle.
  const throttled = [a, b].filter((r) => typeof r.retryAfter === 'number');
  assert.equal(throttled.length, 1);
});

test('access_denied ends the flow and clears the session', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { error: 'access_denied' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  const denied = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(denied.status, 'denied');
  await assert.rejects(
    () => deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now }),
    /stale or no longer active/,
  );
});

test('expired_token ends the flow and clears the session', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { error: 'expired_token' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  const expired = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(expired.status, 'expired');
  await assert.rejects(
    () => deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now }),
    /stale or no longer active/,
  );
});

test('a flow past its expiry window expires locally without contacting GitHub', async () => {
  const c = clock();
  const net = fakeFetch([{ body: startBody({ expires_in: 900 }) }]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });

  c.advance(900_000);
  const result = await deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now });
  assert.equal(result.status, 'expired');
  assert.equal(net.calls.length, 1, 'expiry is decided locally');
});

test('an authorized poll returns the public auth shape and no raw token', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { access_token: 'gho_REAL_SECRET_TOKEN' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  let handed = '';
  const result = await deviceFlowPoll(started.flowId, {
    fetchFn: net.fn,
    now: c.now,
    connect: async (token) => { handed = token; return fakeAuth(token); },
  });

  assert.equal(result.status, 'authorized');
  assert.equal(handed, 'gho_REAL_SECRET_TOKEN', 'the token still reaches connect()');
  assert.equal(result.auth?.username, 'octocat');
  assert.ok(!('token' in (result.auth as object)), 'token key must be stripped');
  assert.ok(
    !JSON.stringify(result).includes('gho_REAL_SECRET_TOKEN'),
    'no serialized form of the reply may carry the token',
  );
});

test('a failed connect keeps the session so the granted authorization can be retried', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { body: { access_token: 'gho_REAL_SECRET_TOKEN' } },
    { body: { access_token: 'gho_REAL_SECRET_TOKEN' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  await assert.rejects(
    () => deviceFlowPoll(started.flowId, {
      fetchFn: net.fn,
      now: c.now,
      connect: async () => { throw new Error('network blip while identifying the user'); },
    }),
    /network blip/,
  );

  // The flow must still be alive; otherwise the user has to restart authorization.
  c.advance(5_000);
  const retry = await deviceFlowPoll(started.flowId, {
    fetchFn: net.fn,
    now: c.now,
    connect: async (token) => fakeAuth(token),
  });
  assert.equal(retry.status, 'authorized');
});

test('an unrecognised polling error surfaces a message without leaking the device code', async () => {
  const c = clock();
  const net = fakeFetch([
    { body: startBody() },
    { ok: false, status: 500, body: { error: 'unsupported_grant_type', error_description: 'bad grant' } },
  ]);
  const started = await deviceFlowStart({ fetchFn: net.fn, now: c.now });
  c.advance(5_000);

  await assert.rejects(
    () => deviceFlowPoll(started.flowId, { fetchFn: net.fn, now: c.now }),
    (err: Error) => {
      assert.match(err.message, /bad grant/);
      assert.ok(!err.message.includes(DEVICE_CODE), 'device code must not appear in errors');
      return true;
    },
  );
});

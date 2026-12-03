import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { createRelay } from '../server.mjs';

const host = { name: 'Host', provider: 'codex', branch: 'main' };
const guest = { name: 'Guest', provider: 'claude', branch: 'topic' };
const repository = { id: 42, full_name: 'Owner/Repo', permissions: { push: true } };
const user = { id: 7, login: 'octocat' };

async function fixture(context, { mock, limits } = {}) {
  let time = 1_000_000;
  const calls = [];
  const server = createRelay({
    now: () => time,
    limits,
    githubFetch: async (url, options) => {
      calls.push({ url, options });
      const path = new URL(url).pathname.toLowerCase();
      const token = options.headers.Authorization;
      const special = await mock?.(path, token);
      if (special) return special;
      if (path === '/user') {
        if (token === 'Bearer invalid') return new Response(null, { status: 401 });
        return Response.json(user);
      }
      if (path === '/repos/owner/repo' || path === '/repositories/42') {
        return Response.json(token === 'Bearer reader'
          ? { ...repository, permissions: { push: false } } : repository);
      }
      if (path === '/repos/owner/other') {
        return Response.json({ ...repository, id: 43, full_name: 'Owner/Other' });
      }
      return new Response(null, { status: 404 });
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  async function call(path, token, body, options = {}) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      ...options,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...options.headers,
      },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, data: text ? JSON.parse(text) : null };
  }

  return {
    origin, call, calls,
    advance: (ms) => { time += ms; },
    create: (token = 'host-token', repo = 'owner/repo', info = host) => call('/rooms', token, { repo, host: info }),
    join: (invite, token = 'guest-token', repo = 'owner/repo', info = guest) =>
      call('/rooms/join', token, { invite, repo, guest: info }),
  };
}

test('admits both participants and projects messages from each participant’s perspective', async (context) => {
  const relay = await fixture(context);
  const created = await relay.create('host-token', 'owner/repo', { ...host, privateField: 'ignored' });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { id, token, invite, repo } = created.data;
  assert.deepEqual(Object.keys(created.data).sort(), ['id', 'invite', 'repo', 'token']);
  assert.equal(repo, 'Owner/Repo');
  assert.match(id, /^[\w-]{22}$/);
  assert.match(invite, /^ri_[\w-]{43}$/);
  assert.match(token, /^rt_[\w-]{43}$/);
  const path = `/rooms/${id}`;
  assert.deepEqual((await relay.call(path, token)).data, { online: false, peer: null, messages: [] });

  const joined = await relay.join(invite);
  assert.equal(joined.status, 200);
  const guestToken = joined.data.token;
  assert.notEqual(guestToken, token);
  assert.deepEqual(joined.data, { id, token: guestToken, repo });
  assert.deepEqual(relay.calls.map(({ url, options }) => [url, options.headers.Authorization]), [
    ['https://api.github.com/user', 'Bearer host-token'],
    ['https://api.github.com/repos/owner/repo', 'Bearer host-token'],
    ['https://api.github.com/user', 'Bearer guest-token'],
    ['https://api.github.com/repos/owner/repo', 'Bearer guest-token'],
  ]);
  assert.ok(relay.calls.every((call) => !JSON.stringify(call).includes(invite)));

  const sent = await relay.call(path, token, { action: 'send', text: 'First\nline', role: 'peer', id: 'spoofed' });
  assert.equal(sent.status, 200);
  assert.equal(sent.data.online, true);
  assert.deepEqual(sent.data.peer, guest);
  const message = sent.data.messages[0];
  assert.match(message.id, /^[\w-]{22}$/);
  assert.deepEqual(message, { id: message.id, role: 'local', kind: 'message', text: 'First\nline', at: 1_000_000 });
  const replied = await relay.call(path, guestToken, { action: 'send', kind: 'reply', text: 'Reply' });
  assert.equal(replied.status, 200);
  assert.deepEqual(replied.data.peer, host);
  const reply = replied.data.messages[1];
  assert.deepEqual(replied.data.messages, [{ ...message, role: 'peer' }, {
    id: reply.id, role: 'local', kind: 'reply', text: 'Reply', at: 1_000_000,
  }]);
  assert.notEqual(reply.id, message.id);
  assert.deepEqual((await relay.call(path, token)).data.messages, [message, { ...reply, role: 'peer' }]);
  assert.equal(relay.calls.length, 4);
});

test('fails closed on GitHub authentication, push access, or repo ID mismatch without consuming the invite', async (context) => {
  const relay = await fixture(context, { mock: (path) => {
    if (path === '/repos/owner/missing-push') return Response.json({ id: 42, full_name: 'Owner/Repo' });
    if (path === '/repos/owner/outage') return new Response(null, { status: 502 });
    if (path === '/repos/owner/same-name') return Response.json({ ...repository, id: 43 });
    if (path === '/repos/owner/old-name') return new Response(null, {
      status: 301, headers: { Location: 'https://api.github.com/repositories/42' },
    });
  } });
  assert.equal((await relay.create('invalid')).status, 401);
  assert.equal(relay.calls.length, 1);
  assert.equal((await relay.create('reader')).status, 403);
  assert.equal((await relay.create('host-token', 'owner/missing-push')).status, 403);
  assert.equal((await relay.create('host-token', 'owner/not-visible')).status, 403);
  assert.equal((await relay.create('host-token', 'owner/outage')).status, 503);
  const { data: { invite } } = await relay.create();
  assert.equal((await relay.join(invite, 'invalid')).status, 401);
  assert.equal((await relay.join(invite, 'reader')).status, 403);
  assert.equal((await relay.join(invite, 'guest-token', 'owner/same-name')).data.error, 'repository_mismatch');
  const joined = await relay.join(invite, 'guest-token', 'owner/old-name');
  assert.equal(joined.status, 200);
  assert.equal(joined.data.repo, 'Owner/Repo');
  const before = relay.calls.length;
  assert.equal((await relay.join(invite)).status, 404);
  assert.equal(relay.calls.length, before);
});

test('does not follow off-origin GitHub redirects or forward GitHub error details', async (context) => {
  const relay = await fixture(context, { mock: (path) => {
    if (path === '/repos/owner/repo') return new Response('upstream detail', {
      status: 301, headers: { Location: 'https://example.com/repositories/42' },
    });
  } });
  const response = await relay.create();
  assert.equal(response.status, 503);
  assert.deepEqual(response.data, { error: 'github_unavailable' });
  assert.equal(relay.calls.length, 2);
  assert.ok(relay.calls.every(({ options }) => options.redirect === 'manual'));
});

test('binds an optional invitee to the verified login, case-insensitively', async (context) => {
  const relay = await fixture(context, { mock: (path, token) => {
    if (path !== '/user') return;
    if (token === 'Bearer unintended') return Response.json({ id: 9, login: 'another-user' });
    if (token === 'Bearer intended') return Response.json({ id: 10, login: 'Team-Member_Octo' });
  } });
  for (const fields of [
    { host, invitee: 'team-member_octo' },
    { host: { ...host, invitee: 'TEAM-member_OCTO' } },
  ]) {
    const created = await relay.call('/rooms', 'host-token', { repo: 'owner/repo', ...fields });
    assert.equal(created.status, 201);
    const { id, invite } = created.data;
    const denied = await relay.join(invite, 'unintended', 'owner/repo', { ...guest, name: 'Team-Member_Octo' });
    assert.equal(denied.status, 403);
    assert.deepEqual(denied.data, { error: 'invitee_mismatch' });
    const joined = await relay.join(invite, 'intended');
    assert.equal(joined.status, 200);
    const view = await relay.call(`/rooms/${id}`, joined.data.token);
    assert.deepEqual(view.data.peer, host);
  }
  const before = relay.calls.length;
  for (const fields of [{ host, invitee: null }, { host: { ...host, invitee: '' } },
    { host: { ...host, invitee: 'one' }, invitee: 'two' }]) {
    assert.equal((await relay.call('/rooms', 'host-token', { repo: 'owner/repo', ...fields })).status, 400);
  }
  assert.equal(relay.calls.length, before);
});

test('only one simultaneous join can consume an invite', { timeout: 5000 }, async (context) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let arrivals = 0;
  const relay = await fixture(context, { mock: async (path, token) => {
    if (path === '/repos/owner/repo' && token.startsWith('Bearer guest')) {
      if (++arrivals === 2) entered.resolve();
      await release.promise;
    }
  } });
  const { data: { invite } } = await relay.create();
  const joins = [relay.join(invite, 'guest-one'), relay.join(invite, 'guest-two')];
  await entered.promise;
  release.resolve();
  const results = await Promise.all(joins);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 404]);
});

test('rejects an invite that expires while GitHub verification is pending', { timeout: 5000 }, async (context) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const relay = await fixture(context, {
    limits: { inviteTtlMs: 100 },
    mock: async (path, token) => {
      if (path === '/repos/owner/repo' && token === 'Bearer guest-token') {
        entered.resolve();
        await release.promise;
      }
    },
  });
  const { data: first } = await relay.create();
  const joining = relay.join(first.invite);
  await entered.promise;
  relay.advance(100);
  release.resolve();
  assert.equal((await joining).status, 404);
  const view = await relay.call(`/rooms/${first.id}`, first.token);
  assert.equal(view.data.peer, null);
});

test('scopes credentials to their room; either participant can close the room', async (context) => {
  const relay = await fixture(context);
  const { data: first } = await relay.create();
  const { data: second } = await relay.create();
  const { data: joined } = await relay.join(first.invite);
  const path = `/rooms/${first.id}`;
  for (const token of [undefined, second.token, first.invite, 'host-token', 'guest-token']) {
    assert.equal((await relay.call(path, token)).status, 401);
  }
  assert.equal((await relay.call(`/rooms/${second.id}`, joined.token, { action: 'leave' })).status, 401);
  const calls = relay.calls.length;
  assert.equal((await relay.create(first.token)).status, 401);
  assert.equal((await relay.create(first.invite)).status, 401);
  assert.equal(relay.calls.length, calls);
  const left = await relay.call(path, joined.token, { action: 'leave' });
  assert.equal(left.status, 204);
  assert.equal(left.data, null);
  assert.equal((await relay.call(path, first.token)).status, 404);
  assert.equal((await relay.call(path, joined.token)).status, 404);
  assert.equal((await relay.call(`/rooms/${second.id}`, second.token, { action: 'leave' })).status, 204);
  assert.equal((await relay.join(second.invite)).status, 404);
});

test('bounds the ring, tracks peer activity, and expires rooms and invites independently', async (context) => {
  const relay = await fixture(context, {
    limits: { onlineMs: 100, roomTtlMs: 1000, idleTtlMs: 400, inviteTtlMs: 200, maxMessages: 2 },
  });
  const { data: first } = await relay.create();
  const { data: joined } = await relay.join(first.invite);
  const path = `/rooms/${first.id}`;
  for (const text of ['first', 'second', 'third', 'fourth', 'fifth']) {
    assert.equal((await relay.call(path, first.token, { action: 'send', text })).status, 200);
  }
  relay.advance(100);
  const offline = await relay.call(path, first.token);
  assert.equal(offline.data.online, false);
  assert.deepEqual(offline.data.peer, guest);
  const guestView = await relay.call(path, joined.token);
  assert.deepEqual(guestView.data.messages.map(({ text, role }) => [text, role]), [['fourth', 'peer'], ['fifth', 'peer']]);
  assert.equal((await relay.call(path, first.token)).data.online, true);
  const { data: waiting } = await relay.create();
  relay.advance(200);
  assert.equal((await relay.join(waiting.invite)).status, 404);
  assert.equal((await relay.call(`/rooms/${waiting.id}`, waiting.token)).status, 200);
  assert.equal((await relay.call(path, first.token)).status, 200);
  relay.advance(399);
  assert.equal((await relay.call(path, first.token)).status, 200);
  relay.advance(301);
  assert.equal((await relay.call(path, first.token)).status, 404);
  assert.equal((await relay.call(`/rooms/${waiting.id}`, waiting.token)).status, 404);
});

test('enforces admission, room, poll and send limits independently', async (context) => {
  const relay = await fixture(context, {
    limits: { maxRooms: 1, admissionsPerMinute: 3, pollsPerMinute: 1, sendsPerMinute: 1 },
  });
  const { data: first } = await relay.create();
  assert.equal((await relay.create()).status, 503);
  assert.equal((await relay.join(first.invite)).status, 200);
  assert.equal((await relay.create()).status, 429);
  const path = `/rooms/${first.id}`;
  assert.equal((await relay.call(path, first.token)).status, 200);
  assert.equal((await relay.call(path, first.token)).status, 429);
  assert.equal((await relay.call(path, first.token, { action: 'send', text: 'once' })).status, 200);
  assert.equal((await relay.call(path, first.token, { action: 'send', text: 'twice' })).status, 429);
  relay.advance(60_000);
  assert.equal((await relay.call(path, first.token)).status, 200);
  assert.equal((await relay.call(path, first.token, { action: 'leave' })).status, 204);
  assert.equal((await relay.create()).status, 201);
});

test('caps concurrent GitHub verification', { timeout: 5000 }, async (context) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const relay = await fixture(context, {
    limits: { maxAdmissionsInFlight: 1 },
    mock: async () => {
      entered.resolve();
      await release.promise;
    },
  });
  const first = relay.create();
  await entered.promise;
  try {
    assert.equal((await relay.create()).status, 503);
    assert.equal(relay.calls.length, 1);
  } finally {
    release.resolve();
  }
  assert.equal((await first).status, 201);
});

test('rejects invalid routes, JSON bodies, repo paths and reserved message kinds', async (context) => {
  const relay = await fixture(context);
  assert.equal((await relay.call('/rooms?token=ignored', null, {})).status, 404);
  const wrongMethod = await relay.call('/rooms');
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal((await relay.call('/rooms', 'host-token', '{')).status, 400);
  assert.equal((await relay.call('/rooms', 'host-token', '[]')).status, 400);
  assert.equal((await relay.call('/rooms', 'host-token', {}, { headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await relay.create('host-token', 'owner/%2e%2e')).status, 400);
  assert.equal((await relay.create('host-token', 'owner/..')).status, 400);
  assert.equal((await relay.create('host-token', 'owner/repo', { ...host, branch: '' })).status, 400);
  assert.equal((await relay.call('/rooms', 'host-token', { excess: 'x'.repeat(33_000) })).status, 413);
  const chunkedStatus = await new Promise((resolve, reject) => {
    const upload = request(relay.origin + '/rooms', {
      method: 'POST', headers: { Authorization: 'Bearer host-token', 'Content-Type': 'application/json' },
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    upload.on('error', reject);
    upload.write('x'.repeat(20_000));
    upload.end('x'.repeat(20_000));
  });
  assert.equal(chunkedStatus, 413);
  assert.equal(relay.calls.length, 0);

  const { data: { id, token } } = await relay.create();
  const path = `/rooms/${id}`;
  for (const payload of [
    { action: 'send', text: '   ' },
    { action: 'send', kind: 'notice', text: 'system spoof' },
    { action: 'send', kind: null, text: 'invalid kind' },
    { action: 'send', text: '😀'.repeat(1025) },
    { action: 'execute', text: 'not supported' },
  ]) {
    assert.equal((await relay.call(path, token, payload)).status, 400);
  }
  assert.deepEqual((await relay.call(path, token)).data.messages, []);
});

test('carries structured multiplayer kinds within their own size caps and a per-room byte budget', async (context) => {
  const relay = await fixture(context, { limits: { maxRoomBytes: 30 * 1024 } });
  const { data: { id, token, invite } } = await relay.create();
  const { data: { token: guestToken } } = await relay.join(invite);
  const path = `/rooms/${id}`;
  for (const kind of ['request', 'decision', 'signal']) {
    assert.equal((await relay.call(path, token, { action: 'send', kind, text: `{"kind":"${kind}"}` })).status, 200, kind);
  }
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'request', text: 'p'.repeat(24 * 1024) })).status, 200);
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'request', text: 'p'.repeat(24 * 1024 + 1) })).status, 400);
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'decision', text: 'd'.repeat(4097) })).status, 400);
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'signal', text: 's'.repeat(1025) })).status, 400);
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'toString', text: 'x' })).status, 400);
  // A second large request pushes the room past its byte budget: oldest entries are evicted first.
  assert.equal((await relay.call(path, token, { action: 'send', kind: 'request', text: 'q'.repeat(20 * 1024) })).status, 200);
  const { data } = await relay.call(path, guestToken);
  const total = data.messages.reduce((sum, message) => sum + Buffer.byteLength(message.text), 0);
  assert.ok(total <= 30 * 1024, `room holds ${total} bytes`);
  assert.equal(data.messages.at(-1).text, 'q'.repeat(20 * 1024));
  assert.equal(data.messages.at(-1).role, 'peer');
  assert.ok(!data.messages.some((message) => message.text.startsWith('ppp')));
});

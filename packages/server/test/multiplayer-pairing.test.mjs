import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { createRelay } from '../../../relay/server.mjs';
import { registerMultiplayerApi } from '../dist/multiplayer.js';
import { DirectLink, isPrivateAddress } from '../dist/multiplayer-direct.js';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('timed out');
    await wait(100);
  }
}

/** Two "laptops": separate clones of one repo, separate GitHanger APIs, one mocked-GitHub relay. */
async function pair(context, env) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'githanger-mp-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const origin = path.join(root, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const clone = (name) => {
    const dir = path.join(root, name);
    execFileSync('git', ['clone', '-q', origin, dir]);
    git(dir, 'config', 'user.email', `${name}@example.test`);
    git(dir, 'config', 'user.name', name);
    git(dir, 'remote', 'set-url', 'origin', 'git@github.com:example/demo.git');
    return dir;
  };
  const seed = clone('seed');
  writeFileSync(path.join(seed, 'math.js'), 'export const add = (a, b) => a + b;\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'init');
  git(seed, 'remote', 'set-url', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  const hostDir = clone('host');
  const guestDir = clone('guest');

  const relay = createRelay({ githubFetch: async (url, options) => {
    const guest = options.headers.Authorization === 'Bearer guest-token';
    if (new URL(url).pathname === '/user') return Response.json({ id: guest ? 2 : 1, login: guest ? 'guest' : 'host' });
    return Response.json({ id: 42, full_name: 'example/demo', permissions: { push: true } });
  } });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const saved = Object.fromEntries(['GITHANGER_RELAY_URL', 'GITHANGER_GITHUB_TOKEN', 'GITHANGER_DIRECT', 'GITHANGER_DIRECT_ALLOW_LOOPBACK'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { GITHANGER_RELAY_URL: `http://127.0.0.1:${relay.address().port}`, ...env });

  const webOrigin = 'http://127.0.0.1:5173';
  const apps = [];
  async function local(name, provider, dir) {
    const db = new Database(':memory:');
    const app = Fastify();
    apps.push([app, db]);
    db.exec('CREATE TABLE sessions (id TEXT, repoPath TEXT, name TEXT, provider TEXT, branch TEXT, worktreePath TEXT)');
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run(name, dir, name, provider, 'main', dir);
    await registerMultiplayerApi(app, db, new Set([webOrigin]));
    const headers = { host: '127.0.0.1:4545', origin: webOrigin };
    const send = async (payload) => app.inject({ method: 'POST', url: '/api/multiplayer', headers, payload });
    const get = async () => (await app.inject({ url: '/api/multiplayer', headers })).json().room;
    return { send, get, dir, selection: { repoPath: dir, sessionId: name } };
  }
  const host = await local('host-agent', 'codex', hostDir);
  const guest = await local('guest-agent', 'claude', guestDir);
  context.after(async () => {
    for (const side of [host, guest]) await side.send({ action: 'leave' }).catch(() => undefined);
    for (const [app, db] of apps) { await app.close(); db.close(); }
    await new Promise((resolve) => { relay.close(resolve); relay.closeAllConnections(); });
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  process.env.GITHANGER_GITHUB_TOKEN = 'host-token';
  const hosted = await host.send({ action: 'host', ...host.selection });
  assert.equal(hosted.statusCode, 200, hosted.body);
  process.env.GITHANGER_GITHUB_TOKEN = 'guest-token';
  const joined = await guest.send({ action: 'join', ...guest.selection, invite: hosted.json().room.invite });
  assert.equal(joined.statusCode, 200, joined.body);
  return { host, guest };
}

test('edits and commits need the owner’s explicit approval, bound to what they reviewed', async (context) => {
  const { host, guest } = await pair(context, { GITHANGER_DIRECT: '0' });

  // Guest proposes its own working change as an edit to the host's worktree.
  writeFileSync(path.join(guest.dir, 'math.js'), 'export const add = (a, b) => a + b;\nexport const mul = (a, b) => a * b;\n');
  const changes = await guest.send({ action: 'changes' });
  assert.deepEqual(changes.json().files.map((f) => f.path), ['math.js']);
  const proposed = await guest.send({ action: 'propose', type: 'edit', title: 'Add mul()' });
  assert.equal(proposed.statusCode, 200, proposed.body);
  assert.equal(proposed.json().room.requests[0].status, 'pending');

  const incoming = await until(async () => (await host.get()).requests.find((r) => r.direction === 'incoming'));
  assert.equal(incoming.title, 'Add mul()');
  assert.deepEqual(incoming.files, [{ path: 'math.js', add: 1, del: 0, change: 'modified' }]);
  assert.equal(incoming.patch, undefined, 'raw patch is not echoed to the UI');
  assert.equal(readFileSync(path.join(host.dir, 'math.js'), 'utf8').includes('mul'), false, 'nothing applied before approval');

  const approved = await host.send({ action: 'decide', requestId: incoming.id, decision: 'approve' });
  assert.equal(approved.statusCode, 200, approved.body);
  assert.ok(readFileSync(path.join(host.dir, 'math.js'), 'utf8').includes('mul'));
  assert.equal(git(host.dir, 'diff', '--cached', '--name-only'), 'math.js', 'applied edit is staged');
  assert.equal((await host.send({ action: 'decide', requestId: incoming.id, decision: 'approve' })).statusCode, 409, 'never applied twice');
  await until(async () => (await guest.get()).requests.find((r) => r.id === incoming.id && r.status === 'approved'));

  // Commit: the approval is bound to the staged tree the owner reviewed.
  await guest.send({ action: 'propose', type: 'commit', message: 'Add mul() helper' });
  const commitRequest = await until(async () => (await host.get()).requests.find((r) => r.type === 'commit' && r.status === 'pending'));
  assert.ok(commitRequest.review.tree);
  assert.deepEqual(commitRequest.review.files.map((f) => f.path), ['math.js']);
  assert.equal((await host.send({ action: 'decide', requestId: commitRequest.id, decision: 'approve' })).statusCode, 400, 'needs the reviewed tree');
  writeFileSync(path.join(host.dir, 'extra.txt'), 'staged after review\n');
  git(host.dir, 'add', 'extra.txt');
  const stale = await host.send({ action: 'decide', requestId: commitRequest.id, decision: 'approve', tree: commitRequest.review.tree });
  assert.equal(stale.statusCode, 409, stale.body);
  git(host.dir, 'rm', '-q', '--cached', 'extra.txt');
  const head = git(host.dir, 'rev-parse', 'HEAD');
  const committed = await host.send({ action: 'decide', requestId: commitRequest.id, decision: 'approve', tree: commitRequest.review.tree });
  assert.equal(committed.statusCode, 200, committed.body);
  assert.notEqual(git(host.dir, 'rev-parse', 'HEAD'), head);
  assert.match(git(host.dir, 'log', '-1', '--format=%B'), /^Add mul\(\) helper\n\nProposed-by: guest-agent \(GitHanger multiplayer\)/);
  assert.equal(git(host.dir, 'rev-parse', 'origin/main'), head, 'nothing pushed');
  const done = await until(async () => (await guest.get()).requests.find((r) => r.id === commitRequest.id && r.status === 'approved'));
  assert.match(done.commit, /^[0-9a-f]{40}$/);

  // Unsafe patches are refused automatically and never reach the approval queue.
  const evil = 'diff --git a/../outside.txt b/../outside.txt\nnew file mode 100644\n--- /dev/null\n+++ b/../outside.txt\n@@ -0,0 +1 @@\n+pwned\n';
  assert.equal((await guest.send({ action: 'propose', type: 'edit', title: 'escape', patch: evil })).statusCode, 400, 'proposer-side check');
  // Rejections are recorded and nothing changes.
  writeFileSync(path.join(guest.dir, 'math.js'), 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n');
  await guest.send({ action: 'propose', type: 'edit', title: 'Add sub()' });
  const second = await until(async () => (await host.get()).requests.find((r) => r.title === 'Add sub()'));
  await host.send({ action: 'decide', requestId: second.id, decision: 'reject' });
  assert.equal(readFileSync(path.join(host.dir, 'math.js'), 'utf8').includes('sub'), false);
  await until(async () => (await guest.get()).requests.find((r) => r.id === second.id && r.status === 'rejected'));
});

test('teammates on the same network switch to an encrypted direct link with matching codes', async (context) => {
  const { host, guest } = await pair(context, { GITHANGER_DIRECT: '1', GITHANGER_DIRECT_ALLOW_LOOPBACK: '1' });
  const [h, g] = await until(async () => {
    const [a, b] = [await host.get(), await guest.get()];
    return a.link.state === 'direct' && b.link.state === 'direct' ? [a, b] : null;
  }, 15_000);
  assert.match(h.link.code, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(h.link.code, g.link.code);

  assert.equal((await guest.send({ action: 'send', text: 'over the LAN' })).statusCode, 200);
  const received = await until(async () => (await host.get()).messages.find((m) => m.text === 'over the LAN'));
  assert.equal(received.via, 'direct');
  assert.equal(received.role, 'peer');
  // Proposals travel directly too, and still need approval.
  writeFileSync(path.join(guest.dir, 'math.js'), 'export const add = (a, b) => a + b;\n// direct\n');
  await guest.send({ action: 'propose', type: 'edit', title: 'Direct edit' });
  const request = await until(async () => (await host.get()).requests.find((r) => r.title === 'Direct edit'));
  assert.equal(request.via, 'direct');
  assert.equal(request.status, 'pending');
});

test('the direct listener only accepts the peer whose key came through the relay', async () => {
  assert.equal(isPrivateAddress('192.168.1.20', false), true);
  assert.equal(isPrivateAddress('172.20.0.5', false), true);
  assert.equal(isPrivateAddress('8.8.8.8', false), false);
  assert.equal(isPrivateAddress('127.0.0.1', false), false);
  assert.equal(isPrivateAddress('::ffff:10.0.0.4', false), true);

  const received = [];
  const make = (role, roomId = 'r'.repeat(22)) => new DirectLink({
    role, roomId, enabled: true, allowLoopback: true, port: 0,
    onMessage: (message) => received.push(message), onChange: () => undefined, requestSignal: () => undefined,
  });
  const host = make('host');
  const guest = make('guest');
  const intruder = make('guest');
  try {
    const hostSignal = await host.start();
    host.acceptSignal(await guest.start()); // the host only trusts the relay-signalled guest key
    intruder.acceptSignal(hostSignal);      // an intruder learns the host's public key and address
    await until(() => intruder.status.state === 'unreachable', 8000);
    assert.notEqual(host.status.state, 'direct');

    // Raw junk on the port is dropped too.
    const port = hostSignal.candidates.find((c) => c.host === '127.0.0.1').port;
    const junk = net.connect({ host: '127.0.0.1', port });
    junk.resume(); // read (and discard) the challenge so the server's close is observed
    await once(junk, 'connect');
    junk.write(Buffer.from('00000040' + '00'.repeat(64), 'hex'));
    await once(junk, 'close');

    guest.acceptSignal(hostSignal);
    await until(() => host.status.state === 'direct' && guest.status.state === 'direct');
    assert.equal(host.status.code, guest.status.code);
    assert.notEqual(intruder.status.code, host.status.code);
    assert.ok(guest.send({ id: 'd_test1', kind: 'message', text: 'hi', at: 1 }));
    await until(() => received.find((m) => m.id === 'd_test1'));
  } finally {
    host.close(); guest.close(); intruder.close();
  }
});

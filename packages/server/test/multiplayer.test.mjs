import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { createRelay } from '../../../relay/server.mjs';
import { registerMultiplayerApi } from '../dist/multiplayer.js';

test('two local instances pair tracked worktrees and exchange explicitly shared messages', async (context) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'githanger-pair-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '-b', 'main', directory]);
  execFileSync('git', ['-C', directory, 'remote', 'add', 'origin', 'git@github.com:example/demo.git']);

  const relay = createRelay({ githubFetch: async (url, options) => {
    const guest = options.headers.Authorization === 'Bearer guest-token';
    if (new URL(url).pathname === '/user') return Response.json({ id: guest ? 2 : 1, login: guest ? 'guest' : 'host' });
    return Response.json({ id: 42, full_name: 'Example/Demo', permissions: { push: true } });
  } });
  context.after(() => new Promise((resolve) => { relay.close(resolve); relay.closeAllConnections(); }));
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const previous = { relay: process.env.GITHANGER_RELAY_URL, token: process.env.GITHANGER_GITHUB_TOKEN };
  context.after(() => {
    for (const [key, value] of [['GITHANGER_RELAY_URL', previous.relay], ['GITHANGER_GITHUB_TOKEN', previous.token], ['GITHANGER_DIRECT', undefined]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GITHANGER_RELAY_URL = `http://127.0.0.1:${relay.address().port}`;
  process.env.GITHANGER_DIRECT = '0'; // this test covers the relay path; direct links have their own test

  const origin = 'http://127.0.0.1:5173';
  const url = '/api/multiplayer';
  async function local(name, provider) {
    const db = new Database(':memory:');
    const app = Fastify();
    context.after(async () => { await app.close(); db.close(); });
    db.exec('CREATE TABLE sessions (id TEXT, repoPath TEXT, name TEXT, provider TEXT, branch TEXT, worktreePath TEXT)');
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run(name, directory, name, provider, 'main', directory);
    await registerMultiplayerApi(app, db, new Set([origin]));
    function send(payload) {
      return app.inject({ method: 'POST', url, headers: { host: '127.0.0.1:4545', origin }, payload });
    }
    function get() { return app.inject({ url, headers: { host: '127.0.0.1:4545', origin } }); }
    return { app, send, get, selection: { repoPath: directory, sessionId: name } };
  }

  const host = await local('Host worktree', 'codex');
  const guest = await local('Guest worktree', 'claude');
  assert.equal((await host.app.inject({ url, headers: { host: '127.0.0.1:4545', origin: 'https://example.invalid' } })).statusCode, 403);
  assert.equal((await host.app.inject({ url, headers: { host: 'example.invalid:4545' } })).statusCode, 403);
  assert.equal((await host.get()).json().room, null);

  process.env.GITHANGER_GITHUB_TOKEN = 'host-token';
  const hosted = await host.send({ action: 'host', ...host.selection, invitee: 'guest' });
  assert.equal(hosted.statusCode, 200, hosted.body);
  const { invite, token, worktreePath } = hosted.json().room;
  assert.ok(invite);
  assert.equal(token, undefined);
  assert.equal(worktreePath, undefined);
  assert.equal(hosted.headers['cache-control'], 'no-store');

  process.env.GITHANGER_GITHUB_TOKEN = 'guest-token';
  const joined = await guest.send({ action: 'join', ...guest.selection, invite });
  assert.equal(joined.statusCode, 200, joined.body);
  assert.equal(joined.json().room.peer.provider, 'codex');
  assert.equal((await host.get()).json().room.invite, undefined);

  assert.equal((await host.send({ action: 'send', text: 'Ready to review?' })).statusCode, 200);
  const first = (await guest.get()).json().room.messages.find((message) => message.text === 'Ready to review?');
  assert.equal(first.role, 'peer');
  assert.equal((await guest.send({ action: 'draft', messageId: first.id })).statusCode, 400);
  assert.equal((await guest.send({ action: 'send', kind: 'reply', text: 'Ready.' })).statusCode, 200);
  const reply = (await host.get()).json().room.messages.find((message) => message.text === 'Ready.');
  assert.equal(reply.role, 'peer');
  assert.equal(reply.kind, 'reply');
  assert.equal((await host.send({ action: 'leave' })).json().room, null);
  assert.equal((await guest.get()).json().room, null);
});

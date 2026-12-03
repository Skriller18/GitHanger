import { isUtf8 } from 'node:buffer';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const GITHUB = 'https://api.github.com';
const REPO = /^[a-z\d][a-z\d_-]{0,38}\/(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i;
const LOGIN = /^[a-z\d]+(?:-[a-z\d]+)*(?:_[a-z\d]+)?$/i;
const ROOM_PATH = /^\/rooms\/([\w-]{22})$/;
const ROOM_TOKEN = /^rt_[\w-]{43}$/;
const INVITE = /^ri_[\w-]{43}$/;
const MAX_BODY = 32 * 1024;
const MAX_TEXT = 4096;
// Structured multiplayer payloads (JSON in `text`). `request` carries a proposed
// patch or commit message, so it gets a larger cap; the rest stay small.
// `notice` stays reserved for the relay itself.
const KIND_LIMITS = { message: MAX_TEXT, reply: MAX_TEXT, decision: MAX_TEXT, signal: 1024, request: 24 * 1024 };
const MINUTE = 60_000;
const secret = (prefix, length = 32) => prefix + randomBytes(length).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest();

const DEFAULTS = {
  roomTtlMs: 4 * 60 * MINUTE,
  idleTtlMs: 10 * MINUTE,
  inviteTtlMs: 10 * MINUTE,
  onlineMs: 30_000,
  maxRooms: 128,
  maxMessages: 64,
  maxAdmissionsInFlight: 16,
  admissionsPerMinute: 30,
  pollsPerMinute: 120,
  sendsPerMinute: 30,
  maxRoomBytes: 256 * 1024,
};

class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

const badRequest = () => new HttpError(400, 'invalid_request');
const unauthorized = () => new HttpError(401, 'invalid_credentials');
const invalidInvite = () => new HttpError(404, 'invalid_invite');
const githubUnavailable = () => new HttpError(503, 'github_unavailable');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => Number.isSafeInteger(value) && value > 0;

function bearer(request) {
  const headers = request.headersDistinct.authorization;
  const match = headers?.length === 1 && /^Bearer ([a-z\d_.~+/-]+=*)$/i.exec(headers[0]);
  if (!match || match[1].length > 1024) throw unauthorized();
  return match[1];
}

function sendResponse(request, response, status, value) {
  if (response.destroyed) return;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (!request.complete) response.setHeader('Connection', 'close');
  if (status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
  response.statusCode = status;
  if (value === undefined) {
    response.end();
  } else {
    const json = JSON.stringify(value);
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Content-Length', Buffer.byteLength(json));
    response.end(json);
  }
}

async function readBody(request) {
  if (Number(request.headers['content-length']) > MAX_BODY) {
    throw new HttpError(413, 'body_too_large');
  }
  if (request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'expected_json');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'body_too_large');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (!isUtf8(bytes)) throw badRequest();
  let body;
  try {
    body = JSON.parse(bytes);
  } catch {
    throw badRequest();
  }
  if (!isObject(body)) throw badRequest();
  return body;
}

function participantInfo(value) {
  if (!isObject(value)) throw badRequest();
  const field = (key, maxBytes) => {
    const text = typeof value[key] === 'string' ? value[key].trim() : '';
    if (!text || Buffer.byteLength(text) > maxBytes || /[\u0000-\u001f\u007f-\u009f]/.test(text)) {
      throw badRequest();
    }
    return text;
  };
  return { name: field('name', 80), provider: field('provider', 40), branch: field('branch', 255) };
}

function inviteeLogin(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > 39 || !LOGIN.test(value)) throw badRequest();
  return value.toLowerCase();
}

async function discard(response) {
  try {
    await response.body?.cancel();
  } catch {}
}

async function githubJson(githubFetch, path, token, signal, isRepo = false) {
  const options = {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GitHanger-Relay',
    },
    redirect: 'manual',
    signal,
  };
  let url = new URL(path, GITHUB);
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await githubFetch(url.href, options);
    } catch {
      throw githubUnavailable();
    }
    if (response.status === 200) {
      try {
        return await response.json();
      } catch {
        throw githubUnavailable();
      }
    }
    await discard(response);
    if (isRepo && attempt === 0 && response.status === 301) {
      const location = response.headers.get('location');
      let target;
      try {
        if (location) target = new URL(location, url);
      } catch {}
      if (target?.origin === GITHUB && !target.username && !target.password && !target.search && !target.hash &&
          (/^\/repositories\/[1-9]\d*$/.test(target.pathname) ||
           (target.pathname.startsWith('/repos/') && REPO.test(target.pathname.slice(7))))) {
        url = target;
        continue;
      }
    }
    if (response.status === 401) throw unauthorized();
    if (response.status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))) {
      throw githubUnavailable();
    }
    if (response.status === 403 || (isRepo && response.status === 404)) {
      throw new HttpError(403, 'github_access_denied');
    }
    throw githubUnavailable();
  }
  throw githubUnavailable();
}

async function verifyAdmission(githubFetch, token, repo) {
  const signal = AbortSignal.timeout(6000);
  const user = await githubJson(githubFetch, '/user', token, signal);
  if (!isId(user?.id) || typeof user.login !== 'string' || !user.login) throw githubUnavailable();
  const repository = await githubJson(githubFetch, `/repos/${repo}`, token, signal, true);
  if (repository?.permissions?.push !== true) throw new HttpError(403, 'push_required');
  if (!isId(repository.id) || typeof repository.full_name !== 'string' || !REPO.test(repository.full_name)) {
    throw githubUnavailable();
  }
  return { id: repository.id, name: repository.full_name, login: user.login.toLowerCase() };
}

function throttle(buckets, key, at, limit, maxKeys = Infinity) {
  let bucket = buckets.get(key);
  if (bucket && at >= bucket.until) {
    buckets.delete(key);
    bucket = undefined;
  }
  if (!bucket) {
    if (buckets.size >= maxKeys) throw new HttpError(429, 'rate_limited');
    bucket = { count: 0, until: at + MINUTE };
    buckets.set(key, bucket);
  }
  if (bucket.count >= limit) throw new HttpError(429, 'rate_limited');
  bucket.count++;
}

function makeParticipant(info, role, at) {
  const token = secret('rt_');
  return { token, participant: { info, role, tokenHash: digest(token), seenAt: at, rates: new Map() } };
}

function snapshot(room, local, at, onlineMs) {
  const peer = local.role === 'host' ? room.guest : room.host;
  const messages = Array.from({ length: room.messageCount }, (_, offset) => {
    const { sender, ...message } = room.messages[(room.firstMessage + offset) % room.messages.length];
    return { ...message, role: sender === local.role ? 'local' : 'peer' };
  });
  return { online: Boolean(peer && at - peer.seenAt < onlineMs), peer: peer?.info ?? null, messages };
}

function dropOldest(room) {
  const oldest = room.messages[room.firstMessage];
  room.bytes -= Buffer.byteLength(oldest.text);
  room.messages[room.firstMessage] = undefined;
  room.firstMessage = (room.firstMessage + 1) % room.messages.length;
  room.messageCount--;
}

function append(room, message, maxRoomBytes) {
  const size = Buffer.byteLength(message.text);
  // Bound memory by bytes as well as count: evict the oldest until the new one fits.
  while (room.messageCount && (room.messageCount === room.messages.length || room.bytes + size > maxRoomBytes)) dropOldest(room);
  room.messages[(room.firstMessage + room.messageCount) % room.messages.length] = message;
  room.messageCount++;
  room.bytes += size;
}

export function createRelay({ githubFetch = globalThis.fetch, now = Date.now, trustProxy = false, limits = {} } = {}) {
  const config = { ...DEFAULTS, ...limits };
  for (const value of Object.values(config)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('Relay limits must be positive integers');
  }
  const rooms = new Map();
  const invites = new Map();
  const admissionRates = new Map();
  let admissions = 0;

  function deleteInvite(room) {
    if (!room.inviteHash) return;
    invites.delete(room.inviteHash);
    room.inviteHash = null;
    room.invitee = undefined;
  }

  function deleteRoom(room) {
    deleteInvite(room);
    rooms.delete(room.id);
  }

  function getRoom(id, at) {
    const room = rooms.get(id);
    if (!room) return undefined;
    if (at >= room.expiresAt || at - room.activeAt >= config.idleTtlMs) {
      deleteRoom(room);
      return undefined;
    }
    if (at >= room.inviteExpiresAt) deleteInvite(room);
    return room;
  }

  function getInvitedRoom(inviteHash, at) {
    const id = invites.get(inviteHash);
    const room = id && getRoom(id, at);
    if (!room || room.inviteHash !== inviteHash) throw invalidInvite();
    return room;
  }

  function sweep(at) {
    for (const id of rooms.keys()) getRoom(id, at);
    for (const [address, bucket] of admissionRates) {
      if (at >= bucket.until) admissionRates.delete(address);
    }
  }

  async function admit(request, response, joining) {
    const forwarded = request.headersDistinct['x-real-ip'];
    const address = trustProxy && forwarded?.length === 1 && isIP(forwarded[0])
      ? forwarded[0] : request.socket.remoteAddress;
    throttle(admissionRates, address, now(), config.admissionsPerMinute, 4096);
    let githubToken = bearer(request);
    if (githubToken.startsWith('rt_') || githubToken.startsWith('ri_')) throw unauthorized();
    const body = await readBody(request);
    if (typeof body.repo !== 'string' || !REPO.test(body.repo)) throw badRequest();
    const info = participantInfo(joining ? body.guest : body.host);
    let inviteHash;
    let invitee;
    if (joining) {
      if (typeof body.invite !== 'string' || !INVITE.test(body.invite)) throw invalidInvite();
      inviteHash = digest(body.invite).toString('hex');
      getInvitedRoom(inviteHash, now());
    } else {
      const rootInvitee = inviteeLogin(body.invitee);
      const hostInvitee = inviteeLogin(body.host.invitee);
      if (rootInvitee && hostInvitee && rootInvitee !== hostInvitee) throw badRequest();
      invitee = rootInvitee ?? hostInvitee;
    }
    if (admissions >= config.maxAdmissionsInFlight) throw new HttpError(503, 'relay_capacity');
    if (!joining) checkRoomCapacity(now());
    admissions++;
    let repository;
    try {
      repository = await verifyAdmission(githubFetch, githubToken, body.repo);
    } finally {
      githubToken = undefined;
      admissions--;
    }
    if (response.destroyed) return;
    const at = now();
    if (joining) {
      const room = getInvitedRoom(inviteHash, at);
      if (repository.id !== room.repoId) throw new HttpError(403, 'repository_mismatch');
      if (room.invitee && repository.login !== room.invitee) throw new HttpError(403, 'invitee_mismatch');
      const { token, participant } = makeParticipant(info, 'guest', at);
      room.guest = participant;
      room.activeAt = at;
      deleteInvite(room);
      sendResponse(request, response, 200, { id: room.id, token, repo: repository.name });
    } else {
      checkRoomCapacity(at);
      const { token, participant } = makeParticipant(info, 'host', at);
      const id = secret('', 16);
      const invite = secret('ri_');
      const hash = digest(invite).toString('hex');
      rooms.set(id, {
        id, repoId: repository.id, host: participant, guest: null, activeAt: at, invitee,
        expiresAt: at + config.roomTtlMs, inviteExpiresAt: at + config.inviteTtlMs, inviteHash: hash,
        messages: new Array(config.maxMessages), firstMessage: 0, messageCount: 0, bytes: 0,
      });
      invites.set(hash, id);
      sendResponse(request, response, 201, { id, token, invite, repo: repository.name });
    }
  }

  function checkRoomCapacity(at) {
    if (rooms.size < config.maxRooms) return;
    for (const id of rooms.keys()) getRoom(id, at);
    if (rooms.size >= config.maxRooms) throw new HttpError(503, 'relay_capacity');
  }

  function getSession(request, id, at) {
    const token = bearer(request);
    if (!ROOM_TOKEN.test(token)) throw unauthorized();
    const room = getRoom(id, at);
    if (!room) throw new HttpError(404, 'room_not_found');
    const hash = digest(token);
    for (const participant of [room.host, room.guest]) {
      if (participant && timingSafeEqual(hash, participant.tokenHash)) return { room, participant };
    }
    throw unauthorized();
  }

  async function handle(request, response) {
    const path = request.url;
    if (path === '/rooms' || path === '/rooms/join') {
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST');
        throw new HttpError(405, 'method_not_allowed');
      }
      return admit(request, response, path === '/rooms/join');
    }
    const match = ROOM_PATH.exec(path);
    if (!match) throw new HttpError(404, 'not_found');
    if (request.method !== 'GET' && request.method !== 'POST') {
      response.setHeader('Allow', 'GET, POST');
      throw new HttpError(405, 'method_not_allowed');
    }
    const id = match[1];
    let at = now();
    let { room, participant } = getSession(request, id, at);
    if (request.method === 'GET') {
      if (request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0) throw badRequest();
      throttle(participant.rates, 'poll', at, config.pollsPerMinute);
    } else {
      const body = await readBody(request);
      if (response.destroyed) return;
      at = now();
      ({ room, participant } = getSession(request, id, at));
      if (body.action === 'leave') {
        deleteRoom(room);
        return sendResponse(request, response, 204);
      }
      const kind = body.kind === undefined ? 'message' : body.kind;
      const limit = typeof kind === 'string' && Object.hasOwn(KIND_LIMITS, kind) ? KIND_LIMITS[kind] : 0;
      if (body.action !== 'send' || !limit ||
          typeof body.text !== 'string' || !body.text.trim() || Buffer.byteLength(body.text) > limit) {
        throw badRequest();
      }
      throttle(participant.rates, 'send', at, config.sendsPerMinute);
      append(room, { id: secret('', 16), sender: participant.role, kind, text: body.text, at }, config.maxRoomBytes);
    }
    room.activeAt = participant.seenAt = at;
    sendResponse(request, response, 200, snapshot(room, participant, at, config.onlineMs));
  }

  const server = createServer({
    maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 10_000,
    keepAliveTimeout: 5000, connectionsCheckingInterval: 1000,
  }, (request, response) => {
    handle(request, response).catch((error) => {
      if (error instanceof HttpError) {
        sendResponse(request, response, error.status, { error: error.message });
      } else {
        sendResponse(request, response, 500, { error: 'internal_error' });
      }
    });
  });
  server.maxConnections = 256;
  server.setTimeout(10_000, (socket) => socket.destroy());
  const timer = setInterval(() => sweep(now()), 15_000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.RELAY_HOST ?? '127.0.0.1';
  const port = Number(process.env.RELAY_PORT ?? process.env.PORT ?? 8787);
  const trustProxy = process.env.RELAY_TRUST_PROXY ?? '0';
  if (!isIP(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !['0', '1'].includes(trustProxy)) {
    console.error('Invalid relay listen configuration');
    process.exitCode = 1;
  } else {
    const server = createRelay({ trustProxy: trustProxy === '1' });
    server.on('error', (error) => {
      console.error(`Relay server error: ${error.code ?? 'unknown'}`);
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log(`Relay listening on ${host}:${port}`));
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => server.close());
    }
  }
}

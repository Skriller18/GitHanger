// Direct, encrypted laptop-to-laptop link for multiplayer rooms on the same network.
//
// Trust model: both peers already share a relay room whose members were verified
// against GitHub. Each side sends a fresh X25519 public key through that room (a
// `signal` message). From the shared secret we derive one AES-256-GCM key per
// direction plus a short link code both people can compare to rule out tampering.
// The host listens on a private-network address; the guest dials it. A connection is
// only accepted after its first frame decrypts with the key derived from the
// relay-signalled public key, so other devices on the network can't join.
// If the link can't be formed or drops, messages fall back to the relay.
import {
  createCipheriv, createDecipheriv, createHash, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync,
  randomBytes, type KeyObject,
} from 'node:crypto';
import net from 'node:net';
import os from 'node:os';

export type LinkStatus = {
  mode: 'direct' | 'relay';
  state: 'disabled' | 'negotiating' | 'connecting' | 'direct' | 'unreachable' | 'dropped';
  code?: string;
  address?: string;
  detail?: string;
};

export type DirectMessage = { id: string; kind: 'message' | 'reply' | 'request' | 'decision'; text: string; at: number };
type Frame = { t: 'hello'; room: string } | { t: 'welcome'; room: string } | { t: 'ping' } | ({ t: 'msg' } & DirectMessage);
export type Candidate = { host: string; port: number };
export type Signal = { v: 1; pub: string; candidates?: Candidate[] };

const MAX_FRAME = 512 * 1024;
const HANDSHAKE_MS = 6000;
const IDLE_MS = 30_000;
const PING_MS = 10_000;
const REDIAL_MS = 15_000;

function normalize(address: string) {
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

export function isPrivateAddress(address: string, allowLoopback: boolean) {
  const ip = normalize(address);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 127) return allowLoopback;
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }
  if (ip === '::1') return allowLoopback;
  return /^f[cd][0-9a-f]{2}:/i.test(ip); // IPv6 unique local
}

export function localCandidates(port: number, allowLoopback: boolean): Candidate[] {
  const hosts = new Set<string>();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateAddress(entry.address, false)) hosts.add(entry.address);
    }
  }
  if (allowLoopback) hosts.add('127.0.0.1');
  return [...hosts].slice(0, 6).map((host) => ({ host, port }));
}

/** Length-prefixed frames: [u32 len][12-byte nonce][ciphertext][16-byte tag]. */
class FrameReader {
  private buffer = Buffer.alloc(0);
  push(chunk: Buffer, onFrame: (frame: Buffer) => void) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      if (length < 28 || length > MAX_FRAME) throw new Error('bad frame length');
      if (this.buffer.length < 4 + length) return;
      const frame = this.buffer.subarray(4, 4 + length);
      this.buffer = this.buffer.subarray(4 + length);
      onFrame(frame);
    }
  }
}

type Channel = { sendKey: Buffer; recvKey: Buffer; sendCounter: bigint; recvCounter: bigint };
const CHALLENGE_BYTES = 16;

export class DirectLink {
  readonly publicKey: string;
  status: LinkStatus;
  private readonly privateKey: KeyObject;
  private peerPublic?: string;
  private baseSend?: Buffer;
  private baseRecv?: Buffer;
  private server?: net.Server;
  private socket?: net.Socket;
  private channel?: Channel;
  private candidates: Candidate[] = [];
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private lastFrameAt = 0;
  private closed = false;
  private dialing = false;

  constructor(private readonly options: {
    role: 'host' | 'guest';
    roomId: string;
    enabled: boolean;
    allowLoopback: boolean;
    port: number;
    onMessage: (message: DirectMessage) => void;
    onChange: () => void;
    requestSignal: () => void;
  }) {
    const keys = generateKeyPairSync('x25519');
    this.privateKey = keys.privateKey;
    const jwk = keys.publicKey.export({ format: 'jwk' }) as { x: string };
    this.publicKey = jwk.x;
    this.status = options.enabled
      ? { mode: 'relay', state: 'negotiating', detail: 'Exchanging link keys through the relay…' }
      : { mode: 'relay', state: 'disabled', detail: 'Direct connections are turned off (GITHANGER_DIRECT=0).' };
  }

  get isDirect() { return this.status.state === 'direct' && !!this.socket && !this.socket.destroyed && !!this.channel; }

  /** Start listening (host) and return the signal to send to the peer through the relay. */
  async start(): Promise<Signal | null> {
    if (!this.options.enabled) return null;
    if (this.options.role === 'guest') return { v: 1, pub: this.publicKey };
    const server = net.createServer((socket) => this.accept(socket));
    server.maxConnections = 4;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.options.port, '0.0.0.0', () => resolve());
    });
    server.on('error', () => this.update({ mode: 'relay', state: 'unreachable', detail: 'The direct listener stopped; using the relay.' }));
    this.server = server;
    const { port } = server.address() as net.AddressInfo;
    this.candidates = localCandidates(port, this.options.allowLoopback);
    if (!this.candidates.length) {
      this.update({ mode: 'relay', state: 'unreachable', detail: 'No private network address on this laptop; using the relay.' });
    }
    return { v: 1, pub: this.publicKey, candidates: this.candidates };
  }

  /** Accept the peer's relay-signalled key (once) and, as guest, dial the host. */
  acceptSignal(signal: Signal) {
    if (this.closed || !this.options.enabled || this.peerPublic) return;
    let shared: Buffer;
    try {
      const peerKey = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: signal.pub }, format: 'jwk' });
      shared = diffieHellman({ privateKey: this.privateKey, publicKey: peerKey });
    } catch {
      this.update({ mode: 'relay', state: 'unreachable', detail: 'Your teammate sent an invalid link key; using the relay.' });
      return;
    }
    if (shared.every((byte) => byte === 0)) return;
    this.peerPublic = signal.pub;
    const [hostPub, guestPub] = this.options.role === 'host' ? [this.publicKey, signal.pub] : [signal.pub, this.publicKey];
    const info = Buffer.from(`githanger-direct-v1\0${this.options.roomId}\0${hostPub}\0${guestPub}`);
    const okm = Buffer.from(hkdfSync('sha256', shared, Buffer.from(this.options.roomId), info, 64));
    const hostToGuest = okm.subarray(0, 32);
    const guestToHost = okm.subarray(32, 64);
    [this.baseSend, this.baseRecv] = this.options.role === 'host' ? [hostToGuest, guestToHost] : [guestToHost, hostToGuest];
    const code = createHash('sha256').update(okm).update('link-code').digest('hex').slice(0, 8).toUpperCase();
    this.status = { ...this.status, code: `${code.slice(0, 4)}-${code.slice(4)}` };
    if (this.options.role === 'guest') {
      this.candidates = (signal.candidates ?? []).filter((c) => net.isIP(c.host) && isPrivateAddress(c.host, this.options.allowLoopback)).slice(0, 6);
      if (this.candidates.length) void this.dial();
      else this.update({ mode: 'relay', state: 'unreachable', detail: 'Your teammate has no reachable private address; using the relay.' });
    } else if (this.status.state === 'negotiating') {
      this.update({ ...this.status, state: 'connecting', detail: 'Waiting for your teammate to connect directly…' });
    } else {
      this.options.onChange();
    }
  }

  /** The peer never offered a key (direct turned off, or an older client): stop listening and stay on the relay. */
  giveUp(detail: string) {
    if (this.peerPublic || this.closed || this.status.state !== 'negotiating') return;
    this.server?.close();
    this.server = undefined;
    this.update({ mode: 'relay', state: 'unreachable', detail });
  }

  send(message: DirectMessage) {
    if (!this.isDirect || !this.socket || !this.channel) return false;
    return this.write(this.socket, this.channel, { t: 'msg', ...message });
  }

  close() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.socket?.destroy();
    this.server?.close();
    this.socket = undefined;
    this.channel = undefined;
    this.server = undefined;
  }

  // ───────────── internals ─────────────

  private update(status: LinkStatus) {
    this.status = { ...status, code: status.code ?? this.status.code };
    this.options.onChange();
  }

  private later(ms: number, fn: () => void) {
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.closed) fn(); }, ms);
    timer.unref?.();
    this.timers.add(timer);
  }

  /** Per-connection keys: base direction keys mixed with the host's fresh challenge. */
  private channelFor(challenge: Buffer): Channel | undefined {
    if (!this.baseSend || !this.baseRecv) return undefined;
    const derive = (base: Buffer) => Buffer.from(hkdfSync('sha256', base, challenge, 'githanger-direct-conn', 32));
    return { sendKey: derive(this.baseSend), recvKey: derive(this.baseRecv), sendCounter: 0n, recvCounter: -1n };
  }

  private seal(channel: Channel, frame: Frame) {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt8(this.options.role === 'host' ? 1 : 2, 0);
    nonce.writeBigUInt64BE(channel.sendCounter++, 4);
    const cipher = createCipheriv('aes-256-gcm', channel.sendKey, nonce);
    cipher.setAAD(Buffer.from(this.options.roomId));
    const body = Buffer.concat([cipher.update(JSON.stringify(frame)), cipher.final(), cipher.getAuthTag()]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(12 + body.length, 0);
    return Buffer.concat([head, nonce, body]);
  }

  private open(channel: Channel, raw: Buffer): Frame {
    const nonce = raw.subarray(0, 12);
    if (nonce.readUInt8(0) !== (this.options.role === 'host' ? 2 : 1)) throw new Error('wrong direction');
    const counter = nonce.readBigUInt64BE(4);
    if (counter <= channel.recvCounter) throw new Error('replayed frame');
    const decipher = createDecipheriv('aes-256-gcm', channel.recvKey, nonce);
    decipher.setAAD(Buffer.from(this.options.roomId));
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]);
    channel.recvCounter = counter;
    return JSON.parse(plain.toString('utf8')) as Frame;
  }

  private write(socket: net.Socket, channel: Channel, frame: Frame) {
    if (socket.destroyed) return false;
    try { socket.write(this.seal(channel, frame)); return true; } catch { return false; }
  }

  private attach(socket: net.Socket, channel: Channel, address: string) {
    this.socket = socket;
    this.channel = channel;
    this.lastFrameAt = Date.now();
    this.update({ mode: 'direct', state: 'direct', address, detail: 'Encrypted direct link on your local network.' });
    const ping = setInterval(() => {
      if (Date.now() - this.lastFrameAt > IDLE_MS) socket.destroy();
      else this.write(socket, channel, { t: 'ping' });
    }, PING_MS);
    ping.unref?.();
    socket.once('close', () => {
      clearInterval(ping);
      if (this.socket !== socket || this.closed) return;
      this.socket = undefined;
      this.channel = undefined;
      this.update({ mode: 'relay', state: 'dropped', detail: 'The direct link dropped; messages go through the relay.' });
      if (this.options.role === 'guest') this.later(REDIAL_MS, () => void this.dial());
    });
  }

  private deliver(frame: Frame) {
    this.lastFrameAt = Date.now();
    if (frame.t === 'msg' && typeof frame.id === 'string' && typeof frame.text === 'string' && typeof frame.at === 'number'
      && ['message', 'reply', 'request', 'decision'].includes(frame.kind)) {
      this.options.onMessage({ id: frame.id, kind: frame.kind, text: frame.text, at: frame.at });
    }
  }

  /** Host: challenge an incoming connection and authenticate it before treating it as the peer. */
  private accept(socket: net.Socket) {
    const address = normalize(socket.remoteAddress ?? '');
    if (this.closed || !isPrivateAddress(address, this.options.allowLoopback) || this.isDirect) {
      socket.destroy();
      return;
    }
    socket.setNoDelay(true);
    const challenge = randomBytes(CHALLENGE_BYTES);
    socket.write(challenge);
    const reader = new FrameReader();
    const pending: Buffer[] = [];
    let channel: Channel | undefined;
    let authenticated = false;
    const deadline = setTimeout(() => { if (!authenticated) socket.destroy(); }, HANDSHAKE_MS);
    deadline.unref?.();
    const tryHandshake = () => {
      if (authenticated || socket.destroyed || !pending.length) return;
      channel ??= this.channelFor(challenge);
      if (!channel) return; // peer key not seen yet
      try {
        const hello = this.open(channel, pending.shift()!);
        if (hello.t !== 'hello' || hello.room !== this.options.roomId) throw new Error('bad hello');
      } catch {
        socket.destroy();
        return;
      }
      authenticated = true;
      clearTimeout(deadline);
      if (this.isDirect) { socket.destroy(); return; }
      this.attach(socket, channel, address);
      this.write(socket, channel, { t: 'welcome', room: this.options.roomId });
      for (const raw of pending.splice(0)) this.safeDeliver(socket, channel, raw);
    };
    socket.on('data', (chunk: Buffer) => {
      try {
        reader.push(chunk, (raw) => {
          if (authenticated && channel) this.safeDeliver(socket, channel, raw);
          else if (pending.length < 4) { pending.push(raw); tryHandshake(); }
          else socket.destroy();
        });
      } catch { socket.destroy(); }
    });
    socket.on('error', () => socket.destroy());
    if (!this.baseRecv) {
      // The guest can dial before our relay poll has seen its key: fetch it now, then retry.
      this.options.requestSignal();
      const retry = setInterval(() => {
        if (authenticated || socket.destroyed) clearInterval(retry);
        else tryHandshake();
      }, 250);
      retry.unref?.();
    }
  }

  private safeDeliver(socket: net.Socket, channel: Channel, raw: Buffer) {
    try { this.deliver(this.open(channel, raw)); } catch { socket.destroy(); }
  }

  /** Guest: try the host's candidate addresses in turn. */
  private async dial() {
    if (this.dialing || this.closed || this.isDirect || !this.baseSend) return;
    this.dialing = true;
    this.update({ ...this.status, mode: 'relay', state: 'connecting', detail: 'Connecting directly over your local network…' });
    try {
      for (const candidate of this.candidates) {
        if (this.closed) return;
        if (await this.tryCandidate(candidate)) return;
      }
      this.update({ mode: 'relay', state: 'unreachable', detail: 'Couldn’t reach your teammate directly (different network or firewall); using the relay.' });
      this.later(REDIAL_MS * 2, () => void this.dial());
    } finally {
      this.dialing = false;
    }
  }

  private tryCandidate({ host, port }: Candidate) {
    return new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port });
      const reader = new FrameReader();
      let challenge = Buffer.alloc(0);
      let channel: Channel | undefined;
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!ok) socket.destroy();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 3000);
      socket.setNoDelay(true);
      socket.on('data', (chunk: Buffer) => {
        try {
          let data = chunk;
          if (!channel) {
            // First 16 raw bytes: the host's per-connection challenge.
            const need = CHALLENGE_BYTES - challenge.length;
            challenge = Buffer.concat([challenge, data.subarray(0, need)]);
            data = data.subarray(need);
            if (challenge.length < CHALLENGE_BYTES) return;
            channel = this.channelFor(challenge);
            if (!channel) throw new Error('no key');
            this.write(socket, channel, { t: 'hello', room: this.options.roomId });
          }
          if (!data.length) return;
          reader.push(data, (raw) => {
            const frame = this.open(channel!, raw);
            if (!done) {
              if (frame.t !== 'welcome' || frame.room !== this.options.roomId) throw new Error('bad welcome');
              finish(true);
              this.attach(socket, channel!, host);
            } else {
              this.deliver(frame);
            }
          });
        } catch { socket.destroy(); finish(false); }
      });
      socket.on('error', () => finish(false));
      socket.on('close', () => finish(false));
    });
  }
}

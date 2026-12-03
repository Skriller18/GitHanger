import { emitKeypressEvents, type Key } from 'node:readline';
import { PassThrough } from 'node:stream';

type Participant = { name: string; provider: string; branch: string };
type Message = { id: string; role: 'local' | 'peer'; kind: 'message' | 'reply' | 'notice'; text: string; at: number; via?: string };
type DiffChange = { type?: string; content?: string };
type DiffFileView = { to?: string; from?: string; chunks?: Array<{ changes?: DiffChange[] }> };
type FileStat = { path: string; add: number; del: number };
type ChangeRequest = {
  id: string; type: 'edit' | 'commit'; direction: 'incoming' | 'outgoing'; title?: string; message?: string;
  files: FileStat[]; diff: DiffFileView[]; status: string; detail?: string; commit?: string; at: number; via?: string;
  review?: { tree: string; files: FileStat[]; diff: DiffFileView[] } | null;
};
type LinkView = { mode: string; state: string; code?: string; detail?: string };
type Room = {
  id: string;
  repo: string;
  role: 'host' | 'guest';
  online: boolean;
  local: Participant;
  peer: Participant | null;
  messages: Message[];
  requests?: ChangeRequest[];
  link?: LinkView;
  invite?: string;
};
type Snapshot = { room: Room | null };
type Action = { action: 'send'; text: string; kind: 'message' | 'reply' } | { action: 'leave' } | { action: 'draft'; messageId: string }
  | { action: 'decide'; requestId: string; decision: 'approve' | 'reject'; tree?: string };
type View = {
  snapshot?: Snapshot;
  draft?: string;
  cursor?: number;
  status?: string;
  pollError?: string;
};

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wide = /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u;
const emoji = /[\p{Emoji_Presentation}\uFE0F\u20E3]|\p{Extended_Pictographic}.*\u200D/u;

function cellWidth(segment: string) {
  if (/^[\p{Mark}\p{Cf}]+$/u.test(segment)) return 0;
  return wide.test(segment) || emoji.test(segment) ? 2 : 1;
}

function sanitize(text: string, multiline = false) {
  const clean = text
    .replace(/(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, '')
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[ -/]*[0-~]/g, '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\p{Bidi_Control}]/gu, '');
  return multiline ? clean : clean.replace(/\n/g, ' ');
}

function clip(text: string, width: number) {
  let columns = 0;
  let result = '';
  for (const { segment } of graphemes.segment(text)) {
    const size = cellWidth(segment);
    if (columns + size > width) break;
    result += segment;
    columns += size;
  }
  return { text: result, columns };
}

function wrap(text: string, width: number) {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    let columns = 0;
    for (const { segment } of graphemes.segment(paragraph)) {
      const size = cellWidth(segment);
      if (size > width) continue;
      if (columns + size > width) {
        lines.push(line);
        line = '';
        columns = 0;
      }
      line += segment;
      columns += size;
    }
    lines.push(line);
  }
  return lines;
}

// ───────────── Styling ─────────────
// Peer-controlled text is always passed through sanitize() before it is styled,
// so the only escape sequences in a frame are the ones added here.
const useColor = !process.env.NO_COLOR && process.env.TERM !== 'dumb';
type Style = (text: string) => string;
const sgr = (code: string): Style => (text) => (useColor && text ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = sgr('1');
const dim = sgr('2');
const red = sgr('31');
const green = sgr('32');
const yellow = sgr('33');
const cyan = sgr('36');
const gray = sgr('90');
const boldCyan = sgr('1;36');
const boldYellow = sgr('1;33');
const boldGreen = sgr('1;32');
const ANSI = /\x1b\[[0-9;]*m/g;
const spinnerFrames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

const friendlyErrors: Record<string, string> = {
  invitee_mismatch: 'invite is reserved for a different GitHub login',
  invalid_invite: 'invite is invalid, used or expired',
  room_not_found: 'room no longer exists',
  push_required: 'your token needs push access to this repo',
  invalid_credentials: 'relay rejected your GitHub token',
  rate_limited: 'too many attempts; wait a moment',
};

function widthOf(text: string) {
  let columns = 0;
  for (const { segment } of graphemes.segment(text.replace(ANSI, ''))) columns += cellWidth(segment);
  return columns;
}

/** Clip styled text to `width` cells and pad it, keeping escape sequences balanced. */
function fit(text: string, width: number) {
  let out = '';
  let columns = 0;
  let open = false;
  let clipped = false;
  for (const part of text.split(/(\x1b\[[0-9;]*m)/)) {
    if (!part) continue;
    if (part.startsWith('\x1b[')) {
      if (!clipped) { out += part; open = part !== '\x1b[0m'; }
      continue;
    }
    for (const { segment } of graphemes.segment(part)) {
      const size = cellWidth(segment);
      if (clipped || columns + size > width) { clipped = true; break; }
      out += segment;
      columns += size;
    }
  }
  return out + (open ? '\x1b[0m' : '') + ' '.repeat(Math.max(0, width - columns));
}

function spread(left: string, right: string, width: number) {
  const gap = width - widthOf(left) - widthOf(right);
  return gap >= 1 ? left + ' '.repeat(gap) + right : fit(left, width);
}

function border(width: number, corners: [string, string], color: Style, left = '', right = '') {
  let l = left;
  let r = right;
  const room = () => width - 4 - (l ? widthOf(l) + 2 : 0) - (r ? widthOf(r) + 2 : 0);
  if (room() < 0) r = '';
  if (room() < 0) l = fit(l, Math.max(0, width - 6)).trimEnd();
  return color(`${corners[0]}─`) + (l ? ` ${l} ` : '') + color('─'.repeat(Math.max(0, room()))) + (r ? ` ${r} ` : '') + color(`─${corners[1]}`);
}

function boxed(content: string, width: number, color: Style) {
  return color('│') + ' ' + fit(content, width - 4) + ' ' + color('│');
}

function describeError(text: string) {
  const code = /: ([a-z_]+)$/.exec(text)?.[1];
  return code && friendlyErrors[code] ? `${text.replace(/: [a-z_]+$/, '')}: ${friendlyErrors[code]}` : text;
}

export type TuiView = View & { isCodexDraft?: boolean; pending?: string; tick?: number; scroll?: number; confirming?: string };

function presence(view: TuiView): string {
  const room = view.snapshot?.room;
  if (view.pollError) return red('✕ api unavailable');
  if (!view.snapshot) return gray('connecting…');
  if (!room) return gray('○ no room');
  if (!room.peer) return yellow('◌ waiting for teammate');
  return room.online ? green('● connected') : gray('○ teammate offline');
}

function pendingForMe(room: Room) {
  return (room.requests ?? []).filter((r) => r.direction === 'incoming' && r.status === 'pending').sort((a, b) => a.at - b.at);
}

function diffPreview(diff: DiffFileView[], width: number, maxLines: number) {
  const out: string[] = [];
  for (const file of diff) {
    for (const chunk of file.chunks ?? []) {
      for (const change of chunk.changes ?? []) {
        if (out.length >= maxLines) return out;
        const text = sanitize(change.content ?? '');
        if (change.type === 'add') out.push(green(fit(text, width).trimEnd()));
        else if (change.type === 'del') out.push(red(fit(text, width).trimEnd()));
      }
    }
  }
  return out;
}

function requestCard(request: ChangeRequest, room: Room, width: number, first: boolean): string[] {
  const peerName = sanitize(room.peer?.name ?? 'teammate');
  const incoming = request.direction === 'incoming';
  const open = incoming && request.status === 'pending';
  const what = request.type === 'edit' ? 'an edit' : 'a commit';
  const label = sanitize(request.type === 'edit' ? request.title ?? '' : (request.message ?? '').split('\n')[0]);
  const status = request.status === 'pending' ? (incoming ? yellow('● needs your review') : dim('waiting for teammate'))
    : request.status === 'approved' ? green(request.type === 'commit' ? `✓ committed ${sanitize(request.commit ?? '').slice(0, 8)}` : '✓ applied & staged')
      : request.status === 'failed' ? red('✕ failed') : dim(sanitize(request.status));
  const color: Style = open ? yellow : gray;
  const icon = request.type === 'edit' ? '✎' : '⊙';
  const who = incoming ? `${boldYellow(peerName)} ${dim(`proposed ${what}`)}` : `${boldCyan('you')} ${dim(`proposed ${what}`)}`;
  const lines = ['', spread(`  ${color('╭─')} ${icon} ${who}  ${bold(label)}`, `${status} `, width)];
  const row = (text: string) => lines.push(`  ${color('│')} ${text}`);
  const files = request.type === 'commit' && incoming ? request.review?.files ?? [] : request.files;
  if (request.type === 'commit') row(dim('message: ') + sanitize(request.message ?? '').replace(/\n/g, ' ↵ '));
  if (files.length) {
    row(files.slice(0, 4).map((f) => `${sanitize(f.path)} ${green(`+${f.add}`)} ${red(`−${f.del}`)}`).join(dim('   ')) + (files.length > 4 ? dim(`  +${files.length - 4} more`) : ''));
  } else if (open && request.type === 'commit') {
    row(yellow('nothing staged yet: approve their edit first, or stage what should be committed'));
  }
  if (open) {
    const diff = request.type === 'commit' ? request.review?.diff ?? [] : request.diff;
    for (const line of diffPreview(diff, width - 8, 6)) row(line);
    const hint = request.type === 'edit' ? 'applies to your worktree and stages it; nothing is committed' : 'commits exactly what is staged; nothing is pushed';
    row(first ? `${bold('^y')} ${dim(request.type === 'edit' ? 'approve & apply' : 'approve & commit')}  ${bold('^n')} ${dim('reject')}  ${dim('·')} ${dim(hint)}`
      : dim('queued: decide the earlier request first'));
  } else if (request.detail && request.status !== 'approved') {
    row(dim(sanitize(request.detail).split('\n')[0]));
  }
  lines.push(`  ${color('╰─')}`);
  return lines;
}

function transcript(room: Room, view: TuiView, width: number): string[] {
  const lines: string[] = [];
  const bodyWidth = Math.max(8, width - 6);
  const peerName = sanitize(room.peer?.name ?? 'teammate');
  const firstPending = pendingForMe(room)[0]?.id;
  type Entry = { at: number; message?: Message; request?: ChangeRequest };
  const entries: Entry[] = [...room.messages.map((message) => ({ at: message.at, message })), ...(room.requests ?? []).map((request) => ({ at: request.at, request }))]
    .sort((a, b) => a.at - b.at);
  for (const entry of entries) {
    if (entry.request) { lines.push(...requestCard(entry.request, room, width, entry.request.id === firstPending)); continue; }
    const message = entry.message!;
    const text = sanitize(message.text, true);
    if (message.kind === 'notice') {
      lines.push('', `  ${dim(`— ${text} —`)}`);
      continue;
    }
    const local = message.role === 'local';
    const who = local ? boldCyan('you') : boldYellow(peerName);
    const tag = (message.kind === 'reply' ? ` ${green('↳ agent reply')}` : '') + (message.via === 'direct' ? ` ${dim('· direct')}` : '');
    const bar = local ? cyan('│') : yellow('│');
    lines.push('', spread(`  ${who}${tag}`, dim(timeFormat.format(new Date(message.at))), width));
    for (const row of wrap(text, bodyWidth)) lines.push(`  ${bar} ${row}`);
  }
  if (view.pending === 'draft') {
    const frame = spinnerFrames[(view.tick ?? 0) % spinnerFrames.length];
    lines.push('', `  ${green(frame)} ${dim('Codex is drafting a reply locally (read-only)…')}`);
  }
  if (!room.messages.length && view.pending !== 'draft') {
    lines.push('', !room.peer
      ? `  ${dim('Share the invite above. The conversation opens when your teammate joins.')}`
      : `  ${dim('No messages yet. Type below and press')} ${bold('enter')}${dim('. Only what you send is shared.')}`);
  }
  return lines;
}

export function renderMultiplayerTui(view: TuiView, columns: number, rows: number) {
  const width = Math.max(24, columns - 1);
  const height = Math.max(6, rows);
  const room = view.snapshot?.room;
  const frame = spinnerFrames[(view.tick ?? 0) % spinnerFrames.length];
  const brand = `${boldGreen('◆')} ${bold('GitHanger')} ${dim('multiplayer')}`;
  const lines: string[] = [];

  // ── Header panel
  if (!room) {
    lines.push(border(width, ['╭', '╮'], gray, brand, presence(view)));
    const body = view.pollError
      ? [red(`Can’t reach the local GitHanger API: ${sanitize(view.pollError)}`), dim('Start it with ') + bold('githanger start') + dim(', then this view reconnects on its own.')]
      : !view.snapshot ? [dim(`${frame} Connecting to the local GitHanger API…`)]
        : [bold('No active room'), '',
          dim('Host   ') + cyan('githanger multiplayer host <session-id> [--invitee <login>]'),
          dim('Join   ') + cyan('githanger multiplayer join <session-id>'),
          dim('Or use the Multiplayer page in the dashboard. This view updates live.')];
    for (const row of body) lines.push(boxed(row, width, gray));
    lines.push(border(width, ['╰', '╯'], gray));
    while (lines.length < height - 1) lines.push('');
    lines.push(spread(view.status ? ` ${describeError(sanitize(view.status))}` : '', `${bold('^c')} ${dim('quit')} `, width));
    return { lines: lines.slice(0, height).map((line) => fit(line, width)), cursorRow: height, cursorColumn: 1 };
  }

  const roleLabel = room.role === 'host' ? 'host' : 'guest';
  const local = room.local;
  const peer = room.peer;
  const who = (label: string, color: Style, p: Participant) =>
    `${color('●')} ${dim(label)} ${bold(sanitize(p.name))}  ${dim(`${sanitize(p.provider)} · ${sanitize(p.branch)}`)}`;
  const headerRows = [
    `${bold(sanitize(room.repo))}  ${dim('·')} ${dim(roleLabel)}  ${dim('·')} ${gray(`room ${sanitize(room.id)}`)}`,
    who('you ', cyan, local),
    peer ? who('peer', room.online ? yellow : gray, peer) : `${yellow(frame)} ${dim('peer')} ${dim('waiting for your teammate to join…')}`,
  ];
  if (room.invite) headerRows.push(`${green('invite')} ${sanitize(room.invite)}  ${dim('share privately · single use · 10 min')}`);
  if (peer && room.link) {
    headerRows.push(room.link.mode === 'direct'
      ? `${green('⇄ direct')} ${dim('encrypted on your network · link code')} ${boldGreen(sanitize(room.link.code ?? ''))} ${dim('· compare with your teammate')}`
      : `${gray('⇢ relay')}  ${dim(sanitize(room.link.detail ?? ''))}`);
  }
  if (height >= 16) {
    lines.push(border(width, ['╭', '╮'], gray, brand, presence(view)));
    for (const row of headerRows) lines.push(boxed(row, width, gray));
    lines.push(border(width, ['╰', '╯'], gray));
  } else {
    lines.push(spread(` ${brand}  ${headerRows[0]}`, `${presence(view)} `, width));
    if (room.invite) lines.push(` ${headerRows[3]}`);
  }

  // ── Input box + status bar (bottom, 4 rows)
  const draftMode = !!view.isCodexDraft;
  const canSend = !!peer && room.online && !view.pollError;
  const inputColor = draftMode ? green : canSend ? gray : gray;
  const inputTitle = draftMode ? `${boldGreen('✻ Codex draft')} ${dim('edit, then enter sends it as a reply')}` : '';
  const draft = view.draft ?? '';
  const cursor = view.cursor ?? draft.length;
  const prompt = draftMode ? green('❯ ') : cyan('❯ ');
  const inputWidth = width - 6;
  const before = Array.from(graphemes.segment(sanitize(draft.slice(0, cursor), true).replace(/\n/g, '↵')), ({ segment }) => segment);
  let visibleBefore = '';
  let offset = 0;
  for (let index = before.length - 1; index >= 0; index--) {
    const size = cellWidth(before[index]);
    if (offset + size >= inputWidth) break;
    visibleBefore = before[index] + visibleBefore;
    offset += size;
  }
  const placeholder = !peer ? 'You can type now; sending unlocks when your teammate joins'
    : !room.online ? `${sanitize(peer.name)} is offline; sending resumes when they reconnect`
      : `Message ${sanitize(peer.name)}…  (/leave to close the room)`;
  const inputText = draft ? visibleBefore + fit(sanitize(draft.slice(cursor), true).replace(/\n/g, '↵'), Math.max(0, inputWidth - offset)).trimEnd() : dim(placeholder);
  const inputBox = [
    border(width, ['╭', '╮'], inputColor, inputTitle),
    boxed(prompt + inputText, width, inputColor),
    border(width, ['╰', '╯'], inputColor),
  ];

  const waiting = pendingForMe(room).length;
  const busy = view.pending ? `${green(frame)} ` : '';
  const statusText = view.confirming ? `${boldYellow('?')} ${bold(sanitize(view.confirming))} ${dim('— press')} ${bold('y')} ${dim('to confirm, any other key cancels')}`
    : view.pollError ? red(`✕ refresh failed: ${sanitize(view.pollError)}`)
    : view.status ? (/failed/i.test(view.status) ? red(`✕ ${describeError(sanitize(view.status))}`) : busy + dim(sanitize(view.status)))
      : (view.scroll ?? 0) > 0 ? dim('scrolled back · pgdn to return')
        : waiting ? yellow(`● ${waiting} change request${waiting === 1 ? '' : 's'} waiting for your review`) : '';
  const key = (k: string, label: string) => `${bold(k)} ${dim(label)}`;
  const hints = [...(waiting ? [key('^y', 'approve'), key('^n', 'reject')] : []), key('enter', draftMode ? 'send reply' : 'send'),
    ...(local.provider === 'codex' ? [key('^r', 'codex draft')] : []), key('^u', 'clear'), key('pgup', 'scroll'), key('^c', 'quit')];
  let hintText = hints.join(dim('  ·  '));
  while (hints.length > 1 && widthOf(statusText) + widthOf(hintText) + 3 > width) {
    hints.splice(hints.length - 2, 1);
    hintText = hints.join(dim('  ·  '));
  }
  const statusBar = spread(` ${statusText}`, `${hintText} `, width);

  // ── Transcript fills the middle, newest at the bottom
  const available = Math.max(1, height - lines.length - inputBox.length - 2);
  const all = transcript(room, view, width);
  const maxScroll = Math.max(0, all.length - available);
  const scroll = Math.min(view.scroll ?? 0, maxScroll);
  let shown = all.slice(Math.max(0, all.length - available - scroll), all.length - scroll);
  const hidden = all.length - shown.length - scroll;
  if (hidden > 0 && shown.length) shown = [dim(`  ↑ ${hidden} earlier line${hidden === 1 ? '' : 's'} · pgup to scroll`), ...shown.slice(1)];
  while (shown.length < available) shown.unshift('');
  lines.push(...shown, '', ...inputBox, statusBar);

  const inputRow = lines.length - 2; // 1-based row of the input line
  return {
    lines: lines.map((line) => fit(line, width)),
    cursorRow: inputRow,
    cursorColumn: 2 + 1 + 2 + (draft ? offset : 0) + 1,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isParticipant(value: unknown): value is Participant {
  return isRecord(value) && typeof value.name === 'string' && typeof value.provider === 'string' && typeof value.branch === 'string';
}

function isMessage(value: unknown): value is Message {
  return isRecord(value) && typeof value.id === 'string' && typeof value.text === 'string' && typeof value.at === 'number'
    && (value.role === 'local' || value.role === 'peer')
    && (value.kind === 'message' || value.kind === 'reply' || value.kind === 'notice');
}

function isSnapshot(value: unknown): value is Snapshot {
  if (!isRecord(value)) return false;
  const { room } = value;
  return room === null || (isRecord(room) && typeof room.id === 'string' && typeof room.repo === 'string'
    && (room.role === 'host' || room.role === 'guest') && typeof room.online === 'boolean'
    && isParticipant(room.local) && (room.peer === null || isParticipant(room.peer))
    && Array.isArray(room.messages) && room.messages.every(isMessage)
    && (room.invite === undefined || typeof room.invite === 'string'));
}

export async function runMultiplayerTui(baseUrl: string): Promise<void> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) throw new Error('Multiplayer TUI requires an interactive terminal.');

  const endpoint = new URL('/api/multiplayer', baseUrl);
  const lifetime = new AbortController();
  const keyboard = new PassThrough();
  const previousRaw = stdin.isRaw;
  const wasFlowing = stdin.readableFlowing === true;
  let snapshot: Snapshot | undefined;
  let draft = '';
  let isCodexDraft = false;
  let cursor = 0;
  let status = '';
  let pollError = '';
  let refreshing = false;
  let pending: Action['action'] | undefined;
  let revision = 0;
  let pasting = false;
  let scroll = 0;
  let confirming: { requestId: string; label: string; tree?: string } | undefined;
  let tick = 0;
  let lastFrame = '';
  let spinner: ReturnType<typeof setInterval> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let screenOpen = false;
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });

  function stop() {
    lifetime.abort();
    finish();
  }

  function draw() {
    if (lifetime.signal.aborted) return;
    const { lines, cursorRow, cursorColumn } = renderMultiplayerTui(
      { snapshot, draft, cursor, status, pollError, isCodexDraft, pending, tick, scroll, confirming: confirming?.label }, stdout.columns || 80, stdout.rows || 24,
    );
    // Repaint in place (erase to end of each line) instead of clearing the screen: no flicker.
    const frame = `\x1b[?25l\x1b[H${lines.map((line) => `${line}\x1b[K`).join('\r\n')}\x1b[J\x1b[${cursorRow};${cursorColumn}H\x1b[?25h`;
    if (frame !== lastFrame) stdout.write(frame);
    lastFrame = frame;
  }

  function resize() {
    lastFrame = '';
    draw();
  }

  async function request(action?: Action): Promise<unknown> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new Error('Request timed out')), action?.action === 'draft' ? 95000 : action?.action === 'decide' ? 60000 : 5000);
    try {
      const response = await fetch(endpoint, {
        method: action ? 'POST' : 'GET',
        headers: action ? { 'Content-Type': 'application/json' } : undefined,
        body: action ? JSON.stringify(action) : undefined,
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => undefined);
        const detail = isRecord(body) ? body.error ?? body.message : undefined;
        throw new Error(`HTTP ${response.status}${typeof detail === 'string' && detail ? `: ${detail}` : ''}`);
      }
      if (!action || action.action === 'draft') return await response.json();
      await response.body?.cancel().catch(() => undefined);
    } finally {
      clearTimeout(timeout);
      lifetime.signal.removeEventListener('abort', abort);
    }
  }

  function errorText(error: unknown) {
    return error instanceof Error ? error.message : 'Unknown API error';
  }

  function clearDraft() {
    draft = '';
    cursor = 0;
    isCodexDraft = false;
  }

  async function refresh() {
    if (refreshing || pending === 'send' || pending === 'leave' || lifetime.signal.aborted) return;
    refreshing = true;
    const startedAt = revision;
    try {
      const value = await request();
      if (!isSnapshot(value)) throw new Error('Invalid multiplayer snapshot');
      if (revision !== startedAt) return;
      if (snapshot?.room?.id !== value.room?.id) {
        clearDraft();
        // Say why the room disappeared instead of silently resetting the view.
        status = snapshot?.room && !value.room ? 'The room was closed. Host or join again to keep pairing.' : '';
      }
      snapshot = value;
      pollError = '';
    } catch (error) {
      if (revision === startedAt) pollError = errorText(error);
    } finally {
      refreshing = false;
      if (revision !== startedAt) void refresh();
      else draw();
    }
  }

  async function perform(action: Action) {
    const operation = action.action === 'draft' ? 'Draft' : action.action === 'leave' ? 'Leave' : action.action === 'decide' ? 'Decision' : 'Send';
    const roomId = snapshot?.room?.id;
    pending = action.action;
    if (action.action !== 'draft') revision++;
    status = action.action === 'draft' ? 'asking local Codex for a draft…'
      : action.action === 'leave' ? 'closing the room…'
        : action.action === 'decide' ? (action.decision === 'approve' ? 'applying your approval…' : 'rejecting…') : 'sending…';
    draw();
    try {
      const value = await request(action);
      if (action.action === 'draft') {
        if (snapshot?.room?.id !== roomId) return;
        if (!isRecord(value) || typeof value.draft !== 'string') throw new Error('Invalid Codex draft');
        draft = sanitize(value.draft, true).trim();
        cursor = draft.length;
        isCodexDraft = !!draft;
        status = draft ? 'Codex draft ready: review, edit, then press enter' : 'Codex returned an empty draft';
      } else if (action.action === 'decide') {
        status = action.decision === 'approve' ? 'approved · see the request card for the result' : 'rejected';
      } else {
        if (action.action === 'leave') stop();
        clearDraft();
        scroll = 0;
        status = '';
      }
    } catch (error) {
      if (snapshot?.room?.id === roomId) status = `${operation} failed: ${errorText(error)}`;
    } finally {
      pending = undefined;
      draw();
      void refresh();
    }
  }

  function requestDraft(room: Room) {
    if (!room.online || pollError) status = 'Draft failed: teammate is not connected';
    else if (room.local.provider !== 'codex') status = 'Codex drafts are available in Codex sessions only';
    else if (draft.trim()) status = 'Clear the composer with ^u before requesting a draft';
    else {
      let message: Message | undefined;
      for (const entry of room.messages) {
        if (entry.role === 'peer' && entry.kind !== 'notice' && (!message || entry.at >= message.at)) message = entry;
      }
      if (message) {
        void perform({ action: 'draft', messageId: message.id });
        return;
      }
      status = 'No teammate message to reply to yet';
    }
    draw();
  }

  function keypress(text: string | undefined, key: Key = {}) {
    if (lifetime.signal.aborted) return;
    if (key.ctrl && key.name === 'c') return stop();
    if (key.name === 'paste-start' || key.name === 'paste-end') {
      pasting = key.name === 'paste-start';
      return;
    }
    const room = snapshot?.room;
    if (key.name === 'pageup' || key.name === 'pagedown') {
      const step = Math.max(3, (stdout.rows || 24) - 12);
      scroll = Math.max(0, scroll + (key.name === 'pageup' ? step : -step));
      draw();
      return;
    }
    if (pending || !room) return;
    if (!pasting && key.ctrl && key.name === 'r') return requestDraft(room);
    // Approving changes someone's worktree, so it always takes a second, deliberate keypress.
    if (confirming) {
      const armed = confirming;
      confirming = undefined;
      if (!key.ctrl && !key.meta && text?.toLowerCase() === 'y') {
        void perform({ action: 'decide', requestId: armed.requestId, decision: 'approve', ...(armed.tree ? { tree: armed.tree } : {}) });
      } else {
        status = 'approval cancelled';
        draw();
      }
      return;
    }
    if (!pasting && key.ctrl && (key.name === 'y' || key.name === 'n') && pendingForMe(room).length) {
      const request = pendingForMe(room)[0];
      if (key.name === 'n') {
        void perform({ action: 'decide', requestId: request.id, decision: 'reject' });
        return;
      }
      if (request.type === 'commit' && !request.review?.files.length) {
        status = 'Decision failed: nothing is staged to commit yet';
        draw();
        return;
      }
      const label = request.type === 'edit' ? `Apply “${request.title ?? 'edit'}” to your worktree?`
        : `Commit ${request.review?.files.length ?? 0} staged file(s) as “${(request.message ?? '').split('\n')[0]}”?`;
      confirming = { requestId: request.id, label, tree: request.type === 'commit' ? request.review?.tree : undefined };
      draw();
      return;
    }
    if (!pasting && (key.name === 'return' || key.name === 'enter')) {
      const text = draft.trim();
      if (text) void perform(text === '/leave' && !isCodexDraft
        ? { action: 'leave' }
        : { action: 'send', text, kind: isCodexDraft ? 'reply' : 'message' });
      return;
    }

    const segments = graphemes.segment(draft);
    const previous = segments.containing(cursor - 1)?.index ?? 0;
    const current = segments.containing(cursor);
    const next = current ? current.index + current.segment.length : draft.length;
    if (!pasting && (key.name === 'left' || key.name === 'right')) cursor = key.name === 'left' ? previous : next;
    else if (!pasting && (key.name === 'home' || (key.ctrl && key.name === 'a'))) cursor = 0;
    else if (!pasting && (key.name === 'end' || (key.ctrl && key.name === 'e'))) cursor = draft.length;
    else if (!pasting && key.ctrl && key.name === 'u') clearDraft();
    else if (!pasting && key.name === 'backspace') {
      draft = draft.slice(0, previous) + draft.slice(cursor);
      cursor = previous;
    } else if (!pasting && key.name === 'delete') draft = draft.slice(0, cursor) + draft.slice(next);
    else if (!key.ctrl && !key.meta && text && !/^[\x1b\x80-\x9f]/.test(text)) {
      const inserted = sanitize(text, pasting);
      draft = draft.slice(0, cursor) + inserted + draft.slice(cursor);
      cursor += inserted.length;
    } else return;

    if (!draft) isCodexDraft = false;
    const merged = graphemes.segment(draft).containing(cursor);
    if (merged && merged.index < cursor) cursor = merged.index + merged.segment.length;
    draw();
  }

  function readKey(chunk: Buffer | string) {
    keyboard.write(chunk);
  }

  try {
    emitKeypressEvents(keyboard);
    keyboard.on('keypress', keypress);
    stdin.setRawMode(true);
    stdin.once('end', stop);
    stdin.once('close', stop);
    stdout.on('resize', resize);
    process.on('SIGINT', stop);
    screenOpen = true;
    stdout.write('\x1b[?1049h\x1b[?2004h');
    stdin.on('data', readKey);
    stdin.resume();
    draw();
    void refresh();
    timer = setInterval(() => void refresh(), 1000);
    // Animate spinners only while something is in flight or a teammate is pending.
    spinner = setInterval(() => {
      const room = snapshot?.room;
      if (pending || !snapshot || (room && !room.peer)) { tick++; draw(); }
    }, 120);
    await finished;
  } finally {
    lifetime.abort();
    clearInterval(timer);
    clearInterval(spinner);
    stdin.off('data', readKey);
    stdin.off('end', stop);
    stdin.off('close', stop);
    keyboard.destroy();
    stdout.off('resize', resize);
    process.off('SIGINT', stop);
    if (!wasFlowing) stdin.pause();
    try {
      stdin.setRawMode(previousRaw);
    } finally {
      if (screenOpen) stdout.write('\x1b[?2004l\x1b[?1049l');
    }
  }
}

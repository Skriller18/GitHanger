import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { apiGet, apiPost } from './api';
import { useInterval } from './useInterval';
import { EmptyState, Icon, PageHeader, ProviderAvatar, Skeleton, Spinner, StatusBadge } from './ui';
import { DiffView, type DiffFile } from './DiffView';
import { relativeTime } from './format';
import './MultiplayerPage.css';

type Participant = { name: string; provider: string; branch: string };
type Session = Participant & { id: string; repoPath: string; status: string };
type RoomMessage = {
  id: string;
  role: 'local' | 'peer';
  kind: 'message' | 'reply' | 'notice';
  text: string;
  at: number;
  via?: 'relay' | 'direct';
};
type FileStat = { path: string; add: number; del: number; change?: string };
type ChangeRequest = {
  id: string;
  type: 'edit' | 'commit';
  direction: 'incoming' | 'outgoing';
  title?: string;
  message?: string;
  files: FileStat[];
  diff: DiffFile[];
  status: 'pending' | 'applying' | 'approved' | 'rejected' | 'failed' | 'expired';
  detail?: string;
  commit?: string;
  at: number;
  via: 'relay' | 'direct';
  review?: { tree: string; files: FileStat[]; diff: DiffFile[]; truncated: boolean } | null;
};
type Link = { mode: 'direct' | 'relay'; state: string; code?: string; address?: string; detail?: string };
type Room = {
  id: string;
  repo: string;
  role: 'host' | 'guest';
  online: boolean;
  local: Participant;
  peer: Participant | null;
  messages: RoomMessage[];
  requests?: ChangeRequest[];
  link?: Link;
  invite?: string;
};
type RoomSnapshot = { room: Room | null };
type SessionSelection = { repoPath: string; sessionId: string };
type RoomAction =
  | ({ action: 'host'; invitee?: string } & SessionSelection)
  | ({ action: 'join'; invite: string } & SessionSelection)
  | { action: 'send'; text: string; kind?: 'reply' }
  | { action: 'leave' }
  | { action: 'propose'; type: 'edit'; title: string; files?: string[] }
  | { action: 'propose'; type: 'commit'; message: string }
  | { action: 'decide'; requestId: string; decision: 'approve' | 'reject'; tree?: string };

const roomEndpoint = '/api/multiplayer';
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

// Relay error codes are terse; say what happened and what to do next.
const friendlyErrors: Record<string, string> = {
  invitee_mismatch: 'This invite is reserved for a different GitHub account. Ask your teammate to re-invite your login.',
  invalid_invite: 'That invite is invalid, already used or expired. Ask for a fresh one.',
  room_not_found: 'That room no longer exists. It may have been closed or expired.',
  not_found: 'That room or invite no longer exists.',
  push_required: 'Your GitHub token needs push access to this repository.',
  github_access_denied: 'GitHub denied access to this repository for your token.',
  invalid_credentials: 'The relay rejected your GitHub token. Check GITHANGER_GITHUB_TOKEN.',
  repository_mismatch: 'That room is for a different repository than the session you selected.',
  rate_limited: 'Too many attempts. Wait a moment and try again.',
  github_unavailable: 'GitHub could not be reached to verify access. Try again shortly.',
  relay_capacity: 'The relay is at capacity right now. Try again shortly.',
};

function errorText(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  return friendlyErrors[raw.trim()] ?? raw;
}

function repoName(path: string) {
  return path.split('/').filter(Boolean).pop() ?? path;
}

function RoomSetup({ pending, onAction }: {
  pending: RoomAction['action'] | null;
  onAction: (action: RoomAction) => Promise<boolean>;
}) {
  const sessionLabel = useId();
  const inviteeLabel = useId();
  const inviteLabel = useId();
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [sessionsError, setSessionsError] = useState('');
  const [sessionRequest, setSessionRequest] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [invitee, setInvitee] = useState('');
  const [invite, setInvite] = useState('');
  const selected = sessions?.find((session) => session.id === selectedId);

  useEffect(() => {
    let active = true;
    apiGet<{ sessions: Session[] }>('/api/sessions').then(
      (data) => {
        if (!active) return;
        setSessions(data.sessions);
        setSessionsError('');
      },
      (error: unknown) => {
        if (active) setSessionsError(errorText(error));
      },
    );
    return () => { active = false; };
  }, [sessionRequest]);

  function submit(event: FormEvent<HTMLFormElement>, mode: 'host' | 'join') {
    event.preventDefault();
    if (!selected || pending) return;
    const selection = { sessionId: selected.id, repoPath: selected.repoPath };
    if (mode === 'host') {
      const login = invitee.trim().replace(/^@/, '');
      void onAction({ ...selection, action: 'host', ...(login ? { invitee: login } : {}) });
    } else if (mode === 'join' && invite.trim()) {
      void onAction({ ...selection, action: 'join', invite: invite.trim() });
    }
  }

  return (
    <div className="gh-mp-setup">
      <section className="gh-card" aria-labelledby={sessionLabel}>
        <div className="gh-card-header">
          <h2 id={sessionLabel} className="gh-card-title"><span className="gh-mp-step">1</span>Choose the agent session to share</h2>
          <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" disabled={pending !== null} onClick={() => { setSessions(null); setSessionRequest((r) => r + 1); }}>
            <Icon name="refresh" size={13} />Refresh
          </button>
        </div>
        {sessionsError ? (
          <div className="gh-card-body"><div className="gh-callout is-error" role="alert"><Icon name="alert" /><span className="gh-callout-text">Couldn’t load sessions: {sessionsError}</span></div></div>
        ) : sessions === null ? <Skeleton rows={2} label="Loading local sessions" />
          : sessions.length === 0 ? (
            <EmptyState icon="terminal" title="No local sessions">Start one with <code>githanger run</code>, then refresh.</EmptyState>
          ) : (
            <div className="gh-mp-sessions" role="radiogroup" aria-labelledby={sessionLabel}>
              {sessions.map((session) => {
                const checked = session.id === selectedId;
                return (
                  <label key={session.id} className={`gh-mp-session${checked ? ' is-checked' : ''}`}>
                    <input type="radio" name="gh-mp-session" value={session.id} checked={checked} disabled={pending !== null}
                      onChange={() => setSelectedId(session.id)} />
                    <ProviderAvatar provider={session.provider} name={session.name} live={session.status === 'running'} />
                    <span className="gh-row-main">
                      <span className="gh-row-title gh-truncate">{session.name}</span>
                      <span className="gh-row-sub">
                        <span>{session.provider}</span><span className="gh-faint">·</span>
                        <span className="gh-code gh-truncate">{session.branch}</span><span className="gh-faint">·</span>
                        <span className="gh-truncate">{repoName(session.repoPath)}</span>
                      </span>
                    </span>
                    <StatusBadge status={session.status} />
                    <span className="gh-mp-radio" aria-hidden="true" />
                  </label>
                );
              })}
            </div>
          )}
      </section>

      <div className="gh-mp-options" data-disabled={!selected || undefined}>
        <form className="gh-card gh-mp-option" aria-labelledby={`${inviteeLabel}-title`} onSubmit={(event) => submit(event, 'host')}>
          <div className="gh-card-body gh-mp-option-body">
            <h2 id={`${inviteeLabel}-title`} className="gh-mp-option-title"><span className="gh-mp-step">2</span>Host a room</h2>
            <p className="gh-muted gh-sm" id={`${inviteeLabel}-hint`}>Lock the invite to a teammate’s GitHub login, or leave it blank for a single-use code.</p>
            <label htmlFor={inviteeLabel} className="gh-field">
              <span className="gh-field-label">Teammate’s GitHub login <span className="gh-field-hint">optional</span></span>
              <span className="gh-mp-prefix-input">
                <span aria-hidden="true">@</span>
                <input id={inviteeLabel} type="text" placeholder="octocat" value={invitee} autoComplete="off" spellCheck={false}
                  aria-describedby={`${inviteeLabel}-hint`} disabled={pending !== null} onChange={(event) => setInvitee(event.target.value)} />
              </span>
            </label>
          </div>
          <div className="gh-card-footer gh-mp-option-footer">
            <span>{selected ? <>Shares <strong>{selected.name}</strong></> : 'Select a session first'}</span>
            <button className="gh-btn gh-btn-primary" type="submit" disabled={!selected || pending !== null}>
              {pending === 'host' ? <Spinner /> : null}{pending === 'host' ? 'Creating room…' : 'Create room'}
            </button>
          </div>
        </form>

        <form className="gh-card gh-mp-option" aria-labelledby={`${inviteLabel}-title`} onSubmit={(event) => submit(event, 'join')}>
          <div className="gh-card-body gh-mp-option-body">
            <h2 id={`${inviteLabel}-title`} className="gh-mp-option-title"><span className="gh-mp-step">2</span>Join a room</h2>
            <p className="gh-muted gh-sm">Paste the invite your teammate shared. Your session must be on the same repository.</p>
            <label htmlFor={inviteLabel} className="gh-field">
              Room invite
              <input id={inviteLabel} className="gh-code" type="text" placeholder="ri_…" spellCheck={false} autoComplete="off" value={invite} required
                disabled={pending !== null} onChange={(event) => setInvite(event.target.value)} />
            </label>
          </div>
          <div className="gh-card-footer gh-mp-option-footer">
            <span>{selected ? <>Joins as <strong>{selected.name}</strong></> : 'Select a session first'}</span>
            <button className="gh-btn gh-btn-primary" type="submit" disabled={!selected || !invite.trim() || pending !== null}>
              {pending === 'join' ? <Spinner /> : null}{pending === 'join' ? 'Joining…' : 'Join room'}
            </button>
          </div>
        </form>
      </div>

      <p className="gh-mp-footnote">
        <Icon name="shield" size={14} />
        Messages go through the relay in <code>GITHANGER_RELAY_URL</code>. Terminals, files and credentials never leave this machine.
      </p>
    </div>
  );
}

function RoomInvite({ invite }: { invite: string }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [revealed, setRevealed] = useState(false);

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(invite);
      setCopied('copied');
      window.setTimeout(() => setCopied('idle'), 2000);
    } catch {
      setCopied('failed');
      setRevealed(true);
    }
  }

  return (
    <div className="gh-mp-invite">
      <div className="gh-mp-invite-text">
        <div className="gh-mp-invite-title">Invite your teammate</div>
        <div className="gh-muted gh-sm">Share privately. It works once and expires in 10 minutes.</div>
      </div>
      <div className="gh-mp-invite-code">
        <input aria-label="Room invite" readOnly value={revealed ? invite : `${invite.slice(0, 6)}${'•'.repeat(18)}${invite.slice(-4)}`}
          className="gh-code" onFocus={(event) => { setRevealed(true); event.currentTarget.select(); }} />
        <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" onClick={() => setRevealed((r) => !r)}>{revealed ? 'Hide' : 'Show'}</button>
        <button type="button" className={`gh-btn gh-btn-sm${copied === 'copied' ? ' is-done' : ' gh-btn-primary'}`} onClick={() => void copyInvite()}>
          <Icon name={copied === 'copied' ? 'check' : 'copy'} size={13} />{copied === 'copied' ? 'Copied' : 'Copy'}
        </button>
      </div>
      <span className="gh-sr-only" role="status">{copied === 'copied' ? 'Invite copied.' : copied === 'failed' ? 'Couldn’t copy automatically; the invite is shown for manual copy.' : ''}</span>
    </div>
  );
}

function Participants({ room, connected }: { room: Room; connected: boolean }) {
  return (
    <div className="gh-mp-people">
      <div className="gh-mp-person">
        <ProviderAvatar provider={room.local.provider} name={room.local.name} live />
        <div className="gh-row-main">
          <span className="gh-mp-person-label">You</span>
          <span className="gh-row-title gh-truncate">{room.local.name}</span>
          <span className="gh-row-sub"><span>{room.local.provider}</span><span className="gh-faint">·</span><span className="gh-code gh-truncate">{room.local.branch}</span></span>
        </div>
      </div>
      <div className={`gh-mp-connector${room.link?.mode === 'direct' ? ' is-direct' : ''}`}>
        <div className={`gh-mp-link${connected ? ' is-live' : ''}`} aria-hidden="true"><span /></div>
        {room.peer ? (
          <span className="gh-mp-link-label" title={room.link?.detail}>
            {room.link?.mode === 'direct' ? 'Direct · Wi‑Fi' : 'Relay'}
            {room.link?.mode === 'direct' && room.link.code ? <span className="gh-code">{room.link.code}</span> : null}
          </span>
        ) : null}
      </div>
      {room.peer ? (
        <div className="gh-mp-person">
          <ProviderAvatar provider={room.peer.provider} name={room.peer.name} live={room.online} />
          <div className="gh-row-main">
            <span className="gh-mp-person-label">Teammate</span>
            <span className="gh-row-title gh-truncate">{room.peer.name}</span>
            <span className="gh-row-sub"><span>{room.peer.provider}</span><span className="gh-faint">·</span><span className="gh-code gh-truncate">{room.peer.branch}</span></span>
          </div>
        </div>
      ) : (
        <div className="gh-mp-person is-empty">
          <span className="gh-mp-ghost-avatar"><Spinner /></span>
          <div className="gh-row-main">
            <span className="gh-mp-person-label">Teammate</span>
            <span className="gh-row-title">Waiting to join…</span>
            <span className="gh-row-sub">Their agent appears here once they use the invite.</span>
          </div>
        </div>
      )}
    </div>
  );
}

const statusTone: Record<ChangeRequest['status'], string> = {
  pending: 'waiting', applying: 'waiting', approved: 'online', rejected: 'idle', failed: 'error', expired: 'idle',
};

function RequestCard({ request, room, busy, pending, onAction }: {
  request: ChangeRequest;
  room: Room;
  busy: boolean;
  pending: RoomAction['action'] | null;
  onAction: (action: RoomAction) => Promise<boolean>;
}) {
  const incoming = request.direction === 'incoming';
  const open = incoming && request.status === 'pending';
  const [expanded, setExpanded] = useState(open);
  // Open while it needs a decision; fold away once decided (the outcome stays in the header).
  useEffect(() => { setExpanded(open); }, [open]);
  const peer = room.peer?.name ?? 'Teammate';
  const review = request.review;
  const files = request.type === 'commit' && incoming ? review?.files ?? [] : request.files;
  const diff = request.type === 'commit' && incoming ? review?.diff ?? [] : request.diff;
  const label = request.type === 'edit' ? request.title : request.message?.split('\n')[0];
  const verb = request.type === 'edit' ? 'an edit' : 'a commit';
  const statusText = request.status === 'pending' ? (incoming ? 'Needs your review' : `Waiting for ${peer}`)
    : request.status === 'approved' ? (request.type === 'commit' ? 'Committed' : 'Applied') : request.status;
  return (
    <li className={`gh-mp-request${open ? ' is-open' : ''}`} data-status={request.status}>
      <button type="button" className="gh-mp-request-head" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
        <span className={`gh-mp-request-icon is-${request.type}`}><Icon name={request.type === 'edit' ? 'file' : 'commit'} size={14} /></span>
        <span className="gh-row-main">
          <span className="gh-row-title"><span className="gh-truncate">{label}</span></span>
          <span className="gh-row-sub">
            <span>{incoming ? `${peer} proposed ${verb}` : `You proposed ${verb}`}</span>
            {request.type === 'edit' ? <><span className="gh-faint">·</span><span>{request.files.length} file{request.files.length === 1 ? '' : 's'}</span></> : null}
            <span className="gh-faint">·</span><span>{relativeTime(request.at)}</span>
            <span className="gh-faint">·</span><span>{request.via === 'direct' ? 'direct' : 'relay'}</span>
          </span>
        </span>
        <StatusBadge status={statusTone[request.status]}>{statusText}</StatusBadge>
        <Icon name="chevron" className={`gh-mp-request-chevron${expanded ? ' is-open' : ''}`} />
      </button>
      {expanded ? (
        <div className="gh-mp-request-body">
          {request.type === 'commit' ? (
            <pre className="gh-mp-commit-message">{request.message}</pre>
          ) : null}
          {request.detail ? (
            <div className={`gh-callout ${request.status === 'failed' ? 'is-error' : request.status === 'approved' ? '' : 'is-warn'}`}>
              <Icon name={request.status === 'approved' ? 'check' : 'alert'} />
              <span className="gh-callout-text" style={{ whiteSpace: 'pre-wrap' }}>{request.detail}{request.commit ? <> · <span className="gh-code">{request.commit.slice(0, 10)}</span></> : null}</span>
            </div>
          ) : null}
          {request.type === 'commit' && open ? (
            <p className="gh-muted gh-sm">
              {review && review.files.length
                ? <>This is exactly what will be committed: your currently staged changes ({review.files.length} file{review.files.length === 1 ? '' : 's'}). If anything gets staged after you open this, the approval is refused and you review again.</>
                : 'Nothing is staged in your worktree yet. Approve their edit first, or stage the changes you want committed.'}
            </p>
          ) : null}
          {open || request.status === 'pending' || (request.type === 'edit' && diff.length) ? (
            diff.length ? <DiffView files={diff} /> : files.length ? (
              <ul className="gh-mp-request-files">{files.map((f) => <li key={f.path}><span className="gh-code">{f.path}</span><span style={{ color: 'var(--add-fg)' }}>+{f.add}</span><span style={{ color: 'var(--del-fg)' }}>−{f.del}</span></li>)}</ul>
            ) : null
          ) : null}
          {open ? (
            <div className="gh-mp-request-actions">
              <span className="gh-muted gh-sm">
                {request.type === 'edit'
                  ? <>Applies to <span className="gh-code">{room.local.branch}</span> in your worktree and stages it. Nothing is committed.</>
                  : <>Commits on <span className="gh-code">{room.local.branch}</span> in your worktree. Nothing is pushed.</>}
              </span>
              <span className="gh-page-actions">
                <button type="button" className="gh-btn gh-btn-sm" disabled={busy}
                  onClick={() => void onAction({ action: 'decide', requestId: request.id, decision: 'reject' })}>Reject</button>
                <button type="button" className="gh-btn gh-btn-sm gh-btn-primary"
                  disabled={busy || (request.type === 'commit' && !review?.files.length)}
                  onClick={() => void onAction({ action: 'decide', requestId: request.id, decision: 'approve', ...(request.type === 'commit' ? { tree: review?.tree } : {}) })}>
                  {pending === 'decide' ? <Spinner /> : <Icon name="check" size={13} />}
                  {request.type === 'edit' ? 'Approve & apply' : 'Approve & commit locally'}
                </button>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function RequestsPanel({ room, busy, pending, onAction }: {
  room: Room;
  busy: boolean;
  pending: RoomAction['action'] | null;
  onAction: (action: RoomAction) => Promise<boolean>;
}) {
  const requests = [...(room.requests ?? [])].reverse();
  const waiting = requests.filter((r) => r.direction === 'incoming' && r.status === 'pending').length;
  return (
    <section className="gh-mp-requests" aria-label="Change requests">
      <div className="gh-mp-requests-head">
        <span className="gh-card-title"><Icon name="shield" />Change requests <span className="gh-count">{requests.length}</span></span>
        {waiting ? <StatusBadge status="waiting">{waiting} need{waiting === 1 ? 's' : ''} your review</StatusBadge> : <span className="gh-faint gh-sm">Nothing touches a worktree without its owner’s approval.</span>}
      </div>
      <ul className="gh-mp-request-list">
        {requests.map((request) => <RequestCard key={request.id} request={request} room={room} busy={busy} pending={pending} onAction={onAction} />)}
      </ul>
    </section>
  );
}

function ProposePanel({ mode, peerName, pending, onCancel, onAction }: {
  mode: 'edit' | 'commit';
  peerName: string;
  pending: RoomAction['action'] | null;
  onCancel: () => void;
  onAction: (action: RoomAction) => Promise<boolean>;
}) {
  const [files, setFiles] = useState<FileStat[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (mode !== 'edit') return;
    let active = true;
    apiPost<{ files: FileStat[] }>(roomEndpoint, { action: 'changes' }).then((data) => {
      if (!active) return;
      setFiles(data.files);
      setSelected(new Set(data.files.map((f) => f.path)));
    }, (e: unknown) => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [mode]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mode === 'edit') {
      if (!title.trim() || !selected.size) return;
      void onAction({ action: 'propose', type: 'edit', title: title.trim(), files: [...selected] });
    } else if (message.trim()) {
      void onAction({ action: 'propose', type: 'commit', message: message.trim() });
    }
  };

  return (
    <form className="gh-mp-propose" onSubmit={submit}>
      <div className="gh-mp-propose-head">
        <span className="gh-card-title"><Icon name={mode === 'edit' ? 'file' : 'commit'} />{mode === 'edit' ? `Propose an edit to ${peerName}` : `Ask ${peerName} to commit`}</span>
        <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost gh-btn-icon" aria-label="Close" onClick={onCancel}><Icon name="x" size={13} /></button>
      </div>
      {mode === 'edit' ? (
        <>
          <p className="gh-muted gh-sm">Sends a patch of your tracked changes. {peerName} sees the exact diff and decides; nothing is applied without their approval.</p>
          <label className="gh-field">Title<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add mul() helper" maxLength={200} /></label>
          {error ? <div className="gh-callout is-error"><Icon name="alert" /><span className="gh-callout-text">{error}</span></div>
            : files === null ? <Skeleton rows={1} label="Loading your changes" />
              : files.length === 0 ? <p className="gh-muted gh-sm">You have no tracked changes to propose.</p>
                : (
                  <fieldset className="gh-mp-propose-files">
                    <legend className="gh-sr-only">Files to include</legend>
                    {files.map((f) => (
                      <label key={f.path} className="gh-file-row">
                        <input type="checkbox" checked={selected.has(f.path)} onChange={(e) => setSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(f.path); else next.delete(f.path);
                          return next;
                        })} />
                        <span className="gh-code gh-sm gh-truncate" style={{ flex: 1 }}>{f.path}</span>
                        <span className="gh-code gh-sm" style={{ color: 'var(--add-fg)' }}>+{f.add}</span>
                        <span className="gh-code gh-sm" style={{ color: 'var(--del-fg)' }}>−{f.del}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
        </>
      ) : (
        <>
          <p className="gh-muted gh-sm">{peerName} reviews exactly what they have staged and commits it locally if they approve. Nothing is pushed.</p>
          <label className="gh-field">Commit message<textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Add mul() helper" /></label>
        </>
      )}
      <div className="gh-mp-propose-actions">
        <button type="button" className="gh-btn gh-btn-sm" onClick={onCancel}>Cancel</button>
        <button type="submit" className="gh-btn gh-btn-sm gh-btn-primary" disabled={pending !== null || (mode === 'edit' ? !title.trim() || !selected.size : !message.trim())}>
          {pending === 'propose' ? <Spinner /> : <Icon name="send" size={13} />}{mode === 'edit' ? 'Send for review' : 'Send request'}
        </button>
      </div>
    </form>
  );
}

function RoomDashboard({ room, pending, syncFailed, onAction }: {
  room: Room;
  pending: RoomAction['action'] | null;
  syncFailed: boolean;
  onAction: (action: RoomAction) => Promise<boolean>;
}) {
  const titleId = useId();
  const timelineId = useId();
  const composerId = useId();
  const [draft, setDraft] = useState('');
  const [draftIsReply, setDraftIsReply] = useState(false);
  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [draftError, setDraftError] = useState('');
  const [draftStatus, setDraftStatus] = useState('');
  const [proposing, setProposing] = useState<null | 'edit' | 'commit'>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const followTimeline = useRef(true);
  const lastMessageId = room.messages.at(-1)?.id;
  const busy = pending !== null || draftingId !== null;
  const supportsDraft = room.local.provider === 'codex';
  const canSend = !syncFailed && room.online && room.peer !== null;
  const presence = syncFailed ? { status: 'error', label: 'Status unavailable' }
    : !room.peer ? { status: 'waiting', label: 'Waiting for teammate' }
      : room.online ? { status: 'online', label: 'Connected' } : { status: 'idle', label: 'Teammate offline' };
  const composerHint = syncFailed ? 'Messages can be sent when room updates resume.'
    : !room.peer ? 'You can write while you wait; sending unlocks when your teammate joins.'
      : !room.online ? 'Your teammate is offline. Sending resumes when they reconnect.'
        : `Shared with ${room.peer.name}.`;

  useEffect(() => {
    const timeline = timelineRef.current;
    if (timeline && followTimeline.current) timeline.scrollTo({ top: timeline.scrollHeight, behavior: 'smooth' });
  }, [lastMessageId, room.messages.length, draftingId]);

  async function sendDraft() {
    const text = draft.trim();
    if (!text || !canSend || busy) return;
    setDraftError('');
    setDraftStatus('');
    if (await onAction(draftIsReply ? { action: 'send', text, kind: 'reply' } : { action: 'send', text })) {
      setDraft('');
      setDraftIsReply(false);
      followTimeline.current = true;
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sendDraft();
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void sendDraft();
    }
  }

  async function draftWithCodex(messageId: string) {
    if (busy || draft || !supportsDraft) return;
    setDraftingId(messageId);
    setDraftError('');
    setDraftStatus('');
    try {
      const result = await apiPost<{ draft: string }>(roomEndpoint, { action: 'draft', messageId });
      if (!result.draft.trim()) throw new Error('Codex returned an empty draft.');
      setDraft(result.draft);
      setDraftIsReply(true);
      setDraftStatus('Draft ready. Review or edit it before sending.');
      composerRef.current?.focus();
    } catch (error) {
      setDraftError(errorText(error));
    } finally {
      setDraftingId(null);
    }
  }

  return (
    <section className="gh-card gh-mp-room" aria-labelledby={titleId}>
      <div className="gh-card-header gh-mp-room-header">
        <div className="gh-row-main">
          <h2 id={titleId} className="gh-card-title"><Icon name="repo" />{room.repo}</h2>
          <span className="gh-row-sub">
            <span className="gh-badge is-plain">{room.role === 'host' ? 'Host' : 'Guest'}</span>
            <span>Room</span><span className="gh-code">{room.id}</span>
          </span>
        </div>
        <div className="gh-page-actions">
          {room.peer && room.link ? (
            <span className={`gh-badge is-plain ${room.link.mode === 'direct' ? 'is-online' : ''}`} title={room.link.detail}>
              <Icon name={room.link.mode === 'direct' ? 'shield' : 'link'} size={12} />
              {room.link.mode === 'direct' ? 'Direct link' : room.link.state === 'connecting' || room.link.state === 'negotiating' ? 'Connecting directly…' : 'Relay'}
            </span>
          ) : null}
          <span role="status"><StatusBadge status={presence.status}>{presence.label}</StatusBadge></span>
          <button type="button" className="gh-btn gh-btn-sm gh-btn-danger" disabled={busy} onClick={() => void onAction({ action: 'leave' })}>
            {pending === 'leave' ? <Spinner /> : <Icon name="plug" size={13} />}
            {pending === 'leave' ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </div>
      </div>

      <Participants room={room} connected={canSend} />
      {room.role === 'host' && room.invite && <RoomInvite key={room.invite} invite={room.invite} />}
      {room.peer && room.link?.code && room.link.mode === 'direct' ? (
        <p className="gh-mp-codenote">
          <Icon name="shield" size={13} />
          Encrypted directly over your network. Check that {room.peer.name} sees the same link code <span className="gh-code">{room.link.code}</span>; if not, disconnect.
        </p>
      ) : null}
      {room.requests?.length ? <RequestsPanel room={room} busy={busy} pending={pending} onAction={onAction} /> : null}

      <h3 id={timelineId} className="gh-sr-only">Conversation</h3>
      <div className="gh-mp-timeline" role="log" aria-labelledby={timelineId} tabIndex={0} ref={timelineRef}
        onScroll={(event) => {
          const timeline = event.currentTarget;
          followTimeline.current = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 48;
        }}>
        {room.messages.length === 0 && !draftingId ? (
          <EmptyState icon="people" title="No messages yet">
            {canSend ? 'Say hello, or ask about their branch. Only what you send here is shared.'
              : !syncFailed && !room.peer && room.invite ? 'Share the invite above. The conversation starts once your teammate joins.'
                : 'Messages appear here once the room is connected.'}
          </EmptyState>
        ) : (
          <ol className="gh-mp-messages">
            {room.messages.map((message) => {
              const sender = message.role === 'local' ? 'You' : (room.peer?.name ?? 'Teammate');
              const time = new Date(message.at);
              if (message.kind === 'notice') {
                return <li key={message.id} className="gh-mp-notice"><span>{message.text}</span></li>;
              }
              return (
                <li key={message.id} className="gh-mp-message" data-role={message.role} data-kind={message.kind}>
                  <div className="gh-mp-message-head">
                    <strong>{sender}</strong>
                    {message.kind === 'reply' && <span className="gh-mp-reply-tag"><Icon name="sparkle" size={11} />Agent-drafted reply</span>}
                    <time dateTime={time.toISOString()}>{timeFormat.format(time)}</time>
                    {message.via === 'direct' ? <span className="gh-mp-via" title="Sent over the encrypted direct link"><Icon name="shield" size={11} />direct</span> : null}
                  </div>
                  <div className="gh-mp-bubble">{message.text}</div>
                  {supportsDraft && message.role === 'peer' && (
                    <button className="gh-btn gh-btn-sm gh-btn-ghost gh-mp-draft-button" type="button" disabled={busy || draft !== ''}
                      aria-describedby={`${composerId}-draft-hint`} onClick={() => void draftWithCodex(message.id)}>
                      {draftingId === message.id ? <Spinner /> : <Icon name="sparkle" size={13} />}
                      {draftingId === message.id ? 'Drafting…' : 'Draft reply with Codex'}
                    </button>
                  )}
                </li>
              );
            })}
            {draftingId ? (
              <li className="gh-mp-message is-pending" data-role="local" aria-hidden="true">
                <div className="gh-mp-message-head"><strong>Codex</strong><span className="gh-mp-reply-tag"><Icon name="sparkle" size={11} />drafting locally</span></div>
                <div className="gh-mp-bubble gh-mp-typing"><span /><span /><span /></div>
              </li>
            ) : null}
          </ol>
        )}
      </div>

      {proposing ? <ProposePanel mode={proposing} peerName={room.peer?.name ?? 'your teammate'} pending={pending}
        onCancel={() => setProposing(null)} onAction={async (action) => { const ok = await onAction(action); if (ok) setProposing(null); return ok; }} /> : null}
      <form className="gh-mp-composer" onSubmit={send}>
        <label htmlFor={composerId} className="gh-sr-only">Room message</label>
        <div className={`gh-mp-composer-box${draftIsReply ? ' is-draft' : ''}`}>
          {draftIsReply ? (
            <div className="gh-mp-draft-banner">
              <Icon name="sparkle" size={13} />
              <span>Codex draft. Review and edit before sending; nothing has been shared yet.</span>
              <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost gh-btn-icon" aria-label="Discard draft" onClick={() => { setDraft(''); setDraftIsReply(false); setDraftStatus(''); }}>
                <Icon name="x" size={13} />
              </button>
            </div>
          ) : null}
          <textarea id={composerId} rows={3} value={draft} ref={composerRef} placeholder={room.peer ? `Message ${room.peer.name}…` : 'Write a message…'}
            aria-describedby={`${composerId}-hint${supportsDraft ? ` ${composerId}-draft-hint` : ''}`}
            readOnly={busy} onKeyDown={onComposerKey} onChange={(event) => {
              const value = event.target.value;
              setDraft(value);
              if (!value) setDraftIsReply(false);
              setDraftStatus('');
            }} />
          <div className="gh-mp-composer-bar">
            <span className="gh-mp-composer-tools">
              <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" disabled={!canSend || busy} aria-pressed={proposing === 'edit'}
                onClick={() => setProposing((p) => (p === 'edit' ? null : 'edit'))} title="Send your working changes for your teammate to review and apply">
                <Icon name="file" size={13} />Propose edit
              </button>
              <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" disabled={!canSend || busy} aria-pressed={proposing === 'commit'}
                onClick={() => setProposing((p) => (p === 'commit' ? null : 'commit'))} title="Ask your teammate to commit what they have staged">
                <Icon name="commit" size={13} />Request commit
              </button>
              <span id={`${composerId}-hint`} className="gh-muted gh-sm gh-mp-hint">{composerHint}</span>
            </span>
            <span className="gh-mp-send">
              <span className="gh-faint gh-sm"><span className="gh-kbd">⌘</span> <span className="gh-kbd">↵</span></span>
              <button className="gh-btn gh-btn-primary gh-btn-sm" type="submit" disabled={!draft.trim() || !canSend || busy}>
                {pending === 'send' ? <Spinner /> : <Icon name="send" size={13} />}
                {pending === 'send' ? 'Sending…' : draftIsReply ? 'Send reply' : 'Send'}
              </button>
            </span>
          </div>
        </div>
        {supportsDraft && <p id={`${composerId}-draft-hint`} className="gh-faint gh-sm">
          Codex drafts run locally in read-only mode and stay here until you send them.
        </p>}
        {draftError && <div className="gh-callout is-error" role="alert"><Icon name="alert" /><span className="gh-callout-text">Couldn’t draft with Codex: {draftError}</span></div>}
        <p className="gh-sr-only" role="status">{draftingId ? 'Drafting locally with Codex…' : draftStatus}</p>
      </form>
    </section>
  );
}

export function MultiplayerPage() {
  const [room, setRoom] = useState<Room | null | undefined>();
  const [syncError, setSyncError] = useState('');
  const [actionError, setActionError] = useState('');
  const [pending, setPending] = useState<RoomAction['action'] | null>(null);
  const requestVersion = useRef(0);
  const pollVersion = useRef<number | null>(null);
  const writing = useRef(false);

  const refreshRoom = useCallback(async () => {
    if (writing.current || pollVersion.current !== null) return;
    const version = ++requestVersion.current;
    pollVersion.current = version;
    try {
      const snapshot = await apiGet<RoomSnapshot>(roomEndpoint);
      if (version !== requestVersion.current) return;
      setRoom(snapshot.room);
      setSyncError('');
    } catch (error) {
      if (version === requestVersion.current) setSyncError(errorText(error));
    } finally {
      if (pollVersion.current === version) pollVersion.current = null;
    }
  }, []);

  useEffect(() => {
    void refreshRoom();
    return () => {
      requestVersion.current += 1;
      pollVersion.current = null;
    };
  }, [refreshRoom]);

  useInterval(() => {
    if (document.visibilityState !== 'hidden') void refreshRoom();
  }, 2500);

  async function applyAction(action: RoomAction) {
    if (writing.current) return false;
    writing.current = true;
    const version = ++requestVersion.current;
    pollVersion.current = null;
    setPending(action.action);
    setActionError('');
    try {
      const snapshot = await apiPost<RoomSnapshot>(roomEndpoint, action);
      if (version !== requestVersion.current) return false;
      setRoom(snapshot.room);
      setSyncError('');
      return true;
    } catch (error) {
      if (version === requestVersion.current) setActionError(errorText(error));
      return false;
    } finally {
      writing.current = false;
      if (version === requestVersion.current) setPending(null);
    }
  }

  return (
    <div className="gh-mp">
      <PageHeader
        eyebrow={<><Icon name="people" size={13} />Multiplayer <span className="gh-badge is-info is-plain">Pilot</span></>}
        title="Pair on a repository"
        description="Swap messages and agent-drafted replies with a teammate on the same GitHub repository. Each of you keeps your own terminal and worktree."
      />
      <div className="gh-stack">
        {syncError && (
          <div className="gh-callout is-error" role="alert">
            <Icon name="alert" />
            <span className="gh-callout-text">Couldn’t refresh the room: {syncError}</span>
            <button type="button" className="gh-btn gh-btn-sm" disabled={pending !== null} onClick={() => void refreshRoom()}>Retry</button>
          </div>
        )}
        {actionError && (
          <div className="gh-callout is-error" role="alert">
            <Icon name="alert" />
            <span className="gh-callout-text">{actionError}</span>
            <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost gh-btn-icon" aria-label="Dismiss" onClick={() => setActionError('')}><Icon name="x" size={13} /></button>
          </div>
        )}
        {room === undefined ? (!syncError && <div className="gh-card"><Skeleton rows={2} label="Loading shared room" /></div>)
          : room === null ? <RoomSetup pending={pending} onAction={applyAction} />
            : <RoomDashboard key={room.id} room={room} pending={pending} syncFailed={Boolean(syncError)} onAction={applyAction} />}
      </div>
    </div>
  );
}

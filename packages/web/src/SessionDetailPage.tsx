import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet, apiPost, API_BASE } from './api';
import { EmptyState, Icon, InlineError, PageHeader, ProviderAvatar, Skeleton, Spinner, StatusBadge } from './ui';
import { relativeTime } from './format';

type Session = {
  id: string;
  name: string;
  provider: 'claude' | 'codex' | 'copilot' | 'opencode';
  repoPath: string;
  worktreePath: string;
  branch: string;
  pid: number | null;
  status: 'running' | 'stopped' | 'crashed';
  startedAt: number;
  endedAt: number | null;
};

type Event = { ts: number; kind: string; message?: string | null };

type ApprovalRequest = {
  requestId: string;
  title: string;
  detail?: string;
  meta?: Record<string, unknown>;
};

function parseJson<T>(value: string | null | undefined): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function lower(value: string | null | undefined): string {
  return (value ?? '').toLowerCase();
}

function isHeartbeatOrNoiseEvent(e: Event): boolean {
  const k = lower(e.kind);
  const m = lower(e.message);

  return (
    k.includes('heartbeat') ||
    m === 'heartbeat_ok' ||
    m.includes('heartbeat_ok') ||
    k.includes('stream_ready') ||
    k.includes('connected') ||
    k.includes('ping') ||
    m.includes('node-pty unavailable') ||
    m.includes('fallback:inherit') ||
    m.includes('post_spawn failed')
  );
}

function summarizeEvent(e: Event): string {
  if (e.kind === 'approval_required') return 'Approval required';

  if (e.kind === 'approval_decision') {
    const payload = parseJson<{ decision?: string }>(e.message);
    const decision = payload?.decision ? payload.decision.toLowerCase() : 'updated';
    return `Approval ${decision}`;
  }

  const payload = parseJson<{ text?: string; detail?: string; title?: string; message?: string }>(e.message);
  const text = payload?.text ?? payload?.detail ?? payload?.title ?? payload?.message ?? e.message ?? '';
  const compact = text.replace(/\s+/g, ' ').trim();

  if (compact) return compact.length > 140 ? `${compact.slice(0, 137)}...` : compact;
  return e.kind.replaceAll('_', ' ');
}

function extractEditedPaths(e: Event): string[] {
  const found = new Set<string>();

  const add = (input: string) => {
    const value = input.trim().replace(/^['"]|['"]$/g, '');
    if (!value) return;
    if (value.length > 220) return;

    const pathLike = /(?:\/[\w.-]+)+|(?:[\w.-]+\/)+[\w.-]+|[\w.-]+\.(?:ts|tsx|js|jsx|json|md|yml|yaml|css|scss|html|py|go|rs|java|kt|swift|rb|php|c|cc|cpp|h)/i;
    if (pathLike.test(value)) found.add(value);
  };

  const walk = (node: unknown) => {
    if (!node) return;
    if (typeof node === 'string') {
      const lineRegex = /([./~]?[\w./-]+\.[a-zA-Z0-9]+|\/[\w./-]+)/g;
      for (const match of node.matchAll(lineRegex)) {
        if (match[1]) add(match[1]);
      }
      return;
    }

    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }

    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        const key = k.toLowerCase();
        if (typeof v === 'string' && (key.includes('path') || key.includes('file') || key.includes('target'))) {
          add(v);
        }
        walk(v);
      }
    }
  };

  walk(parseJson<unknown>(e.message));
  walk(e.message ?? '');

  return [...found].slice(0, 3);
}

function findLatestPendingApproval(events: Event[]): ApprovalRequest | null {
  const sorted = [...events].sort((a, b) => b.ts - a.ts);

  for (const e of sorted) {
    if (e.kind === 'approval_decision') return null;

    if (e.kind === 'approval_required') {
      const payload = parseJson<ApprovalRequest>(e.message);
      if (payload?.requestId && payload?.title) return payload;
      return {
        requestId: `unknown-${e.ts}`,
        title: 'Approval required',
        detail: e.message ?? undefined,
      };
    }
  }

  return null;
}

export function SessionDetailPage() {
  const { id } = useParams();
  const [session, setSession] = React.useState<Session | null>(null);
  const [events, setEvents] = React.useState<Event[]>([]);
  const [repoId, setRepoId] = React.useState<string | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = React.useState<ApprovalRequest | null>(null);
  const [includeNoise, setIncludeNoise] = React.useState(false);
  const [deciding, setDeciding] = React.useState<null | 'approve' | 'reject'>(null);

  React.useEffect(() => {
    (async () => {
      setErr(null);
      try {
        const data = await apiGet<{ session?: Session; events?: Event[]; error?: string }>(`/api/sessions2/${id}`);
        if (data.error) throw new Error(data.error);

        const fetchedEvents = data.events ?? [];
        setSession(data.session ?? null);
        setEvents(fetchedEvents);
        setPendingApproval(findLatestPendingApproval(fetchedEvents));

        if (data.session?.repoPath) {
          const r = await apiGet<{ repos: Array<{ id: string; path: string }> }>('/api/repos');
          const match = r.repos.find((x) => x.path === data.session?.repoPath);
          setRepoId(match?.id ?? null);
        }
      } catch (error: unknown) {
        if (error instanceof Error) setErr(error.message);
        else setErr(String(error));
      }
    })();
  }, [id]);

  React.useEffect(() => {
    if (!id) return;
    const stream = new EventSource(`${API_BASE}/api/sessions2/${id}/stream`);

    const onEvent = (raw: MessageEvent<string>) => {
      try {
        const event = JSON.parse(raw.data) as Event;
        setEvents((prev) => [event, ...prev].slice(0, 500));

        if (event.kind === 'approval_required') {
          const payload = parseJson<ApprovalRequest>(event.message);
          if (payload?.requestId && payload?.title) {
            setPendingApproval(payload);
          } else {
            setPendingApproval({
              requestId: `unknown-${event.ts}`,
              title: 'Approval required',
              detail: event.message ?? undefined,
            });
          }
        }

        if (event.kind === 'approval_decision') {
          setPendingApproval(null);
        }
      } catch {
        // ignore malformed payload
      }
    };

    stream.addEventListener('event', onEvent as EventListener);
    stream.onerror = () => {
      // native EventSource auto-reconnects
    };

    return () => {
      stream.removeEventListener('event', onEvent as EventListener);
      stream.close();
    };
  }, [id]);

  const sortedEvents = React.useMemo(() => [...events].sort((a, b) => b.ts - a.ts), [events]);

  const timelineEvents = React.useMemo(() => {
    if (includeNoise) return sortedEvents;
    return sortedEvents.filter((e) => !isHeartbeatOrNoiseEvent(e));
  }, [sortedEvents, includeNoise]);

  if (err) return <InlineError>Couldn’t load this session: {err}</InlineError>;
  if (!session) {
    return (
      <>
        <PageHeader title={<span className="gh-skeleton" style={{ width: 200, height: 22 }} />} />
        <div className="gh-card"><Skeleton rows={4} label="Loading session" /></div>
      </>
    );
  }

  const diffLink = repoId
    ? `/repo/${repoId}/wt?path=${encodeURIComponent(session.worktreePath)}`
    : `/wt?path=${encodeURIComponent(session.worktreePath)}`;

  async function decide(decision: 'approve' | 'reject') {
    if (!pendingApproval || !session) return;
    setDeciding(decision);
    try {
      await apiPost(`/api/sessions2/${session.id}/approval`, { requestId: pendingApproval.requestId, decision });
      setPendingApproval(null);
    } finally {
      setDeciding(null);
    }
  }

  const tone = (kind: string) => (/error|crash|fail/i.test(kind) ? 'is-error' : /approval/i.test(kind) ? 'is-approval' : /start/i.test(kind) ? 'is-start' : '');

  return (
    <>
      <PageHeader
        eyebrow={<><ProviderAvatar provider={session.provider} name={session.name} live={session.status === 'running'} /><span>{session.provider} session</span></>}
        title={session.name}
        description={session.worktreePath}
        mono
        actions={<><StatusBadge status={session.status} /><Link to={diffLink} className="gh-btn"><Icon name="file" size={14} />Review changes</Link></>}
      />

      <div className="gh-stack">
        <div className="gh-card">
          <div className="gh-meta-grid">
            <div className="gh-meta"><span className="gh-meta-label">Branch</span><span className="gh-meta-value gh-code">{session.branch}</span></div>
            <div className="gh-meta"><span className="gh-meta-label">Started</span><span className="gh-meta-value" title={new Date(session.startedAt).toLocaleString()}>{relativeTime(session.startedAt)}</span></div>
            <div className="gh-meta"><span className="gh-meta-label">{session.endedAt ? 'Ended' : 'Process'}</span><span className="gh-meta-value">{session.endedAt ? relativeTime(session.endedAt) : session.pid ? `pid ${session.pid}` : '—'}</span></div>
            <div className="gh-meta"><span className="gh-meta-label">Events</span><span className="gh-meta-value">{events.length}</span></div>
          </div>
        </div>

        {pendingApproval ? (
          <section className="gh-card gh-approval is-pending" aria-labelledby="gh-approval-title">
            <div className="gh-card-header">
              <h2 id="gh-approval-title" className="gh-card-title"><Icon name="shield" />Approval required</h2>
              <StatusBadge status="waiting">Waiting on you</StatusBadge>
            </div>
            <div className="gh-card-body" style={{ display: 'grid', gap: 8 }}>
              <div style={{ fontWeight: 600 }}>{pendingApproval.title}</div>
              {pendingApproval.detail ? <div className="gh-muted" style={{ whiteSpace: 'pre-wrap' }}>{pendingApproval.detail}</div> : null}
              <div className="gh-code gh-faint gh-sm">{pendingApproval.requestId}</div>
            </div>
            <div className="gh-card-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="gh-btn" disabled={deciding !== null} onClick={() => void decide('reject')}>{deciding === 'reject' ? <Spinner /> : null}Reject</button>
              <button type="button" className="gh-btn gh-btn-primary" disabled={deciding !== null} onClick={() => void decide('approve')}>{deciding === 'approve' ? <Spinner /> : <Icon name="check" size={14} />}Approve</button>
            </div>
          </section>
        ) : null}

        <section className="gh-card" aria-labelledby="gh-timeline-title">
          <div className="gh-card-header">
            <h2 id="gh-timeline-title" className="gh-card-title"><Icon name="clock" />Timeline <span className="gh-count">{timelineEvents.length}</span></h2>
            <label className="gh-switch">
              <input type="checkbox" checked={includeNoise} onChange={(e) => setIncludeNoise(e.target.checked)} />
              Show heartbeat and infra noise
            </label>
          </div>
          {timelineEvents.length ? (
            <ol className="gh-timeline">
              {timelineEvents.map((event, idx) => {
                const editedPaths = extractEditedPaths(event);
                const dt = new Date(event.ts);
                return (
                  <li key={`${event.ts}-${idx}`} className={`gh-tl-item ${tone(event.kind)}`}>
                    <time className="gh-tl-time" dateTime={dt.toISOString()} title={dt.toLocaleString()}>{dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                    <span className="gh-tl-dot" aria-hidden="true" />
                    <div style={{ minWidth: 0 }}>
                      <div className="gh-tl-summary">{summarizeEvent(event)}</div>
                      <div className="gh-tl-kind">{event.kind}</div>
                      {editedPaths.length ? <div className="gh-tl-paths">{editedPaths.map((path) => <span key={path} className="gh-chip gh-code">{path}</span>)}</div> : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : <EmptyState icon="clock" title="No events yet">Agent output and approvals stream in here live.</EmptyState>}
        </section>
      </div>
    </>
  );
}

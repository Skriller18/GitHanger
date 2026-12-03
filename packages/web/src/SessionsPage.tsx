import React from 'react';
import { Link } from 'react-router-dom';
import { apiGet, apiPost } from './api';
import { useInterval } from './useInterval';
import { EmptyState, Icon, InlineError, PageHeader, ProviderAvatar, Skeleton, Spinner, StatusBadge } from './ui';
import { errorMessage, relativeTime } from './format';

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
  lastEventTs?: number | null;
};

function hashSeed(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) h = (h * 31 + input.charCodeAt(i)) | 0;
  return Math.abs(h);
}

// Stable, friendly call-sign for each agent session.
function personaFor(session: Session) {
  const first = ['Nova', 'Zara', 'Kiro', 'Milo', 'Echo', 'Vega', 'Nyx', 'Rin', 'Orin', 'Kael'];
  const second = ['Flux', 'Byte', 'Spark', 'Orbit', 'Pulse', 'Forge', 'Drift', 'Wisp', 'Core', 'Glint'];
  const seed = hashSeed(session.id);
  return `${first[seed % first.length]} ${second[(seed >> 2) % second.length]}`;
}

type Filter = 'all' | 'running' | 'stopped' | 'crashed';

export function SessionsPage() {
  const [sessions, setSessions] = React.useState<Session[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [selectedIds, setSelectedIds] = React.useState<Set<string>>(new Set());
  const [deleting, setDeleting] = React.useState(false);
  const [filter, setFilter] = React.useState<Filter>('all');

  const refresh = React.useCallback(async () => {
    try {
      const data = await apiGet<{ sessions: Session[] }>('/api/sessions2');
      setSessions(data.sessions);
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  React.useEffect(() => { void refresh(); }, [refresh]);
  useInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 3000);

  React.useEffect(() => {
    if (!sessions) return;
    const valid = new Set(sessions.map((s) => s.id));
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [sessions]);

  const visible = React.useMemo(() => (sessions ?? []).filter((s) => filter === 'all' || s.status === filter), [sessions, filter]);
  const countFor = (f: Filter) => (sessions ?? []).filter((s) => f === 'all' || s.status === f).length;
  const allVisibleSelected = visible.length > 0 && visible.every((s) => selectedIds.has(s.id));

  function toggleSelection(id: string, checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function deleteSelected() {
    if (!selectedIds.size || deleting) return;
    if (!confirm(`Delete ${selectedIds.size} selected agent session(s)? Their managed worktrees are removed too.`)) return;
    setDeleting(true);
    try {
      await Promise.all([...selectedIds].map((sid) => apiPost(`/api/sessions2/${sid}/delete`, { removeWorktree: true }).catch(() => null)));
      setSelectedIds(new Set());
      await refresh();
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader title="Sessions" description="Every agent GitHanger has launched, each in its own worktree." />
      {err ? <div style={{ marginBottom: 16 }}><InlineError onRetry={() => void refresh()}>Couldn’t load sessions: {err}</InlineError></div> : null}

      <section className="gh-card" aria-label="Agent sessions">
        <div className="gh-toolbar">
          <div className="gh-toolbar-left">
            <input type="checkbox" aria-label="Select all visible sessions" checked={allVisibleSelected} disabled={!visible.length}
              onChange={(e) => setSelectedIds(e.target.checked ? new Set(visible.map((s) => s.id)) : new Set())} />
            <div className="gh-tabs" role="group" aria-label="Filter by status">
              {(['all', 'running', 'stopped', 'crashed'] as const).map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} style={{ textTransform: 'capitalize' }}>
                  {f}<span className="gh-faint">{countFor(f)}</span>
                </button>
              ))}
            </div>
          </div>
          {selectedIds.size ? (
            <button type="button" className="gh-btn gh-btn-sm gh-btn-danger" onClick={deleteSelected} disabled={deleting}>
              {deleting ? <Spinner /> : <Icon name="trash" size={13} />}
              {deleting ? 'Deleting…' : `Delete ${selectedIds.size}`}
            </button>
          ) : <span className="gh-faint gh-sm">Select sessions to delete them</span>}
        </div>

        {sessions === null && !err ? <Skeleton rows={4} label="Loading sessions" /> : visible.length ? (
          <ul className="gh-list">
            {visible.map((s) => {
              const checked = selectedIds.has(s.id);
              return (
                <li key={s.id} className={`gh-list-row is-hover${checked ? ' is-selected' : ''}`}>
                  <input type="checkbox" aria-label={`Select ${s.name}`} checked={checked} onChange={(e) => toggleSelection(s.id, e.target.checked)} />
                  <ProviderAvatar provider={s.provider} name={s.name} live={s.status === 'running'} />
                  <Link to={`/session/${s.id}`} className="gh-row-main">
                    <span className="gh-row-title"><span className="gh-truncate">{s.name}</span><span className="gh-faint" style={{ fontWeight: 400, fontSize: 12 }}>{personaFor(s)}</span></span>
                    <span className="gh-row-sub">
                      <span>{s.provider}</span>
                      <span className="gh-faint">·</span>
                      <Icon name="branch" size={12} />
                      <span className="gh-code gh-truncate">{s.branch}</span>
                      <span className="gh-faint">·</span>
                      <span className="gh-code gh-truncate gh-faint gh-row-path" title={s.worktreePath}>{s.worktreePath}</span>
                    </span>
                  </Link>
                  <span className="gh-row-trailing">
                    <span title={new Date(s.startedAt).toLocaleString()}>{relativeTime(s.lastEventTs ?? s.startedAt)}</span>
                    <StatusBadge status={s.status} />
                    <Link to={`/session/${s.id}`} className="gh-btn gh-btn-sm gh-btn-ghost gh-btn-icon" aria-label={`Open ${s.name}`}><Icon name="chevron" size={14} /></Link>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState icon="terminal" title={sessions?.length ? `No ${filter} sessions` : 'No sessions yet'}>
            {sessions?.length ? 'Try another filter.' : <>Launch an agent with <code>githanger run</code> and it will show up here.</>}
          </EmptyState>
        )}
      </section>
    </>
  );
}

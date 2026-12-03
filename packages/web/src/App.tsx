import React from 'react';
import {
  BrowserRouter,
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useMatch,
  useNavigate,
  useParams,
} from 'react-router-dom';
import './App.css';
import { API_BASE, apiGet, apiPost } from './api';
import { DiffView, type DiffFile } from './DiffView';
import { useInterval } from './useInterval';
import { SessionsPage } from './SessionsPage';
import { SessionDetailPage } from './SessionDetailPage';
import { BranchPage } from './BranchPage';
import { StatusBlock } from './StatusBlock';
import { MultiplayerPage } from './MultiplayerPage';
import { EmptyState, Icon, InlineError, PageHeader, ProviderAvatar, Skeleton, Spinner, StatusBadge, Toast, type IconName } from './ui';
import { errorMessage, relativeTime } from './format';

type Repo = { id: string; name: string; path: string };

type Worktree = {
  path: string;
  branch: string | null;
  head: string | null;
  locked: boolean;
  prunable: boolean;
  dirtyCount: number;
  isManaged?: boolean;
};

type Commit = { hash: string; ts: number; subject: string };
type Branch = { name: string; upstream: string | null; isHead: boolean; createdAt: number | null };
type SessionSummary = { id: string; name: string; provider: string; branch: string; status: string; startedAt?: number };
type ActionMessage = { kind: 'success' | 'error'; text: string } | null;

export default function App() {
  return (
    <BrowserRouter>
      <div className="gh-container">
        <a href="#gh-main" className="gh-skip-link">Skip to content</a>
        <Sidebar />
        <div className="gh-workspace">
          <TopBar />
          <main id="gh-main" className="gh-main" tabIndex={-1}>
            <AnimatedRoutes />
          </main>
        </div>
      </div>
    </BrowserRouter>
  );
}

function AnimatedRoutes() {
  const location = useLocation();
  const wide = /^\/(repo\/[^/]+\/(wt|branch)|wt)/.test(location.pathname.slice(0));
  return (
    <div key={location.pathname} className={`gh-page${wide ? ' is-wide' : ''}`}>
      <Routes location={location}>
        <Route path="/" element={<ReposPage />} />
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/session/:id" element={<SessionDetailPage />} />
        <Route path="/repo/:id" element={<RepoPage />} />
        <Route path="/repo/:id/wt" element={<WorktreePage />} />
        <Route path="/wt" element={<WorktreePage />} />
        <Route path="/repo/:id/branch" element={<BranchPage />} />
        <Route path="/multiplayer" element={<MultiplayerPage />} />
      </Routes>
    </div>
  );
}

const navItems: ReadonlyArray<{ to: string; label: string; icon: IconName; key: string }> = [
  { to: '/', label: 'Repositories', icon: 'repo', key: 'R' },
  { to: '/sessions', label: 'Sessions', icon: 'terminal', key: 'S' },
  { to: '/multiplayer', label: 'Multiplayer', icon: 'people', key: 'M' },
];

type Appearance = 'system' | 'light' | 'dark';

function Sidebar() {
  const inRepo = useMatch('/repo/:id/*');
  const standaloneWorktree = useMatch('/wt');
  const inSession = useMatch('/session/:id');
  const navigate = useNavigate();
  const [online, setOnline] = React.useState<boolean | null>(null);
  const [appearance, setAppearance] = React.useState<Appearance>(() => {
    try {
      const saved = localStorage.getItem('githanger-appearance');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch { /* storage unavailable */ }
    return 'system';
  });

  React.useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.appearance = appearance === 'system' ? (media.matches ? 'dark' : 'light') : appearance;
    };
    apply();
    try { localStorage.setItem('githanger-appearance', appearance); } catch { /* storage unavailable */ }
    if (appearance !== 'system') return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [appearance]);

  // "G then R/S/M" navigation, like Linear. Ignored while typing.
  React.useEffect(() => {
    let armed = 0;
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, [contenteditable]')) return;
      const key = event.key.toLowerCase();
      if (key === 'g') { armed = Date.now(); return; }
      if (Date.now() - armed > 1200) return;
      const item = navItems.find((nav) => nav.key.toLowerCase() === key);
      if (item) { event.preventDefault(); navigate(item.to); }
      armed = 0;
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate]);

  const checkHealth = React.useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
      setOnline(res.ok);
    } catch {
      setOnline(false);
    }
  }, []);
  React.useEffect(() => { void checkHealth(); }, [checkHealth]);
  useInterval(() => { if (document.visibilityState === 'visible') void checkHealth(); }, 5000);

  const apiHost = API_BASE.replace(/^https?:\/\//, '');

  return (
    <aside className="gh-sidebar">
      <Link to="/" className="gh-brand">
        <span className="gh-brand-mark"><Icon name="branch" size={15} /></span>
        <span>GitHanger</span>
        <span className="gh-brand-version">0.1</span>
      </Link>
      <nav className="gh-nav" aria-label="Workspace">
        <div className="gh-nav-label" aria-hidden="true">Workspace</div>
        {navItems.map(({ to, label, icon, key }) => (
          <NavLink
            key={to}
            to={to}
            end
            title={`${label} (G then ${key})`}
            className={({ isActive }) => {
              const isSection = (to === '/' && (inRepo || standaloneWorktree)) || (to === '/sessions' && inSession);
              return `gh-nav-link${isActive || isSection ? ' is-active' : ''}`;
            }}
          >
            <Icon name={icon} />
            {label}
            <span className="gh-kbd" aria-hidden="true">{key}</span>
          </NavLink>
        ))}
      </nav>
      <div className="gh-sidebar-footer">
        <div className="gh-server-status" role="status" title={`Local API ${API_BASE}`}>
          <StatusBadge status={online === null ? 'idle' : online ? 'online' : 'error'}>
            {online === null ? 'Checking' : online ? 'Local' : 'Offline'}
          </StatusBadge>
          <span className="gh-code">{apiHost}</span>
        </div>
        <div className="gh-segmented" role="group" aria-label="Appearance">
          {([['system', 'monitor'], ['light', 'sun'], ['dark', 'moon']] as const).map(([value, icon]) => (
            <button key={value} type="button" aria-pressed={appearance === value} aria-label={`${value} appearance`}
              title={`${value[0].toUpperCase()}${value.slice(1)} appearance`} onClick={() => setAppearance(value)}>
              <Icon name={icon} size={14} />
            </button>
          ))}
        </div>
      </div>
    </aside>
  );
}

function TopBar() {
  const matchRepo = useMatch('/repo/:id/*');
  const repoId = matchRepo?.params?.id;
  const location = useLocation();
  const [repoName, setRepoName] = React.useState<string | null>(null);
  const [me, setMe] = React.useState<{ branch: string; dirty: boolean } | null>(null);

  const crumbs: Array<{ label: string; to?: string }> = [];
  if (location.pathname.startsWith('/session')) {
    crumbs.push({ label: 'Sessions', to: '/sessions' });
    if (location.pathname.startsWith('/session/')) crumbs.push({ label: 'Session detail' });
  } else if (location.pathname.startsWith('/multiplayer')) {
    crumbs.push({ label: 'Multiplayer' });
  } else {
    crumbs.push({ label: 'Repositories', to: '/' });
    if (repoId) crumbs.push({ label: repoName ?? 'Repository', to: `/repo/${repoId}` });
    if (location.pathname.endsWith('/wt') || location.pathname === '/wt') crumbs.push({ label: 'Worktree' });
    if (location.pathname.endsWith('/branch')) crumbs.push({ label: new URLSearchParams(location.search).get('name') ?? 'Branch' });
  }

  React.useEffect(() => {
    if (!repoId) { setRepoName(null); return; }
    let active = true;
    apiGet<{ repos: Repo[] }>('/api/repos')
      .then((data) => { if (active) setRepoName(data.repos.find((repo) => repo.id === repoId)?.name ?? null); })
      .catch(() => { /* breadcrumb falls back to a generic label */ });
    return () => { active = false; };
  }, [repoId]);

  const refreshMe = React.useCallback(async () => {
    if (!repoId) { setMe(null); return; }
    try {
      const m = await apiGet<{ ok: true; branch: string; dirty: boolean }>(`/api/repos/${repoId}/me`);
      setMe({ branch: m.branch, dirty: m.dirty });
    } catch {
      setMe(null);
    }
  }, [repoId]);

  React.useEffect(() => { void refreshMe(); }, [refreshMe, location.pathname]);
  useInterval(() => { if (document.visibilityState === 'visible') void refreshMe(); }, 3000);

  return (
    <header className="gh-topbar">
      <nav className="gh-breadcrumbs" aria-label="Breadcrumb">
        <span className="gh-faint">Workspace</span>
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          return (
            <React.Fragment key={`${crumb.label}-${i}`}>
              <Icon name="chevron" size={14} />
              {crumb.to && !last ? <Link to={crumb.to}>{crumb.label}</Link> : <span aria-current={last ? 'page' : undefined}>{crumb.label}</span>}
            </React.Fragment>
          );
        })}
      </nav>
      {repoId && me ? (
        <span className="gh-chip" title="Current branch in your 'me' worktree">
          <Icon name="branch" size={13} />
          <span className="gh-code">{me.branch}</span>
          <StatusBadge status={me.dirty ? 'waiting' : 'online'}>{me.dirty ? 'Dirty' : 'Clean'}</StatusBadge>
        </span>
      ) : null}
    </header>
  );
}

function useActionToast() {
  const [message, setMessage] = React.useState<ActionMessage>(null);
  const show = React.useCallback((kind: 'success' | 'error', text: string) => {
    setMessage({ kind, text });
    window.setTimeout(() => setMessage((prev) => (prev?.text === text ? null : prev)), 3500);
  }, []);
  return [message, show] as const;
}

function ReposPage() {
  const [repos, setRepos] = React.useState<Repo[] | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [name, setName] = React.useState('');
  const [path, setPath] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [toast, showToast] = useActionToast();

  const refresh = React.useCallback(async () => {
    setErr(null);
    try {
      const data = await apiGet<{ repos: Repo[] }>('/api/repos');
      setRepos(data.repos);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  React.useEffect(() => { void refresh(); }, [refresh]);

  async function onAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !path.trim() || adding) return;
    setAdding(true);
    try {
      await apiPost('/api/repos', { name: name.trim(), path: path.trim() });
      showToast('success', `Registered ${name.trim()}`);
      setName('');
      setPath('');
      await refresh();
    } catch (error) {
      showToast('error', errorMessage(error));
    } finally {
      setAdding(false);
    }
  }

  return (
    <>
      <PageHeader title="Repositories" description="Local repositories GitHanger tracks: their worktrees, branches and agent sessions." />
      <Toast message={toast} />
      <div className="gh-stack">
        <section className="gh-card" aria-labelledby="gh-add-repo">
          <div className="gh-card-header">
            <h2 id="gh-add-repo" className="gh-card-title"><Icon name="plus" />Register a repository</h2>
          </div>
          <form onSubmit={onAdd} className="gh-card-body gh-form-row">
            <label className="gh-field">
              Name
              <input placeholder="my-service" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="gh-field">
              Local path
              <input className="gh-code" placeholder="~/code/my-service" value={path} onChange={(e) => setPath(e.target.value)} />
            </label>
            <button type="submit" className="gh-btn gh-btn-primary" disabled={adding || !name.trim() || !path.trim()}>
              {adding ? <Spinner /> : <Icon name="plus" size={14} />}
              {adding ? 'Adding…' : 'Add repository'}
            </button>
          </form>
        </section>

        {err ? <InlineError onRetry={() => void refresh()}>Couldn’t load repositories: {err}</InlineError> : null}

        <section className="gh-card" aria-labelledby="gh-repo-list">
          <div className="gh-card-header">
            <h2 id="gh-repo-list" className="gh-card-title">
              <Icon name="layers" />Tracked <span className="gh-count">{repos?.length ?? 0}</span>
            </h2>
          </div>
          {repos === null && !err ? <Skeleton rows={2} label="Loading repositories" />
            : repos?.length ? (
              <ul className="gh-list">
                {repos.map((r) => (
                  <li key={r.id}>
                    <Link to={`/repo/${r.id}`} className="gh-list-row">
                      <span className="gh-tile-icon"><Icon name="repo" /></span>
                      <span className="gh-row-main">
                        <span className="gh-row-title">{r.name}</span>
                        <span className="gh-row-sub"><span className="gh-code gh-truncate">{r.path}</span></span>
                      </span>
                      <Icon name="chevron" className="gh-row-chevron" />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon="repo" title="No repositories yet">
                Register a local clone above, or run <code>githanger run</code> inside one.
              </EmptyState>
            )}
        </section>
      </div>
    </>
  );
}

function RepoPage() {
  const { id } = useParams();
  const [repo, setRepo] = React.useState<Repo | null>(null);
  const [worktrees, setWorktrees] = React.useState<Worktree[]>([]);
  const [sessions, setSessions] = React.useState<SessionSummary[] | null>(null);
  const [branches, setBranches] = React.useState<Branch[]>([]);
  const [err, setErr] = React.useState<string | null>(null);
  const [newBranchName, setNewBranchName] = React.useState('');
  const [newBranchSource, setNewBranchSource] = React.useState('');
  const [branchBusy, setBranchBusy] = React.useState(false);
  const [branchQuery, setBranchQuery] = React.useState('');
  const [busyPath, setBusyPath] = React.useState<string | null>(null);
  const [toast, showAction] = useActionToast();
  const sourceRef = React.useRef(newBranchSource);
  sourceRef.current = newBranchSource;

  const refreshRepo = React.useCallback(async () => {
    try {
      const data = await apiGet<{ repo?: Repo; worktrees?: Worktree[]; error?: string }>(`/api/repos/${id}/worktrees`);
      if (!data?.repo) throw new Error(data?.error ?? 'repo_not_found');
      setRepo(data.repo);
      setWorktrees(data.worktrees ?? []);
      const [s, b] = await Promise.all([
        apiGet<{ sessions: SessionSummary[] }>(`/api/sessions2?repoPath=${encodeURIComponent(data.repo.path)}`),
        apiGet<{ branches: Branch[] }>(`/api/repos/${id}/branches`),
      ]);
      setSessions(s.sessions);
      setBranches(b.branches);
      if ((!sourceRef.current || !b.branches.some((branch) => branch.name === sourceRef.current)) && b.branches.length > 0) {
        setNewBranchSource(b.branches[0].name);
      }
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [id]);

  React.useEffect(() => { void refreshRepo(); }, [refreshRepo]);
  useInterval(() => { if (document.visibilityState === 'visible') void refreshRepo(); }, 3000);

  const filteredBranches = React.useMemo(() => {
    const query = branchQuery.trim().toLowerCase();
    if (!query) return branches;
    return branches.filter((branch) => branch.name.toLowerCase().includes(query));
  }, [branches, branchQuery]);

  if (err && !repo) return <InlineError onRetry={() => void refreshRepo()}>Couldn’t load this repository: {err}</InlineError>;
  if (!repo) {
    return (
      <>
        <PageHeader title={<span className="gh-skeleton" style={{ width: 180, height: 22 }} />} />
        <div className="gh-card"><Skeleton rows={3} label="Loading repository" /></div>
      </>
    );
  }

  const running = sessions?.filter((s) => s.status === 'running').length ?? 0;
  const dirty = worktrees.reduce((sum, wt) => sum + wt.dirtyCount, 0);

  return (
    <>
      <PageHeader eyebrow={<><Icon name="repo" size={13} />Repository</>} title={repo.name} description={repo.path} mono />
      <Toast message={toast} />

      <div className="gh-stack">
        <div className="gh-card">
          <div className="gh-stat-row">
            <div className="gh-stat"><span className="gh-stat-value">{worktrees.length}</span><span className="gh-stat-label">Worktrees</span></div>
            <div className="gh-stat"><span className="gh-stat-value">{running}<span className="gh-faint"> / {sessions?.length ?? 0}</span></span><span className="gh-stat-label">Sessions running</span></div>
            <div className="gh-stat"><span className="gh-stat-value">{dirty}</span><span className="gh-stat-label">Uncommitted files</span></div>
          </div>
        </div>

        <div className="gh-grid-2">
          <section className="gh-card" aria-labelledby="gh-repo-sessions">
            <div className="gh-card-header">
              <h2 id="gh-repo-sessions" className="gh-card-title"><Icon name="terminal" />Agent sessions <span className="gh-count">{sessions?.length ?? 0}</span></h2>
            </div>
            {sessions === null ? <Skeleton rows={2} /> : sessions.length ? (
              <ul className="gh-list gh-scroll-y">
                {sessions.map((s) => (
                  <li key={s.id}>
                    <Link to={`/session/${s.id}`} className="gh-list-row">
                      <ProviderAvatar provider={s.provider} name={s.name} live={s.status === 'running'} />
                      <span className="gh-row-main">
                        <span className="gh-row-title gh-truncate">{s.name}</span>
                        <span className="gh-row-sub"><span>{s.provider}</span><span className="gh-faint">·</span><span className="gh-code gh-truncate">{s.branch}</span></span>
                      </span>
                      <span className="gh-row-trailing"><StatusBadge status={s.status} /><Icon name="chevron" className="gh-row-chevron" /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState icon="terminal" title="No sessions yet">
                Start one with <code>githanger run</code> in this repository.
              </EmptyState>
            )}
          </section>

          <section className="gh-card" aria-labelledby="gh-repo-branches">
            <div className="gh-card-header">
              <h2 id="gh-repo-branches" className="gh-card-title"><Icon name="branch" />Branches <span className="gh-count">{branches.length}</span></h2>
            </div>
            <div className="gh-card-body" style={{ display: 'grid', gap: 10, paddingBottom: 8 }}>
              <form
                className="gh-inline-form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const name = newBranchName.trim();
                  const source = newBranchSource.trim();
                  if (!name || !source || branchBusy) return;
                  setBranchBusy(true);
                  try {
                    await apiPost(`/api/repos/${repo.id}/branches`, { name, source });
                    setNewBranchName('');
                    showAction('success', `Created ${name} from ${source}`);
                    await refreshRepo();
                  } catch (error) {
                    showAction('error', errorMessage(error));
                  } finally {
                    setBranchBusy(false);
                  }
                }}
              >
                <select aria-label="Source branch" value={newBranchSource} onChange={(e) => setNewBranchSource(e.target.value)} disabled={branchBusy || !branches.length}>
                  {branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
                </select>
                <input aria-label="New branch name" className="gh-code" value={newBranchName} onChange={(e) => setNewBranchName(e.target.value)} placeholder="new-branch-name" disabled={branchBusy} />
                <button type="submit" className="gh-btn gh-btn-primary" disabled={branchBusy || !newBranchName.trim() || !newBranchSource.trim()}>
                  {branchBusy ? <Spinner /> : null}Create
                </button>
              </form>
              <div className="gh-search">
                <Icon name="search" size={14} />
                <input aria-label="Search branches" value={branchQuery} onChange={(e) => setBranchQuery(e.target.value)} placeholder="Filter branches" />
              </div>
            </div>
            <ul className="gh-list gh-scroll-y" style={{ maxHeight: 248 }}>
              {filteredBranches.map((b) => (
                <li key={b.name}>
                  <Link to={`/repo/${repo.id}/branch?name=${encodeURIComponent(b.name)}&base=main`} className="gh-list-row" style={{ minHeight: 44 }}>
                    <span className="gh-row-main">
                      <span className="gh-row-title"><span className="gh-code gh-truncate">{b.name}</span>{b.isHead ? <span className="gh-badge is-info is-plain">HEAD</span> : null}</span>
                      <span className="gh-row-sub">
                        {b.upstream ? <span className="gh-truncate">↑ {b.upstream}</span> : <span>local only</span>}
                        <span className="gh-faint">·</span>
                        <span>{b.createdAt ? relativeTime(b.createdAt) : 'created —'}</span>
                      </span>
                    </span>
                    <Icon name="chevron" className="gh-row-chevron" />
                  </Link>
                </li>
              ))}
              {!filteredBranches.length ? <li className="gh-empty-text" style={{ padding: '12px 10px' }}>No branches match “{branchQuery}”.</li> : null}
            </ul>
          </section>
        </div>

        <section className="gh-card" aria-labelledby="gh-worktrees">
          <div className="gh-card-header">
            <h2 id="gh-worktrees" className="gh-card-title"><Icon name="layers" />Worktrees <span className="gh-count">{worktrees.length}</span></h2>
          </div>
          <div className="gh-table-scroll" role="region" aria-labelledby="gh-worktrees" tabIndex={0}>
            <table className="gh-table">
              <thead>
                <tr>
                  <th scope="col">Worktree</th>
                  <th scope="col">Changes</th>
                  <th scope="col" className="is-actions"><span className="gh-sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {worktrees.map((wt) => (
                  <tr key={wt.path}>
                    <td style={{ maxWidth: 0, width: '70%' }}>
                      <div className="gh-row-title"><Icon name="branch" size={14} /><span className="gh-code gh-truncate">{wt.branch ?? 'detached HEAD'}</span>{wt.isManaged ? <span className="gh-badge is-plain">managed</span> : null}</div>
                      <div className="gh-row-sub" style={{ marginTop: 2 }}><span className="gh-code gh-truncate">{wt.path}</span></div>
                    </td>
                    <td className="is-num">
                      {wt.dirtyCount ? <StatusBadge status="waiting">{wt.dirtyCount} changed</StatusBadge> : <span className="gh-muted">Clean</span>}
                    </td>
                    <td className="is-actions">
                      <Link to={`/repo/${repo.id}/wt?path=${encodeURIComponent(wt.path)}`} className="gh-btn gh-btn-sm">Open</Link>
                      <button
                        type="button"
                        className="gh-btn gh-btn-sm"
                        disabled={!wt.branch || busyPath !== null}
                        title="Swap this branch into the main checkout"
                        onClick={async () => {
                          if (!wt.branch) return;
                          setBusyPath(wt.path);
                          try {
                            const res = await apiPost<{ fromMainBranch?: string }>(`/api/repos/${repo.id}/jump`, { worktreePath: wt.path });
                            showAction('success', `Swapped main (${res.fromMainBranch ?? 'main'}) with ${wt.branch}`);
                          } catch (e) {
                            showAction('error', errorMessage(e));
                          } finally {
                            setBusyPath(null);
                          }
                        }}
                      >
                        {busyPath === wt.path ? <Spinner /> : null}Jump
                      </button>
                      {wt.isManaged ? (
                        <button
                          type="button"
                          className="gh-btn gh-btn-sm gh-btn-ghost gh-btn-icon"
                          aria-label={`Remove worktree ${wt.path}`}
                          title="Remove worktree"
                          disabled={busyPath !== null}
                          onClick={async () => {
                            if (!confirm(`Remove worktree?\n\n${wt.path}`)) return;
                            setBusyPath(wt.path);
                            try {
                              await apiPost(`/api/repos/${repo.id}/worktrees/remove`, { path: wt.path });
                              await refreshRepo();
                              showAction('success', 'Worktree removed.');
                            } catch (e) {
                              showAction('error', errorMessage(e));
                            } finally {
                              setBusyPath(null);
                            }
                          }}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}

function WorktreePage() {
  const { id } = useParams();
  const nav = useNavigate();
  const params = new URLSearchParams(window.location.search);
  const wtPath = params.get('path') ?? '';
  const repoId = id ?? params.get('repoId') ?? '';

  const [commits, setCommits] = React.useState<Commit[] | null>(null);
  const [commitSkip, setCommitSkip] = React.useState(0);
  const [commitHasMore, setCommitHasMore] = React.useState(true);
  const COMMIT_PAGE = 10;
  const [files, setFiles] = React.useState<DiffFile[]>([]);
  const [filesCached, setFilesCached] = React.useState<DiffFile[]>([]);
  const [info, setInfo] = React.useState<{ branch: string; upstream: string | null; ahead: number; behind: number; lastPushTime: number | null } | null>(null);
  type FileStatus = { xy: string; file: string };
  const [status, setStatus] = React.useState<null | { staged: FileStatus[]; unstaged: FileStatus[]; untracked: FileStatus[] }>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [commitMessage, setCommitMessage] = React.useState('');
  const [actionBusy, setActionBusy] = React.useState<null | 'stage' | 'commit' | 'pull' | 'push'>(null);
  const [toast, showAction] = useActionToast();

  async function runAction(kind: 'stage' | 'commit' | 'pull' | 'push', fn: () => Promise<void>) {
    if (actionBusy) return;
    setActionBusy(kind);
    try {
      await fn();
    } catch (e) {
      showAction('error', errorMessage(e));
    } finally {
      setActionBusy(null);
    }
  }

  const refreshAll = React.useCallback(async () => {
    try {
      const [c, d, s, i, st] = await Promise.all([
        apiGet<{ commits: Commit[] }>(`/api/commits?worktreePath=${encodeURIComponent(wtPath)}&limit=${COMMIT_PAGE}&skip=${commitSkip}`),
        apiGet<{ files: DiffFile[] }>(`/api/diff?worktreePath=${encodeURIComponent(wtPath)}`),
        apiGet<{ files: DiffFile[] }>(`/api/diff?worktreePath=${encodeURIComponent(wtPath)}&cached=true`),
        repoId
          ? apiGet<{ ok: true; branch: string; upstream: string | null; ahead: number; behind: number; lastPushTime: number | null }>(
              `/api/worktree/info?repoId=${encodeURIComponent(repoId)}&worktreePath=${encodeURIComponent(wtPath)}`
            )
          : Promise.resolve({ ok: true, branch: '(unknown)', upstream: null, ahead: 0, behind: 0, lastPushTime: null }),
        repoId
          ? apiGet<{ ok: true; staged: FileStatus[]; unstaged: FileStatus[]; untracked: FileStatus[] }>(
              `/api/worktree/status?repoId=${encodeURIComponent(repoId)}&worktreePath=${encodeURIComponent(wtPath)}`
            )
          : Promise.resolve({ ok: true, staged: [], unstaged: [], untracked: [] }),
      ]);
      setCommits((prev) => (commitSkip === 0 ? c.commits : [...(prev ?? []), ...c.commits]));
      setCommitHasMore(c.commits.length === COMMIT_PAGE);
      setFiles(d.files);
      setFilesCached(s.files);
      setInfo({ branch: i.branch, upstream: i.upstream, ahead: i.ahead, behind: i.behind, lastPushTime: i.lastPushTime });
      setStatus({ staged: st.staged ?? [], unstaged: st.unstaged ?? [], untracked: st.untracked ?? [] });
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [wtPath, repoId, commitSkip]);

  React.useEffect(() => {
    setCommitSkip(0);
    setCommits(null);
    setCommitHasMore(true);
  }, [wtPath]);

  React.useEffect(() => { void refreshAll(); }, [refreshAll]);

  useInterval(() => {
    if (document.visibilityState !== 'visible' || !wtPath || commitSkip !== 0) return;
    void refreshAll();
  }, 3000);

  const gitButton = (kind: 'pull' | 'push', label: string, busyLabel: string, icon: IconName) => (
    <button
      type="button"
      className="gh-btn"
      disabled={!repoId || actionBusy !== null}
      onClick={async () => {
        await runAction(kind, async () => {
          await apiPost(`/api/worktree/${kind}`, { repoId, worktreePath: wtPath });
          showAction('success', `${label} completed.`);
          await refreshAll();
        });
      }}
    >
      {actionBusy === kind ? <Spinner /> : <Icon name={icon} size={14} />}
      {actionBusy === kind ? busyLabel : label}
    </button>
  );

  return (
    <>
      <PageHeader
        eyebrow={<button type="button" className="gh-btn gh-btn-ghost gh-btn-sm" style={{ marginLeft: -8 }} onClick={() => (repoId ? nav(`/repo/${repoId}`) : nav(-1))}><Icon name="chevron-left" size={14} />Back to repository</button>}
        title={info?.branch ?? 'Worktree'}
        description={wtPath}
        mono
        actions={<>{gitButton('pull', 'Pull', 'Pulling…', 'download')}{gitButton('push', 'Push', 'Pushing…', 'upload')}</>}
      />
      <Toast message={toast} />

      <div className="gh-stack">
        <div className="gh-chip-row">
          {info ? (
            <>
              <span className="gh-chip"><Icon name="arrow-up-right" size={13} />{info.ahead} ahead</span>
              <span className="gh-chip"><Icon name="download" size={13} />{info.behind} behind</span>
              <span className="gh-chip gh-code">{info.upstream ? `↑ ${info.upstream}` : 'no upstream'}</span>
              {typeof info.lastPushTime === 'number' ? <span className="gh-chip"><Icon name="clock" size={13} />pushed {relativeTime(info.lastPushTime)}</span> : null}
            </>
          ) : <span className="gh-skeleton" style={{ width: 260, height: 24 }} />}
          {!repoId ? <span className="gh-badge is-warn">Git actions disabled (no repository id)</span> : null}
        </div>

        {err ? <InlineError onRetry={() => void refreshAll()}>Couldn’t refresh this worktree: {err}</InlineError> : null}

        <div className="gh-grid-2 is-uneven">
          <section className="gh-card" aria-labelledby="gh-wt-changes">
            <div className="gh-card-header">
              <h2 id="gh-wt-changes" className="gh-card-title"><Icon name="file" />Changes</h2>
              <button
                type="button"
                className="gh-btn gh-btn-sm"
                disabled={!repoId || actionBusy !== null || !(status?.unstaged.length || status?.untracked.length)}
                onClick={async () => {
                  await runAction('stage', async () => {
                    await apiPost('/api/worktree/stage', { repoId, worktreePath: wtPath });
                    showAction('success', 'Staged all changes.');
                    await refreshAll();
                  });
                }}
              >
                {actionBusy === 'stage' ? <Spinner /> : <Icon name="plus" size={13} />}Stage all
              </button>
            </div>
            <div className="gh-card-body">
              {status === null ? <Skeleton rows={2} /> : (
                <>
                  <StatusBlock
                    title="Unstaged"
                    items={status.unstaged}
                    actions={[
                      { label: 'Stage', kind: 'primary', run: async (file) => { await apiPost('/api/worktree/stage', { repoId, worktreePath: wtPath, file }); await refreshAll(); } },
                      {
                        label: 'Discard', kind: 'danger',
                        confirm: (file) => `Discard changes in ${file}?\n\nThis will revert the file in your working tree.`,
                        run: async (file) => { await apiPost('/api/worktree/discard', { repoId, worktreePath: wtPath, file, kind: 'tracked' }); await refreshAll(); },
                      },
                    ]}
                    disabled={!repoId}
                  />
                  <StatusBlock
                    title="Untracked"
                    items={status.untracked}
                    actions={[
                      { label: 'Stage', kind: 'primary', run: async (file) => { await apiPost('/api/worktree/stage', { repoId, worktreePath: wtPath, file }); await refreshAll(); } },
                      {
                        label: 'Delete', kind: 'danger',
                        confirm: (file) => `Delete untracked file ${file}?`,
                        run: async (file) => { await apiPost('/api/worktree/discard', { repoId, worktreePath: wtPath, file, kind: 'untracked' }); await refreshAll(); },
                      },
                    ]}
                    disabled={!repoId}
                  />
                  <StatusBlock
                    title="Staged"
                    items={status.staged}
                    actions={[
                      { label: 'Unstage', run: async (file) => { await apiPost('/api/worktree/unstage', { repoId, worktreePath: wtPath, file }); await refreshAll(); } },
                      {
                        label: 'Discard', kind: 'danger',
                        confirm: (file) => `Discard staged+unstaged changes in ${file}?\n\nThis will reset the file to HEAD.`,
                        run: async (file) => { await apiPost('/api/worktree/discard', { repoId, worktreePath: wtPath, file, kind: 'tracked' }); await refreshAll(); },
                      },
                    ]}
                    disabled={!repoId}
                  />
                </>
              )}
            </div>
            <form
              className="gh-card-footer gh-composer-row"
              onSubmit={async (e) => {
                e.preventDefault();
                const message = commitMessage.trim();
                if (!message) return;
                await runAction('commit', async () => {
                  await apiPost('/api/worktree/commit', { repoId, worktreePath: wtPath, message });
                  setCommitMessage('');
                  showAction('success', 'Commit created.');
                  await refreshAll();
                });
              }}
            >
              <input aria-label="Commit message" value={commitMessage} onChange={(e) => setCommitMessage(e.target.value)}
                placeholder={status?.staged.length ? `Message for ${status.staged.length} staged file${status.staged.length === 1 ? '' : 's'}` : 'Commit message'}
                disabled={!repoId || actionBusy === 'commit'} />
              <button type="submit" className="gh-btn gh-btn-primary" disabled={!repoId || actionBusy !== null || !commitMessage.trim()}>
                {actionBusy === 'commit' ? <Spinner /> : <Icon name="commit" size={14} />}
                {actionBusy === 'commit' ? 'Committing…' : 'Commit'}
              </button>
            </form>
          </section>

          <section className="gh-card" aria-labelledby="gh-wt-commits">
            <div className="gh-card-header">
              <h2 id="gh-wt-commits" className="gh-card-title"><Icon name="commit" />Recent commits</h2>
              {commitHasMore && commits?.length ? (
                <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" onClick={() => setCommitSkip((s) => s + COMMIT_PAGE)}>Load more</button>
              ) : null}
            </div>
            {commits === null ? <Skeleton rows={3} /> : commits.length ? (
              <ol className="gh-commit-list gh-scroll-y" style={{ maxHeight: 360 }}>
                {commits.map((c) => (
                  <li key={c.hash} className="gh-commit">
                    <span className="gh-commit-dot" aria-hidden="true" />
                    <span style={{ minWidth: 0 }}>
                      <div className="gh-commit-subject gh-truncate">{c.subject}</div>
                      <div className="gh-commit-meta"><span className="gh-commit-hash">{c.hash.slice(0, 7)}</span><span>{relativeTime(c.ts)}</span></div>
                    </span>
                  </li>
                ))}
              </ol>
            ) : <EmptyState icon="commit" title="No commits yet" />}
          </section>
        </div>

        <DiffView title="Working tree" subtitle="Unstaged and untracked" files={files} />
        <DiffView title="Staged" subtitle="Ready to commit" files={filesCached} />
      </div>
    </>
  );
}

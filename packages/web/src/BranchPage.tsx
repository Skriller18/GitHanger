import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiGet } from './api';
import { DiffView, type DiffFile } from './DiffView';
import { useInterval } from './useInterval';
import { EmptyState, Icon, InlineError, PageHeader, Skeleton } from './ui';
import { errorMessage, relativeTime } from './format';

type Commit = { hash: string; ts: number; subject: string };

export function BranchPage() {
  const { id } = useParams();
  const params = new URLSearchParams(window.location.search);
  const branch = params.get('name') ?? '';
  const base = params.get('base') ?? 'main';

  const [commits, setCommits] = React.useState<Commit[] | null>(null);
  const [commitSkip, setCommitSkip] = React.useState(0);
  const [commitHasMore, setCommitHasMore] = React.useState(true);
  const COMMIT_PAGE = 10;
  const [files, setFiles] = React.useState<DiffFile[]>([]);
  const [err, setErr] = React.useState<string | null>(null);

  React.useEffect(() => {
    setCommitSkip(0);
    setCommits(null);
    setCommitHasMore(true);
  }, [id, branch, base]);

  const refresh = React.useCallback(async () => {
    try {
      const [c, d] = await Promise.all([
        apiGet<{ commits: Commit[] }>(`/api/repos/${id}/branch/commits?name=${encodeURIComponent(branch)}&base=${encodeURIComponent(base)}&limit=${COMMIT_PAGE}&skip=${commitSkip}`),
        apiGet<{ files: DiffFile[] }>(`/api/repos/${id}/branch/diff?name=${encodeURIComponent(branch)}&base=${encodeURIComponent(base)}`),
      ]);
      setCommits((prev) => (commitSkip === 0 ? c.commits : [...(prev ?? []), ...c.commits]));
      setCommitHasMore(c.commits.length === COMMIT_PAGE);
      setFiles(d.files);
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [id, branch, base, commitSkip]);

  React.useEffect(() => { if (branch) void refresh(); }, [refresh, branch]);
  useInterval(() => {
    if (document.visibilityState !== 'visible' || commitSkip !== 0 || !branch) return;
    void refresh();
  }, 3000);

  if (!branch) return <EmptyState icon="branch" title="No branch selected">Pick a branch from its repository page.</EmptyState>;

  return (
    <>
      <PageHeader
        eyebrow={<Link to={`/repo/${id}`} className="gh-btn gh-btn-ghost gh-btn-sm" style={{ marginLeft: -8 }}><Icon name="chevron-left" size={14} />Back to repository</Link>}
        title={<span className="gh-code" style={{ fontSize: 22 }}>{branch}</span>}
        description={<>Compared against <span className="gh-code">{base}</span></>}
      />
      <div className="gh-stack">
        {err ? <InlineError onRetry={() => void refresh()}>Couldn’t load this branch: {err}</InlineError> : null}
        <section className="gh-card" aria-labelledby="gh-branch-commits">
          <div className="gh-card-header">
            <h2 id="gh-branch-commits" className="gh-card-title"><Icon name="commit" />Commits ahead of {base} <span className="gh-count">{commits?.length ?? 0}{commitHasMore && commits?.length ? '+' : ''}</span></h2>
            {commitHasMore && commits?.length ? <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" onClick={() => setCommitSkip((s) => s + COMMIT_PAGE)}>Load more</button> : null}
          </div>
          {commits === null ? <Skeleton rows={2} /> : commits.length ? (
            <ol className="gh-commit-list gh-scroll-y">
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
          ) : <EmptyState icon="commit" title="No commits ahead">This branch has no commits beyond {base}, or {base} wasn’t found.</EmptyState>}
        </section>
        <DiffView title="Diff" subtitle={`${base}…${branch}`} files={files} />
      </div>
    </>
  );
}

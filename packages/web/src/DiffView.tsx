import React from 'react';
import { EmptyState, Icon } from './ui';

type Change = {
  type: 'add' | 'del' | 'normal';
  ln?: number;
  ln1?: number;
  ln2?: number;
  content: string;
};

type Chunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  changes: Change[];
};

export type DiffFile = {
  from: string;
  to: string;
  chunks: Chunk[];
};

const fileKey = (f: DiffFile) => (f.to || f.from || '').toString();

function counts(file: DiffFile) {
  let add = 0;
  let del = 0;
  for (const chunk of file.chunks) for (const change of chunk.changes) {
    if (change.type === 'add') add += 1;
    else if (change.type === 'del') del += 1;
  }
  return { add, del };
}

export function DiffView(props: { files: DiffFile[]; title?: string; subtitle?: string }) {
  const [active, setActive] = React.useState<number>(0);
  const [collapsed, setCollapsed] = React.useState<Record<string, boolean>>({});
  const [viewed, setViewed] = React.useState<Record<string, boolean>>({});

  const file = props.files[Math.min(active, Math.max(props.files.length - 1, 0))];
  const activeKey = file ? fileKey(file) : '';

  React.useEffect(() => { setActive(0); }, [props.files.length]);
  React.useEffect(() => {
    if (activeKey) setViewed((v) => (v[activeKey] ? v : { ...v, [activeKey]: true }));
  }, [activeKey]);

  const totals = React.useMemo(() => props.files.reduce((acc, f) => {
    const c = counts(f);
    return { add: acc.add + c.add, del: acc.del + c.del };
  }, { add: 0, del: 0 }), [props.files]);

  const header = props.title ? (
    <div className="gh-card-header">
      <h2 className="gh-card-title">
        <Icon name="file" />{props.title}
        {props.subtitle ? <span className="gh-muted" style={{ fontWeight: 400 }}>· {props.subtitle}</span> : null}
        <span className="gh-count">{props.files.length}</span>
      </h2>
      {props.files.length ? (
        <span className="gh-chip-row gh-code gh-sm">
          <span style={{ color: 'var(--add-fg)' }}>+{totals.add}</span>
          <span style={{ color: 'var(--del-fg)' }}>−{totals.del}</span>
        </span>
      ) : null}
    </div>
  ) : null;

  if (!props.files.length || !file) {
    return (
      <section className="gh-card">
        {header}
        <EmptyState icon="check" title="Nothing to review">No changes in this view.</EmptyState>
      </section>
    );
  }

  const isCollapsed = !!collapsed[activeKey];
  const fileCounts = counts(file);
  // Size the pane to its content: short diffs stay compact, long ones scroll.
  const codeLines = isCollapsed ? 2 : file.chunks.reduce((n, c) => n + c.changes.length + 1, 0);
  const paneHeight = Math.min(560, Math.max(200, codeLines * 19.2 + 64, props.files.length * 36 + 16));

  return (
    <section className="gh-card">
      {header}
      <div className="gh-diff" style={{ height: paneHeight }}>
        <div className="gh-diff-files" role="list" aria-label="Changed files">
          {props.files.map((f, i) => {
            const k = fileKey(f);
            const c = counts(f);
            return (
              <button key={k} type="button" role="listitem" className="gh-diff-file" aria-current={i === active ? 'true' : undefined} onClick={() => setActive(i)} title={k}>
                <Icon name="file" size={14} />
                <span className="gh-code gh-truncate" style={{ flex: 1 }}>{k.split('/').pop()}</span>
                <span className="gh-code gh-sm" style={{ color: 'var(--add-fg)' }}>+{c.add}</span>
                <span className="gh-code gh-sm" style={{ color: 'var(--del-fg)' }}>−{c.del}</span>
                {!viewed[k] ? <span className="gh-new-dot" aria-label="not viewed" /> : null}
              </button>
            );
          })}
        </div>

        <div className="gh-diff-main">
          <div className="gh-diff-main-head">
            <span className="gh-code gh-truncate">{activeKey}</span>
            <span className="gh-chip-row">
              <span className="gh-code gh-sm" style={{ color: 'var(--add-fg)' }}>+{fileCounts.add}</span>
              <span className="gh-code gh-sm" style={{ color: 'var(--del-fg)' }}>−{fileCounts.del}</span>
              <button type="button" className="gh-btn gh-btn-sm gh-btn-ghost" onClick={() => setCollapsed((m) => ({ ...m, [activeKey]: !m[activeKey] }))}>
                {isCollapsed ? 'Expand' : 'Collapse'}
              </button>
            </span>
          </div>
          {isCollapsed ? (
            <div className="gh-empty-text" style={{ padding: 16 }}>File collapsed.</div>
          ) : (
            <div className="gh-diff-code">
              {file.chunks.map((chunk, idx) => (
                <React.Fragment key={idx}>
                  <div className="gh-diff-hunk">{`@@ -${chunk.oldStart},${chunk.oldLines} +${chunk.newStart},${chunk.newLines} @@`}</div>
                  {chunk.changes.map((ch, i) => (
                    <div key={i} className={`gh-diff-line${ch.type === 'add' ? ' is-add' : ch.type === 'del' ? ' is-del' : ''}`}>
                      <span>{ch.type === 'add' ? '' : ch.type === 'del' ? ch.ln : (ch.ln1 ?? '')}</span>
                      <span>{ch.type === 'del' ? '' : ch.type === 'add' ? ch.ln : (ch.ln2 ?? '')}</span>
                      <span>{ch.type === 'add' ? '+' : ch.type === 'del' ? '−' : ''}</span>
                      <span>{ch.content.replace(/^[+\- ]/, '')}</span>
                    </div>
                  ))}
                </React.Fragment>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

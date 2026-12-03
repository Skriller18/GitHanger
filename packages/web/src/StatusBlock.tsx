import React from 'react';
import { Spinner } from './ui';

function xyKind(xy: string) {
  if (/A|\?/.test(xy)) return 'is-add';
  if (/D/.test(xy)) return 'is-del';
  return '';
}

export function StatusBlock(props: {
  title: string;
  items: Array<{ xy: string; file: string }>;
  actions: Array<{
    label: string;
    kind?: 'primary' | 'danger' | 'default';
    confirm?: (file: string) => string;
    run: (file: string) => Promise<void> | void;
  }>;
  disabled?: boolean;
}) {
  const { title, items, actions, disabled } = props;
  const [busy, setBusy] = React.useState<string | null>(null);

  return (
    <div className="gh-status-block">
      <div className="gh-status-head">
        <span>{title}</span>
        <span className="gh-count">{items.length}</span>
      </div>

      {!items.length ? (
        <div className="gh-faint gh-sm" style={{ padding: '2px 6px' }}>Nothing here</div>
      ) : (
        <div className="gh-scroll-y" style={{ maxHeight: 156 }}>
          {items.map((it) => {
            const rowKey = `${it.xy}:${it.file}`;
            return (
              <div key={rowKey} className="gh-file-row">
                <span className={`gh-xy ${xyKind(it.xy)}`} title={`git status ${it.xy.trim() || it.xy}`}>{it.xy.trim() || '·'}</span>
                <span className="gh-code gh-truncate gh-sm" style={{ flex: 1 }} title={it.file}>{it.file}</span>
                {actions.length ? (
                  <span className="gh-file-actions">
                    {actions.map((a) => (
                      <button
                        key={a.label}
                        type="button"
                        disabled={disabled || busy !== null}
                        className={`gh-btn gh-btn-sm${a.kind === 'danger' ? ' gh-btn-ghost gh-btn-danger' : a.kind === 'primary' ? '' : ' gh-btn-ghost'}`}
                        onClick={async () => {
                          if (a.confirm && !confirm(a.confirm(it.file))) return;
                          setBusy(`${rowKey}:${a.label}`);
                          try { await a.run(it.file); } finally { setBusy(null); }
                        }}
                      >
                        {busy === `${rowKey}:${a.label}` ? <Spinner /> : null}{a.label}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import React from 'react';

export type IconName =
  | 'branch' | 'repo' | 'terminal' | 'people' | 'chevron' | 'chevron-left' | 'plus' | 'search' | 'refresh'
  | 'copy' | 'check' | 'sun' | 'moon' | 'monitor' | 'sparkle' | 'send' | 'x' | 'trash' | 'arrow-up-right'
  | 'commit' | 'alert' | 'link' | 'plug' | 'clock' | 'file' | 'upload' | 'download' | 'layers' | 'shield';

const paths: Record<IconName, React.ReactNode> = {
  branch: <><circle cx="6" cy="5" r="2" /><circle cx="6" cy="15" r="2" /><circle cx="14" cy="5" r="2" /><path d="M6 7v6m8-6a5 5 0 0 1-5 5H6" /></>,
  repo: <><path d="M4.5 4.5A1.5 1.5 0 0 1 6 3h9v12H6a1.5 1.5 0 0 0-1.5 1.5Z" /><path d="M4.5 16.5A1.5 1.5 0 0 0 6 18h9v-3" /></>,
  terminal: <><rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2" /><path d="m6 8 2 2-2 2m4 0h4" /></>,
  people: <><circle cx="7.5" cy="7" r="2.5" /><path d="M3 16v-.5A3.5 3.5 0 0 1 6.5 12h2a3.5 3.5 0 0 1 3.5 3.5v.5" /><path d="M13 4.6a2.5 2.5 0 0 1 0 4.8M15 12.2a3.5 3.5 0 0 1 2 3.3v.5" /></>,
  chevron: <path d="m8 5.5 4.5 4.5L8 14.5" />,
  'chevron-left': <path d="M12 5.5 7.5 10l4.5 4.5" />,
  plus: <path d="M10 4.5v11M4.5 10h11" />,
  search: <><circle cx="9" cy="9" r="5" /><path d="m13 13 3.5 3.5" /></>,
  refresh: <><path d="M16 10a6 6 0 1 1-1.8-4.3" /><path d="M16 3.5V7h-3.5" /></>,
  copy: <><rect x="7" y="7" width="9.5" height="9.5" rx="1.75" /><path d="M13 4.5A1.5 1.5 0 0 0 11.5 3H5a2 2 0 0 0-2 2v6.5A1.5 1.5 0 0 0 4.5 13" /></>,
  check: <path d="m4.5 10.5 3.5 3.5 7.5-8" />,
  sun: <><circle cx="10" cy="10" r="3" /><path d="M10 2.5v1.5m0 12v1.5M2.5 10H4m12 0h1.5M4.7 4.7l1 1m8.6 8.6 1 1m0-10.6-1 1m-8.6 8.6-1 1" /></>,
  moon: <path d="M16 12.2A6.5 6.5 0 0 1 7.8 4a6.5 6.5 0 1 0 8.2 8.2Z" />,
  monitor: <><rect x="2.75" y="3.5" width="14.5" height="10" rx="1.75" /><path d="M7 16.5h6m-3-3v3" /></>,
  sparkle: <><path d="M10 3.5 11.4 8.6 16.5 10l-5.1 1.4L10 16.5l-1.4-5.1L3.5 10l5.1-1.4Z" /><path d="M15.5 3v2.5M14.25 4.25h2.5" /></>,
  send: <><path d="M3.5 10 16.5 3.5 13 16.5l-3.2-5.3Z" /><path d="m9.8 11.2 6.7-7.7" /></>,
  x: <path d="m5.5 5.5 9 9m0-9-9 9" />,
  trash: <><path d="M4 6h12M8 6V4.5h4V6m-6.5 0 .7 9.5a1.5 1.5 0 0 0 1.5 1.5h4.6a1.5 1.5 0 0 0 1.5-1.5L14.5 6" /></>,
  'arrow-up-right': <path d="M7 13 13 7m-5 0h5v5" />,
  commit: <><circle cx="10" cy="10" r="3" /><path d="M2.5 10H7m6 0h4.5" /></>,
  alert: <><path d="M10 3.5 17.5 16.5h-15Z" /><path d="M10 8.5v3.5m0 2.2v.1" /></>,
  link: <><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8" /><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.8-.8" /></>,
  plug: <><path d="M7 3v4m6-4v4M5 7h10v2.5a5 5 0 0 1-10 0Z" /><path d="M10 14.5V17" /></>,
  clock: <><circle cx="10" cy="10" r="7" /><path d="M10 6v4l2.5 1.5" /></>,
  file: <><path d="M5 2.75h6.5L15 6.25v11H5Z" /><path d="M11.5 2.75v3.5H15" /></>,
  upload: <><path d="M10 13V3.5m-4 4 4-4 4 4" /><path d="M3.5 13v2.5a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V13" /></>,
  download: <><path d="M10 3.5V13m-4-4 4 4 4-4" /><path d="M3.5 13v2.5a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1V13" /></>,
  layers: <><path d="m10 3 7 3.75-7 3.75-7-3.75Z" /><path d="m3 10.25 7 3.75 7-3.75M3 13.75l7 3.75 7-3.75" /></>,
  shield: <><path d="M10 2.75 16 5v4.5c0 3.7-2.6 6.6-6 7.75-3.4-1.15-6-4.05-6-7.75V5Z" /><path d="m7.5 10 1.8 1.8 3.2-3.6" /></>,
};

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`gh-icon${className ? ` ${className}` : ''}`} width={size} height={size} viewBox="0 0 20 20" fill="none"
      stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span className="gh-spinner" role={label ? 'status' : undefined} aria-label={label} />;
}

export function PageHeader({ eyebrow, title, description, actions, mono }: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <header className="gh-page-header">
      <div className="gh-page-header-text">
        {eyebrow ? <div className="gh-eyebrow">{eyebrow}</div> : null}
        <h1 className="gh-title">{title}</h1>
        {description ? <p className={`gh-subtitle${mono ? ' gh-code' : ''}`}>{description}</p> : null}
      </div>
      {actions ? <div className="gh-page-actions">{actions}</div> : null}
    </header>
  );
}

export type Status = 'running' | 'stopped' | 'crashed' | 'idle' | 'online' | 'offline' | 'waiting' | 'error';

export function StatusBadge({ status, children }: { status: Status | string; children?: React.ReactNode }) {
  return (
    <span className={`gh-badge is-${status}${children !== undefined ? ' is-plain' : ''}`}>
      <span className="gh-dot" aria-hidden="true" />
      {children ?? status}
    </span>
  );
}

export function EmptyState({ icon, title, children, action }: {
  icon: IconName;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="gh-empty">
      <span className="gh-empty-icon"><Icon name={icon} size={18} /></span>
      <div className="gh-empty-title">{title}</div>
      {children ? <div className="gh-empty-text">{children}</div> : null}
      {action ? <div className="gh-empty-action">{action}</div> : null}
    </div>
  );
}

export function Skeleton({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div className="gh-skeleton-list" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="gh-skeleton-row">
          <span className="gh-skeleton gh-skeleton-avatar" />
          <span className="gh-skeleton-lines">
            <span className="gh-skeleton" style={{ width: `${55 - i * 8}%` }} />
            <span className="gh-skeleton is-thin" style={{ width: `${35 + i * 6}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

export function Toast({ message }: { message: { kind: 'error' | 'success'; text: string } | null }) {
  return (
    <div className="gh-toast-region" role="status" aria-live="polite" aria-atomic="true">
      {message ? (
        <div key={message.text} className={`gh-toast is-${message.kind}`}>
          <Icon name={message.kind === 'success' ? 'check' : 'alert'} />
          <span>{message.text}</span>
        </div>
      ) : null}
    </div>
  );
}

export function InlineError({ children, onRetry }: { children: React.ReactNode; onRetry?: () => void }) {
  return (
    <div className="gh-callout is-error" role="alert">
      <Icon name="alert" />
      <div className="gh-callout-text">{children}</div>
      {onRetry ? <button type="button" className="gh-btn gh-btn-sm" onClick={onRetry}>Retry</button> : null}
    </div>
  );
}

export function ProviderAvatar({ provider, name, live }: { provider: string; name: string; live?: boolean }) {
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <span className={`gh-avatar is-${provider}${live ? ' is-live' : ''}`} aria-hidden="true">
      {initial}
    </span>
  );
}

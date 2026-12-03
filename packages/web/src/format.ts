export function relativeTime(ts: number | null | undefined, now = Date.now()) {
  if (!ts) return '—';
  const diff = Math.round((now - ts) / 1000);
  if (Math.abs(diff) < 45) return 'just now';
  const mins = Math.round(diff / 60);
  if (Math.abs(mins) < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

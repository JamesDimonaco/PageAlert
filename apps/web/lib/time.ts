export function timeAgo(timestamp?: number, now = Date.now()): string {
  if (!timestamp) return "Never";
  const seconds = Math.floor((now - timestamp) / 1000);
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function timeUntil(timestamp?: number): string {
  if (!timestamp || timestamp <= Date.now()) return "";
  const seconds = Math.floor((timestamp - Date.now()) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `in ${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `in ${Math.floor(seconds / 3600)}h`;
  return `in ${Math.floor(seconds / 86400)}d`;
}

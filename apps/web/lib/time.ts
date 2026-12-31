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

/** "today at 05:07", "yesterday at 16:10", "30 Dec at 09:02" */
export function dayAndTime(timestamp: number, now: number): string {
  const date = new Date(timestamp);
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const daysBack = (days: number) => {
    const day = new Date(now);
    day.setDate(day.getDate() - days);
    return day.toDateString() === date.toDateString();
  };
  const year = date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  const day = daysBack(0) ? "today" : daysBack(1) ? "yesterday" : date.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...year });
  return `${day} at ${time}`;
}

/** "20 minutes", "2 hours", "3 days" */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const [count, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

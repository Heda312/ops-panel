const JAKARTA_TZ = "Asia/Jakarta";

function parseIsoDate(iso: string): Date | null {
  // Trim nanosecond fractional precision (>3 digits) from Docker/RFC3339 timestamps
  const trimmedFraction = iso.replace(/(\.\d{3})\d+/, "$1");
  const normalized =
    trimmedFraction.endsWith("Z") || /[+-]\d{2}:\d{2}$/.test(trimmedFraction)
      ? trimmedFraction
      : `${trimmedFraction}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatJakartaTime(
  iso: string | null | undefined,
  emptyLabel = "Never",
): string {
  if (!iso) return emptyLabel;
  try {
    const date = parseIsoDate(iso);
    if (!date) return iso;
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: JAKARTA_TZ,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return iso;
  }
}

/**
 * Format any ISO timestamp (or current time if omitted) into compact HH:MM:SS (24-hour).
 */
export function formatCompactTime(input?: string | Date | null): string {
  try {
    const date =
      input instanceof Date
        ? input
        : typeof input === "string" && input.trim()
          ? parseIsoDate(input.trim()) ?? new Date()
          : new Date();
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: JAKARTA_TZ,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return "--:--:--";
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function formatRate(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function formatUptime(seconds: number): string {
  if (!seconds || seconds < 0) return "0m";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

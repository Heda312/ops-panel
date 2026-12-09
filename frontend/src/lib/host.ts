/**
 * Resolve the Linux host device's actual LAN IP reported by the backend.
 * Never rewrites the host IP to a reverse-proxy domain opened in the browser,
 * so default container/service port links always point to http://<host-lan-ip>:<port>.
 */
export function resolveHostLanIp(backendLanIp?: string | null): string {
  const cleanedBackend = (backendLanIp ?? "").trim();
  if (cleanedBackend && cleanedBackend.toLowerCase() !== "auto") {
    return cleanedBackend;
  }
  const browserHost = typeof window !== "undefined" ? window.location.hostname.trim() : "";
  if (browserHost && /^(\d{1,3}\.){3}\d{1,3}$/.test(browserHost)) {
    return browserHost;
  }
  return browserHost || "localhost";
}

/**
 * Build a clickable HTTP URL for an exposed container or host port using the host device's LAN IP.
 * Never substitutes the Ops Panel reverse-proxy browser domain.
 */
export function resolvePortUrl(
  port: number | null | undefined,
  backendLanIp?: string | null,
  fallbackUrl?: string | null,
): string | null {
  if (port && Number.isFinite(port)) {
    return `http://${resolveHostLanIp(backendLanIp)}:${port}`;
  }
  if (!fallbackUrl) return null;
  return fallbackUrl.replace(/\/$/, "");
}

/**
 * Format a full URL into a compact readable label (strips http(s):// and trailing slash).
 */
export function formatUrlLabel(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

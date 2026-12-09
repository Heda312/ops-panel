import type { NavTab } from "../components/AppShell";

const LAST_ROUTE_KEY = "ops_panel_last_route";

const TAB_TO_PATH: Record<NavTab, string> = {
  overview: "/overview",
  services: "/services",
  automations: "/automations",
  connections: "/connections",
  docs: "/docs",
};

const PATH_TO_TAB: Record<string, NavTab> = {
  "/overview": "overview",
  "/services": "services",
  "/automations": "automations",
  "/connections": "connections",
  "/docs": "docs",
};

export interface ParsedRoute {
  tab: NavTab;
  params: URLSearchParams;
}

export function pathForTab(tab: NavTab): string {
  return TAB_TO_PATH[tab];
}

export function parseTabFromPath(pathname: string): NavTab | null {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return PATH_TO_TAB[normalized] ?? null;
}

function saveLastRoute(fullPath: string): void {
  try {
    window.sessionStorage.setItem(LAST_ROUTE_KEY, fullPath);
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function getInitialRoute(): ParsedRoute {
  const currentTab = parseTabFromPath(window.location.pathname);
  if (currentTab) {
    const full = `${window.location.pathname}${window.location.search}`;
    saveLastRoute(full);
    return { tab: currentTab, params: new URLSearchParams(window.location.search) };
  }

  // Root "/" -> restore last session route if available, otherwise default to /overview
  try {
    const saved = window.sessionStorage.getItem(LAST_ROUTE_KEY);
    if (saved) {
      const url = new URL(saved, window.location.origin);
      const savedTab = parseTabFromPath(url.pathname);
      if (savedTab) {
        window.history.replaceState({}, "", `${url.pathname}${url.search}`);
        return { tab: savedTab, params: url.searchParams };
      }
    }
  } catch {
    // Fall back to overview
  }

  window.history.replaceState({}, "", TAB_TO_PATH.overview);
  saveLastRoute(TAB_TO_PATH.overview);
  return { tab: "overview", params: new URLSearchParams() };
}

export function parseCurrentRoute(): ParsedRoute {
  const tab = parseTabFromPath(window.location.pathname) ?? "overview";
  return { tab, params: new URLSearchParams(window.location.search) };
}

export function navigateToTab(
  tab: NavTab,
  options: { replace?: boolean; preserveContainer?: boolean } = {},
): void {
  const targetPath = TAB_TO_PATH[tab];
  const nextParams = new URLSearchParams();
  if (options.preserveContainer) {
    const current = new URLSearchParams(window.location.search);
    const container = current.get("container");
    const drawerTab = current.get("drawerTab");
    if (container) nextParams.set("container", container);
    if (drawerTab) nextParams.set("drawerTab", drawerTab);
  }
  const qs = nextParams.toString();
  const full = qs ? `${targetPath}?${qs}` : targetPath;
  if (options.replace) {
    window.history.replaceState({}, "", full);
  } else if (`${window.location.pathname}${window.location.search}` !== full) {
    window.history.pushState({}, "", full);
  }
  saveLastRoute(full);
}

export function setRouteQueryParam(key: string, value: string | null): void {
  const params = new URLSearchParams(window.location.search);
  if (value === null || value === "") {
    params.delete(key);
  } else {
    params.set(key, value);
  }
  const qs = params.toString();
  const pathname = parseTabFromPath(window.location.pathname)
    ? window.location.pathname
    : TAB_TO_PATH.overview;
  const full = qs ? `${pathname}?${qs}` : pathname;
  if (`${window.location.pathname}${window.location.search}` !== full) {
    window.history.replaceState({}, "", full);
  }
  saveLastRoute(full);
}

export function getRouteQueryParam(key: string): string | null {
  return new URLSearchParams(window.location.search).get(key);
}

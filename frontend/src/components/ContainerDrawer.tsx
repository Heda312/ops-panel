import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  ExternalLink,
  GitBranch,
  Lock,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Terminal,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { resolvePortUrl } from "../lib/host";
import { getRouteQueryParam, setRouteQueryParam } from "../lib/router";
import { useSSE } from "../lib/sse";
import { formatJakartaTime } from "../lib/time";
import type { ContainerInspect, ContainerItem } from "../lib/types";
import { SkeletonBlock } from "./SkeletonBlock";
import { useToast } from "./ToastProvider";
import { VoxelBadge } from "./VoxelBadge";
import { VoxelButton } from "./VoxelButton";

interface ContainerDrawerProps {
  container: ContainerItem | null;
  lanIp: string;
  onClose: () => void;
  onRefresh: () => void;
}

type DrawerTab = "logs" | "controls" | "env";
type LogLevelFilter = "all" | "error" | "warn";

interface LogFrame {
  line: string;
  level: "info" | "warn" | "error";
}

export function ContainerDrawer({ container, lanIp, onClose, onRefresh }: ContainerDrawerProps) {
  const { pushToast } = useToast();
  const [tab, setTab] = useState<DrawerTab>(() => {
    const fromUrl = getRouteQueryParam("drawerTab");
    if (fromUrl === "logs" || fromUrl === "controls" || fromUrl === "env") {
      return fromUrl;
    }
    return "logs";
  });
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [paused, setPaused] = useState(false);
  const [logs, setLogs] = useState<LogFrame[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [inspectData, setInspectData] = useState<ContainerInspect | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const containerName = container?.name ?? null;
  const prevContainerRef = useRef<string | null>(containerName);

  useEffect(() => {
    setLogs([]);
    setStreamError(null);
    setPaused(false);
    setSearchQuery("");
    if (prevContainerRef.current && prevContainerRef.current !== containerName) {
      setTab("logs");
      setRouteQueryParam("drawerTab", containerName ? "logs" : null);
    }
    prevContainerRef.current = containerName;
  }, [containerName]);

  const handleSelectTab = (nextTab: DrawerTab) => {
    setTab(nextTab);
    if (containerName) {
      setRouteQueryParam("drawerTab", nextTab);
    }
  };

  useEffect(() => {
    if (!containerName) {
      setInspectData(null);
      return;
    }
    let cancelled = false;
    setInspectLoading(true);
    api
      .inspectContainer(containerName)
      .then((data) => {
        if (!cancelled) setInspectData(data);
      })
      .catch((err: Error) => {
        if (!cancelled) setInspectData(null);
        pushToast("error", err.message);
      })
      .finally(() => {
        if (!cancelled) setInspectLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [containerName, pushToast]);

  const handleLogFrame = useCallback((frame: LogFrame) => {
    setLogs((prev) => {
      const next = [...prev, frame];
      return next.length > 600 ? next.slice(-600) : next;
    });
  }, []);

  const handleLogError = useCallback((err: string) => {
    setStreamError(err);
  }, []);

  const sseUrl =
    containerName && tab === "logs" && !paused
      ? `/api/containers/${encodeURIComponent(containerName)}/logs/stream?tail=200&level=${levelFilter}`
      : null;

  const { connected } = useSSE<LogFrame>({
    url: sseUrl,
    eventName: "log",
    enabled: Boolean(sseUrl),
    onMessage: handleLogFrame,
    onError: handleLogError,
  });

  useEffect(() => {
    if (!paused && tab === "logs") {
      logEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs.length, paused, tab]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter === "error" && entry.level !== "error") return false;
      if (levelFilter === "warn" && entry.level !== "warn" && entry.level !== "error") return false;
      if (q && !entry.line.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logs, levelFilter, searchQuery]);

  if (!container) return null;

  const handleAction = async (action: "start" | "stop" | "restart") => {
    setBusyAction(action);
    try {
      const res = await api.containerAction(container.name, action);
      pushToast("success", `${container.display_name}: ${action} -> ${res.status}`);
      onRefresh();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Container action failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handlePullRebuild = async () => {
    if (!container.github_sync) return;
    setBusyAction("rebuild");
    try {
      const res = await api.pullRebuildGitHubRepo(container.github_sync.repo_id);
      pushToast("success", `Pull & Rebuild started (Run #${res.run_id})`);
      onRefresh();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Pull & Rebuild failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyErrors = async () => {
    const errorLines = logs
      .filter((l) => l.level === "error" || l.level === "warn")
      .slice(-30)
      .map((l) => l.line)
      .join("\n");
    const text = errorLines || logs.slice(-20).map((l) => l.line).join("\n");
    if (!text) {
      pushToast("info", "No log lines available to copy");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      pushToast("success", "Copied recent error lines to clipboard");
    } catch {
      pushToast("error", "Clipboard access denied");
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex justify-end" role="dialog" aria-modal="true">
      {/* Backdrop Overlay */}
      <div
        className="fixed inset-0 bg-[#4A3728]/35 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Right Slide-Over Panel */}
      <aside className="relative z-10 w-full max-w-2xl bg-surface border-l-2 border-border-voxel shadow-2xl flex flex-col h-full voxel-enter">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border-voxel flex items-start justify-between gap-3 bg-canvas/70">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-extrabold text-ink truncate">{container.display_name}</h2>
              <VoxelBadge tone={container.status === "running" ? "green" : "coral"} mono>
                {container.status}
              </VoxelBadge>
              <VoxelBadge tone="neutral">{container.group}</VoxelBadge>
            </div>
            <p className="text-xs font-metric text-ink-secondary truncate mt-1">
              {container.name} &middot; {container.image}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-ink-secondary hover:text-ink hover:bg-surface-muted"
            aria-label="Close drawer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 3 Drawer Tabs */}
        <div className="px-5 pt-3 border-b border-border-voxel flex items-center gap-2 bg-surface overflow-x-auto whitespace-nowrap">
          {(
            [
              { id: "logs", label: "Live Logs" },
              { id: "controls", label: "Controls & Git Sync" },
              { id: "env", label: "Env & Ports" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => handleSelectTab(t.id)}
              className={`px-3.5 py-2 text-sm font-bold border-b-2 transition-colors shrink-0 ${
                tab === t.id
                  ? "border-voxel-green text-voxel-green-deep"
                  : "border-transparent text-ink-secondary hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Tab Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === "logs" && (
            <div className="flex flex-col h-full gap-3">
              {/* Filter & Stream Controls */}
              <div className="flex flex-wrap items-center gap-2">
                {(["all", "error", "warn"] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => {
                      setLogs([]);
                      setLevelFilter(lvl);
                    }}
                    className={`px-2.5 py-1 rounded-badge text-xs font-bold uppercase border ${
                      levelFilter === lvl
                        ? "bg-voxel-green text-surface border-voxel-green-deep"
                        : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                    }`}
                  >
                    {lvl}
                  </button>
                ))}

                <div className="relative flex-1 min-w-[160px]">
                  <Search className="w-3.5 h-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter log lines..."
                    className="voxel-input pl-8 py-1 text-xs font-metric"
                  />
                </div>

                <VoxelButton
                  size="sm"
                  variant="secondary"
                  onClick={() => setPaused((p) => !p)}
                >
                  {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {paused ? "Resume" : "Pause"}
                </VoxelButton>

                <VoxelButton size="sm" variant="secondary" onClick={handleCopyErrors}>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Error
                </VoxelButton>
              </div>

              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span className="inline-flex items-center gap-1.5 font-metric">
                  <Terminal className="w-3.5 h-3.5" />
                  {paused
                    ? "Stream paused"
                    : connected
                      ? "Live SSE connected"
                      : "Connecting to Docker stream..."}
                </span>
                <span className="font-metric">{filteredLogs.length} lines</span>
              </div>

              {streamError && (
                <div className="p-3 rounded-control bg-lava-coral-tint border border-[#F6BEB1] text-xs font-semibold text-[#B83D22]">
                  {streamError}
                </div>
              )}

              {/* Log Console */}
              <div className="voxel-console flex-1 min-h-[340px] max-h-[60vh] overflow-auto p-3 text-xs leading-relaxed space-y-1">
                {filteredLogs.length === 0 ? (
                  <div className="text-[#C9BDAA] py-6 text-center">
                    No matching log lines streamed yet.
                  </div>
                ) : (
                  filteredLogs.map((entry, idx) => (
                    <div
                      key={idx}
                      className={`whitespace-pre-wrap break-all ${
                        entry.level === "error"
                          ? "text-[#FF957D]"
                          : entry.level === "warn"
                            ? "text-[#FFD17A]"
                            : "text-[#F4EFE6]"
                      }`}
                    >
                      {entry.line}
                    </div>
                  ))
                )}
                <div ref={logEndRef} />
              </div>
            </div>
          )}

          {tab === "controls" && (
            <div className="space-y-5">
              <div className="voxel-card-flat p-4 space-y-3">
                <h3 className="text-sm font-bold text-ink">Container Lifecycle</h3>
                <p className="text-xs text-ink-secondary">
                  Actions execute through docker-socket-proxy and are logged in the audit trail.
                </p>
                <div className="flex flex-wrap gap-2">
                  <VoxelButton
                    size="sm"
                    variant="primary"
                    disabled={busyAction !== null}
                    onClick={() => handleAction("start")}
                  >
                    <Play className="w-3.5 h-3.5" />
                    Start
                  </VoxelButton>
                  <VoxelButton
                    size="sm"
                    variant="secondary"
                    disabled={busyAction !== null}
                    onClick={() => handleAction("restart")}
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    Restart
                  </VoxelButton>
                  <VoxelButton
                    size="sm"
                    variant="danger"
                    disabled={busyAction !== null}
                    onClick={() => handleAction("stop")}
                  >
                    <Square className="w-3.5 h-3.5" />
                    Stop
                  </VoxelButton>
                </div>
              </div>

              <div className="voxel-card-flat p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-ink inline-flex items-center gap-1.5">
                    <GitBranch className="w-4 h-4 text-cube-blue" />
                    GitHub Sync Status
                  </h3>
                  {container.github_sync && container.github_sync.behind_count > 0 && (
                    <VoxelBadge tone="amber" mono>
                      Behind {container.github_sync.behind_count} commits
                    </VoxelBadge>
                  )}
                </div>

                {container.github_sync ? (
                  <div className="space-y-3 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-metric bg-surface-muted/60 p-3 rounded-control border border-border-voxel">
                      <div className="min-w-0">
                        <span className="text-ink-secondary block">Repository</span>
                        <span className="font-bold text-ink break-all">{container.github_sync.full_name}</span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-ink-secondary block">Branch</span>
                        <span className="font-bold text-ink break-all">{container.github_sync.branch}</span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-ink-secondary block">Local SHA</span>
                        <span className="text-ink break-all">
                          {container.github_sync.last_local_sha?.slice(0, 8) ?? "n/a"}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-ink-secondary block">Remote SHA</span>
                        <span className="text-ink break-all">
                          {container.github_sync.last_remote_sha?.slice(0, 8) ?? "n/a"}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-ink-secondary">
                        Synced: {formatJakartaTime(container.github_sync.last_synced_at)}
                      </span>
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        disabled={busyAction !== null}
                        onClick={handlePullRebuild}
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Pull &amp; Rebuild
                      </VoxelButton>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-ink-secondary">
                    No GitHub repository linked yet. Link this container in Automations &rarr;
                    GitHub Repos or add label{" "}
                    <code className="font-metric px-1 py-0.5 bg-surface-muted rounded">
                      panel.github_repo=owner/repo
                    </code>
                    .
                  </p>
                )}
              </div>

              {inspectData && (
                <div className="voxel-card-flat p-4 space-y-2 text-xs">
                  <h3 className="text-sm font-bold text-ink">Runtime Metadata</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-metric">
                    <div className="min-w-0">
                      <span className="text-ink-secondary block">Restart Policy</span>
                      <span className="break-all">{inspectData.restart_policy}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-ink-secondary block">Network Mode</span>
                      <span className="break-all">{inspectData.network_mode ?? "default"}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-ink-secondary block">Started</span>
                      <span className="break-all">{formatJakartaTime(inspectData.started_at)}</span>
                    </div>
                    <div className="min-w-0">
                      <span className="text-ink-secondary block">Exit Code</span>
                      <span>{inspectData.exit_code ?? 0}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "env" && (
            <div className="space-y-5">
              {/* Ports */}
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-ink">Exposed Ports</h3>
                {container.ports.length === 0 ? (
                  <p className="text-xs text-ink-secondary">No published ports on this container.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {container.ports.map((p, idx) => {
                      const href = resolvePortUrl(p.host_port, lanIp, p.url);
                      return href ? (
                        <a
                          key={idx}
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-control bg-cube-blue-tint text-[#255FC4] border border-[#BFD6FB] font-metric text-xs font-semibold hover:brightness-95"
                        >
                          <span>
                            :{p.host_port} &rarr; {p.container_port}/{p.protocol}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <VoxelBadge key={idx} tone="neutral" mono>
                          {p.container_port}/{p.protocol}
                        </VoxelBadge>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Masked Env Vars */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-ink">Environment Variables</h3>
                  <VoxelBadge tone="amber">
                    <Lock className="w-3 h-3" />
                    Secrets Masked
                  </VoxelBadge>
                </div>

                {inspectLoading ? (
                  <div className="space-y-2">
                    <SkeletonBlock className="h-8 w-full" />
                    <SkeletonBlock className="h-8 w-full" />
                    <SkeletonBlock className="h-8 w-full" />
                  </div>
                ) : inspectData && inspectData.env.length > 0 ? (
                  <div className="border border-border-voxel rounded-control overflow-hidden divide-y divide-border-voxel">
                    {inspectData.env.map((item) => (
                      <div
                        key={item.key}
                        className="px-3 py-2 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-1 sm:gap-3 text-xs font-metric bg-surface even:bg-surface-muted/35"
                      >
                        <span className="font-bold text-ink break-all">{item.key}</span>
                        <span
                          className={`sm:text-right break-all ${
                            item.masked ? "text-sunny-amber font-bold" : "text-ink-secondary"
                          }`}
                        >
                          {item.value}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-ink-secondary">
                    Environment details unavailable for this container.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

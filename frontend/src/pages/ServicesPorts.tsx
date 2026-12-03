import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Box,
  Edit3,
  ExternalLink,
  Globe,
  Network,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { api } from "../lib/api";
import { formatUrlLabel, resolveHostLanIp, resolvePortUrl } from "../lib/host";
import { useI18n } from "../lib/i18n";
import { getRouteQueryParam, setRouteQueryParam } from "../lib/router";
import { formatJakartaTime } from "../lib/time";
import type { ContainerItem, MonitorItem, PortMapResponse } from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { SkeletonBlock } from "../components/SkeletonBlock";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";

interface ServicesPortsProps {
  onSelectContainer: (c: ContainerItem) => void;
  onEditService: (c: ContainerItem) => void;
  onOpenAddMonitor: () => void;
  onEditMonitor: (mon: MonitorItem) => void;
  onDataChanged?: () => void;
  refreshSignal: number;
}

export function ServicesPorts({
  onSelectContainer,
  onEditService,
  onOpenAddMonitor,
  onEditMonitor,
  onDataChanged,
  refreshSignal,
}: ServicesPortsProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [containers, setContainers] = useState<ContainerItem[]>([]);
  const [dockerAvailable, setDockerAvailable] = useState(true);
  const [dockerError, setDockerError] = useState<string | null>(null);
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [monitors, setMonitors] = useState<MonitorItem[]>([]);
  const [portMap, setPortMap] = useState<PortMapResponse | null>(null);
  const [search, setSearch] = useState("");
  const [groupFilter, setGroupFilter] = useState(() => getRouteQueryParam("group") ?? "ALL");
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [cRes, mRes, pRes] = await Promise.all([
        api.getContainers(includeIgnored),
        api.getMonitors(),
        api.getPorts(),
      ]);
      setContainers(cRes.containers);
      setDockerAvailable(cRes.docker_available);
      setDockerError(cRes.error);
      setMonitors(mRes);
      setPortMap(pRes);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to load services");
    } finally {
      setLoading(false);
    }
  }, [includeIgnored, pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    containers.forEach((c) => set.add(c.group));
    return ["ALL", ...Array.from(set).sort()];
  }, [containers]);

  const filteredContainers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return containers.filter((c) => {
      if (groupFilter !== "ALL" && c.group !== groupFilter) return false;
      if (
        q &&
        !c.display_name.toLowerCase().includes(q) &&
        !c.name.toLowerCase().includes(q) &&
        !c.image.toLowerCase().includes(q) &&
        !(c.custom_url ?? "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [containers, groupFilter, search]);

  const handleGroupChange = (grp: string) => {
    setGroupFilter(grp);
    setRouteQueryParam("group", grp === "ALL" ? null : grp);
  };

  const handleContainerAction = async (
    name: string,
    action: "start" | "stop" | "restart",
  ) => {
    setBusyKey(`${name}:${action}`);
    try {
      const res = await api.containerAction(name, action);
      pushToast("success", `${name}: ${action} -> ${res.status}`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Container action failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleProbeMonitor = async (id: number) => {
    setBusyKey(`mon:${id}`);
    try {
      const res = await api.checkMonitorNow(id);
      pushToast("info", `Monitor check: ${res.status.toUpperCase()} (${res.detail})`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Probe failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleMonitor = async (mon: MonitorItem) => {
    setBusyKey(`mon-toggle:${mon.id}`);
    try {
      await api.updateMonitor(mon.id, { enabled: !mon.enabled });
      pushToast("success", `Monitor "${mon.name}" ${mon.enabled ? "paused" : "enabled"}`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Toggle monitor failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteMonitor = async (id: number, name: string) => {
    setBusyKey(`mon-del:${id}`);
    try {
      await api.deleteMonitor(id);
      pushToast("success", `Removed monitor "${name}"`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <VoxelCard className="space-y-3">
          <SkeletonBlock className="h-7 w-52" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <SkeletonBlock className="h-32 w-full" />
            <SkeletonBlock className="h-32 w-full" />
          </div>
        </VoxelCard>
        <VoxelCard className="space-y-3">
          <SkeletonBlock className="h-7 w-44" />
          <SkeletonBlock className="h-40 w-full" />
        </VoxelCard>
      </div>
    );
  }

  const effectiveLanIp = portMap?.lan_ip ?? "";
  const hostLanIp = resolveHostLanIp(effectiveLanIp);

  return (
    <div className="space-y-6">
      {/* Header Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold text-ink">{t("services.title")}</h1>
          <p className="text-sm text-ink-secondary">
            {t("services.subtitle")}{" "}
            <span className="font-metric font-bold text-ink">{hostLanIp}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <VoxelButton size="sm" variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="w-3.5 h-3.5" />
            {t("common.refresh")}
          </VoxelButton>
          <VoxelButton size="sm" variant="primary" onClick={onOpenAddMonitor}>
            <Plus className="w-3.5 h-3.5" />
            {t("services.addMonitor")}
          </VoxelButton>
        </div>
      </div>

      {/* SECTION 1: Docker Containers */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <Box className="w-5 h-5 text-cube-blue shrink-0" />
            <h2 className="text-lg font-extrabold text-ink">{t("services.dockerContainers")}</h2>
            <VoxelBadge tone={dockerAvailable ? "green" : "amber"} mono>
              {dockerAvailable
                ? t("services.discovered", { count: containers.length })
                : t("services.proxyOffline")}
            </VoxelBadge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full sm:w-56">
              <Search className="w-3.5 h-3.5 text-ink-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t("services.searchContainers")}
                className="voxel-input pl-8 py-1.5 text-xs"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary cursor-pointer select-none whitespace-nowrap">
              <input
                type="checkbox"
                checked={includeIgnored}
                onChange={(e) => setIncludeIgnored(e.target.checked)}
                className="rounded border-border-voxel accent-voxel-green"
              />
              {t("services.showIgnored")}
            </label>
          </div>
        </div>

        {/* Group Filter Pills */}
        {groups.length > 2 && (
          <div className="flex flex-wrap gap-1.5">
            {groups.map((grp) => (
              <button
                key={grp}
                type="button"
                onClick={() => handleGroupChange(grp)}
                className={`px-2.5 py-1 rounded-badge text-xs font-bold border transition-colors ${
                  groupFilter === grp
                    ? "bg-voxel-green text-surface border-voxel-green-deep"
                    : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                }`}
              >
                {grp}
              </button>
            ))}
          </div>
        )}

        {!dockerAvailable && dockerError && (
          <div className="p-3.5 rounded-control bg-sunny-amber-tint border border-[#F5D49B] text-xs font-semibold text-[#8A5605] break-words [overflow-wrap:anywhere]">
            {dockerError}
          </div>
        )}

        {filteredContainers.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {filteredContainers.map((c) => {
              const isRunning = c.status === "running";
              return (
                <div
                  key={c.id}
                  onClick={() => onSelectContainer(c)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onSelectContainer(c);
                    }
                  }}
                  className="min-w-0 p-4 rounded-control border-[1.5px] border-border-voxel bg-surface hover:bg-canvas/70 shadow-[0_3px_0_var(--shadow-voxel)] transition-transform hover:-translate-y-0.5 cursor-pointer space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-extrabold text-sm text-ink truncate max-w-full">
                          {c.display_name}
                        </span>
                        <VoxelBadge tone="neutral">{c.group}</VoxelBadge>
                      </div>
                      <div className="text-xs font-metric text-ink-secondary truncate mt-0.5">
                        {c.name} &middot; {c.image}
                      </div>
                    </div>
                    <VoxelBadge tone={isRunning ? "green" : "coral"} mono>
                      {c.status}
                    </VoxelBadge>
                  </div>

                  {/* Custom Domain Website & Local LAN Port Badges */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {c.custom_url && (
                      <a
                        href={c.custom_url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title={c.custom_url}
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-badge bg-voxel-green-tint text-voxel-green-deep border border-[#B8E8CB] font-metric text-[11px] font-bold hover:brightness-95 max-w-full"
                      >
                        <Globe className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-[220px]">
                          {formatUrlLabel(c.custom_url)}
                        </span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    )}
                    {c.github_sync && c.github_sync.behind_count > 0 && (
                      <VoxelBadge tone="amber" mono>
                        {t("services.behindCommits", { count: c.github_sync.behind_count })}
                      </VoxelBadge>
                    )}
                    {c.ports
                      .filter((p) => p.host_port)
                      .slice(0, 4)
                      .map((p, idx) => {
                        const lanUrl = resolvePortUrl(p.host_port, effectiveLanIp, p.url) ?? "#";
                        return (
                          <a
                            key={idx}
                            href={lanUrl}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={t("services.lanPortLink", { url: lanUrl })}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-badge bg-cube-blue-tint text-[#255FC4] border border-[#BFD6FB] font-metric text-[11px] font-semibold hover:brightness-95"
                          >
                            :{p.host_port}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        );
                      })}
                  </div>

                  {/* Quick Inline Actions */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border-voxel/80"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span className="text-[11px] font-semibold text-ink-secondary">
                      {t("services.clickCardHint")}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey !== null}
                        onClick={() => onEditService(c)}
                        title={t("services.editServiceTitle")}
                        aria-label={`Configure service ${c.name}`}
                      >
                        <Edit3 className="w-3 h-3" />
                      </VoxelButton>
                      {!isRunning && (
                        <VoxelButton
                          size="sm"
                          variant="primary"
                          disabled={busyKey !== null}
                          onClick={() => void handleContainerAction(c.name, "start")}
                        >
                          <Play className="w-3 h-3" />
                        </VoxelButton>
                      )}
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey !== null}
                        onClick={() => void handleContainerAction(c.name, "restart")}
                        title="Restart container"
                      >
                        <RotateCw className="w-3 h-3" />
                      </VoxelButton>
                      {isRunning && (
                        <VoxelButton
                          size="sm"
                          variant="danger"
                          disabled={busyKey !== null}
                          onClick={() => void handleContainerAction(c.name, "stop")}
                          title="Stop container"
                        >
                          <Square className="w-3 h-3" />
                        </VoxelButton>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={Box}
            title={t("services.noContainersMatchTitle")}
            description={t("services.noContainersMatchDesc")}
          />
        )}
      </VoxelCard>

      {/* SECTION 2: Asymmetric Split — Manual LAN Monitors (7/12) + Auto Port Map (5/12) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <VoxelCard className="lg:col-span-7 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Globe className="w-5 h-5 text-voxel-green shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">{t("services.manualMonitors")}</h2>
            </div>
            <VoxelButton size="sm" variant="secondary" onClick={onOpenAddMonitor}>
              <Plus className="w-3.5 h-3.5" />
              {t("services.new")}
            </VoxelButton>
          </div>

          {monitors.length > 0 ? (
            <div className="divide-y divide-border-voxel">
              {monitors.map((mon) => {
                const statusTone =
                  mon.last_status === "up"
                    ? "green"
                    : mon.last_status === "down"
                      ? "coral"
                      : "neutral";
                return (
                  <div
                    key={mon.id}
                    className="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-sm text-ink break-words">{mon.name}</span>
                        <VoxelBadge tone={statusTone} mono>
                          {mon.last_status.toUpperCase()}
                        </VoxelBadge>
                        <VoxelBadge tone="neutral" mono>
                          {mon.check_type.toUpperCase()}
                        </VoxelBadge>
                        <VoxelBadge tone="neutral">{mon.group_name}</VoxelBadge>
                      </div>
                      <div className="text-xs font-metric text-ink-secondary break-all mt-1">
                        {mon.target_url}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-metric text-ink-secondary mt-0.5">
                        <span>
                          {t("services.latency")}:{" "}
                          {mon.last_latency_ms !== null ? `${mon.last_latency_ms}ms` : "n/a"}
                        </span>
                        <span>&middot; {t("services.everySec", { sec: mon.interval_sec })}</span>
                        <span>
                          &middot; {t("services.checked")}{" "}
                          {formatJakartaTime(mon.last_checked_at, t("common.never"))}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink-secondary cursor-pointer mr-1">
                        <input
                          type="checkbox"
                          checked={mon.enabled}
                          disabled={busyKey === `mon-toggle:${mon.id}`}
                          onChange={() => void handleToggleMonitor(mon)}
                          className="accent-voxel-green"
                        />
                        {mon.enabled ? t("common.on") : t("common.off")}
                      </label>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `mon:${mon.id}`}
                        onClick={() => void handleProbeMonitor(mon.id)}
                      >
                        <Activity className="w-3.5 h-3.5" />
                        {t("services.probe")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        onClick={() => onEditMonitor(mon)}
                        title={t("common.edit")}
                        aria-label={`Edit monitor ${mon.name}`}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="ghost"
                        disabled={busyKey === `mon-del:${mon.id}`}
                        onClick={() => void handleDeleteMonitor(mon.id, mon.name)}
                        aria-label={`Delete monitor ${mon.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                      </VoxelButton>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={Globe}
              title={t("services.noMonitorsTitle")}
              description={t("services.noMonitorsDesc", { host: hostLanIp })}
              actionLabel={t("overview.addLanMonitor")}
              onAction={onOpenAddMonitor}
            />
          )}
        </VoxelCard>

        {/* Auto Port Map */}
        <VoxelCard className="lg:col-span-5 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Network className="w-5 h-5 text-cube-blue shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">{t("services.autoPortMap")}</h2>
            </div>
            <VoxelBadge tone="blue" mono>
              {t("services.openPorts", { count: portMap?.total ?? 0 })}
            </VoxelBadge>
          </div>

          {portMap && portMap.ports.length > 0 ? (
            <div className="max-h-[460px] overflow-y-auto border border-border-voxel rounded-control divide-y divide-border-voxel">
              {portMap.ports.map((entry) => {
                const lanHref = entry.url
                  ? resolvePortUrl(entry.port, effectiveLanIp, entry.url)
                  : null;
                const hasCustomDomain = Boolean(entry.custom_url);
                const primaryHref = entry.custom_url || lanHref;
                return (
                  <div
                    key={`${entry.port}-${entry.protocol}`}
                    className="px-3 py-2.5 flex items-center justify-between gap-2 bg-surface even:bg-surface-muted/35"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {hasCustomDomain && lanHref ? (
                          <a
                            href={lanHref}
                            target="_blank"
                            rel="noreferrer"
                            title={t("services.lanPortLink", { url: lanHref })}
                            className="font-metric font-bold text-sm text-cube-blue hover:underline"
                          >
                            :{entry.port}
                          </a>
                        ) : (
                          <span className="font-metric font-bold text-sm text-ink">
                            :{entry.port}
                          </span>
                        )}
                        <VoxelBadge tone={entry.source === "docker" ? "blue" : "neutral"} mono>
                          {entry.source}
                        </VoxelBadge>
                        <span className="text-[11px] font-metric uppercase text-ink-secondary">
                          {entry.protocol}
                        </span>
                      </div>
                      <div className="text-xs text-ink-secondary truncate mt-0.5">
                        {entry.service_name}
                      </div>
                      {entry.custom_url && (
                        <div className="text-[11px] font-metric font-semibold text-voxel-green-deep truncate mt-0.5">
                          {formatUrlLabel(entry.custom_url)}
                        </div>
                      )}
                    </div>
                    {primaryHref && (
                      <a
                        href={primaryHref}
                        target="_blank"
                        rel="noreferrer"
                        title={primaryHref}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-badge border font-metric text-[11px] font-semibold shrink-0 hover:brightness-95 ${
                          hasCustomDomain
                            ? "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB]"
                            : "bg-cube-blue-tint text-[#255FC4] border-[#BFD6FB]"
                        }`}
                      >
                        {hasCustomDomain && <Globe className="w-3 h-3 shrink-0" />}
                        {t("common.open")}
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={Network}
              title={t("services.noPortsTitle")}
              description={t("services.noPortsDesc")}
            />
          )}
        </VoxelCard>
      </div>
    </div>
  );
}

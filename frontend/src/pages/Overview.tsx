import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Box,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  GitBranch,
  Globe,
  Radio,
  RefreshCw,
  ShieldAlert,
  Thermometer,
} from "lucide-react";
import { api } from "../lib/api";
import { formatUrlLabel, resolveHostLanIp, resolvePortUrl } from "../lib/host";
import { useI18n } from "../lib/i18n";
import { useSSE } from "../lib/sse";
import {
  formatBytes,
  formatCompactTime,
  formatJakartaTime,
  formatRate,
  formatUptime,
} from "../lib/time";
import type { ContainerItem, HostMetrics, OverviewResponse } from "../lib/types";
import type { NavTab } from "../components/AppShell";
import { EmptyState } from "../components/EmptyState";
import { SkeletonBlock } from "../components/SkeletonBlock";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelBar } from "../components/VoxelBar";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";
import { VoxelServerSvg } from "../components/VoxelServerSvg";

interface OverviewProps {
  onSelectContainer: (c: ContainerItem) => void;
  onNavigate: (tab: NavTab) => void;
  onOpenQuickAdd: () => void;
  onPendingCountChange?: (count: number) => void;
  onDataChanged?: () => void;
  refreshSignal: number;
}

export function Overview({
  onSelectContainer,
  onNavigate,
  onOpenQuickAdd,
  onPendingCountChange,
  onDataChanged,
  refreshSignal,
}: OverviewProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [liveMetrics, setLiveMetrics] = useState<HostMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [rebuildingId, setRebuildingId] = useState<number | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const data = await api.getOverview();
      setOverview(data);
      setLiveMetrics(data.metrics);
      onPendingCountChange?.(data.pending_approvals.length);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to load overview");
    } finally {
      setLoading(false);
    }
  }, [onPendingCountChange, pushToast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshSignal]);

  const handleMetricsEvent = useCallback((snapshot: HostMetrics) => {
    setLiveMetrics(snapshot);
  }, []);

  const { connected: sseConnected } = useSSE<HostMetrics>({
    url: "/api/system/metrics/stream",
    eventName: "metrics",
    enabled: true,
    onMessage: handleMetricsEvent,
  });

  const handleResolveApproval = async (id: number, decision: "approve" | "reject") => {
    try {
      await api.resolveApproval(id, decision);
      pushToast("success", `Approval #${id} ${decision === "approve" ? "approved" : "rejected"}`);
      onDataChanged?.();
      void loadOverview();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Approval action failed");
    }
  };

  const handleQuickRebuild = async (repoId: number) => {
    setRebuildingId(repoId);
    try {
      const res = await api.pullRebuildGitHubRepo(repoId);
      pushToast("success", `Pull & Rebuild started (Run #${res.run_id})`);
      onDataChanged?.();
      void loadOverview();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Rebuild failed");
    } finally {
      setRebuildingId(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          <VoxelCard className="space-y-4">
            <SkeletonBlock className="h-7 w-56" />
            <SkeletonBlock className="h-10 w-full" />
            <SkeletonBlock className="h-10 w-full" />
            <SkeletonBlock className="h-10 w-full" />
          </VoxelCard>
          <VoxelCard className="space-y-3">
            <SkeletonBlock className="h-6 w-44" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <SkeletonBlock className="h-24 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
          </VoxelCard>
        </div>
        <div className="lg:col-span-4 space-y-6">
          <VoxelCard className="space-y-3">
            <SkeletonBlock className="h-6 w-40" />
            <SkeletonBlock className="h-20 w-full" />
          </VoxelCard>
          <VoxelCard className="space-y-3">
            <SkeletonBlock className="h-6 w-40" />
            <SkeletonBlock className="h-28 w-full" />
          </VoxelCard>
        </div>
      </div>
    );
  }

  const metrics = liveMetrics ?? overview?.metrics;
  const effectiveLanIp = metrics?.lan_ip ?? overview?.lan_ip ?? "";
  const hostLanIp = resolveHostLanIp(effectiveLanIp);
  const incidentCount =
    (overview?.containers.issues.length ?? 0) + (overview?.monitors.down ?? 0);
  const allHealthy = incidentCount === 0;

  return (
    <div className="space-y-6">
      {/* Status Banner */}
      <div
        className={`voxel-enter rounded-card border-[1.5px] px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
          allHealthy
            ? "bg-voxel-green-tint border-[#B8E8CB] text-voxel-green-deep"
            : "bg-lava-coral-tint border-[#F6BEB1] text-[#B83D22]"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {allHealthy ? (
            <CheckCircle2 className="w-5 h-5 shrink-0" />
          ) : (
            <AlertTriangle className="w-5 h-5 shrink-0" />
          )}
          <div className="text-sm font-bold min-w-0 break-words">
            {allHealthy
              ? t("overview.allNominal")
              : t("overview.activeIncidents", { count: incidentCount })}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs font-metric shrink-0">
          <VoxelBadge tone={sseConnected ? "green" : "amber"} mono>
            <Radio className="w-3 h-3" />
            {sseConnected
              ? `${t("overview.sseLive")} · ${formatCompactTime(metrics?.timestamp)}`
              : t("overview.reconnecting")}
          </VoxelBadge>
          <VoxelButton size="sm" variant="secondary" onClick={() => void loadOverview()}>
            <RefreshCw className="w-3.5 h-3.5" />
            {t("common.refresh")}
          </VoxelButton>
        </div>
      </div>

      {/* Asymmetric 8/12 + 4/12 Bento Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN (8/12): Server Island Telemetry + Active Services */}
        <div className="lg:col-span-8 min-w-0 space-y-6">
          <VoxelCard className="voxel-enter space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start sm:items-center gap-3.5 sm:gap-4 min-w-0 flex-1">
                <VoxelServerSvg healthy={allHealthy} className="w-14 h-14 sm:w-20 sm:h-20 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-xl font-extrabold text-ink truncate">
                      {metrics?.hostname ?? "Linux Host"}
                    </h1>
                    <VoxelBadge tone="blue" mono>
                      {hostLanIp}
                    </VoxelBadge>
                    {metrics?.device_model && (
                      <VoxelBadge tone="neutral">{metrics.device_model}</VoxelBadge>
                    )}
                  </div>
                  <p className="text-xs text-ink-secondary font-metric mt-0.5 break-words">
                    {metrics?.platform ?? "Linux"}
                    {metrics?.arch ? ` (${metrics.arch})` : ""}
                    {" · "}TZ {overview?.timezone ?? "UTC"}
                    {metrics?.cpu_model ? ` · ${metrics.cpu_model}` : ""}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-2 text-xs font-metric text-ink-secondary">
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <Clock className="w-3.5 h-3.5 text-voxel-green shrink-0" />
                      {t("overview.up")} {formatUptime(metrics?.uptime_sec ?? 0)}
                    </span>
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <Cpu className="w-3.5 h-3.5 text-cube-blue shrink-0" />
                      {t("overview.load")} {(metrics?.load_avg ?? [0, 0, 0]).join(" / ")}
                    </span>
                    <span className="inline-flex items-center gap-1 whitespace-nowrap">
                      <Thermometer className="w-3.5 h-3.5 text-sunny-amber shrink-0" />
                      {metrics?.temp_c !== null && metrics?.temp_c !== undefined
                        ? `${metrics.temp_c.toFixed(1)} °C`
                        : t("overview.tempNa")}
                    </span>
                  </div>
                </div>
              </div>

              {/* Network RX/TX Mini Voxel Block */}
              <div className="w-full sm:w-auto sm:min-w-[152px] bg-surface-muted/70 border border-border-voxel rounded-control px-3.5 py-2.5 font-metric text-xs space-y-1 shrink-0">
                <div className="flex items-center justify-between gap-4">
                  <span className="inline-flex items-center gap-1 text-voxel-green-deep font-bold">
                    <ArrowDown className="w-3.5 h-3.5" /> RX
                  </span>
                  <span className="font-bold text-ink">
                    {formatRate(metrics?.net_rx_bps ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <span className="inline-flex items-center gap-1 text-cube-blue font-bold">
                    <ArrowUp className="w-3.5 h-3.5" /> TX
                  </span>
                  <span className="font-bold text-ink">
                    {formatRate(metrics?.net_tx_bps ?? 0)}
                  </span>
                </div>
              </div>
            </div>

            {/* Segmented Voxel Progress Bars */}
            <div className="space-y-4 pt-1">
              <VoxelBar
                label={t("overview.cpuUsage")}
                valuePct={metrics?.cpu_pct ?? 0}
                sublabel={t("overview.cores", { count: metrics?.cpu_count ?? 1 })}
              />
              <VoxelBar
                label={t("overview.ram")}
                valuePct={metrics?.ram_pct ?? 0}
                sublabel={`${formatBytes(metrics?.ram_used_bytes ?? 0)} / ${formatBytes(
                  metrics?.ram_total_bytes ?? 0,
                )}`}
              />
              <VoxelBar
                label={t("overview.rootDisk")}
                valuePct={metrics?.disk_pct ?? 0}
                sublabel={`${formatBytes(metrics?.disk_used_bytes ?? 0)} / ${formatBytes(
                  metrics?.disk_total_bytes ?? 0,
                )}`}
                warnThreshold={75}
                dangerThreshold={85}
              />
            </div>

            {/* Per-core miniature tiles when multiple cores exist */}
            {metrics && metrics.cpu_per_core.length > 0 && (
              <div className="pt-2 border-t border-border-voxel">
                <div className="text-xs font-bold text-ink-secondary mb-2">
                  {t("overview.perCoreLoad")}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {metrics.cpu_per_core.map((pct, idx) => (
                    <div
                      key={idx}
                      className="min-w-[68px] text-center px-2 py-1 rounded-badge bg-surface-muted/70 border border-border-voxel text-[11px] font-metric text-ink"
                    >
                      C{idx}: <span className="font-bold">{pct.toFixed(0)}%</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </VoxelCard>

          {/* Active Services Card */}
          <VoxelCard className="voxel-enter space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <Box className="w-5 h-5 text-cube-blue shrink-0" />
                <h2 className="text-base font-extrabold text-ink">
                  {t("overview.activeServices")}
                </h2>
                <VoxelBadge tone="green" mono>
                  {t("overview.runningCount", {
                    running: overview?.containers.running ?? 0,
                    total: overview?.containers.total ?? 0,
                  })}
                </VoxelBadge>
                <VoxelBadge tone={overview?.monitors.down ? "coral" : "blue"} mono>
                  {t("overview.monitorsUp", {
                    up: overview?.monitors.up ?? 0,
                    total: overview?.monitors.total ?? 0,
                  })}
                </VoxelBadge>
              </div>
              <VoxelButton size="sm" variant="secondary" onClick={() => onNavigate("services")}>
                {t("overview.viewAllServices")}
              </VoxelButton>
            </div>

            {!overview?.docker_available && (
              <div className="p-3.5 rounded-control bg-sunny-amber-tint border border-[#F5D49B] text-xs font-semibold text-[#8A5605] break-words [overflow-wrap:anywhere]">
                {t("overview.dockerOffline")}
              </div>
            )}

            {overview && overview.containers.items.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {overview.containers.items.map((c) => {
                  const firstPort = c.ports.find((p) => p.host_port || p.url);
                  const firstPortUrl = firstPort
                    ? resolvePortUrl(firstPort.host_port, effectiveLanIp, firstPort.url)
                    : null;
                  const primaryUrl = c.custom_url || firstPortUrl;
                  const hasCustomDomain = Boolean(c.custom_url);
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
                      className="min-w-0 p-3.5 rounded-control border-[1.5px] border-border-voxel bg-surface hover:bg-canvas/70 transition-transform hover:-translate-y-0.5 cursor-pointer space-y-2 shadow-[0_2px_0_var(--shadow-voxel)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-sm text-ink truncate">
                            {c.display_name}
                          </div>
                          <div className="text-[11px] font-metric text-ink-secondary truncate">
                            {c.group} &middot; {c.name}
                          </div>
                        </div>
                        <VoxelBadge tone={isRunning ? "green" : "coral"} mono>
                          {c.status}
                        </VoxelBadge>
                      </div>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0 max-w-full">
                          {c.github_sync && c.github_sync.behind_count > 0 && (
                            <VoxelBadge tone="amber" mono>
                              {t("overview.behindShort", { count: c.github_sync.behind_count })}
                            </VoxelBadge>
                          )}
                          {primaryUrl && (
                            <a
                              href={primaryUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              title={primaryUrl}
                              className={`inline-flex items-center gap-1 text-[11px] font-metric font-semibold hover:underline truncate max-w-full ${
                                hasCustomDomain ? "text-voxel-green-deep" : "text-cube-blue"
                              }`}
                            >
                              {hasCustomDomain && <Globe className="w-3 h-3 shrink-0" />}
                              <span className="truncate">{formatUrlLabel(primaryUrl)}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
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
                title={t("overview.noContainersTitle")}
                description={t("overview.noContainersDesc")}
                actionLabel={t("overview.addLanMonitor")}
                onAction={onOpenQuickAdd}
              />
            )}
          </VoxelCard>
        </div>

        {/* RIGHT COLUMN (4/12): Pending Approvals + GitHub Sync Alerts + Recent Activity */}
        <div className="lg:col-span-4 min-w-0 space-y-6">
          {/* Tier 3 Approvals */}
          <VoxelCard className="voxel-enter space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-ink inline-flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-sunny-amber shrink-0" />
                {t("overview.pendingApprovals")}
              </h2>
              <VoxelBadge
                tone={(overview?.pending_approvals.length ?? 0) > 0 ? "amber" : "green"}
                mono
              >
                {overview?.pending_approvals.length ?? 0}
              </VoxelBadge>
            </div>

            {overview && overview.pending_approvals.length > 0 ? (
              <div className="space-y-2.5">
                {overview.pending_approvals.slice(0, 4).map((req) => (
                  <div
                    key={req.id}
                    className="p-3 rounded-control bg-sunny-amber-tint/70 border border-[#F5D49B] space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-ink font-metric min-w-0 flex-1 truncate">
                        {req.action_type}
                      </span>
                      <span className="text-[11px] font-metric text-ink-secondary shrink-0">
                        {t("overview.byUser", { user: req.requested_by })}
                      </span>
                    </div>
                    {req.reason && <p className="text-xs text-ink-secondary break-words">{req.reason}</p>}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        onClick={() => void handleResolveApproval(req.id, "approve")}
                      >
                        {t("overview.approve")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="danger"
                        onClick={() => void handleResolveApproval(req.id, "reject")}
                      >
                        {t("overview.reject")}
                      </VoxelButton>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">{t("overview.noApprovals")}</p>
            )}
          </VoxelCard>

          {/* GitHub Sync Alerts */}
          <VoxelCard className="voxel-enter space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-ink inline-flex items-center gap-1.5">
                <GitBranch className="w-4 h-4 text-cube-blue shrink-0" />
                {t("overview.githubSync")}
              </h2>
              <VoxelBadge
                tone={(overview?.github.behind_count ?? 0) > 0 ? "amber" : "green"}
                mono
              >
                {t("overview.behindCount", { count: overview?.github.behind_count ?? 0 })}
              </VoxelBadge>
            </div>

            {overview && overview.github.behind_repos.length > 0 ? (
              <div className="space-y-2.5">
                {overview.github.behind_repos.map((repo) => (
                  <div
                    key={repo.id}
                    className="p-3 rounded-control bg-surface-muted/60 border border-border-voxel space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold font-metric text-ink min-w-0 flex-1 truncate">
                        {repo.full_name}
                      </span>
                      <VoxelBadge tone="amber" mono>
                        -{repo.behind_count}
                      </VoxelBadge>
                    </div>
                    <VoxelButton
                      size="sm"
                      variant="primary"
                      disabled={rebuildingId === repo.id}
                      onClick={() => void handleQuickRebuild(repo.id)}
                      className="w-full"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {t("overview.pullRebuild")}
                    </VoxelButton>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">
                {overview && overview.github.total_repos > 0
                  ? t("overview.allReposUpToDate", { count: overview.github.total_repos })
                  : t("overview.noReposTracked")}
              </p>
            )}
          </VoxelCard>

          {/* Recent Agent & Task Activity */}
          <VoxelCard className="voxel-enter space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-ink inline-flex items-center gap-1.5">
                <Bot className="w-4 h-4 text-voxel-green shrink-0" />
                {t("overview.recentActivity")}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate("automations")}
                className="text-xs font-bold text-cube-blue hover:underline shrink-0"
              >
                {t("overview.auditLog")}
              </button>
            </div>

            {overview && overview.recent_runs.length > 0 ? (
              <div className="divide-y divide-border-voxel">
                {overview.recent_runs.slice(0, 6).map((run) => {
                  const tone =
                    run.status === "success"
                      ? "green"
                      : run.status === "running"
                        ? "blue"
                        : "coral";
                  return (
                    <div key={run.id} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-ink min-w-0 flex-1 truncate">
                          {run.action_label}
                        </span>
                        <VoxelBadge tone={tone} mono>
                          {run.status}
                        </VoxelBadge>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] font-metric text-ink-secondary">
                        <span>{run.triggered_by}</span>
                        <span>{formatJakartaTime(run.started_at, t("common.never"))}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">{t("overview.noActivity")}</p>
            )}
          </VoxelCard>
        </div>
      </div>
    </div>
  );
}

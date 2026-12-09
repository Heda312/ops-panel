import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  CircleDot,
  Clock,
  Copy,
  Database,
  Download,
  Edit3,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  HardDrive,
  History,
  KeyRound,
  Layers,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  Server,
  ShieldAlert,
  Terminal,
  Trash2,
  Webhook,
  Workflow,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { getRouteQueryParam, setRouteQueryParam } from "../lib/router";
import { useSSE } from "../lib/sse";
import { formatCompactTime, formatJakartaTime } from "../lib/time";
import type {
  BackupArtifactItem,
  GitHubIssueItem,
  GitHubRepoActivityResponse,
  GitHubRepoItem,
  GitHubWorkflowRun,
  RuntimeToolsResponse,
  TaskItem,
  TaskRunItem,
} from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { SkeletonBlock } from "../components/SkeletonBlock";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";

export interface ExternalLiveRun {
  id: number;
  label: string;
  fromDraft?: boolean;
}

interface AutomationsProps {
  onOpenNewTask: () => void;
  onEditTask: (task: TaskItem) => void;
  onOpenAddRepo: () => void;
  onEditRepo: (repo: GitHubRepoItem) => void;
  onDataChanged?: () => void;
  externalLiveRun?: ExternalLiveRun | null;
  onClearExternalLiveRun?: () => void;
  hasTaskDraft?: boolean;
  onResumeTaskDraft?: () => void;
  lastEventAt?: string | null;
  refreshSignal: number;
}

interface LiveStreamFrame {
  line?: string;
  status?: string;
  exit_code?: number | null;
  ts?: string;
}

interface LiveConsoleLine {
  ts: string;
  line: string;
}

type RepoActivityTab = "deploys" | "ci";
type AuditLimitOption = "20" | "50" | "100" | "all";

const VALID_AUDIT_LIMITS = new Set<AuditLimitOption>(["20", "50", "100", "all"]);

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return u === 0 ? `${Math.round(val)} B` : `${val.toFixed(1)} ${units[u]}`;
}

export function Automations({
  onOpenNewTask,
  onEditTask,
  onOpenAddRepo,
  onEditRepo,
  onDataChanged,
  externalLiveRun = null,
  onClearExternalLiveRun,
  hasTaskDraft = false,
  onResumeTaskDraft,
  lastEventAt = null,
  refreshSignal,
}: AutomationsProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [runs, setRuns] = useState<TaskRunItem[]>([]);
  const [backups, setBackups] = useState<BackupArtifactItem[]>([]);
  const [runtimeTools, setRuntimeTools] = useState<RuntimeToolsResponse | null>(null);
  const [backupDestFilter, setBackupDestFilter] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [runFilter, setRunFilter] = useState<string>(() => getRouteQueryParam("runFilter") ?? "all");
  const [runLimit, setRunLimit] = useState<AuditLimitOption>(() => {
    const raw = getRouteQueryParam("runLimit") as AuditLimitOption | null;
    return raw && VALID_AUDIT_LIMITS.has(raw) ? raw : "50";
  });
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);

  // Live SSE Run Viewer
  const [liveRun, setLiveRun] = useState<{ id: number; label: string; fromDraft?: boolean } | null>(
    null,
  );
  const [liveLines, setLiveLines] = useState<LiveConsoleLine[]>([]);
  const [liveStatus, setLiveStatus] = useState<string>("running");
  const [liveStreamActive, setLiveStreamActive] = useState<boolean>(false);
  const [liveLastTs, setLiveLastTs] = useState<string>(() => formatCompactTime());
  const liveBannerRef = useRef<HTMLDivElement | null>(null);
  const liveConsoleEndRef = useRef<HTMLDivElement | null>(null);

  // GitHub selected repo for Deploys/Webhooks, Actions CI & Quick Issues
  const [selectedRepoId, setSelectedRepoId] = useState<number | null>(() => {
    const raw = getRouteQueryParam("repo");
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  });
  const [repoActivityTab, setRepoActivityTab] = useState<RepoActivityTab>("deploys");
  const [repoActivity, setRepoActivity] = useState<GitHubRepoActivityResponse | null>(null);
  const [issues, setIssues] = useState<GitHubIssueItem[]>([]);
  const [actions, setActions] = useState<GitHubWorkflowRun[]>([]);
  const [githubPanelLoading, setGithubPanelLoading] = useState(false);
  const [newIssueTitle, setNewIssueTitle] = useState("");
  const [newIssueBody, setNewIssueBody] = useState("");
  const [creatingIssue, setCreatingIssue] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const numericLimit = runLimit === "all" ? 0 : Number(runLimit);

  const loadAll = useCallback(async () => {
    try {
      const [tRes, rRes, runRes, bRes, toolsRes] = await Promise.all([
        api.getTasks(),
        api.getGitHubRepos(),
        api.getTaskRuns(numericLimit),
        api.getBackups({ limit: 100 }).catch(() => [] as BackupArtifactItem[]),
        api.getRuntimeTools().catch(() => null),
      ]);
      setTasks(tRes);
      setRepos(rRes);
      setRuns(runRes);
      setBackups(bRes);
      if (toolsRes) setRuntimeTools(toolsRes);
      setSelectedRepoId((prev) => {
        if (prev && rRes.some((r) => r.id === prev)) return prev;
        return rRes[0]?.id ?? null;
      });
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to load automations");
    } finally {
      setLoading(false);
    }
  }, [numericLimit, pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  // Attach Live Output banner when a Test Run (or Palette Run) starts externally
  useEffect(() => {
    if (!externalLiveRun) return;
    setLiveLines([]);
    setLiveStatus("running");
    setLiveStreamActive(true);
    setLiveLastTs(formatCompactTime());
    setLiveRun({
      id: externalLiveRun.id,
      label: externalLiveRun.label,
      fromDraft: externalLiveRun.fromDraft,
    });
  }, [externalLiveRun]);

  const loadGitHubDetails = useCallback(
    async (repoId: number, silent = false) => {
      if (!silent) setGithubPanelLoading(true);
      try {
        const [activityRes, issRes] = await Promise.all([
          api.getGitHubRepoActivity(repoId),
          api.getGitHubIssues(repoId, "open").catch(() => [] as GitHubIssueItem[]),
        ]);
        setRepoActivity(activityRes);
        setActions(activityRes.workflow_runs);
        setIssues(issRes);
      } catch (err) {
        if (!silent) {
          setRepoActivity(null);
          setIssues([]);
          setActions([]);
          pushToast("error", err instanceof Error ? err.message : "GitHub activity fetch failed");
        }
      } finally {
        if (!silent) setGithubPanelLoading(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    if (selectedRepoId) {
      setRouteQueryParam("repo", String(selectedRepoId));
      void loadGitHubDetails(selectedRepoId, refreshSignal > 0);
    } else {
      setRepoActivity(null);
      setIssues([]);
      setActions([]);
    }
  }, [selectedRepoId, loadGitHubDetails, refreshSignal]);

  // Auto-poll every 3s ONLY while at least one run is actively running
  const hasRunningRuns = useMemo(() => runs.some((r) => r.status === "running"), [runs]);

  useEffect(() => {
    if (!hasRunningRuns) return;
    const timer = window.setInterval(() => {
      void loadAll();
      if (selectedRepoId) {
        void loadGitHubDetails(selectedRepoId, true);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasRunningRuns, loadAll, loadGitHubDetails, selectedRepoId]);

  const handleRunFilterChange = (src: string) => {
    setRunFilter(src);
    setRouteQueryParam("runFilter", src === "all" ? null : src);
  };

  const handleRunLimitChange = (next: AuditLimitOption) => {
    setRunLimit(next);
    setRouteQueryParam("runLimit", next === "50" ? null : next);
  };

  const openLiveViewerForRun = useCallback(
    (run: { id: number; label: string; status: string; fromDraft?: boolean }) => {
      setLiveLines([]);
      setLiveStatus(run.status === "running" ? "running" : run.status);
      setLiveStreamActive(true);
      setLiveLastTs(formatCompactTime());
      setLiveRun({ id: run.id, label: run.label, fromDraft: run.fromDraft });
    },
    [],
  );

  const handleCloseLiveViewer = useCallback(() => {
    setLiveRun(null);
    setLiveStreamActive(false);
    onClearExternalLiveRun?.();
  }, [onClearExternalLiveRun]);

  const handleLiveOutput = useCallback((frame: LiveStreamFrame) => {
    const ts = formatCompactTime(frame.ts);
    setLiveLastTs(ts);
    if (frame.line !== undefined) {
      setLiveLines((prev) => [...prev, { ts, line: frame.line! }]);
    }
  }, []);

  const handleLiveDone = useCallback(
    (frame: LiveStreamFrame) => {
      setLiveLastTs(formatCompactTime(frame.ts));
      setLiveStatus(frame.status ?? "finished");
      setLiveStreamActive(false);
      void loadAll();
      if (selectedRepoId) {
        void loadGitHubDetails(selectedRepoId, true);
      }
    },
    [loadAll, loadGitHubDetails, selectedRepoId],
  );

  // Single EventSource connection subscribing to both output & done frames (also replays finished logs)
  useSSE<LiveStreamFrame>({
    url: liveRun ? `/api/task-runs/${liveRun.id}/stream` : null,
    enabled: Boolean(liveRun) && liveStreamActive,
    events: {
      output: handleLiveOutput,
      done: handleLiveDone,
    },
  });

  // Fallback sync from Audit Log data in case a fast task completes or a proxy interrupts SSE
  useEffect(() => {
    if (!liveRun) return;
    const matched = runs.find((r) => r.id === liveRun.id);
    if (!matched || matched.status === "running") return;
    setLiveStatus(matched.status);
    setLiveStreamActive(false);
    setLiveLines((prev) => {
      if (prev.length > 0 || !matched.output_tail) return prev;
      const fallbackTs = formatCompactTime(matched.finished_at ?? matched.started_at);
      return matched.output_tail.split("\n").map((line) => ({ ts: fallbackTs, line }));
    });
  }, [liveRun, runs]);

  // Bring Live Output banner smoothly into view whenever a new run is opened
  useEffect(() => {
    if (!loading && liveRun) {
      liveBannerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [loading, liveRun?.id]);

  useEffect(() => {
    if (liveRun && liveLines.length > 0) {
      liveConsoleEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [liveRun, liveLines.length]);

  const handleRunTask = async (task: TaskItem) => {
    setBusyKey(`run:${task.id}`);
    try {
      const res = await api.runTask(task.id);
      openLiveViewerForRun({ id: res.run_id, label: task.name, status: "running" });
      pushToast("info", `Started "${task.name}" (Run #${res.run_id})`);
      onDataChanged?.();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to run task");
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleTask = async (task: TaskItem) => {
    setBusyKey(`toggle:${task.id}`);
    try {
      await api.updateTask(task.id, { enabled: !task.enabled });
      pushToast("success", `Task "${task.name}" ${task.enabled ? "disabled" : "enabled"}`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Toggle failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTask = async (task: TaskItem) => {
    setBusyKey(`del:${task.id}`);
    try {
      await api.deleteTask(task.id);
      pushToast("success", `Deleted task "${task.name}"`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteBackup = async (art: BackupArtifactItem) => {
    setBusyKey(`del-backup:${art.id}`);
    try {
      await api.deleteBackupArtifact(art.id);
      pushToast("success", `Removed backup "${art.filename}"`);
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Delete backup failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSyncRepo = async (repo: GitHubRepoItem) => {
    setBusyKey(`sync:${repo.id}`);
    try {
      await api.syncGitHubRepo(repo.id);
      pushToast("success", `Synced ${repo.full_name}`);
      onDataChanged?.();
      void loadAll();
      if (selectedRepoId === repo.id) {
        void loadGitHubDetails(repo.id);
      }
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Sync failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handlePullRebuild = async (repo: GitHubRepoItem) => {
    setBusyKey(`rebuild:${repo.id}`);
    try {
      const res = await api.pullRebuildGitHubRepo(repo.id);
      openLiveViewerForRun({
        id: res.run_id,
        label: `Pull & Rebuild: ${repo.full_name}`,
        status: "running",
      });
      pushToast("success", `Pull & Rebuild started (Run #${res.run_id})`);
      onDataChanged?.();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Pull & Rebuild failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteRepo = async (repo: GitHubRepoItem) => {
    setBusyKey(`del-repo:${repo.id}`);
    try {
      await api.deleteGitHubRepo(repo.id);
      pushToast("success", `Removed ${repo.full_name}`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Remove failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRerunAction = async (repoId: number, runId?: number) => {
    setBusyKey(`rerun:${runId ?? repoId}`);
    try {
      const res = await api.rerunGitHubAction(repoId, { run_id: runId });
      pushToast("success", res.message);
      void loadGitHubDetails(repoId);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Workflow re-run failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateIssue = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRepoId || !newIssueTitle.trim()) return;
    setCreatingIssue(true);
    try {
      await api.createGitHubIssue(selectedRepoId, {
        title: newIssueTitle.trim(),
        body: newIssueBody.trim(),
        labels: [],
      });
      setNewIssueTitle("");
      setNewIssueBody("");
      pushToast("success", "GitHub Issue created");
      void loadGitHubDetails(selectedRepoId);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to create issue");
    } finally {
      setCreatingIssue(false);
    }
  };

  const handleCloseIssue = async (issueNumber: number) => {
    if (!selectedRepoId) return;
    setBusyKey(`close-issue:${issueNumber}`);
    try {
      await api.patchGitHubIssue(selectedRepoId, { issue_number: issueNumber, state: "closed" });
      pushToast("success", `Closed issue #${issueNumber}`);
      void loadGitHubDetails(selectedRepoId);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to close issue");
    } finally {
      setBusyKey(null);
    }
  };

  const taskById = useMemo(() => {
    const map = new Map<number, TaskItem>();
    for (const item of tasks) map.set(item.id, item);
    return map;
  }, [tasks]);

  const filteredRuns = runs.filter((r) => runFilter === "all" || r.triggered_by === runFilter);
  const filteredBackups = backups.filter(
    (b) => backupDestFilter === "all" || b.destination_type === backupDestFilter,
  );
  const selectedRepo = repos.find((r) => r.id === selectedRepoId) ?? null;
  const runningCount = runs.filter((r) => r.status === "running").length;
  const recentDeploys = repoActivity?.deploys ?? [];
  const lastWebhook = repoActivity?.last_webhook ?? selectedRepo?.last_webhook ?? null;

  if (loading) {
    return (
      <div className="space-y-6">
        <VoxelCard className="space-y-3">
          <SkeletonBlock className="h-7 w-48" />
          <SkeletonBlock className="h-24 w-full" />
        </VoxelCard>
        <VoxelCard className="space-y-3">
          <SkeletonBlock className="h-7 w-48" />
          <SkeletonBlock className="h-32 w-full" />
        </VoxelCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold text-ink">{t("auto.title")}</h1>
          <p className="text-sm text-ink-secondary">{t("auto.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <VoxelButton size="sm" variant="secondary" onClick={onOpenAddRepo}>
            <GitBranch className="w-3.5 h-3.5" />
            {t("auto.addRepo")}
          </VoxelButton>
          <VoxelButton size="sm" variant="primary" onClick={onOpenNewTask}>
            <Plus className="w-3.5 h-3.5" />
            {t("auto.newTask")}
          </VoxelButton>
        </div>
      </div>

      {/* Live SSE Task Execution Console Banner (also hosts Test Runs) */}
      {liveRun && (
        <div ref={liveBannerRef} className="scroll-mt-24">
          <VoxelCard className="voxel-enter space-y-2.5 border-cube-blue">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <Terminal className="w-4 h-4 text-cube-blue shrink-0" />
                <span className="text-sm font-extrabold text-ink break-words">
                  {t("auto.liveOutput")}: {liveRun.label} (#{liveRun.id})
                </span>
                <VoxelBadge
                  tone={
                    liveStatus === "success"
                      ? "green"
                      : liveStatus === "running"
                        ? "blue"
                        : "coral"
                  }
                  mono
                >
                  {liveStatus} &middot; {liveLastTs}
                </VoxelBadge>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {hasTaskDraft && onResumeTaskDraft && (
                  <VoxelButton size="sm" variant="secondary" onClick={onResumeTaskDraft}>
                    <Edit3 className="w-3.5 h-3.5" />
                    {t("auto.backToDraft")}
                  </VoxelButton>
                )}
                <button
                  type="button"
                  onClick={handleCloseLiveViewer}
                  className="p-1 rounded hover:bg-surface-muted text-ink-secondary shrink-0"
                  aria-label={t("common.close")}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="voxel-console max-h-64 overflow-auto p-3 text-xs space-y-0.5">
              {liveLines.length === 0 ? (
                <div className="text-[#C9BDAA]">
                  [{liveLastTs}] {t("auto.streamingOutput")}
                </div>
              ) : (
                liveLines.map((entry, idx) => (
                  <div key={idx} className="flex items-start gap-2.5">
                    <span className="text-[#A89A87] shrink-0 select-none">{entry.ts}</span>
                    <span className="whitespace-pre-wrap break-all flex-1">{entry.line}</span>
                  </div>
                ))
              )}
              <div ref={liveConsoleEndRef} />
            </div>
          </VoxelCard>
        </div>
      )}

      {/* SECTION 1: Dynamic Tasks */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <Workflow className="w-5 h-5 text-voxel-green shrink-0" />
            <h2 className="text-lg font-extrabold text-ink">{t("auto.taskEngine")}</h2>
            <VoxelBadge tone="green" mono>
              {tasks.length}
            </VoxelBadge>
          </div>
          <VoxelButton size="sm" variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="w-3.5 h-3.5" />
            {t("common.refresh")}
          </VoxelButton>
        </div>

        {tasks.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {tasks.map((task) => {
              const cronExpr =
                task.trigger_type === "cron"
                  ? String(task.trigger_config?.cron_expr ?? "")
                  : null;
              return (
                <div
                  key={task.id}
                  className={`min-w-0 p-4 rounded-control border-[1.5px] border-border-voxel shadow-[0_2px_0_var(--shadow-voxel)] space-y-3 ${
                    task.enabled ? "bg-surface" : "bg-surface-muted/45 opacity-80"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-extrabold text-sm text-ink truncate">{task.name}</div>
                      {task.description && (
                        <p className="text-xs text-ink-secondary truncate mt-0.5">
                          {task.description}
                        </p>
                      )}
                    </div>
                    <VoxelBadge
                      tone={
                        !task.enabled
                          ? "neutral"
                          : task.action_type === "db_backup"
                            ? "green"
                            : task.action_type === "pipeline"
                              ? "amber"
                              : task.action_type === "ssh"
                                ? "blue"
                                : "green"
                      }
                      mono
                    >
                      {task.action_type.replace("_", " ").toUpperCase()}
                    </VoxelBadge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <VoxelBadge tone="blue" mono>
                      <Clock className="w-3 h-3" />
                      {cronExpr ? `cron ${cronExpr}` : task.trigger_type}
                    </VoxelBadge>
                    {Boolean(task.action_config?.timeout_sec) && (
                      <VoxelBadge tone="neutral" mono>
                        timeout {String(task.action_config.timeout_sec)}s
                      </VoxelBadge>
                    )}
                    {Array.isArray(task.action_config?.vault_bindings) &&
                      task.action_config.vault_bindings.length > 0 && (
                        <VoxelBadge tone="green" mono>
                          <KeyRound className="w-3 h-3" />
                          {task.action_config.vault_bindings.length} vault
                        </VoxelBadge>
                      )}
                    {task.action_type === "db_backup" &&
                      Array.isArray(task.action_config?.destinations) && (
                        <VoxelBadge tone="neutral" mono>
                          <Database className="w-3 h-3" />
                          {task.action_config.destinations.length} dest
                        </VoxelBadge>
                      )}
                    {task.action_type === "db_backup" &&
                      Number(task.action_config?.retention_keep_last ?? 0) > 0 && (
                        <VoxelBadge tone="neutral" mono>
                          keep {String(task.action_config.retention_keep_last)}
                        </VoxelBadge>
                      )}
                    {task.action_type === "ssh" && (
                      <VoxelBadge tone="neutral" mono>
                        <Server className="w-3 h-3" />
                        ssh
                      </VoxelBadge>
                    )}
                    {task.action_type === "pipeline" &&
                      Array.isArray(task.action_config?.steps) && (
                        <VoxelBadge tone="amber" mono>
                          <Layers className="w-3 h-3" />
                          {task.action_config.steps.length} steps
                        </VoxelBadge>
                      )}
                    {task.allow_agent && (
                      <VoxelBadge tone="green">
                        <Bot className="w-3 h-3" />
                        {t("auto.hermesAllowed")}
                      </VoxelBadge>
                    )}
                    {task.requires_approval && (
                      <VoxelBadge tone="amber">
                        <ShieldAlert className="w-3 h-3" />
                        {t("auto.tier3Approval")}
                      </VoxelBadge>
                    )}
                  </div>

                  {task.trigger_type === "webhook" && (
                    <div className="text-[11px] font-metric text-ink-secondary bg-surface-muted/60 px-2.5 py-1.5 rounded border border-border-voxel truncate">
                      POST /api/hooks/task/{task.id}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border-voxel/80">
                    <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-secondary cursor-pointer whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={task.enabled}
                        disabled={busyKey === `toggle:${task.id}`}
                        onChange={() => void handleToggleTask(task)}
                        className="accent-voxel-green"
                      />
                      {task.enabled ? t("common.enabled") : t("common.paused")}
                    </label>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        disabled={busyKey === `run:${task.id}`}
                        onClick={() => void handleRunTask(task)}
                      >
                        <Play className="w-3 h-3" />
                        {t("auto.runNow")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        onClick={() => onEditTask(task)}
                        title={t("common.edit")}
                        aria-label={`Edit task ${task.name}`}
                      >
                        <Edit3 className="w-3 h-3" />
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="ghost"
                        disabled={busyKey === `del:${task.id}`}
                        onClick={() => void handleDeleteTask(task)}
                        aria-label={`Delete task ${task.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                      </VoxelButton>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={Workflow}
            title={t("auto.noTasksTitle")}
            description={t("auto.noTasksDesc")}
            actionLabel={t("auto.createFirstTask")}
            onAction={onOpenNewTask}
          />
        )}
      </VoxelCard>

      {/* SECTION 1.5: Backup Artifacts Viewer & Runtime Tools */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <HardDrive className="w-5 h-5 text-voxel-green shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">{t("auto.backupsTitle")}</h2>
              <VoxelBadge tone="green" mono>
                {backups.filter((b) => b.status === "available").length}
              </VoxelBadge>
            </div>
            <p className="text-xs text-ink-secondary">{t("auto.backupsSubtitle")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {["all", "local", "rclone", "sftp", "notifier_file"].map((dt) => (
              <button
                key={dt}
                type="button"
                onClick={() => setBackupDestFilter(dt)}
                className={`px-2.5 py-1 rounded-badge text-xs font-bold font-metric border ${
                  backupDestFilter === dt
                    ? "bg-voxel-green text-surface border-voxel-green-deep"
                    : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                }`}
              >
                {dt === "all" ? t("common.all") : dt}
              </button>
            ))}
          </div>
        </div>

        {runtimeTools && (
          <div className="p-3 rounded-control bg-surface-muted/45 border border-border-voxel flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-bold text-ink">{t("auto.runtimeTools")}:</span>
            {runtimeTools.tools.map((tool) => (
              <span
                key={tool.name}
                title={tool.path ? `${tool.purpose} (${tool.path})` : `${tool.purpose} (not installed)`}
                className={`px-2 py-0.5 rounded-badge font-metric font-bold border ${
                  tool.available
                    ? "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB]"
                    : "bg-surface text-ink-secondary border-border-voxel opacity-70"
                }`}
              >
                {tool.name}
              </span>
            ))}
            <span className="font-metric text-ink-secondary ml-auto">
              dir: <strong className="text-ink">{runtimeTools.backup_dir}</strong>
            </span>
          </div>
        )}

        {filteredBackups.length > 0 ? (
          <div className="overflow-x-auto border border-border-voxel rounded-control">
            <table className="w-full min-w-[700px] text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface-muted/80 text-ink-secondary font-bold border-b border-border-voxel">
                  <th className="py-2.5 px-3">{t("auto.backupsColFile")}</th>
                  <th className="py-2.5 px-3">{t("auto.backupsColSource")}</th>
                  <th className="py-2.5 px-3">{t("auto.backupsColDest")}</th>
                  <th className="py-2.5 px-3">{t("auto.backupsColSize")}</th>
                  <th className="py-2.5 px-3">{t("auto.backupsColStatus")}</th>
                  <th className="py-2.5 px-3">{t("auto.backupsColCreated")}</th>
                  <th className="py-2.5 px-3 text-right">{t("auto.colAction")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-voxel">
                {filteredBackups.map((art) => (
                  <tr key={art.id} className="bg-surface hover:bg-canvas/60">
                    <td className="py-2.5 px-3">
                      <div className="font-metric font-bold text-ink break-all">{art.filename}</div>
                      {art.task_name && (
                        <div className="text-[11px] text-ink-secondary truncate max-w-[220px]">
                          {art.task_name}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <VoxelBadge tone="green" mono>
                          {art.db_engine}
                        </VoxelBadge>
                        <span className="font-metric text-[11px] text-ink-secondary truncate max-w-[140px]">
                          {art.database_name}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <VoxelBadge tone="blue" mono>
                          {art.destination_type}
                        </VoxelBadge>
                        <span className="font-metric text-[11px] text-ink-secondary truncate max-w-[180px]">
                          {art.destination_label}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-metric text-ink-secondary whitespace-nowrap">
                      <div className="text-ink font-bold">{formatBytesCompact(art.size_bytes)}</div>
                      {art.sha256 && <div className="text-[10px]">{art.sha256.slice(0, 12)}</div>}
                    </td>
                    <td className="py-2.5 px-3">
                      <VoxelBadge
                        tone={
                          art.status === "available"
                            ? "green"
                            : art.status === "pruned"
                              ? "neutral"
                              : "coral"
                        }
                        mono
                      >
                        {art.status}
                      </VoxelBadge>
                    </td>
                    <td className="py-2.5 px-3 font-metric text-ink-secondary whitespace-nowrap">
                      {formatJakartaTime(art.created_at, t("common.never"))}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {art.downloadable && (
                          <a
                            href={api.backupDownloadUrl(art.id)}
                            download={art.filename}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-control text-xs font-bold bg-surface border-[1.5px] border-border-voxel text-ink hover:bg-surface-muted shadow-[0_2px_0_var(--shadow-voxel)]"
                          >
                            <Download className="w-3 h-3" />
                            {t("auto.backupsDownload")}
                          </a>
                        )}
                        <VoxelButton
                          size="sm"
                          variant="ghost"
                          disabled={busyKey === `del-backup:${art.id}`}
                          onClick={() => void handleDeleteBackup(art)}
                          aria-label={`Delete backup ${art.filename}`}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                        </VoxelButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Database}
            title={t("auto.backupsEmptyTitle")}
            description={t("auto.backupsEmptyDesc")}
            actionLabel={t("auto.newBackupTask")}
            onAction={onOpenNewTask}
          />
        )}
      </VoxelCard>

      {/* SECTION 2: Asymmetric GitHub Ops (7/12 Repos & Actions + 5/12 Quick Issues) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <VoxelCard className="lg:col-span-7 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <GitBranch className="w-5 h-5 text-cube-blue shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">{t("auto.githubReposActions")}</h2>
            </div>
            <VoxelButton size="sm" variant="secondary" onClick={onOpenAddRepo}>
              <Plus className="w-3.5 h-3.5" />
              {t("auto.linkRepo")}
            </VoxelButton>
          </div>

          {repos.length > 0 ? (
            <div className="space-y-3">
              {repos.map((repo) => {
                const isSelected = repo.id === selectedRepoId;
                const webhookUrl = `${window.location.origin}/api/hooks/github/${repo.id}`;
                const linkedTask = repo.deploy_task_id ? taskById.get(repo.deploy_task_id) : null;
                const isRestartFallbackOnly =
                  repo.webhook_configured &&
                  !repo.deploy_task_id &&
                  !repo.local_path &&
                  Boolean(repo.linked_container);

                return (
                  <div
                    key={repo.id}
                    onClick={() => setSelectedRepoId(repo.id)}
                    className={`p-4 rounded-control border-[1.5px] cursor-pointer space-y-3 transition-colors ${
                      isSelected
                        ? "border-voxel-green bg-voxel-green-tint/35"
                        : "border-border-voxel bg-surface hover:bg-canvas/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="font-extrabold font-metric text-sm text-ink truncate">
                          {repo.full_name}
                        </div>
                        <div className="text-xs font-metric text-ink-secondary break-words mt-0.5">
                          branch: {repo.branch}
                          {repo.linked_container ? ` · container: ${repo.linked_container}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {repo.behind_count > 0 ? (
                          <VoxelBadge tone="amber" mono>
                            {t("services.behindCommits", { count: repo.behind_count })}
                          </VoxelBadge>
                        ) : (
                          <VoxelBadge tone="green" mono>
                            {t("auto.synced")}
                          </VoxelBadge>
                        )}
                        {linkedTask && (
                          <VoxelBadge tone="blue" mono>
                            Task: {linkedTask.name}
                          </VoxelBadge>
                        )}
                        {repo.last_action_status && (
                          <VoxelBadge
                            tone={
                              repo.last_action_status === "success"
                                ? "green"
                                : repo.last_action_status === "failure"
                                  ? "coral"
                                  : "blue"
                            }
                            mono
                          >
                            CI: {repo.last_action_status}
                          </VoxelBadge>
                        )}
                      </div>
                    </div>

                    {isRestartFallbackOnly && (
                      <div className="flex items-start gap-2 p-2.5 rounded-control bg-sunny-amber-tint border border-[#F5D49B] text-[11px] font-semibold text-[#8A5605]">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>
                          {t("auto.restartFallbackWarn", {
                            container: repo.linked_container ?? "",
                          })}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-metric text-ink-secondary">
                      <span>
                        Local: {repo.last_local_sha?.slice(0, 7) ?? "n/a"} &rarr; Remote:{" "}
                        {repo.last_remote_sha?.slice(0, 7) ?? "n/a"}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void navigator.clipboard.writeText(webhookUrl);
                          pushToast("success", "Copied GitHub Webhook URL");
                        }}
                        className="inline-flex items-center gap-1 text-cube-blue hover:underline"
                      >
                        <Copy className="w-3 h-3" />
                        {t("auto.copyWebhookUrl")}
                      </button>
                    </div>

                    <div
                      className="flex flex-wrap items-center gap-2 pt-2 border-t border-border-voxel/80"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `sync:${repo.id}`}
                        onClick={() => void handleSyncRepo(repo)}
                      >
                        <RefreshCw className="w-3 h-3" />
                        {t("auto.syncStatus")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        disabled={busyKey === `rebuild:${repo.id}`}
                        onClick={() => void handlePullRebuild(repo)}
                      >
                        <RotateCw className="w-3 h-3" />
                        {t("overview.pullRebuild")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        onClick={() => onEditRepo(repo)}
                        title={t("common.edit")}
                        aria-label={`Edit repo ${repo.full_name}`}
                      >
                        <Edit3 className="w-3 h-3" />
                        {t("common.edit")}
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="ghost"
                        disabled={busyKey === `del-repo:${repo.id}`}
                        onClick={() => void handleDeleteRepo(repo)}
                        aria-label={`Delete repo ${repo.full_name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                      </VoxelButton>
                    </div>
                  </div>
                );
              })}

              {/* Combined Recent Deploys & Webhooks + GitHub Actions CI */}
              {selectedRepo && (
                <div className="pt-3 border-t border-border-voxel space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setRepoActivityTab("deploys")}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-badge text-xs font-bold border transition-colors ${
                          repoActivityTab === "deploys"
                            ? "bg-voxel-green text-surface border-voxel-green-deep"
                            : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                        }`}
                      >
                        <Webhook className="w-3 h-3" />
                        {t("auto.deploysWebhooks")}
                        <span className="font-metric text-[10px] opacity-90">
                          ({recentDeploys.length})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRepoActivityTab("ci")}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-badge text-xs font-bold border transition-colors ${
                          repoActivityTab === "ci"
                            ? "bg-voxel-green text-surface border-voxel-green-deep"
                            : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                        }`}
                      >
                        <Workflow className="w-3 h-3" />
                        {t("auto.githubActionsCi")}
                        <span className="font-metric text-[10px] opacity-90">
                          ({actions.length})
                        </span>
                      </button>
                    </div>
                    {repoActivityTab === "ci" && (
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `rerun:${selectedRepo.id}` || actions.length === 0}
                        onClick={() => void handleRerunAction(selectedRepo.id)}
                      >
                        <RotateCw className="w-3 h-3" />
                        {t("auto.rerunLatest")}
                      </VoxelButton>
                    )}
                  </div>

                  {githubPanelLoading ? (
                    <SkeletonBlock className="h-20 w-full" />
                  ) : repoActivityTab === "deploys" ? (
                    <div className="space-y-2.5">
                      {lastWebhook && (
                        <div className="p-3 rounded-control bg-surface-muted/60 border border-border-voxel space-y-1.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-extrabold text-ink inline-flex items-center gap-1.5">
                              <GitCommitHorizontal className="w-3.5 h-3.5 text-cube-blue" />
                              {t("auto.lastWebhook")} ({lastWebhook.event})
                            </span>
                            <div className="flex items-center gap-1.5">
                              <VoxelBadge
                                tone={
                                  lastWebhook.deploy_status === "success" ||
                                  lastWebhook.status === "ok"
                                    ? "green"
                                    : lastWebhook.deploy_status === "running"
                                      ? "blue"
                                      : lastWebhook.status === "ignored" ||
                                          lastWebhook.status === "unconfigured"
                                        ? "amber"
                                        : "coral"
                                }
                                mono
                              >
                                {lastWebhook.deploy_status ?? lastWebhook.status}
                              </VoxelBadge>
                              {lastWebhook.run_id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openLiveViewerForRun({
                                      id: lastWebhook.run_id!,
                                      label: lastWebhook.action_label ?? selectedRepo.full_name,
                                      status: lastWebhook.deploy_status ?? "finished",
                                    })
                                  }
                                  className="text-[11px] font-metric font-bold text-cube-blue hover:underline"
                                >
                                  Run #{lastWebhook.run_id}
                                </button>
                              )}
                            </div>
                          </div>
                          {lastWebhook.commit_message && (
                            <div className="text-ink font-semibold truncate">
                              {lastWebhook.commit_message}
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-metric text-ink-secondary">
                            {lastWebhook.branch && <span>branch: {lastWebhook.branch}</span>}
                            {lastWebhook.commit_sha && (
                              <span>&middot; {lastWebhook.commit_sha.slice(0, 7)}</span>
                            )}
                            {lastWebhook.pusher && <span>&middot; {lastWebhook.pusher}</span>}
                            {lastWebhook.received_at && (
                              <span>
                                &middot; {formatJakartaTime(lastWebhook.received_at, t("common.never"))}
                              </span>
                            )}
                          </div>
                          {lastWebhook.reason && (
                            <div className="text-[11px] text-ink-secondary">{lastWebhook.reason}</div>
                          )}
                        </div>
                      )}

                      {recentDeploys.length > 0 ? (
                        <div className="divide-y divide-border-voxel border border-border-voxel rounded-control overflow-hidden">
                          {recentDeploys.slice(0, 6).map((dep) => {
                            const depTone =
                              dep.status === "success"
                                ? "green"
                                : dep.status === "running"
                                  ? "blue"
                                  : "coral";
                            return (
                              <div
                                key={dep.id}
                                className="px-3 py-2 bg-surface flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="font-bold text-ink truncate">
                                    #{dep.id} &middot; {dep.action_label}
                                  </div>
                                  <div className="font-metric text-[11px] text-ink-secondary truncate">
                                    {dep.triggered_by} &middot;{" "}
                                    {formatJakartaTime(dep.started_at, t("common.never"))}
                                    {dep.duration_ms !== null
                                      ? ` · ${(dep.duration_ms / 1000).toFixed(1)}s`
                                      : ""}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <VoxelBadge tone={depTone} mono>
                                    {dep.status}
                                  </VoxelBadge>
                                  <VoxelButton
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                      if (dep.status === "running") {
                                        openLiveViewerForRun({
                                          id: dep.id,
                                          label: dep.action_label,
                                          status: "running",
                                        });
                                      } else {
                                        setExpandedRunId(dep.id);
                                      }
                                    }}
                                  >
                                    <Terminal className="w-3 h-3" />
                                    {dep.status === "running" ? t("auto.live") : t("auto.log")}
                                  </VoxelButton>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-ink-secondary">
                          {t("auto.noDeploysYet", {
                            repo: selectedRepo.full_name,
                            branch: selectedRepo.branch,
                          })}
                        </p>
                      )}
                    </div>
                  ) : actions.length > 0 ? (
                    <div className="divide-y divide-border-voxel border border-border-voxel rounded-control overflow-hidden">
                      {actions.slice(0, 5).map((wf) => (
                        <div
                          key={wf.id}
                          className="px-3 py-2 bg-surface flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <a
                              href={wf.html_url}
                              target="_blank"
                              rel="noreferrer"
                              className="font-bold text-ink hover:text-cube-blue inline-flex items-center gap-1 max-w-full"
                            >
                              <span className="truncate">{wf.name}</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                            <div className="font-metric text-[11px] text-ink-secondary truncate">
                              {wf.head_branch} &middot; {wf.head_sha?.slice(0, 7)}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <VoxelBadge
                              tone={
                                wf.conclusion === "success"
                                  ? "green"
                                  : wf.conclusion === "failure"
                                    ? "coral"
                                    : "blue"
                              }
                              mono
                            >
                              {wf.conclusion ?? wf.status}
                            </VoxelBadge>
                            <button
                              type="button"
                              onClick={() => void handleRerunAction(selectedRepo.id, wf.id)}
                              className="p-1 rounded hover:bg-surface-muted text-ink-secondary hover:text-ink"
                              title={t("auto.rerunLatest")}
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-ink-secondary">
                      {repoActivity?.actions_error
                        ? `GitHub Actions API: ${repoActivity.actions_error}`
                        : t("auto.noActionsFound")}
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={GitBranch}
              title={t("auto.noReposTitle")}
              description={t("auto.noReposDesc")}
              actionLabel={t("auto.linkGithubRepo")}
              onAction={onOpenAddRepo}
            />
          )}
        </VoxelCard>

        {/* Quick GitHub Issues Widget (Single Source of Truth) */}
        <VoxelCard className="lg:col-span-5 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CircleDot className="w-5 h-5 text-voxel-green shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">{t("auto.quickIssues")}</h2>
            </div>
            {selectedRepo && (
              <VoxelBadge tone="neutral" mono>
                {t("auto.openCount", { count: issues.length })}
              </VoxelBadge>
            )}
          </div>

          {selectedRepo ? (
            <div className="space-y-4">
              <form
                onSubmit={handleCreateIssue}
                className="space-y-2.5 p-3 rounded-control bg-surface-muted/50 border border-border-voxel"
              >
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("auto.newIssueOn", { repo: selectedRepo.full_name })}
                  </label>
                  <input
                    required
                    value={newIssueTitle}
                    onChange={(e) => setNewIssueTitle(e.target.value)}
                    className="voxel-input text-xs"
                    placeholder={t("auto.issueTitlePlaceholder")}
                  />
                </div>
                <textarea
                  rows={2}
                  value={newIssueBody}
                  onChange={(e) => setNewIssueBody(e.target.value)}
                  className="voxel-input text-xs"
                  placeholder={t("auto.issueBodyPlaceholder")}
                />
                <VoxelButton
                  type="submit"
                  size="sm"
                  variant="primary"
                  disabled={creatingIssue}
                  className="w-full"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {creatingIssue ? t("common.creating") : t("auto.createIssue")}
                </VoxelButton>
              </form>

              {githubPanelLoading ? (
                <div className="space-y-2">
                  <SkeletonBlock className="h-14 w-full" />
                  <SkeletonBlock className="h-14 w-full" />
                </div>
              ) : issues.length > 0 ? (
                <div className="divide-y divide-border-voxel border border-border-voxel rounded-control max-h-[360px] overflow-y-auto">
                  {issues.map((iss) => (
                    <div
                      key={iss.number}
                      className="p-3 bg-surface flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <a
                          href={iss.html_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-bold text-ink hover:text-cube-blue inline-flex items-center gap-1 max-w-full min-w-0"
                        >
                          <span className="font-metric text-ink-secondary shrink-0">
                            #{iss.number}
                          </span>
                          <span className="truncate">{iss.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                        <div className="text-[11px] font-metric text-ink-secondary mt-0.5 break-words">
                          @{iss.user} &middot; {formatJakartaTime(iss.created_at, t("common.never"))}
                        </div>
                      </div>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `close-issue:${iss.number}`}
                        onClick={() => void handleCloseIssue(iss.number)}
                        title={t("common.close")}
                        className="shrink-0"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        {t("common.close")}
                      </VoxelButton>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-ink-secondary text-center py-4">
                  {t("auto.noOpenIssues", { repo: selectedRepo.full_name })}
                </p>
              )}
            </div>
          ) : (
            <EmptyState
              icon={CircleDot}
              title={t("auto.selectRepoTitle")}
              description={t("auto.selectRepoDesc")}
            />
          )}
        </VoxelCard>
      </div>

      {/* SECTION 3: Execution Audit Log (task_runs) */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <History className="w-5 h-5 text-ink-secondary" />
            <h2 className="text-lg font-extrabold text-ink">{t("auto.auditLog")}</h2>
            <VoxelBadge tone={runningCount > 0 ? "blue" : "green"} mono>
              <Radio className="w-3 h-3" />
              {runningCount > 0
                ? t("auto.runningLive", { count: runningCount })
                : t("auto.liveSync")}
              {lastEventAt ? ` · ${lastEventAt}` : ""}
            </VoxelBadge>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Row Count Limit Filter: 20 / 50 / 100 / All */}
            <div className="inline-flex items-center gap-1">
              <span className="text-[11px] font-bold text-ink-secondary mr-0.5">
                {t("auto.showRows")}:
              </span>
              {(["20", "50", "100", "all"] as const).map((lim) => (
                <button
                  key={lim}
                  type="button"
                  onClick={() => handleRunLimitChange(lim)}
                  className={`px-2 py-1 rounded-badge text-[11px] font-bold font-metric border transition-colors ${
                    runLimit === lim
                      ? "bg-cube-blue text-surface border-[#316FD6]"
                      : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                  }`}
                >
                  {lim === "all" ? t("common.all") : lim}
                </button>
              ))}
            </div>

            {/* Trigger Source Filter */}
            <div className="flex flex-wrap gap-1.5">
              {["all", "user", "cron", "webhook", "hermes_agent", "system_event"].map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => handleRunFilterChange(src)}
                  className={`px-2.5 py-1 rounded-badge text-xs font-bold font-metric border ${
                    runFilter === src
                      ? "bg-voxel-green text-surface border-voxel-green-deep"
                      : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                  }`}
                >
                  {src === "all" ? t("common.all") : src}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredRuns.length > 0 ? (
          <div className="overflow-x-auto border border-border-voxel rounded-control">
            <table className="w-full min-w-[660px] text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface-muted/80 text-ink-secondary font-bold border-b border-border-voxel">
                  <th className="py-2.5 px-3">{t("auto.colRun")}</th>
                  <th className="py-2.5 px-3">{t("auto.colAction")}</th>
                  <th className="py-2.5 px-3">{t("auto.colTrigger")}</th>
                  <th className="py-2.5 px-3">{t("auto.colStatus")}</th>
                  <th className="py-2.5 px-3">{t("auto.colExitDuration")}</th>
                  <th className="py-2.5 px-3">{t("auto.colStarted")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-voxel">
                {filteredRuns.map((run) => {
                  const tone =
                    run.status === "success"
                      ? "green"
                      : run.status === "running"
                        ? "blue"
                        : "coral";
                  const expanded = expandedRunId === run.id;
                  return (
                    <Fragment key={run.id}>
                      <tr
                        onClick={() => setExpandedRunId(expanded ? null : run.id)}
                        className="bg-surface hover:bg-canvas/70 cursor-pointer"
                      >
                        <td className="py-2.5 px-3 font-metric text-ink-secondary">#{run.id}</td>
                        <td className="py-2.5 px-3 font-bold text-ink">{run.action_label}</td>
                        <td className="py-2.5 px-3">
                          <VoxelBadge
                            tone={run.triggered_by === "hermes_agent" ? "blue" : "neutral"}
                            mono
                          >
                            {run.triggered_by}
                          </VoxelBadge>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="inline-flex items-center gap-1.5">
                            <VoxelBadge tone={tone} mono>
                              {run.status}
                            </VoxelBadge>
                            {run.status === "running" && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLiveViewerForRun({
                                    id: run.id,
                                    label: run.action_label,
                                    status: "running",
                                  });
                                }}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cube-blue-tint text-[#255FC4] border border-[#BFD6FB] font-metric text-[10px] font-bold hover:brightness-95"
                              >
                                <Terminal className="w-2.5 h-2.5" />
                                {t("auto.watch")}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-metric text-ink-secondary">
                          code {run.exit_code ?? "-"} &middot;{" "}
                          {run.duration_ms !== null
                            ? `${run.duration_ms}ms`
                            : `${t("common.running")}...`}
                        </td>
                        <td className="py-2.5 px-3 font-metric text-ink-secondary whitespace-nowrap">
                          {formatJakartaTime(run.started_at, t("common.never"))}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-canvas/50">
                          <td colSpan={6} className="p-3 space-y-2">
                            {run.status === "running" && (
                              <div className="flex items-center justify-between gap-2 text-[11px] text-ink-secondary">
                                <span>{t("auto.inProgressHint")}</span>
                                <VoxelButton
                                  size="sm"
                                  variant="secondary"
                                  onClick={() =>
                                    openLiveViewerForRun({
                                      id: run.id,
                                      label: run.action_label,
                                      status: "running",
                                    })
                                  }
                                >
                                  <Terminal className="w-3 h-3" />
                                  {t("auto.openLiveStream")}
                                </VoxelButton>
                              </div>
                            )}
                            <pre className="voxel-console p-3 text-[11px] max-h-56 overflow-auto whitespace-pre-wrap break-all">
                              {run.output_tail || t("auto.noOutputYet")}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={History}
            title={t("auto.noRunsTitle")}
            description={t("auto.noRunsDesc")}
          />
        )}
      </VoxelCard>
    </div>
  );
}

import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Bot,
  CheckCircle2,
  CircleDot,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  GitBranch,
  History,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Terminal,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { useSSE } from "../lib/sse";
import { formatJakartaTime } from "../lib/time";
import type {
  GitHubIssueItem,
  GitHubRepoItem,
  GitHubWorkflowRun,
  TaskItem,
  TaskRunItem,
} from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { SkeletonBlock } from "../components/SkeletonBlock";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";

interface AutomationsProps {
  onOpenNewTask: () => void;
  onEditTask: (task: TaskItem) => void;
  onOpenAddRepo: () => void;
  refreshSignal: number;
}

interface LiveStreamFrame {
  line?: string;
  status?: string;
  exit_code?: number | null;
}

export function Automations({
  onOpenNewTask,
  onEditTask,
  onOpenAddRepo,
  refreshSignal,
}: AutomationsProps) {
  const { pushToast } = useToast();
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [repos, setRepos] = useState<GitHubRepoItem[]>([]);
  const [runs, setRuns] = useState<TaskRunItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [runFilter, setRunFilter] = useState<string>("all");
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null);

  // Live SSE Run Viewer
  const [liveRun, setLiveRun] = useState<{ id: number; label: string } | null>(null);
  const [liveLines, setLiveLines] = useState<string[]>([]);
  const [liveStatus, setLiveStatus] = useState<string>("running");

  // GitHub selected repo for Issues & Actions
  const [selectedRepoId, setSelectedRepoId] = useState<number | null>(null);
  const [issues, setIssues] = useState<GitHubIssueItem[]>([]);
  const [actions, setActions] = useState<GitHubWorkflowRun[]>([]);
  const [githubPanelLoading, setGithubPanelLoading] = useState(false);
  const [newIssueTitle, setNewIssueTitle] = useState("");
  const [newIssueBody, setNewIssueBody] = useState("");
  const [creatingIssue, setCreatingIssue] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [tRes, rRes, runRes] = await Promise.all([
        api.getTasks(),
        api.getGitHubRepos(),
        api.getTaskRuns(60),
      ]);
      setTasks(tRes);
      setRepos(rRes);
      setRuns(runRes);
      setSelectedRepoId((prev) => {
        if (prev && rRes.some((r) => r.id === prev)) return prev;
        return rRes[0]?.id ?? null;
      });
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to load automations");
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  const loadGitHubDetails = useCallback(
    async (repoId: number) => {
      setGithubPanelLoading(true);
      try {
        const [iss, acts] = await Promise.all([
          api.getGitHubIssues(repoId, "open"),
          api.getGitHubActions(repoId),
        ]);
        setIssues(iss);
        setActions(acts);
      } catch (err) {
        setIssues([]);
        setActions([]);
        pushToast("error", err instanceof Error ? err.message : "GitHub API fetch failed");
      } finally {
        setGithubPanelLoading(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    if (selectedRepoId) {
      void loadGitHubDetails(selectedRepoId);
    } else {
      setIssues([]);
      setActions([]);
    }
  }, [selectedRepoId, loadGitHubDetails]);

  const handleLiveOutput = useCallback((frame: LiveStreamFrame) => {
    if (frame.line !== undefined) {
      setLiveLines((prev) => [...prev, frame.line!]);
    }
  }, []);

  const handleLiveDone = useCallback(
    (frame: LiveStreamFrame) => {
      setLiveStatus(frame.status ?? "finished");
      void loadAll();
    },
    [loadAll],
  );

  useSSE<LiveStreamFrame>({
    url: liveRun ? `/api/task-runs/${liveRun.id}/stream` : null,
    eventName: "output",
    enabled: Boolean(liveRun) && liveStatus === "running",
    onMessage: handleLiveOutput,
  });

  useSSE<LiveStreamFrame>({
    url: liveRun ? `/api/task-runs/${liveRun.id}/stream` : null,
    eventName: "done",
    enabled: Boolean(liveRun) && liveStatus === "running",
    onMessage: handleLiveDone,
  });

  const handleRunTask = async (task: TaskItem) => {
    setBusyKey(`run:${task.id}`);
    try {
      const res = await api.runTask(task.id);
      setLiveLines([]);
      setLiveStatus("running");
      setLiveRun({ id: res.run_id, label: task.name });
      pushToast("info", `Started "${task.name}" (Run #${res.run_id})`);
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
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSyncRepo = async (repo: GitHubRepoItem) => {
    setBusyKey(`sync:${repo.id}`);
    try {
      await api.syncGitHubRepo(repo.id);
      pushToast("success", `Synced ${repo.full_name}`);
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
      setLiveLines([]);
      setLiveStatus("running");
      setLiveRun({ id: res.run_id, label: `Pull & Rebuild: ${repo.full_name}` });
      pushToast("success", `Pull & Rebuild started (Run #${res.run_id})`);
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

  const filteredRuns = runs.filter((r) => runFilter === "all" || r.triggered_by === runFilter);
  const selectedRepo = repos.find((r) => r.id === selectedRepoId) ?? null;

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
          <h1 className="text-2xl font-extrabold text-ink">Automations</h1>
          <p className="text-sm text-ink-secondary">
            Zero-hardcode dynamic tasks, GitHub auto-deploy &amp; Quick Issues, and execution audit
            history.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <VoxelButton size="sm" variant="secondary" onClick={onOpenAddRepo}>
            <GitBranch className="w-3.5 h-3.5" />
            Add Repo
          </VoxelButton>
          <VoxelButton size="sm" variant="primary" onClick={onOpenNewTask}>
            <Plus className="w-3.5 h-3.5" />
            New Task
          </VoxelButton>
        </div>
      </div>

      {/* Live SSE Task Execution Console Banner */}
      {liveRun && (
        <VoxelCard className="voxel-enter space-y-2.5 border-cube-blue">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <Terminal className="w-4 h-4 text-cube-blue shrink-0" />
              <span className="text-sm font-extrabold text-ink break-words">
                Live Output: {liveRun.label} (#{liveRun.id})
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
                {liveStatus}
              </VoxelBadge>
            </div>
            <button
              type="button"
              onClick={() => setLiveRun(null)}
              className="p-1 rounded hover:bg-surface-muted text-ink-secondary shrink-0"
              aria-label="Close live output"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="voxel-console max-h-52 overflow-auto p-3 text-xs space-y-0.5">
            {liveLines.length === 0 ? (
              <div className="text-[#C9BDAA]">Streaming output...</div>
            ) : (
              liveLines.map((l, idx) => (
                <div key={idx} className="whitespace-pre-wrap break-all">
                  {l}
                </div>
              ))
            )}
          </div>
        </VoxelCard>
      )}

      {/* SECTION 1: Dynamic Tasks */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <Workflow className="w-5 h-5 text-voxel-green shrink-0" />
            <h2 className="text-lg font-extrabold text-ink">Dynamic Task Engine</h2>
            <VoxelBadge tone="green" mono>
              {tasks.length}
            </VoxelBadge>
          </div>
          <VoxelButton size="sm" variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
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
                    <VoxelBadge tone={task.enabled ? "green" : "neutral"} mono>
                      {task.action_type.toUpperCase()}
                    </VoxelBadge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <VoxelBadge tone="blue" mono>
                      <Clock className="w-3 h-3" />
                      {cronExpr ? `cron ${cronExpr}` : task.trigger_type}
                    </VoxelBadge>
                    {task.allow_agent && (
                      <VoxelBadge tone="green">
                        <Bot className="w-3 h-3" />
                        Hermes Allowed
                      </VoxelBadge>
                    )}
                    {task.requires_approval && (
                      <VoxelBadge tone="amber">
                        <ShieldAlert className="w-3 h-3" />
                        Tier 3 Approval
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
                      {task.enabled ? "Enabled" : "Paused"}
                    </label>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        disabled={busyKey === `run:${task.id}`}
                        onClick={() => void handleRunTask(task)}
                      >
                        <Play className="w-3 h-3" />
                        Run Now
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        onClick={() => onEditTask(task)}
                        title="Edit task"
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
            title="No dynamic tasks defined"
            description="Create shell scripts with mandatory timeouts, cron schedules, HTTP triggers, or Docker operations directly from the UI."
            actionLabel="Create First Task"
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
              <h2 className="text-lg font-extrabold text-ink">GitHub Repos &amp; Actions</h2>
            </div>
            <VoxelButton size="sm" variant="secondary" onClick={onOpenAddRepo}>
              <Plus className="w-3.5 h-3.5" />
              Link Repo
            </VoxelButton>
          </div>

          {repos.length > 0 ? (
            <div className="space-y-3">
              {repos.map((repo) => {
                const isSelected = repo.id === selectedRepoId;
                const webhookUrl = `${window.location.origin}/api/hooks/github/${repo.id}`;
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
                            Behind {repo.behind_count} commits
                          </VoxelBadge>
                        ) : (
                          <VoxelBadge tone="green" mono>
                            Synced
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
                        Copy Webhook URL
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
                        Sync Status
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="primary"
                        disabled={busyKey === `rebuild:${repo.id}`}
                        onClick={() => void handlePullRebuild(repo)}
                      >
                        <RotateCw className="w-3 h-3" />
                        Pull &amp; Rebuild
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="ghost"
                        disabled={busyKey === `del-repo:${repo.id}`}
                        onClick={() => void handleDeleteRepo(repo)}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                      </VoxelButton>
                    </div>
                  </div>
                );
              })}

              {/* Recent GitHub Actions for Selected Repo */}
              {selectedRepo && (
                <div className="pt-3 border-t border-border-voxel space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-ink-secondary min-w-0 truncate">
                      Recent Actions — {selectedRepo.full_name}
                    </h3>
                    <VoxelButton
                      size="sm"
                      variant="secondary"
                      disabled={busyKey === `rerun:${selectedRepo.id}`}
                      onClick={() => void handleRerunAction(selectedRepo.id)}
                    >
                      <RotateCw className="w-3 h-3" />
                      Re-run Latest
                    </VoxelButton>
                  </div>
                  {githubPanelLoading ? (
                    <SkeletonBlock className="h-16 w-full" />
                  ) : actions.length > 0 ? (
                    <div className="divide-y divide-border-voxel border border-border-voxel rounded-control overflow-hidden">
                      {actions.slice(0, 5).map((wf) => (
                        <div
                          key={wf.id}
                          className="px-3 py-2 bg-surface flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="font-bold text-ink truncate">{wf.name}</div>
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
                              title="Re-run workflow"
                            >
                              <RotateCw className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-ink-secondary">No workflow runs returned.</p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <EmptyState
              icon={GitBranch}
              title="No GitHub repositories linked"
              description="Link a repository with a GitHub Vault connection to enable HMAC auto-deploy webhooks, behind-commit badges, and Quick Issues."
              actionLabel="Link GitHub Repo"
              onAction={onOpenAddRepo}
            />
          )}
        </VoxelCard>

        {/* Quick GitHub Issues Widget (Single Source of Truth) */}
        <VoxelCard className="lg:col-span-5 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <CircleDot className="w-5 h-5 text-voxel-green shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">Quick GitHub Issues</h2>
            </div>
            {selectedRepo && (
              <VoxelBadge tone="neutral" mono>
                {issues.length} open
              </VoxelBadge>
            )}
          </div>

          {selectedRepo ? (
            <div className="space-y-4">
              <form onSubmit={handleCreateIssue} className="space-y-2.5 p-3 rounded-control bg-surface-muted/50 border border-border-voxel">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    New Issue on {selectedRepo.full_name}
                  </label>
                  <input
                    required
                    value={newIssueTitle}
                    onChange={(e) => setNewIssueTitle(e.target.value)}
                    className="voxel-input text-xs"
                    placeholder="Issue title..."
                  />
                </div>
                <textarea
                  rows={2}
                  value={newIssueBody}
                  onChange={(e) => setNewIssueBody(e.target.value)}
                  className="voxel-input text-xs"
                  placeholder="Optional details..."
                />
                <VoxelButton
                  type="submit"
                  size="sm"
                  variant="primary"
                  disabled={creatingIssue}
                  className="w-full"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {creatingIssue ? "Creating..." : "Create Issue"}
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
                          <span className="font-metric text-ink-secondary shrink-0">#{iss.number}</span>
                          <span className="truncate">{iss.title}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </a>
                        <div className="text-[11px] font-metric text-ink-secondary mt-0.5 break-words">
                          by @{iss.user} &middot; {formatJakartaTime(iss.created_at)}
                        </div>
                      </div>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `close-issue:${iss.number}`}
                        onClick={() => void handleCloseIssue(iss.number)}
                        title="Close issue"
                        className="shrink-0"
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        Close
                      </VoxelButton>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-ink-secondary text-center py-4">
                  No open issues in {selectedRepo.full_name}.
                </p>
              )}
            </div>
          ) : (
            <EmptyState
              icon={CircleDot}
              title="Select a repository"
              description="Link a GitHub repository to view, open, and close issues directly without leaving the dashboard."
            />
          )}
        </VoxelCard>
      </div>

      {/* SECTION 3: Execution Audit Log (task_runs) */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-ink-secondary" />
            <h2 className="text-lg font-extrabold text-ink">Execution Audit Log</h2>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {["all", "user", "cron", "webhook", "hermes_agent", "system_event"].map((src) => (
              <button
                key={src}
                type="button"
                onClick={() => setRunFilter(src)}
                className={`px-2.5 py-1 rounded-badge text-xs font-bold font-metric border ${
                  runFilter === src
                    ? "bg-voxel-green text-surface border-voxel-green-deep"
                    : "bg-surface-muted/70 text-ink-secondary border-border-voxel hover:text-ink"
                }`}
              >
                {src}
              </button>
            ))}
          </div>
        </div>

        {filteredRuns.length > 0 ? (
          <div className="overflow-x-auto border border-border-voxel rounded-control">
            <table className="w-full min-w-[640px] text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface-muted/80 text-ink-secondary font-bold border-b border-border-voxel">
                  <th className="py-2.5 px-3">Run</th>
                  <th className="py-2.5 px-3">Action</th>
                  <th className="py-2.5 px-3">Triggered By</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Exit / Duration</th>
                  <th className="py-2.5 px-3">Started (WIB)</th>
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
                          <VoxelBadge tone={tone} mono>
                            {run.status}
                          </VoxelBadge>
                        </td>
                        <td className="py-2.5 px-3 font-metric text-ink-secondary">
                          code {run.exit_code ?? "-"} &middot;{" "}
                          {run.duration_ms !== null ? `${run.duration_ms}ms` : "..."}
                        </td>
                        <td className="py-2.5 px-3 font-metric text-ink-secondary whitespace-nowrap">
                          {formatJakartaTime(run.started_at)}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-canvas/50">
                          <td colSpan={6} className="p-3">
                            <pre className="voxel-console p-3 text-[11px] max-h-48 overflow-auto whitespace-pre-wrap break-all">
                              {run.output_tail || "(No output captured)"}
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
            title="No audit runs recorded"
            description="Every task run, webhook deploy, container control, and Hermes Agent invocation is logged here."
          />
        )}
      </VoxelCard>
    </div>
  );
}

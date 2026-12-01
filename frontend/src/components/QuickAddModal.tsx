import { useEffect, useState, type FormEvent } from "react";
import { GitBranch, Globe, KeyRound, Workflow, X } from "lucide-react";
import { api } from "../lib/api";
import type { ConnectionItem, ConnectionProvider, ContainerItem, TaskItem } from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelButton } from "./VoxelButton";

export type QuickAddKind = "picker" | "monitor" | "repo" | "connection";

interface QuickAddModalProps {
  open: boolean;
  initialKind: QuickAddKind;
  connections: ConnectionItem[];
  containers: ContainerItem[];
  tasks: TaskItem[];
  onClose: () => void;
  onOpenNewTask: () => void;
  onCreated: () => void;
}

export function QuickAddModal({
  open,
  initialKind,
  connections,
  containers,
  tasks,
  onClose,
  onOpenNewTask,
  onCreated,
}: QuickAddModalProps) {
  const { pushToast } = useToast();
  const [kind, setKind] = useState<QuickAddKind>(initialKind);
  const [submitting, setSubmitting] = useState(false);

  // Monitor state
  const [monName, setMonName] = useState("");
  const [monGroup, setMonGroup] = useState("General");
  const [monType, setMonType] = useState<"http" | "tcp">("http");
  const [monTarget, setMonTarget] = useState("http://192.168.1.6:8080/health");
  const [monExpected, setMonExpected] = useState(200);
  const [monInterval, setMonInterval] = useState(30);
  const [monNotifyId, setMonNotifyId] = useState("");

  // Repo state
  const [repoName, setRepoName] = useState("");
  const [repoBranch, setRepoBranch] = useState("main");
  const [repoPath, setRepoPath] = useState("");
  const [repoContainer, setRepoContainer] = useState("");
  const [repoConnId, setRepoConnId] = useState("");
  const [repoDeployTaskId, setRepoDeployTaskId] = useState("");
  const [repoWebhookSecret, setRepoWebhookSecret] = useState("");

  // Connection state
  const [connName, setConnName] = useState("");
  const [connProvider, setConnProvider] = useState<ConnectionProvider>("telegram");
  const [connToken, setConnToken] = useState("");
  const [connChatId, setConnChatId] = useState("");
  const [connUrl, setConnUrl] = useState("");

  useEffect(() => {
    if (open) {
      setKind(initialKind);
    }
  }, [open, initialKind]);

  if (!open) return null;

  const activeKind = kind;
  const githubConns = connections.filter((c) => c.provider === "github");

  const handleClose = () => {
    setKind("picker");
    onClose();
  };

  const handleSubmitMonitor = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.createMonitor({
        name: monName.trim(),
        group_name: monGroup.trim() || "General",
        check_type: monType,
        target_url: monTarget.trim(),
        expected_status: Number(monExpected) || 200,
        interval_sec: Number(monInterval) || 30,
        timeout_sec: 5,
        notify_connection_id: monNotifyId ? Number(monNotifyId) : null,
        enabled: true,
      });
      pushToast("success", `Monitor "${monName}" created`);
      setMonName("");
      onCreated();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to create monitor");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitRepo = async (e: FormEvent) => {
    e.preventDefault();
    if (!repoConnId) {
      pushToast("error", "Add a GitHub connection in Connections Vault first");
      return;
    }
    setSubmitting(true);
    try {
      await api.createGitHubRepo({
        full_name: repoName.trim(),
        branch: repoBranch.trim() || "main",
        local_path: repoPath.trim() || null,
        linked_container: repoContainer.trim() || null,
        connection_id: Number(repoConnId),
        deploy_task_id: repoDeployTaskId ? Number(repoDeployTaskId) : null,
        webhook_secret: repoWebhookSecret.trim() || null,
      });
      pushToast("success", `Repository "${repoName}" registered`);
      setRepoName("");
      onCreated();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to add GitHub repo");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitConnection = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      let config: Record<string, unknown> = {};
      if (connProvider === "github") {
        config = { token: connToken.trim() };
      } else if (connProvider === "telegram") {
        config = { bot_token: connToken.trim(), chat_id: connChatId.trim() };
      } else if (connProvider === "discord") {
        config = { webhook_url: connUrl.trim() };
      } else if (connProvider === "hermes_webhook") {
        config = { webhook_url: connUrl.trim(), token: connToken.trim() || undefined };
      } else {
        config = { url: connUrl.trim(), token: connToken.trim() || undefined };
      }

      await api.createConnection({
        name: connName.trim(),
        provider: connProvider,
        config,
      });
      pushToast("success", `Connection "${connName}" encrypted and stored`);
      setConnName("");
      setConnToken("");
      setConnUrl("");
      setConnChatId("");
      onCreated();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save connection");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]" onClick={handleClose} />
      <div className="relative z-10 w-full max-w-lg max-h-[90dvh] overflow-y-auto voxel-card voxel-enter p-6 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-voxel">
          <h2 className="text-lg font-extrabold text-ink">
            {activeKind === "picker"
              ? "Quick Add"
              : activeKind === "monitor"
                ? "Add LAN Monitor"
                : activeKind === "repo"
                  ? "Add GitHub Repository"
                  : "Add Vault Connection"}
          </h2>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-control text-ink-secondary hover:bg-surface-muted"
            aria-label="Close quick add"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {activeKind === "picker" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                title: "LAN Monitor",
                desc: "HTTP or TCP probe on 192.168.1.6",
                icon: Globe,
                tone: "text-voxel-green",
                onClick: () => setKind("monitor"),
              },
              {
                title: "Dynamic Task",
                desc: "Cron, shell, HTTP, or Docker automation",
                icon: Workflow,
                tone: "text-cube-blue",
                onClick: () => {
                  handleClose();
                  onOpenNewTask();
                },
              },
              {
                title: "GitHub Repo",
                desc: "Auto-deploy webhook, sync & Quick Issues",
                icon: GitBranch,
                tone: "text-sunny-amber",
                onClick: () => setKind("repo"),
              },
              {
                title: "Connection",
                desc: "Encrypted Telegram, Discord, GitHub, Hermes",
                icon: KeyRound,
                tone: "text-lava-coral",
                onClick: () => setKind("connection"),
              },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.title}
                  type="button"
                  onClick={item.onClick}
                  className="text-left p-4 rounded-control border-[1.5px] border-border-voxel bg-surface hover:bg-canvas shadow-[0_3px_0_var(--shadow-voxel)] transition-transform hover:-translate-y-0.5 space-y-1.5"
                >
                  <Icon className={`w-5 h-5 ${item.tone}`} />
                  <div className="font-extrabold text-sm text-ink">{item.title}</div>
                  <div className="text-xs text-ink-secondary">{item.desc}</div>
                </button>
              );
            })}
          </div>
        )}

        {activeKind === "monitor" && (
          <form onSubmit={handleSubmitMonitor} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Name</label>
                <input
                  required
                  value={monName}
                  onChange={(e) => setMonName(e.target.value)}
                  className="voxel-input"
                  placeholder="Ollama API"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Group</label>
                <input
                  value={monGroup}
                  onChange={(e) => setMonGroup(e.target.value)}
                  className="voxel-input"
                  placeholder="AI"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Check Type</label>
                <select
                  value={monType}
                  onChange={(e) => setMonType(e.target.value as "http" | "tcp")}
                  className="voxel-input font-metric"
                >
                  <option value="http">HTTP</option>
                  <option value="tcp">TCP</option>
                </select>
              </div>
              <div className="sm:col-span-2 space-y-1">
                <label className="block text-xs font-bold text-ink">Target URL / host:port</label>
                <input
                  required
                  value={monTarget}
                  onChange={(e) => setMonTarget(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder={
                    monType === "http" ? "http://192.168.1.6:11434/api/tags" : "192.168.1.6:5432"
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {monType === "http" && (
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">Expected HTTP</label>
                  <input
                    type="number"
                    value={monExpected}
                    onChange={(e) => setMonExpected(Number(e.target.value))}
                    className="voxel-input font-metric"
                  />
                </div>
              )}
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Interval (sec)</label>
                <input
                  type="number"
                  min={5}
                  value={monInterval}
                  onChange={(e) => setMonInterval(Number(e.target.value))}
                  className="voxel-input font-metric"
                />
              </div>
              <div className="space-y-1 col-span-2 sm:col-span-1">
                <label className="block text-xs font-bold text-ink">Notify Via</label>
                <select
                  value={monNotifyId}
                  onChange={(e) => setMonNotifyId(e.target.value)}
                  className="voxel-input text-xs"
                >
                  <option value="">None</option>
                  {connections
                    .filter((c) => c.provider !== "github")
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                Cancel
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Creating..." : "Create Monitor"}
              </VoxelButton>
            </div>
          </form>
        )}

        {activeKind === "repo" && (
          <form onSubmit={handleSubmitRepo} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2 space-y-1">
                <label className="block text-xs font-bold text-ink">Repository (owner/repo)</label>
                <input
                  required
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="username/my-service"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Branch</label>
                <input
                  required
                  value={repoBranch}
                  onChange={(e) => setRepoBranch(e.target.value)}
                  className="voxel-input font-metric text-xs"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-bold text-ink">GitHub Vault Connection</label>
              <select
                required
                value={repoConnId}
                onChange={(e) => setRepoConnId(e.target.value)}
                className="voxel-input text-xs"
              >
                <option value="">Select GitHub token...</option>
                {githubConns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Local Path (optional)</label>
                <input
                  value={repoPath}
                  onChange={(e) => setRepoPath(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="/srv/my-service"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Linked Container</label>
                <input
                  list="qa-containers-list"
                  value={repoContainer}
                  onChange={(e) => setRepoContainer(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="Optional container name"
                />
                <datalist id="qa-containers-list">
                  {containers.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Deploy Task (optional)</label>
                <select
                  value={repoDeployTaskId}
                  onChange={(e) => setRepoDeployTaskId(e.target.value)}
                  className="voxel-input text-xs"
                >
                  <option value="">None</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">
                  Webhook HMAC Secret (optional)
                </label>
                <input
                  type="password"
                  value={repoWebhookSecret}
                  onChange={(e) => setRepoWebhookSecret(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="Used to verify X-Hub-Signature-256"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                Cancel
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Saving..." : "Save Repository"}
              </VoxelButton>
            </div>
          </form>
        )}

        {activeKind === "connection" && (
          <form onSubmit={handleSubmitConnection} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Connection Name</label>
                <input
                  required
                  value={connName}
                  onChange={(e) => setConnName(e.target.value)}
                  className="voxel-input"
                  placeholder="Personal Telegram Alerts"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Provider</label>
                <select
                  value={connProvider}
                  onChange={(e) => setConnProvider(e.target.value as ConnectionProvider)}
                  className="voxel-input font-metric text-xs"
                >
                  <option value="telegram">telegram</option>
                  <option value="discord">discord</option>
                  <option value="github">github</option>
                  <option value="hermes_webhook">hermes_webhook</option>
                  <option value="generic_http">generic_http</option>
                </select>
              </div>
            </div>

            {connProvider === "github" && (
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Personal Access Token</label>
                <input
                  required
                  type="password"
                  value={connToken}
                  onChange={(e) => setConnToken(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="ghp_..."
                />
              </div>
            )}

            {connProvider === "telegram" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">Bot Token</label>
                  <input
                    required
                    type="password"
                    value={connToken}
                    onChange={(e) => setConnToken(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="123456:ABC..."
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">Chat ID</label>
                  <input
                    required
                    value={connChatId}
                    onChange={(e) => setConnChatId(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="-1001234567890"
                  />
                </div>
              </div>
            )}

            {(connProvider === "discord" ||
              connProvider === "hermes_webhook" ||
              connProvider === "generic_http") && (
              <>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {connProvider === "generic_http" ? "Endpoint URL" : "Webhook URL"}
                  </label>
                  <input
                    required
                    type="url"
                    value={connUrl}
                    onChange={(e) => setConnUrl(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="https://..."
                  />
                </div>
                {connProvider !== "discord" && (
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      Bearer Token / Secret (optional)
                    </label>
                    <input
                      type="password"
                      value={connToken}
                      onChange={(e) => setConnToken(e.target.value)}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                Cancel
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Encrypting..." : "Save to Vault"}
              </VoxelButton>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

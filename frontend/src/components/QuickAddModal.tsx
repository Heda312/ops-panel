import { useEffect, useState, type FormEvent } from "react";
import { GitBranch, Globe, KeyRound, Workflow, X } from "lucide-react";
import { api } from "../lib/api";
import type { ConnectionItem, ConnectionProvider, ContainerItem, TaskItem } from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelButton } from "./VoxelButton";
import { VoxelCombobox } from "./VoxelCombobox";
import { VoxelSelect } from "./VoxelSelect";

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
                <VoxelSelect
                  value={monType}
                  onChange={(v) => setMonType(v as "http" | "tcp")}
                  className="font-metric text-xs"
                  options={[
                    { value: "http", label: "HTTP" },
                    { value: "tcp", label: "TCP" },
                  ]}
                />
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
                <VoxelSelect
                  value={monNotifyId}
                  onChange={setMonNotifyId}
                  className="text-xs"
                  options={[
                    { value: "", label: "None" },
                    ...connections
                      .filter((c) => c.provider !== "github")
                      .map((c) => ({
                        value: String(c.id),
                        label: c.name,
                        description: c.provider,
                      })),
                  ]}
                />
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
              <VoxelSelect
                value={repoConnId}
                onChange={setRepoConnId}
                placeholder="Select GitHub token..."
                emptyMessage="No GitHub token saved in Vault yet"
                className="text-xs"
                options={githubConns.map((c) => ({
                  value: String(c.id),
                  label: c.name,
                }))}
              />
              {githubConns.length === 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-ink-secondary">
                  <span>No GitHub connection in Vault yet.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setConnProvider("github");
                      setKind("connection");
                    }}
                    className="text-xs font-bold text-cube-blue hover:underline"
                  >
                    Add GitHub Connection
                  </button>
                </div>
              )}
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
                <VoxelCombobox
                  value={repoContainer}
                  onChange={setRepoContainer}
                  placeholder="Optional container name"
                  className="font-metric text-xs"
                  emptyMessage="No discovered containers"
                  options={containers.map((c) => ({
                    value: c.name,
                    label: c.name,
                    meta: c.status,
                  }))}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Deploy Task (optional)</label>
                <VoxelSelect
                  value={repoDeployTaskId}
                  onChange={setRepoDeployTaskId}
                  className="text-xs"
                  options={[
                    { value: "", label: "None (use git pull / container restart)" },
                    ...tasks.map((t) => ({
                      value: String(t.id),
                      label: t.name,
                      description: `${t.action_type} · ${t.trigger_type}`,
                    })),
                  ]}
                />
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
                <VoxelSelect
                  value={connProvider}
                  onChange={(v) => setConnProvider(v as ConnectionProvider)}
                  className="font-metric text-xs"
                  options={[
                    { value: "telegram", label: "telegram", description: "Bot token + chat ID alerts" },
                    { value: "discord", label: "discord", description: "Discord webhook alerts" },
                    { value: "github", label: "github", description: "PAT for repo sync, Actions & Issues" },
                    {
                      value: "hermes_webhook",
                      label: "hermes_webhook",
                      description: "Outbound JSON alerts to Hermes Agent",
                    },
                    {
                      value: "generic_http",
                      label: "generic_http",
                      description: "Custom HTTP endpoint & token",
                    },
                  ]}
                />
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

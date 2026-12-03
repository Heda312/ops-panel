import { useEffect, useState, type FormEvent } from "react";
import { GitBranch, Globe, KeyRound, Workflow, X } from "lucide-react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type {
  ConnectionItem,
  ConnectionProvider,
  ContainerItem,
  GitHubRepoItem,
  MonitorItem,
  TaskItem,
} from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelButton } from "./VoxelButton";
import { VoxelCombobox } from "./VoxelCombobox";
import { VoxelSelect } from "./VoxelSelect";

export type QuickAddKind = "picker" | "monitor" | "repo" | "connection";

interface QuickAddModalProps {
  open: boolean;
  initialKind: QuickAddKind;
  lanIp: string;
  connections: ConnectionItem[];
  containers: ContainerItem[];
  tasks: TaskItem[];
  editingMonitor?: MonitorItem | null;
  editingRepo?: GitHubRepoItem | null;
  editingConnection?: ConnectionItem | null;
  onClose: () => void;
  onOpenNewTask: () => void;
  onSaved: () => void;
}

export function QuickAddModal({
  open,
  initialKind,
  lanIp,
  connections,
  containers,
  tasks,
  editingMonitor = null,
  editingRepo = null,
  editingConnection = null,
  onClose,
  onOpenNewTask,
  onSaved,
}: QuickAddModalProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [kind, setKind] = useState<QuickAddKind>(initialKind);
  const [submitting, setSubmitting] = useState(false);

  // Monitor state
  const [monName, setMonName] = useState("");
  const [monGroup, setMonGroup] = useState("General");
  const [monType, setMonType] = useState<"http" | "tcp">("http");
  const [monTarget, setMonTarget] = useState("");
  const [monExpected, setMonExpected] = useState(200);
  const [monInterval, setMonInterval] = useState(30);
  const [monNotifyId, setMonNotifyId] = useState("");
  const [monEnabled, setMonEnabled] = useState(true);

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
    if (!open) return;
    setKind(initialKind);

    if (editingMonitor) {
      setMonName(editingMonitor.name);
      setMonGroup(editingMonitor.group_name);
      setMonType(editingMonitor.check_type);
      setMonTarget(editingMonitor.target_url);
      setMonExpected(editingMonitor.expected_status);
      setMonInterval(editingMonitor.interval_sec);
      setMonNotifyId(
        editingMonitor.notify_connection_id ? String(editingMonitor.notify_connection_id) : "",
      );
      setMonEnabled(editingMonitor.enabled);
    } else {
      setMonName("");
      setMonGroup("General");
      setMonType("http");
      setMonTarget(`http://${lanIp}:8080/health`);
      setMonExpected(200);
      setMonInterval(30);
      setMonNotifyId("");
      setMonEnabled(true);
    }

    if (editingRepo) {
      setRepoName(editingRepo.full_name);
      setRepoBranch(editingRepo.branch);
      setRepoPath(editingRepo.local_path ?? "");
      setRepoContainer(editingRepo.linked_container ?? "");
      setRepoConnId(String(editingRepo.connection_id));
      setRepoDeployTaskId(editingRepo.deploy_task_id ? String(editingRepo.deploy_task_id) : "");
      setRepoWebhookSecret("");
    } else {
      setRepoName("");
      setRepoBranch("main");
      setRepoPath("");
      setRepoContainer("");
      const firstGh = connections.find((c) => c.provider === "github");
      setRepoConnId(firstGh ? String(firstGh.id) : "");
      setRepoDeployTaskId("");
      setRepoWebhookSecret("");
    }

    if (editingConnection) {
      setConnName(editingConnection.name);
      setConnProvider(editingConnection.provider);
      setConnToken("");
      setConnChatId("");
      setConnUrl("");
    } else {
      setConnName("");
      setConnProvider("telegram");
      setConnToken("");
      setConnChatId("");
      setConnUrl("");
    }
  }, [open, initialKind, editingMonitor, editingRepo, editingConnection, lanIp, connections]);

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
      const payload = {
        name: monName.trim(),
        group_name: monGroup.trim() || "General",
        check_type: monType,
        target_url: monTarget.trim(),
        expected_status: Number(monExpected) || 200,
        interval_sec: Number(monInterval) || 30,
        timeout_sec: editingMonitor?.timeout_sec ?? 5,
        notify_connection_id: monNotifyId ? Number(monNotifyId) : null,
        enabled: monEnabled,
      };
      if (editingMonitor) {
        await api.updateMonitor(editingMonitor.id, payload);
        pushToast("success", `Monitor "${payload.name}" updated`);
      } else {
        await api.createMonitor(payload);
        pushToast("success", `Monitor "${payload.name}" created`);
      }
      onSaved();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save monitor");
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
      if (editingRepo) {
        await api.updateGitHubRepo(editingRepo.id, {
          full_name: repoName.trim(),
          branch: repoBranch.trim() || "main",
          local_path: repoPath.trim() || null,
          linked_container: repoContainer.trim() || null,
          connection_id: Number(repoConnId),
          deploy_task_id: repoDeployTaskId ? Number(repoDeployTaskId) : null,
          ...(repoWebhookSecret.trim() ? { webhook_secret: repoWebhookSecret.trim() } : {}),
        });
        pushToast("success", `Repository "${repoName.trim()}" updated`);
      } else {
        await api.createGitHubRepo({
          full_name: repoName.trim(),
          branch: repoBranch.trim() || "main",
          local_path: repoPath.trim() || null,
          linked_container: repoContainer.trim() || null,
          connection_id: Number(repoConnId),
          deploy_task_id: repoDeployTaskId ? Number(repoDeployTaskId) : null,
          webhook_secret: repoWebhookSecret.trim() || null,
        });
        pushToast("success", `Repository "${repoName.trim()}" registered`);
      }
      onSaved();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save GitHub repo");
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
        if (connToken.trim()) config = { token: connToken.trim() };
      } else if (connProvider === "telegram") {
        if (connToken.trim()) config.bot_token = connToken.trim();
        if (connChatId.trim()) config.chat_id = connChatId.trim();
      } else if (connProvider === "discord") {
        if (connUrl.trim()) config.webhook_url = connUrl.trim();
      } else if (connProvider === "hermes_webhook") {
        if (connUrl.trim()) config.webhook_url = connUrl.trim();
        if (connToken.trim()) config.token = connToken.trim();
      } else {
        if (connUrl.trim()) config.url = connUrl.trim();
        if (connToken.trim()) config.token = connToken.trim();
      }

      if (editingConnection) {
        await api.updateConnection(editingConnection.id, {
          name: connName.trim(),
          provider: connProvider,
          ...(Object.keys(config).length > 0 ? { config } : {}),
        });
        pushToast("success", `Connection "${connName.trim()}" updated`);
      } else {
        await api.createConnection({
          name: connName.trim(),
          provider: connProvider,
          config,
        });
        pushToast("success", `Connection "${connName.trim()}" encrypted and stored`);
      }
      onSaved();
      handleClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save connection");
    } finally {
      setSubmitting(false);
    }
  };

  const modalTitle =
    activeKind === "picker"
      ? t("modal.quickAdd")
      : activeKind === "monitor"
        ? editingMonitor
          ? t("modal.editMonitor", { name: editingMonitor.name })
          : t("modal.addMonitor")
        : activeKind === "repo"
          ? editingRepo
            ? t("modal.editRepo", { name: editingRepo.full_name })
            : t("modal.addRepo")
          : editingConnection
            ? t("modal.editConnection", { name: editingConnection.name })
            : t("modal.addConnection");

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]" onClick={handleClose} />
      <div className="relative z-10 w-full max-w-lg max-h-[90dvh] overflow-y-auto voxel-card voxel-enter p-6 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-voxel">
          <h2 className="text-lg font-extrabold text-ink truncate">{modalTitle}</h2>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-control text-ink-secondary hover:bg-surface-muted shrink-0"
            aria-label={t("common.close")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {activeKind === "picker" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {[
              {
                title: t("modal.pickMonitorTitle"),
                desc: t("modal.pickMonitorDesc", { host: lanIp }),
                icon: Globe,
                tone: "text-voxel-green",
                onClick: () => setKind("monitor"),
              },
              {
                title: t("modal.pickTaskTitle"),
                desc: t("modal.pickTaskDesc"),
                icon: Workflow,
                tone: "text-cube-blue",
                onClick: () => {
                  handleClose();
                  onOpenNewTask();
                },
              },
              {
                title: t("modal.pickRepoTitle"),
                desc: t("modal.pickRepoDesc"),
                icon: GitBranch,
                tone: "text-sunny-amber",
                onClick: () => setKind("repo"),
              },
              {
                title: t("modal.pickConnTitle"),
                desc: t("modal.pickConnDesc"),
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
                <label className="block text-xs font-bold text-ink">{t("modal.name")}</label>
                <input
                  required
                  value={monName}
                  onChange={(e) => setMonName(e.target.value)}
                  className="voxel-input"
                  placeholder="Ollama API"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.group")}</label>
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
                <label className="block text-xs font-bold text-ink">{t("modal.checkType")}</label>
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
                <label className="block text-xs font-bold text-ink">{t("modal.targetUrl")}</label>
                <input
                  required
                  value={monTarget}
                  onChange={(e) => setMonTarget(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder={
                    monType === "http" ? `http://${lanIp}:11434/api/tags` : `${lanIp}:5432`
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {monType === "http" && (
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("modal.expectedHttp")}
                  </label>
                  <input
                    type="number"
                    value={monExpected}
                    onChange={(e) => setMonExpected(Number(e.target.value))}
                    className="voxel-input font-metric"
                  />
                </div>
              )}
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.intervalSec")}</label>
                <input
                  type="number"
                  min={5}
                  value={monInterval}
                  onChange={(e) => setMonInterval(Number(e.target.value))}
                  className="voxel-input font-metric"
                />
              </div>
              <div className="space-y-1 col-span-2 sm:col-span-1">
                <label className="block text-xs font-bold text-ink">{t("modal.notifyVia")}</label>
                <VoxelSelect
                  value={monNotifyId}
                  onChange={setMonNotifyId}
                  className="text-xs"
                  options={[
                    { value: "", label: t("common.none") },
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
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
              <input
                type="checkbox"
                checked={monEnabled}
                onChange={(e) => setMonEnabled(e.target.checked)}
                className="accent-voxel-green"
              />
              {t("modal.monitorEnabled")}
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                {t("common.cancel")}
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting
                  ? t("common.saving")
                  : editingMonitor
                    ? t("common.saveChanges")
                    : t("modal.createMonitor")}
              </VoxelButton>
            </div>
          </form>
        )}

        {activeKind === "repo" && (
          <form onSubmit={handleSubmitRepo} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2 space-y-1">
                <label className="block text-xs font-bold text-ink">
                  {t("modal.repoFullName")}
                </label>
                <input
                  required
                  value={repoName}
                  onChange={(e) => setRepoName(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="username/my-service"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.branch")}</label>
                <input
                  required
                  value={repoBranch}
                  onChange={(e) => setRepoBranch(e.target.value)}
                  className="voxel-input font-metric text-xs"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-bold text-ink">{t("modal.githubConn")}</label>
              <VoxelSelect
                value={repoConnId}
                onChange={setRepoConnId}
                placeholder={t("modal.selectGithubToken")}
                emptyMessage={t("modal.noGithubToken")}
                className="text-xs"
                options={githubConns.map((c) => ({
                  value: String(c.id),
                  label: c.name,
                }))}
              />
              {githubConns.length === 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-ink-secondary">
                  <span>{t("modal.noGithubToken")}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setConnProvider("github");
                      setKind("connection");
                    }}
                    className="text-xs font-bold text-cube-blue hover:underline"
                  >
                    {t("modal.addGithubConn")}
                  </button>
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.localPath")}</label>
                <input
                  value={repoPath}
                  onChange={(e) => setRepoPath(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder="/srv/my-service"
                />
                <p className="text-[11px] text-ink-secondary leading-snug">
                  {t("modal.localPathHint")}
                </p>
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">
                  {t("modal.linkedContainer")}
                </label>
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
                <label className="block text-xs font-bold text-ink">{t("modal.deployTask")}</label>
                <VoxelSelect
                  value={repoDeployTaskId}
                  onChange={setRepoDeployTaskId}
                  className="text-xs"
                  options={[
                    { value: "", label: t("modal.deployTaskNone") },
                    ...tasks.map((taskItem) => ({
                      value: String(taskItem.id),
                      label: taskItem.name,
                      description: `${taskItem.action_type} · ${taskItem.trigger_type}`,
                    })),
                  ]}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">
                  {t("modal.webhookSecret")}{" "}
                  {editingRepo?.webhook_configured ? `(${t("conn.configured")})` : ""}
                </label>
                <input
                  type="password"
                  value={repoWebhookSecret}
                  onChange={(e) => setRepoWebhookSecret(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder={
                    editingRepo?.webhook_configured
                      ? t("modal.webhookSecretKeep")
                      : t("modal.webhookSecretHint")
                  }
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                {t("common.cancel")}
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting
                  ? t("common.saving")
                  : editingRepo
                    ? t("common.saveChanges")
                    : t("modal.saveRepo")}
              </VoxelButton>
            </div>
          </form>
        )}

        {activeKind === "connection" && (
          <form onSubmit={handleSubmitConnection} className="space-y-3.5">
            {editingConnection && (
              <div className="p-2.5 rounded-control bg-surface-muted/60 border border-border-voxel text-xs text-ink-secondary">
                {t("modal.connEditNotice")}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.connName")}</label>
                <input
                  required
                  value={connName}
                  onChange={(e) => setConnName(e.target.value)}
                  className="voxel-input"
                  placeholder="Personal Telegram Alerts"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("modal.provider")}</label>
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
                <label className="block text-xs font-bold text-ink">{t("modal.pat")}</label>
                <input
                  required={!editingConnection}
                  type="password"
                  value={connToken}
                  onChange={(e) => setConnToken(e.target.value)}
                  className="voxel-input font-metric text-xs"
                  placeholder={editingConnection ? t("modal.webhookSecretKeep") : "ghp_..."}
                />
              </div>
            )}

            {connProvider === "telegram" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("modal.botToken")}</label>
                  <input
                    required={!editingConnection}
                    type="password"
                    value={connToken}
                    onChange={(e) => setConnToken(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder={editingConnection ? t("modal.webhookSecretKeep") : "123456:ABC..."}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("modal.chatId")}</label>
                  <input
                    required={!editingConnection}
                    value={connChatId}
                    onChange={(e) => setConnChatId(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder={editingConnection ? t("modal.webhookSecretKeep") : "-1001234567890"}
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
                    {connProvider === "generic_http"
                      ? t("modal.endpointUrl")
                      : t("modal.webhookUrl")}
                  </label>
                  <input
                    required={!editingConnection}
                    type="url"
                    value={connUrl}
                    onChange={(e) => setConnUrl(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder={editingConnection ? t("modal.webhookSecretKeep") : "https://..."}
                  />
                </div>
                {connProvider !== "discord" && (
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("modal.bearerOptional")}
                    </label>
                    <input
                      type="password"
                      value={connToken}
                      onChange={(e) => setConnToken(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder={editingConnection ? t("modal.webhookSecretKeep") : ""}
                    />
                  </div>
                )}
              </>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <VoxelButton type="button" variant="ghost" onClick={handleClose}>
                {t("common.cancel")}
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting
                  ? t("common.saving")
                  : editingConnection
                    ? t("common.saveChanges")
                    : t("modal.saveToVault")}
              </VoxelButton>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

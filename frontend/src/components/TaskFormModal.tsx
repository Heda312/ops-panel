import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Play, X } from "lucide-react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type { ConnectionItem, ContainerItem, TaskItem } from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelButton } from "./VoxelButton";
import { VoxelCombobox } from "./VoxelCombobox";
import { VoxelSelect } from "./VoxelSelect";

export interface TaskFormDraft {
  editingTaskId: number | null;
  name: string;
  description: string;
  actionType: "shell" | "http" | "docker";
  command: string;
  cwd: string;
  timeoutSec: number;
  httpMethod: string;
  httpUrl: string;
  httpHeaders: string;
  httpBody: string;
  httpConnId: string;
  dockerContainer: string;
  dockerOp: "restart" | "start" | "stop";
  triggerType: "manual" | "cron" | "webhook" | "system_event";
  cronExpr: string;
  eventType: string;
  eventThreshold: number;
  notifyOn: "fail_only" | "always" | "never";
  notifierIds: number[];
  allowAgent: boolean;
  requiresApproval: boolean;
  enabled: boolean;
}

interface TaskFormModalProps {
  open: boolean;
  editingTask: TaskItem | null;
  initialDraft?: TaskFormDraft | null;
  lanIp: string;
  connections: ConnectionItem[];
  containers: ContainerItem[];
  onClose: () => void;
  onSaved: () => void;
  onTestRunStarted: (payload: { runId: number; label: string; draft: TaskFormDraft }) => void;
}

export function TaskFormModal({
  open,
  editingTask,
  initialDraft = null,
  lanIp,
  connections,
  containers,
  onClose,
  onSaved,
  onTestRunStarted,
}: TaskFormModalProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [actionType, setActionType] = useState<"shell" | "http" | "docker">("shell");
  const [command, setCommand] = useState("echo 'Hello from Ops Panel'");
  const [cwd, setCwd] = useState("");
  const [timeoutSec, setTimeoutSec] = useState(60);

  const [httpMethod, setHttpMethod] = useState("POST");
  const [httpUrl, setHttpUrl] = useState("");
  const [httpHeaders, setHttpHeaders] = useState("{}");
  const [httpBody, setHttpBody] = useState("");
  const [httpConnId, setHttpConnId] = useState<string>("");

  const [dockerContainer, setDockerContainer] = useState("");
  const [dockerOp, setDockerOp] = useState<"restart" | "start" | "stop">("restart");

  const [triggerType, setTriggerType] = useState<"manual" | "cron" | "webhook" | "system_event">(
    "manual",
  );
  const [cronExpr, setCronExpr] = useState("0 3 * * *");
  const [eventType, setEventType] = useState("disk_high");
  const [eventThreshold, setEventThreshold] = useState(85);

  const [notifyOn, setNotifyOn] = useState<"fail_only" | "always" | "never">("fail_only");
  const [notifierIds, setNotifierIds] = useState<number[]>([]);
  const [allowAgent, setAllowAgent] = useState(false);
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [enabled, setEnabled] = useState(true);

  const [saving, setSaving] = useState(false);
  const [startingTest, setStartingTest] = useState(false);
  const [webhookTokenOnce, setWebhookTokenOnce] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  useEffect(() => {
    if (!open) return;
    setWebhookTokenOnce(null);
    setStartingTest(false);

    if (initialDraft) {
      setName(initialDraft.name);
      setDescription(initialDraft.description);
      setActionType(initialDraft.actionType);
      setCommand(initialDraft.command);
      setCwd(initialDraft.cwd);
      setTimeoutSec(initialDraft.timeoutSec);
      setHttpMethod(initialDraft.httpMethod);
      setHttpUrl(initialDraft.httpUrl);
      setHttpHeaders(initialDraft.httpHeaders);
      setHttpBody(initialDraft.httpBody);
      setHttpConnId(initialDraft.httpConnId);
      setDockerContainer(initialDraft.dockerContainer);
      setDockerOp(initialDraft.dockerOp);
      setTriggerType(initialDraft.triggerType);
      setCronExpr(initialDraft.cronExpr);
      setEventType(initialDraft.eventType);
      setEventThreshold(initialDraft.eventThreshold);
      setNotifyOn(initialDraft.notifyOn);
      setNotifierIds(initialDraft.notifierIds);
      setAllowAgent(initialDraft.allowAgent);
      setRequiresApproval(initialDraft.requiresApproval);
      setEnabled(initialDraft.enabled);
      return;
    }

    if (editingTask) {
      setName(editingTask.name);
      setDescription(editingTask.description);
      setActionType(editingTask.action_type);
      const cfg = editingTask.action_config ?? {};
      setCommand(String(cfg.command ?? ""));
      setCwd(String(cfg.cwd ?? ""));
      setTimeoutSec(Number(cfg.timeout_sec ?? 60));
      setHttpMethod(String(cfg.method ?? "GET"));
      setHttpUrl(String(cfg.url ?? ""));
      setHttpHeaders(cfg.headers ? JSON.stringify(cfg.headers, null, 2) : "{}");
      setHttpBody(
        typeof cfg.body === "string" ? cfg.body : cfg.body ? JSON.stringify(cfg.body) : "",
      );
      setHttpConnId(cfg.connection_id ? String(cfg.connection_id) : "");
      setDockerContainer(String(cfg.container_name ?? ""));
      setDockerOp(String(cfg.operation ?? "restart") as "restart" | "start" | "stop");

      setTriggerType(editingTask.trigger_type);
      setCronExpr(String(editingTask.trigger_config?.cron_expr ?? "0 3 * * *"));
      setEventType(String(editingTask.trigger_config?.event_type ?? "disk_high"));
      setEventThreshold(Number(editingTask.trigger_config?.threshold ?? 85));

      setNotifyOn(editingTask.notify_on);
      setNotifierIds(editingTask.notifier_connection_ids ?? []);
      setAllowAgent(editingTask.allow_agent);
      setRequiresApproval(editingTask.requires_approval);
      setEnabled(editingTask.enabled);
    } else {
      setName("");
      setDescription("");
      setActionType("shell");
      setCommand("echo 'Health check OK'");
      setCwd("");
      setTimeoutSec(60);
      setHttpMethod("POST");
      setHttpUrl("");
      setHttpHeaders("{}");
      setHttpBody("");
      setHttpConnId("");
      setDockerContainer(containers[0]?.name ?? "");
      setDockerOp("restart");
      setTriggerType("manual");
      setCronExpr("0 3 * * *");
      setEventType("disk_high");
      setEventThreshold(85);
      setNotifyOn("fail_only");
      setNotifierIds([]);
      setAllowAgent(false);
      setRequiresApproval(false);
      setEnabled(true);
    }
  }, [open, editingTask, initialDraft, containers]);

  if (!open) return null;

  const snapshotDraft = (): TaskFormDraft => ({
    editingTaskId: editingTask?.id ?? initialDraft?.editingTaskId ?? null,
    name,
    description,
    actionType,
    command,
    cwd,
    timeoutSec,
    httpMethod,
    httpUrl,
    httpHeaders,
    httpBody,
    httpConnId,
    dockerContainer,
    dockerOp,
    triggerType,
    cronExpr,
    eventType,
    eventThreshold,
    notifyOn,
    notifierIds,
    allowAgent,
    requiresApproval,
    enabled,
  });

  const buildActionConfig = (): Record<string, unknown> => {
    if (actionType === "shell") {
      return {
        command: command.trim(),
        cwd: cwd.trim() || null,
        timeout_sec: Number(timeoutSec) || 60,
      };
    }
    if (actionType === "http") {
      let parsedHeaders: Record<string, string> = {};
      try {
        if (httpHeaders.trim()) {
          parsedHeaders = JSON.parse(httpHeaders) as Record<string, string>;
        }
      } catch {
        throw new Error("HTTP Headers must be valid JSON object");
      }
      return {
        method: httpMethod,
        url: httpUrl.trim(),
        headers: parsedHeaders,
        body: httpBody.trim() || null,
        connection_id: httpConnId ? Number(httpConnId) : null,
      };
    }
    return {
      container_name: dockerContainer.trim(),
      operation: dockerOp,
    };
  };

  const buildTriggerConfig = (): Record<string, unknown> => {
    if (triggerType === "cron") return { cron_expr: cronExpr.trim() };
    if (triggerType === "system_event") {
      return { event_type: eventType, threshold: Number(eventThreshold) || 85 };
    }
    return {};
  };

  const handleTestRun = async () => {
    setStartingTest(true);
    try {
      const actionConfig = buildActionConfig();
      const draftName = name.trim() || "Draft Task";
      const res = await api.testRunTask({
        name: draftName,
        action_type: actionType,
        action_config: actionConfig,
      });
      const draft = snapshotDraft();
      onTestRunStarted({
        runId: res.run_id,
        label: `Test Run: ${draftName}`,
        draft,
      });
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Test Run failed to start");
    } finally {
      setStartingTest(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        action_type: actionType,
        action_config: buildActionConfig(),
        trigger_type: triggerType,
        trigger_config: buildTriggerConfig(),
        notifier_connection_ids: notifierIds,
        notify_on: notifyOn,
        allow_agent: allowAgent,
        requires_approval: requiresApproval,
        enabled,
      };
      const targetId = editingTask?.id ?? initialDraft?.editingTaskId ?? null;
      const saved = targetId
        ? await api.updateTask(targetId, payload)
        : await api.createTask(payload);

      pushToast("success", targetId ? `Updated task "${saved.name}"` : `Created task "${saved.name}"`);
      onSaved();
      if (saved.webhook_token_once) {
        setWebhookTokenOnce(saved.webhook_token_once);
      } else {
        onClose();
      }
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save task");
    } finally {
      setSaving(false);
    }
  };

  const toggleNotifier = (id: number) => {
    setNotifierIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const isEditing = Boolean(editingTask || initialDraft?.editingTaskId);

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl max-h-[90dvh] overflow-y-auto voxel-card voxel-enter p-6 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-voxel">
          <h2 className="text-lg font-extrabold text-ink truncate">
            {isEditing
              ? t("task.editTitle", { name: editingTask?.name ?? name })
              : t("task.newTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-ink-secondary hover:bg-surface-muted shrink-0"
            aria-label={t("common.close")}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {webhookTokenOnce ? (
          <div className="space-y-4">
            <div className="p-4 rounded-control bg-voxel-green-tint border border-[#B8E8CB] space-y-2">
              <div className="text-sm font-extrabold text-voxel-green-deep">
                {t("task.webhookTokenTitle")}
              </div>
              <p className="text-xs text-ink-secondary">{t("task.webhookTokenDesc")}</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded bg-surface border border-border-voxel font-metric text-xs break-all">
                  {webhookTokenOnce}
                </code>
                <VoxelButton
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard.writeText(webhookTokenOnce);
                    setCopiedToken(true);
                  }}
                >
                  {copiedToken ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copiedToken ? t("common.copied") : t("common.copy")}
                </VoxelButton>
              </div>
            </div>
            <div className="flex justify-end">
              <VoxelButton variant="primary" onClick={onClose}>
                {t("common.done")}
              </VoxelButton>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("task.name")}</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="voxel-input"
                  placeholder="Daily SQLite Backup"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("task.description")}</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="voxel-input"
                  placeholder="Optional note..."
                />
              </div>
            </div>

            {/* Action Type Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-ink">{t("task.actionType")}</label>
              <div className="grid grid-cols-3 gap-2">
                {(["shell", "http", "docker"] as const).map((typeOpt) => (
                  <button
                    key={typeOpt}
                    type="button"
                    onClick={() => setActionType(typeOpt)}
                    className={`py-2 px-3 rounded-control text-xs font-extrabold uppercase border-[1.5px] transition-colors ${
                      actionType === typeOpt
                        ? "bg-voxel-green text-surface border-voxel-green-deep shadow-[0_2px_0_var(--green-deep)]"
                        : "bg-surface text-ink-secondary border-border-voxel hover:bg-surface-muted"
                    }`}
                  >
                    {typeOpt}
                  </button>
                ))}
              </div>
            </div>

            {/* Action Config Fields */}
            {actionType === "shell" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("task.shellCommand")}
                  </label>
                  <textarea
                    required
                    rows={3}
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="sh /app/scripts/deploy_project.sh my-project main"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.cwd")}</label>
                    <input
                      value={cwd}
                      onChange={(e) => setCwd(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="/app/scripts"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.timeout")}</label>
                    <input
                      type="number"
                      min={1}
                      max={3600}
                      required
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Number(e.target.value))}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {actionType === "http" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.method")}</label>
                    <VoxelSelect
                      value={httpMethod}
                      onChange={setHttpMethod}
                      className="font-metric text-xs"
                      options={["GET", "POST", "PUT", "DELETE"].map((m) => ({
                        value: m,
                        label: m,
                      }))}
                    />
                  </div>
                  <div className="sm:col-span-3 space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.targetUrl")}
                    </label>
                    <input
                      required
                      value={httpUrl}
                      onChange={(e) => setHttpUrl(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder={`http://${lanIp}:8080/api/trigger`}
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("task.vaultInjection")}
                  </label>
                  <VoxelSelect
                    value={httpConnId}
                    onChange={setHttpConnId}
                    className="text-xs"
                    options={[
                      { value: "", label: t("common.none") },
                      ...connections.map((c) => ({
                        value: String(c.id),
                        label: `${c.name} (${c.provider})`,
                      })),
                    ]}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.headersJson")}
                    </label>
                    <textarea
                      rows={2}
                      value={httpHeaders}
                      onChange={(e) => setHttpHeaders(e.target.value)}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.bodyOptional")}
                    </label>
                    <textarea
                      rows={2}
                      value={httpBody}
                      onChange={(e) => setHttpBody(e.target.value)}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            {actionType === "docker" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("task.containerName")}
                  </label>
                  <VoxelCombobox
                    required
                    value={dockerContainer}
                    onChange={setDockerContainer}
                    placeholder="Select or type container name"
                    className="font-metric text-xs"
                    emptyMessage="No discovered containers"
                    options={containers.map((c) => ({
                      value: c.name,
                      label: c.name,
                      meta: c.status,
                    }))}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("task.operation")}</label>
                  <VoxelSelect
                    value={dockerOp}
                    onChange={(v) => setDockerOp(v as "restart" | "start" | "stop")}
                    className="font-metric text-xs"
                    options={[
                      { value: "restart", label: "restart" },
                      { value: "start", label: "start" },
                      { value: "stop", label: "stop" },
                    ]}
                  />
                </div>
              </div>
            )}

            {/* Trigger Configuration */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("task.triggerType")}</label>
                <VoxelSelect
                  value={triggerType}
                  onChange={(v) =>
                    setTriggerType(v as "manual" | "cron" | "webhook" | "system_event")
                  }
                  className="text-sm"
                  options={[
                    { value: "manual", label: t("task.triggerManual") },
                    { value: "cron", label: t("task.triggerCron") },
                    { value: "webhook", label: t("task.triggerWebhook") },
                    { value: "system_event", label: t("task.triggerSystem") },
                  ]}
                />
              </div>

              {triggerType === "cron" && (
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("task.cronExpr")}</label>
                  <input
                    required
                    value={cronExpr}
                    onChange={(e) => setCronExpr(e.target.value)}
                    className="voxel-input font-metric text-sm"
                    placeholder="0 3 * * *"
                  />
                </div>
              )}

              {triggerType === "system_event" && (
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.event")}</label>
                    <VoxelSelect
                      value={eventType}
                      onChange={setEventType}
                      className="text-xs"
                      options={[
                        { value: "disk_high", label: "Disk High %" },
                        { value: "container_down", label: "Container Down" },
                      ]}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.threshold")}
                    </label>
                    <input
                      type="number"
                      value={eventThreshold}
                      onChange={(e) => setEventThreshold(Number(e.target.value))}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Notifications & Agent Permissions */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div className="space-y-2">
                <label className="block text-xs font-bold text-ink">{t("task.notifyOn")}</label>
                <VoxelSelect
                  value={notifyOn}
                  onChange={(v) => setNotifyOn(v as "fail_only" | "always" | "never")}
                  className="text-xs"
                  options={[
                    { value: "fail_only", label: t("task.notifyFailOnly") },
                    { value: "always", label: t("task.notifyAlways") },
                    { value: "never", label: t("task.notifyNever") },
                  ]}
                />
                {connections.length > 0 && notifyOn !== "never" && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {connections
                      .filter((c) => c.provider !== "github")
                      .map((c) => {
                        const selected = notifierIds.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => toggleNotifier(c.id)}
                            className={`px-2 py-1 rounded-badge text-[11px] font-bold border ${
                              selected
                                ? "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB]"
                                : "bg-surface text-ink-secondary border-border-voxel"
                            }`}
                          >
                            {c.name}
                          </button>
                        );
                      })}
                  </div>
                )}
              </div>

              <div className="space-y-2 p-3 rounded-control bg-surface-muted/40 border border-border-voxel">
                <div className="text-xs font-bold text-ink">{t("task.hermesGuardrails")}</div>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowAgent}
                    onChange={(e) => setAllowAgent(e.target.checked)}
                    className="accent-voxel-green"
                  />
                  {t("task.allowAgent")}
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requiresApproval}
                    onChange={(e) => setRequiresApproval(e.target.checked)}
                    className="accent-sunny-amber"
                  />
                  {t("task.requireApproval")}
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-voxel-green"
                  />
                  {t("common.enabled")}
                </label>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border-voxel">
              <VoxelButton
                type="button"
                variant="secondary"
                disabled={startingTest}
                onClick={() => void handleTestRun()}
              >
                <Play className="w-4 h-4" />
                {startingTest ? t("task.starting") : t("task.testRun")}
              </VoxelButton>

              <div className="flex items-center gap-2">
                <VoxelButton type="button" variant="ghost" onClick={onClose}>
                  {t("common.cancel")}
                </VoxelButton>
                <VoxelButton type="submit" variant="primary" disabled={saving}>
                  {saving
                    ? t("common.saving")
                    : isEditing
                      ? t("common.saveChanges")
                      : t("task.createTask")}
                </VoxelButton>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

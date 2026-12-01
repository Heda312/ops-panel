import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Check, Copy, Play, Terminal, X } from "lucide-react";
import { api } from "../lib/api";
import { useSSE } from "../lib/sse";
import type { ConnectionItem, ContainerItem, TaskItem } from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelBadge } from "./VoxelBadge";
import { VoxelButton } from "./VoxelButton";

interface TaskFormModalProps {
  open: boolean;
  editingTask: TaskItem | null;
  connections: ConnectionItem[];
  containers: ContainerItem[];
  onClose: () => void;
  onSaved: () => void;
}

interface StreamFrame {
  type?: string;
  line?: string;
  status?: string;
  exit_code?: number | null;
  duration_ms?: number | null;
}

export function TaskFormModal({
  open,
  editingTask,
  connections,
  containers,
  onClose,
  onSaved,
}: TaskFormModalProps) {
  const { pushToast } = useToast();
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
  const [webhookTokenOnce, setWebhookTokenOnce] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Live SSE Test Run state
  const [testRunId, setTestRunId] = useState<number | null>(null);
  const [testLines, setTestLines] = useState<string[]>([]);
  const [testDone, setTestDone] = useState<{ status: string; exit_code: number | null } | null>(
    null,
  );
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setWebhookTokenOnce(null);
    setTestRunId(null);
    setTestLines([]);
    setTestDone(null);
    setTesting(false);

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
      setDockerOp((String(cfg.operation ?? "restart") as "restart" | "start" | "stop"));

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
  }, [open, editingTask, containers]);

  const handleOutputFrame = useCallback((frame: StreamFrame) => {
    if (frame.line !== undefined) {
      setTestLines((prev) => [...prev, frame.line!]);
    }
  }, []);

  const handleDoneFrame = useCallback((frame: StreamFrame) => {
    setTestDone({ status: frame.status ?? "finished", exit_code: frame.exit_code ?? null });
    setTesting(false);
  }, []);

  useSSE<StreamFrame>({
    url: testRunId ? `/api/task-runs/${testRunId}/stream` : null,
    eventName: "output",
    enabled: Boolean(testRunId) && !testDone,
    onMessage: handleOutputFrame,
  });

  useSSE<StreamFrame>({
    url: testRunId ? `/api/task-runs/${testRunId}/stream` : null,
    eventName: "done",
    enabled: Boolean(testRunId) && !testDone,
    onMessage: handleDoneFrame,
  });

  if (!open) return null;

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
    setTestLines([]);
    setTestDone(null);
    setTestRunId(null);
    setTesting(true);
    try {
      const actionConfig = buildActionConfig();
      const res = await api.testRunTask({
        name: name.trim() || "Draft Task",
        action_type: actionType,
        action_config: actionConfig,
      });
      setTestRunId(res.run_id);
    } catch (err) {
      setTesting(false);
      pushToast("error", err instanceof Error ? err.message : "Test Run failed to start");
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
      const saved = editingTask
        ? await api.updateTask(editingTask.id, payload)
        : await api.createTask(payload);

      pushToast("success", editingTask ? `Updated task "${saved.name}"` : `Created task "${saved.name}"`);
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

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl max-h-[90dvh] overflow-y-auto voxel-card voxel-enter p-6 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-border-voxel">
          <h2 className="text-lg font-extrabold text-ink">
            {editingTask ? `Edit Task: ${editingTask.name}` : "New Dynamic Task"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-ink-secondary hover:bg-surface-muted"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {webhookTokenOnce ? (
          <div className="space-y-4">
            <div className="p-4 rounded-control bg-voxel-green-tint border border-[#B8E8CB] space-y-2">
              <div className="text-sm font-extrabold text-voxel-green-deep">
                Webhook Token Created (Shown Once)
              </div>
              <p className="text-xs text-ink-secondary">
                Copy this secret token now. Only its SHA-256 hash is stored in SQLite.
              </p>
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
                  {copiedToken ? "Copied" : "Copy"}
                </VoxelButton>
              </div>
            </div>
            <div className="flex justify-end">
              <VoxelButton variant="primary" onClick={onClose}>
                Done
              </VoxelButton>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Task Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="voxel-input"
                  placeholder="Daily SQLite Backup"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Description</label>
                <input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="voxel-input"
                  placeholder="Optional note about what this task does"
                />
              </div>
            </div>

            {/* Action Type Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-ink">Action Type</label>
              <div className="grid grid-cols-3 gap-2">
                {(["shell", "http", "docker"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setActionType(t)}
                    className={`py-2 px-3 rounded-control text-xs font-extrabold uppercase border-[1.5px] transition-colors ${
                      actionType === t
                        ? "bg-voxel-green text-surface border-voxel-green-deep shadow-[0_2px_0_var(--green-deep)]"
                        : "bg-surface text-ink-secondary border-border-voxel hover:bg-surface-muted"
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            {/* Action Config Fields */}
            {actionType === "shell" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">Shell Command</label>
                  <textarea
                    required
                    rows={3}
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="df -h && ls -la /app/scripts"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      Working Directory (optional)
                    </label>
                    <input
                      value={cwd}
                      onChange={(e) => setCwd(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="/app/scripts"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      Mandatory Timeout (seconds)
                    </label>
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
                    <label className="block text-xs font-bold text-ink">Method</label>
                    <select
                      value={httpMethod}
                      onChange={(e) => setHttpMethod(e.target.value)}
                      className="voxel-input font-metric text-xs"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="DELETE">DELETE</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3 space-y-1">
                    <label className="block text-xs font-bold text-ink">Target URL</label>
                    <input
                      required
                      value={httpUrl}
                      onChange={(e) => setHttpUrl(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="http://192.168.1.6:8080/api/trigger"
                    />
                  </div>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    Vault Secret Injection (optional)
                  </label>
                  <select
                    value={httpConnId}
                    onChange={(e) => setHttpConnId(e.target.value)}
                    className="voxel-input text-xs"
                  >
                    <option value="">None</option>
                    {connections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.provider})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">Headers (JSON)</label>
                    <textarea
                      rows={2}
                      value={httpHeaders}
                      onChange={(e) => setHttpHeaders(e.target.value)}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">Body (optional)</label>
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
                  <label className="block text-xs font-bold text-ink">Container Name</label>
                  <input
                    required
                    list="discovered-containers-list"
                    value={dockerContainer}
                    onChange={(e) => setDockerContainer(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder="Select or type container name"
                  />
                  <datalist id="discovered-containers-list">
                    {containers.map((c) => (
                      <option key={c.id} value={c.name} />
                    ))}
                  </datalist>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">Operation</label>
                  <select
                    value={dockerOp}
                    onChange={(e) =>
                      setDockerOp(e.target.value as "restart" | "start" | "stop")
                    }
                    className="voxel-input font-metric text-xs"
                  >
                    <option value="restart">restart</option>
                    <option value="start">start</option>
                    <option value="stop">stop</option>
                  </select>
                </div>
              </div>
            )}

            {/* Trigger Configuration */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">Trigger Type</label>
                <select
                  value={triggerType}
                  onChange={(e) =>
                    setTriggerType(
                      e.target.value as "manual" | "cron" | "webhook" | "system_event",
                    )
                  }
                  className="voxel-input text-sm"
                >
                  <option value="manual">Manual</option>
                  <option value="cron">Cron Schedule (Hot-Reload)</option>
                  <option value="webhook">Inbound Webhook Token</option>
                  <option value="system_event">System Event</option>
                </select>
              </div>

              {triggerType === "cron" && (
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    Cron Expression (Asia/Jakarta)
                  </label>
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
                    <label className="block text-xs font-bold text-ink">Event</label>
                    <select
                      value={eventType}
                      onChange={(e) => setEventType(e.target.value)}
                      className="voxel-input text-xs"
                    >
                      <option value="disk_high">Disk High %</option>
                      <option value="container_down">Container Down</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">Threshold %</label>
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
                <label className="block text-xs font-bold text-ink">Notify On</label>
                <select
                  value={notifyOn}
                  onChange={(e) =>
                    setNotifyOn(e.target.value as "fail_only" | "always" | "never")
                  }
                  className="voxel-input text-xs"
                >
                  <option value="fail_only">Failures &amp; Timeouts Only</option>
                  <option value="always">Always Notify</option>
                  <option value="never">Never</option>
                </select>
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
                <div className="text-xs font-bold text-ink">Hermes Agent Guardrails</div>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowAgent}
                    onChange={(e) => setAllowAgent(e.target.checked)}
                    className="accent-voxel-green"
                  />
                  Allow Hermes Agent to invoke this task
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requiresApproval}
                    onChange={(e) => setRequiresApproval(e.target.checked)}
                    className="accent-sunny-amber"
                  />
                  Require Tier 3 Owner Approval (202 Queue)
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-voxel-green"
                  />
                  Enabled
                </label>
              </div>
            </div>

            {/* Live Test Run Output Console */}
            {(testing || testLines.length > 0 || testDone) && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-ink inline-flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5" />
                    Test Run Live Output (SSE)
                  </span>
                  {testDone ? (
                    <VoxelBadge
                      tone={testDone.status === "success" ? "green" : "coral"}
                      mono
                    >
                      {testDone.status} (exit {testDone.exit_code ?? 0})
                    </VoxelBadge>
                  ) : (
                    <VoxelBadge tone="blue" mono>
                      running
                    </VoxelBadge>
                  )}
                </div>
                <div className="voxel-console max-h-44 overflow-auto p-3 text-xs space-y-0.5">
                  {testLines.length === 0 ? (
                    <div className="text-[#C9BDAA]">Waiting for output...</div>
                  ) : (
                    testLines.map((line, i) => (
                      <div key={i} className="whitespace-pre-wrap break-all">
                        {line}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Modal Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border-voxel">
              <VoxelButton
                type="button"
                variant="secondary"
                disabled={testing}
                onClick={() => void handleTestRun()}
              >
                <Play className="w-4 h-4" />
                {testing ? "Streaming..." : "Test Run"}
              </VoxelButton>

              <div className="flex items-center gap-2">
                <VoxelButton type="button" variant="ghost" onClick={onClose}>
                  Cancel
                </VoxelButton>
                <VoxelButton type="submit" variant="primary" disabled={saving}>
                  {saving ? "Saving..." : editingTask ? "Save Changes" : "Create Task"}
                </VoxelButton>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

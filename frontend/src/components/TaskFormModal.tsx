import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  Copy,
  Database,
  Globe,
  KeyRound,
  Layers,
  Play,
  Plus,
  Server,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { useI18n } from "../lib/i18n";
import type {
  BackupDestinationConfig,
  ConnectionItem,
  ContainerItem,
  PipelineStepConfig,
  TaskActionType,
  TaskItem,
  TaskTemplateItem,
  VaultBindingItem,
} from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelButton } from "./VoxelButton";
import { VoxelCombobox } from "./VoxelCombobox";
import { VoxelSelect } from "./VoxelSelect";

interface EnvRow {
  key: string;
  value: string;
}

interface BindingRow {
  connectionId: string;
  prefix: string;
}

interface BackupDestDraft {
  type: "local" | "rclone" | "sftp" | "notifier_file";
  path: string;
  connectionId: string;
  remotePath: string;
  useRsync: boolean;
  maxSizeMb: number;
}

type SshRemoteShell = "sh" | "powershell" | "cmd";

const SSH_SHELL_OPTIONS: { value: SshRemoteShell; label: string; description: string }[] = [
  { value: "sh", label: "POSIX sh", description: "Linux / macOS / WSL" },
  { value: "powershell", label: "PowerShell", description: "Windows PowerShell" },
  { value: "cmd", label: "CMD", description: "Windows Command Prompt" },
];

function parseRemoteShell(raw: unknown): SshRemoteShell {
  const val = String(raw ?? "sh")
    .trim()
    .toLowerCase();
  if (val === "powershell" || val === "cmd") return val;
  return "sh";
}

interface PipelineStepDraft {
  name: string;
  actionType: Exclude<TaskActionType, "pipeline">;
  continueOnError: boolean;
  command: string;
  cwd: string;
  timeoutSec: number;
  sshConnId: string;
  sshRemoteShell: SshRemoteShell;
  httpMethod: string;
  httpUrl: string;
  httpConnId: string;
  httpBody: string;
  dockerContainer: string;
  dockerOp: "restart" | "start" | "stop";
  backupSourceConnId: string;
  backupExecMode: "direct" | "ssh";
  backupSshConnId: string;
  backupCompression: "gzip" | "none";
  backupPrefix: string;
  backupDestinations: BackupDestDraft[];
  backupKeepLast: number;
}

export interface TaskFormDraft {
  editingTaskId: number | null;
  name: string;
  description: string;
  actionType: TaskActionType;
  command: string;
  cwd: string;
  timeoutSec: number;
  vaultBindings: BindingRow[];
  envRows: EnvRow[];
  httpMethod: string;
  httpUrl: string;
  httpHeaders: string;
  httpBody: string;
  httpConnId: string;
  dockerContainer: string;
  dockerOp: "restart" | "start" | "stop";
  sshConnId: string;
  sshRemoteShell: SshRemoteShell;
  sshCommand: string;
  sshCwd: string;
  backupSourceConnId: string;
  backupExecMode: "direct" | "ssh";
  backupSshConnId: string;
  backupCompression: "gzip" | "none";
  backupPrefix: string;
  backupDbOverride: string;
  backupExtraFlags: string;
  backupDestinations: BackupDestDraft[];
  backupKeepLast: number;
  backupMaxDays: number;
  pipelineSteps: PipelineStepDraft[];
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

const NOTIFY_PROVIDERS = new Set(["telegram", "discord", "hermes_webhook", "generic_http"]);

function makeDefaultDest(): BackupDestDraft {
  return {
    type: "local",
    path: "",
    connectionId: "",
    remotePath: "",
    useRsync: false,
    maxSizeMb: 45,
  };
}

function makeDefaultStep(index: number, defaultContainer: string): PipelineStepDraft {
  return {
    name: `Step ${index}`,
    actionType: "shell",
    continueOnError: false,
    command: "echo 'Step OK'",
    cwd: "",
    timeoutSec: 60,
    sshConnId: "",
    sshRemoteShell: "sh",
    httpMethod: "POST",
    httpUrl: "",
    httpConnId: "",
    httpBody: "",
    dockerContainer: defaultContainer,
    dockerOp: "restart",
    backupSourceConnId: "",
    backupExecMode: "direct",
    backupSshConnId: "",
    backupCompression: "gzip",
    backupPrefix: "pipeline-db",
    backupDestinations: [makeDefaultDest()],
    backupKeepLast: 7,
  };
}

function parseBindings(cfg: Record<string, unknown>): BindingRow[] {
  const raw = cfg.vault_bindings;
  if (!Array.isArray(raw)) return [];
  const rows: BindingRow[] = [];
  for (const item of raw) {
    if (item && typeof item === "object" && "connection_id" in item) {
      const cid = (item as VaultBindingItem).connection_id;
      if (cid) {
        rows.push({
          connectionId: String(cid),
          prefix: String((item as VaultBindingItem).prefix ?? ""),
        });
      }
    }
  }
  return rows;
}

function parseEnvRows(cfg: Record<string, unknown>): EnvRow[] {
  const raw = cfg.env_vars;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw as Record<string, unknown>).map(([k, v]) => ({
    key: k,
    value: v == null ? "" : String(v),
  }));
}

function parseDestinations(raw: unknown): BackupDestDraft[] {
  if (!Array.isArray(raw) || raw.length === 0) return [makeDefaultDest()];
  return raw.map((item) => {
    const d = (item ?? {}) as BackupDestinationConfig;
    const dtype =
      d.type === "rclone" || d.type === "sftp" || d.type === "notifier_file" ? d.type : "local";
    return {
      type: dtype,
      path: String(d.path ?? ""),
      connectionId: d.connection_id ? String(d.connection_id) : "",
      remotePath: String(d.remote_path ?? ""),
      useRsync: Boolean(d.use_rsync),
      maxSizeMb: Number(d.max_size_mb ?? 45),
    };
  });
}

function parsePipelineSteps(raw: unknown, defaultContainer: string): PipelineStepDraft[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return [makeDefaultStep(1, defaultContainer)];
  }
  return raw.map((item, idx) => {
    const s = (item ?? {}) as PipelineStepConfig;
    const cfg = (s.action_config ?? {}) as Record<string, unknown>;
    const rawType = s.action_type;
    const actionType: Exclude<TaskActionType, "pipeline"> =
      rawType === "http" || rawType === "docker" || rawType === "ssh" || rawType === "db_backup"
        ? rawType
        : "shell";
    return {
      name: String(s.name || `Step ${idx + 1}`),
      actionType,
      continueOnError: Boolean(s.continue_on_error),
      command: String(cfg.command ?? ""),
      cwd: String(cfg.cwd ?? ""),
      timeoutSec: Number(cfg.timeout_sec ?? (actionType === "db_backup" ? 300 : 60)),
      sshConnId: cfg.ssh_connection_id ? String(cfg.ssh_connection_id) : "",
      sshRemoteShell: parseRemoteShell(cfg.remote_shell),
      httpMethod: String(cfg.method ?? "POST"),
      httpUrl: String(cfg.url ?? ""),
      httpConnId: cfg.connection_id ? String(cfg.connection_id) : "",
      httpBody: typeof cfg.body === "string" ? cfg.body : cfg.body ? JSON.stringify(cfg.body) : "",
      dockerContainer: String(cfg.container_name ?? defaultContainer),
      dockerOp: (cfg.operation === "start" || cfg.operation === "stop"
        ? cfg.operation
        : "restart") as "restart" | "start" | "stop",
      backupSourceConnId: cfg.source_connection_id ? String(cfg.source_connection_id) : "",
      backupExecMode: cfg.execution_mode === "ssh" ? "ssh" : "direct",
      backupSshConnId: cfg.ssh_connection_id ? String(cfg.ssh_connection_id) : "",
      backupCompression: cfg.compression === "none" ? "none" : "gzip",
      backupPrefix: String(cfg.filename_prefix ?? "pipeline-db"),
      backupDestinations: parseDestinations(cfg.destinations),
      backupKeepLast: Number(cfg.retention_keep_last ?? 7),
    };
  });
}

function serializeBindings(rows: BindingRow[]): VaultBindingItem[] {
  return rows
    .filter((r) => Boolean(r.connectionId))
    .map((r) => ({
      connection_id: Number(r.connectionId),
      ...(r.prefix.trim() ? { prefix: r.prefix.trim() } : {}),
    }));
}

function serializeEnvVars(rows: EnvRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.key.trim();
    if (k) out[k] = r.value;
  }
  return out;
}

function serializeDestinations(dests: BackupDestDraft[]): BackupDestinationConfig[] {
  return dests.map((d) => {
    if (d.type === "local") {
      return { type: "local", path: d.path.trim() };
    }
    if (d.type === "rclone") {
      return {
        type: "rclone",
        connection_id: d.connectionId ? Number(d.connectionId) : null,
        remote_path: d.remotePath.trim(),
      };
    }
    if (d.type === "sftp") {
      return {
        type: "sftp",
        connection_id: d.connectionId ? Number(d.connectionId) : null,
        remote_path: d.remotePath.trim() || "/srv/backups",
        use_rsync: d.useRsync,
      };
    }
    return {
      type: "notifier_file",
      connection_id: d.connectionId ? Number(d.connectionId) : null,
      max_size_mb: Number(d.maxSizeMb) || 45,
    };
  });
}

function previewEnvPrefix(conn: ConnectionItem | undefined, customPrefix: string): string {
  const raw = (customPrefix.trim() || conn?.name || "VAULT")
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const safe = raw ? (/^\d/.test(raw) ? `V_${raw}` : raw) : "VAULT";
  if (conn?.provider === "custom_secret") {
    return customPrefix.trim() ? `${safe}_<KEY>` : "<SECRET_KEY>";
  }
  if (conn?.provider === "database") return `${safe}_HOST / ${safe}_PASSWORD / ${safe}_URL`;
  if (conn?.provider === "ssh") return `${safe}_HOST / ${safe}_KEY_FILE`;
  if (conn?.provider === "rclone_remote") return `${safe}_RCLONE_CONFIG / $RCLONE_CONFIG`;
  return `${safe}_TOKEN / ${safe}_URL`;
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

  const [templates, setTemplates] = useState<TaskTemplateItem[]>([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [actionType, setActionType] = useState<TaskActionType>("shell");

  // Shell & shared Vault/Env state
  const [command, setCommand] = useState("echo 'Hello from Ops Panel'");
  const [cwd, setCwd] = useState("");
  const [timeoutSec, setTimeoutSec] = useState(60);
  const [vaultBindings, setVaultBindings] = useState<BindingRow[]>([]);
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);

  // HTTP state
  const [httpMethod, setHttpMethod] = useState("POST");
  const [httpUrl, setHttpUrl] = useState("");
  const [httpHeaders, setHttpHeaders] = useState("{}");
  const [httpBody, setHttpBody] = useState("");
  const [httpConnId, setHttpConnId] = useState<string>("");

  // Docker state
  const [dockerContainer, setDockerContainer] = useState("");
  const [dockerOp, setDockerOp] = useState<"restart" | "start" | "stop">("restart");

  // SSH state
  const [sshConnId, setSshConnId] = useState("");
  const [sshRemoteShell, setSshRemoteShell] = useState<SshRemoteShell>("sh");
  const [sshCommand, setSshCommand] = useState("hostname && uptime && df -h /");
  const [sshCwd, setSshCwd] = useState("");

  // Database Backup state
  const [backupSourceConnId, setBackupSourceConnId] = useState("");
  const [backupExecMode, setBackupExecMode] = useState<"direct" | "ssh">("direct");
  const [backupSshConnId, setBackupSshConnId] = useState("");
  const [backupCompression, setBackupCompression] = useState<"gzip" | "none">("gzip");
  const [backupPrefix, setBackupPrefix] = useState("");
  const [backupDbOverride, setBackupDbOverride] = useState("");
  const [backupExtraFlags, setBackupExtraFlags] = useState("");
  const [backupDestinations, setBackupDestinations] = useState<BackupDestDraft[]>([makeDefaultDest()]);
  const [backupKeepLast, setBackupKeepLast] = useState(7);
  const [backupMaxDays, setBackupMaxDays] = useState(30);

  // Pipeline state
  const [pipelineSteps, setPipelineSteps] = useState<PipelineStepDraft[]>([
    makeDefaultStep(1, ""),
  ]);

  // Trigger, Notifier & Guardrail state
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

  const dbConns = useMemo(
    () => connections.filter((c) => c.provider === "database"),
    [connections],
  );
  const sshConns = useMemo(() => connections.filter((c) => c.provider === "ssh"), [connections]);
  const rcloneConns = useMemo(
    () => connections.filter((c) => c.provider === "rclone_remote"),
    [connections],
  );
  const notifyConns = useMemo(
    () => connections.filter((c) => NOTIFY_PROVIDERS.has(c.provider)),
    [connections],
  );
  const connById = useMemo(() => {
    const m = new Map<string, ConnectionItem>();
    for (const c of connections) m.set(String(c.id), c);
    return m;
  }, [connections]);

  useEffect(() => {
    if (!open) return;
    api
      .getTaskTemplates()
      .then((res) => setTemplates(res))
      .catch(() => setTemplates([]));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setWebhookTokenOnce(null);
    setStartingTest(false);
    const defaultContainer = containers[0]?.name ?? "";

    if (initialDraft) {
      setName(initialDraft.name);
      setDescription(initialDraft.description);
      setActionType(initialDraft.actionType);
      setCommand(initialDraft.command);
      setCwd(initialDraft.cwd);
      setTimeoutSec(initialDraft.timeoutSec);
      setVaultBindings(initialDraft.vaultBindings);
      setEnvRows(initialDraft.envRows);
      setHttpMethod(initialDraft.httpMethod);
      setHttpUrl(initialDraft.httpUrl);
      setHttpHeaders(initialDraft.httpHeaders);
      setHttpBody(initialDraft.httpBody);
      setHttpConnId(initialDraft.httpConnId);
      setDockerContainer(initialDraft.dockerContainer);
      setDockerOp(initialDraft.dockerOp);
      setSshConnId(initialDraft.sshConnId);
      setSshRemoteShell(initialDraft.sshRemoteShell);
      setSshCommand(initialDraft.sshCommand);
      setSshCwd(initialDraft.sshCwd);
      setBackupSourceConnId(initialDraft.backupSourceConnId);
      setBackupExecMode(initialDraft.backupExecMode);
      setBackupSshConnId(initialDraft.backupSshConnId);
      setBackupCompression(initialDraft.backupCompression);
      setBackupPrefix(initialDraft.backupPrefix);
      setBackupDbOverride(initialDraft.backupDbOverride);
      setBackupExtraFlags(initialDraft.backupExtraFlags);
      setBackupDestinations(initialDraft.backupDestinations);
      setBackupKeepLast(initialDraft.backupKeepLast);
      setBackupMaxDays(initialDraft.backupMaxDays);
      setPipelineSteps(initialDraft.pipelineSteps);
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
      const cfg = editingTask.action_config ?? {};
      setName(editingTask.name);
      setDescription(editingTask.description);
      setActionType(editingTask.action_type);
      setCommand(String(cfg.command ?? ""));
      setCwd(String(cfg.cwd ?? ""));
      setTimeoutSec(
        Number(
          cfg.timeout_sec ??
            (editingTask.action_type === "db_backup"
              ? 300
              : editingTask.action_type === "pipeline"
                ? 600
                : editingTask.action_type === "ssh"
                  ? 120
                  : 60),
        ),
      );
      setVaultBindings(parseBindings(cfg));
      setEnvRows(parseEnvRows(cfg));
      setHttpMethod(String(cfg.method ?? "GET"));
      setHttpUrl(String(cfg.url ?? ""));
      setHttpHeaders(cfg.headers ? JSON.stringify(cfg.headers, null, 2) : "{}");
      setHttpBody(
        typeof cfg.body === "string" ? cfg.body : cfg.body ? JSON.stringify(cfg.body) : "",
      );
      setHttpConnId(cfg.connection_id ? String(cfg.connection_id) : "");
      setDockerContainer(String(cfg.container_name ?? defaultContainer));
      setDockerOp(String(cfg.operation ?? "restart") as "restart" | "start" | "stop");
      setSshConnId(cfg.ssh_connection_id ? String(cfg.ssh_connection_id) : "");
      setSshRemoteShell(parseRemoteShell(cfg.remote_shell));
      setSshCommand(String(cfg.command ?? "hostname && uptime"));
      setSshCwd(String(cfg.cwd ?? ""));
      setBackupSourceConnId(cfg.source_connection_id ? String(cfg.source_connection_id) : "");
      setBackupExecMode(cfg.execution_mode === "ssh" ? "ssh" : "direct");
      setBackupSshConnId(cfg.ssh_connection_id ? String(cfg.ssh_connection_id) : "");
      setBackupCompression(cfg.compression === "none" ? "none" : "gzip");
      setBackupPrefix(String(cfg.filename_prefix ?? ""));
      setBackupDbOverride(String(cfg.database_override ?? ""));
      setBackupExtraFlags(String(cfg.extra_dump_args ?? ""));
      setBackupDestinations(parseDestinations(cfg.destinations));
      setBackupKeepLast(Number(cfg.retention_keep_last ?? 0));
      setBackupMaxDays(Number(cfg.retention_max_days ?? 0));
      setPipelineSteps(parsePipelineSteps(cfg.steps, defaultContainer));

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
      setVaultBindings([]);
      setEnvRows([]);
      setHttpMethod("POST");
      setHttpUrl("");
      setHttpHeaders("{}");
      setHttpBody("");
      setHttpConnId("");
      setDockerContainer(defaultContainer);
      setDockerOp("restart");
      setSshConnId(sshConns[0] ? String(sshConns[0].id) : "");
      setSshRemoteShell("sh");
      setSshCommand("hostname && uptime && df -h /");
      setSshCwd("");
      setBackupSourceConnId(dbConns[0] ? String(dbConns[0].id) : "");
      setBackupExecMode("direct");
      setBackupSshConnId(sshConns[0] ? String(sshConns[0].id) : "");
      setBackupCompression("gzip");
      setBackupPrefix("");
      setBackupDbOverride("");
      setBackupExtraFlags("");
      setBackupDestinations([makeDefaultDest()]);
      setBackupKeepLast(7);
      setBackupMaxDays(30);
      setPipelineSteps([makeDefaultStep(1, defaultContainer)]);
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
  }, [open, editingTask, initialDraft, containers, dbConns, sshConns]);

  if (!open) return null;

  const applyTemplate = (tpl: TaskTemplateItem) => {
    const cfg = tpl.action_config ?? {};
    const defaultContainer = containers[0]?.name ?? "";
    setName(tpl.name);
    setDescription(tpl.description);
    setActionType(tpl.action_type);
    setTriggerType(tpl.trigger_type);
    if (tpl.trigger_type === "cron" && tpl.trigger_config?.cron_expr) {
      setCronExpr(String(tpl.trigger_config.cron_expr));
    }
    setVaultBindings(parseBindings(cfg));
    setEnvRows(parseEnvRows(cfg));

    if (tpl.action_type === "shell") {
      setCommand(String(cfg.command ?? ""));
      setCwd(String(cfg.cwd ?? ""));
      setTimeoutSec(Number(cfg.timeout_sec ?? 120));
    } else if (tpl.action_type === "ssh") {
      setSshConnId(sshConns[0] ? String(sshConns[0].id) : "");
      setSshRemoteShell(parseRemoteShell(cfg.remote_shell));
      setSshCommand(String(cfg.command ?? "hostname && uptime"));
      setSshCwd(String(cfg.cwd ?? ""));
      setTimeoutSec(Number(cfg.timeout_sec ?? 60));
    } else if (tpl.action_type === "db_backup") {
      setBackupSourceConnId(dbConns[0] ? String(dbConns[0].id) : "");
      setBackupExecMode(cfg.execution_mode === "ssh" ? "ssh" : "direct");
      setBackupSshConnId(sshConns[0] ? String(sshConns[0].id) : "");
      setBackupCompression(cfg.compression === "none" ? "none" : "gzip");
      setBackupPrefix(String(cfg.filename_prefix ?? "db-backup"));
      setBackupDbOverride("");
      setBackupExtraFlags("");
      const parsedDests = parseDestinations(cfg.destinations).map((d) => {
        if (d.type === "rclone" && !d.connectionId && rcloneConns[0]) {
          return { ...d, connectionId: String(rcloneConns[0].id) };
        }
        if (d.type === "sftp" && !d.connectionId && sshConns[0]) {
          return { ...d, connectionId: String(sshConns[0].id) };
        }
        if (d.type === "notifier_file" && !d.connectionId && notifyConns[0]) {
          return { ...d, connectionId: String(notifyConns[0].id) };
        }
        return d;
      });
      setBackupDestinations(parsedDests);
      setBackupKeepLast(Number(cfg.retention_keep_last ?? 7));
      setBackupMaxDays(Number(cfg.retention_max_days ?? 30));
      setTimeoutSec(Number(cfg.timeout_sec ?? 300));
    } else if (tpl.action_type === "pipeline") {
      const steps = parsePipelineSteps(cfg.steps, defaultContainer).map((st) => {
        if (st.actionType === "db_backup" && !st.backupSourceConnId && dbConns[0]) {
          return { ...st, backupSourceConnId: String(dbConns[0].id) };
        }
        return st;
      });
      setPipelineSteps(steps);
      setTimeoutSec(Number(cfg.timeout_sec ?? 600));
    }
    pushToast("info", `Applied template "${tpl.name}"`);
  };

  const snapshotDraft = (): TaskFormDraft => ({
    editingTaskId: editingTask?.id ?? initialDraft?.editingTaskId ?? null,
    name,
    description,
    actionType,
    command,
    cwd,
    timeoutSec,
    vaultBindings,
    envRows,
    httpMethod,
    httpUrl,
    httpHeaders,
    httpBody,
    httpConnId,
    dockerContainer,
    dockerOp,
    sshConnId,
    sshRemoteShell,
    sshCommand,
    sshCwd,
    backupSourceConnId,
    backupExecMode,
    backupSshConnId,
    backupCompression,
    backupPrefix,
    backupDbOverride,
    backupExtraFlags,
    backupDestinations,
    backupKeepLast,
    backupMaxDays,
    pipelineSteps,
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

  const buildStepActionConfig = (st: PipelineStepDraft): Record<string, unknown> => {
    if (st.actionType === "shell") {
      return {
        command: st.command.trim(),
        cwd: st.cwd.trim() || null,
        timeout_sec: Number(st.timeoutSec) || 60,
      };
    }
    if (st.actionType === "ssh") {
      return {
        ssh_connection_id: st.sshConnId ? Number(st.sshConnId) : null,
        remote_shell: st.sshRemoteShell,
        command: st.command.trim(),
        cwd: st.cwd.trim() || null,
        timeout_sec: Number(st.timeoutSec) || 120,
      };
    }
    if (st.actionType === "http") {
      return {
        method: st.httpMethod,
        url: st.httpUrl.trim(),
        headers: {},
        body: st.httpBody.trim() || null,
        connection_id: st.httpConnId ? Number(st.httpConnId) : null,
      };
    }
    if (st.actionType === "docker") {
      return {
        container_name: st.dockerContainer.trim(),
        operation: st.dockerOp,
      };
    }
    return {
      source_connection_id: st.backupSourceConnId ? Number(st.backupSourceConnId) : null,
      execution_mode: st.backupExecMode,
      ssh_connection_id:
        st.backupExecMode === "ssh" && st.backupSshConnId ? Number(st.backupSshConnId) : null,
      compression: st.backupCompression,
      filename_prefix: st.backupPrefix.trim() || "pipeline-db",
      destinations: serializeDestinations(st.backupDestinations),
      retention_keep_last: Number(st.backupKeepLast) || 0,
      timeout_sec: Number(st.timeoutSec) || 300,
    };
  };

  const buildActionConfig = (): Record<string, unknown> => {
    const bindingsPayload = serializeBindings(vaultBindings);
    const envPayload = serializeEnvVars(envRows);

    if (actionType === "shell") {
      return {
        command: command.trim(),
        cwd: cwd.trim() || null,
        timeout_sec: Number(timeoutSec) || 60,
        ...(bindingsPayload.length > 0 ? { vault_bindings: bindingsPayload } : {}),
        ...(Object.keys(envPayload).length > 0 ? { env_vars: envPayload } : {}),
      };
    }
    if (actionType === "ssh") {
      return {
        ssh_connection_id: sshConnId ? Number(sshConnId) : null,
        remote_shell: sshRemoteShell,
        command: sshCommand.trim(),
        cwd: sshCwd.trim() || null,
        timeout_sec: Number(timeoutSec) || 120,
        ...(bindingsPayload.length > 0 ? { vault_bindings: bindingsPayload } : {}),
        ...(Object.keys(envPayload).length > 0 ? { env_vars: envPayload } : {}),
      };
    }
    if (actionType === "db_backup") {
      return {
        source_connection_id: backupSourceConnId ? Number(backupSourceConnId) : null,
        execution_mode: backupExecMode,
        ssh_connection_id:
          backupExecMode === "ssh" && backupSshConnId ? Number(backupSshConnId) : null,
        compression: backupCompression,
        filename_prefix: backupPrefix.trim() || undefined,
        database_override: backupDbOverride.trim() || null,
        extra_dump_args: backupExtraFlags.trim() || null,
        destinations: serializeDestinations(backupDestinations),
        retention_keep_last: Number(backupKeepLast) || 0,
        retention_max_days: Number(backupMaxDays) || 0,
        timeout_sec: Number(timeoutSec) || 300,
      };
    }
    if (actionType === "pipeline") {
      return {
        timeout_sec: Number(timeoutSec) || 600,
        ...(bindingsPayload.length > 0 ? { vault_bindings: bindingsPayload } : {}),
        ...(Object.keys(envPayload).length > 0 ? { env_vars: envPayload } : {}),
        steps: pipelineSteps.map((st, idx) => ({
          name: st.name.trim() || `Step ${idx + 1}`,
          action_type: st.actionType,
          continue_on_error: st.continueOnError,
          action_config: buildStepActionConfig(st),
        })),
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
        ...(bindingsPayload.length > 0 ? { vault_bindings: bindingsPayload } : {}),
        ...(Object.keys(envPayload).length > 0 ? { env_vars: envPayload } : {}),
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

  const updateBackupDest = (idx: number, patch: Partial<BackupDestDraft>) => {
    setBackupDestinations((prev) => prev.map((d, i) => (i === idx ? { ...d, ...patch } : d)));
  };

  const updateStep = (idx: number, patch: Partial<PipelineStepDraft>) => {
    setPipelineSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  };

  const moveStep = (idx: number, dir: -1 | 1) => {
    setPipelineSteps((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const isEditing = Boolean(editingTask || initialDraft?.editingTaskId);

  const actionButtons: Array<{ id: TaskActionType; label: string; icon: typeof Terminal }> = [
    { id: "shell", label: "Shell", icon: Terminal },
    { id: "db_backup", label: "DB Backup", icon: Database },
    { id: "ssh", label: "SSH Remote", icon: Server },
    { id: "pipeline", label: "Pipeline", icon: Layers },
    { id: "http", label: "HTTP", icon: Globe },
    { id: "docker", label: "Docker", icon: Box },
  ];

  const renderVaultAndEnvBlock = () => (
    <div className="pt-2 border-t border-border-voxel/80 space-y-3">
      {/* Bound Vault Secrets */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-bold text-ink">
            <KeyRound className="w-3.5 h-3.5 text-voxel-green shrink-0" />
            <span>{t("task.vaultBindings")}</span>
          </div>
          <VoxelButton
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              setVaultBindings((prev) => [
                ...prev,
                { connectionId: connections[0] ? String(connections[0].id) : "", prefix: "" },
              ])
            }
          >
            <Plus className="w-3 h-3" />
            {t("task.addVaultBinding")}
          </VoxelButton>
        </div>
        <p className="text-[11px] text-ink-secondary leading-snug">{t("task.bindingHint")}</p>
        {vaultBindings.length > 0 && (
          <div className="space-y-2">
            {vaultBindings.map((row, idx) => {
              const matched = connById.get(row.connectionId);
              return (
                <div
                  key={idx}
                  className="p-2.5 rounded-control bg-surface border border-border-voxel space-y-1.5"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <div className="sm:col-span-7">
                      <VoxelSelect
                        value={row.connectionId}
                        onChange={(v) =>
                          setVaultBindings((prev) =>
                            prev.map((b, i) => (i === idx ? { ...b, connectionId: v } : b)),
                          )
                        }
                        className="text-xs"
                        placeholder="Select Vault connection..."
                        options={connections.map((c) => ({
                          value: String(c.id),
                          label: c.name,
                          description: c.provider,
                        }))}
                      />
                    </div>
                    <input
                      value={row.prefix}
                      onChange={(e) =>
                        setVaultBindings((prev) =>
                          prev.map((b, i) => (i === idx ? { ...b, prefix: e.target.value } : b)),
                        )
                      }
                      className="sm:col-span-4 voxel-input font-metric text-xs"
                      placeholder={t("task.bindingPrefix")}
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setVaultBindings((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="sm:col-span-1 p-1.5 rounded hover:bg-surface-muted text-lava-coral flex justify-center"
                      aria-label="Remove vault binding"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {matched && (
                    <div className="text-[11px] font-metric text-ink-secondary">
                      Env: <span className="text-voxel-green-deep">{previewEnvPrefix(matched, row.prefix)}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Plain Custom Env Vars */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-ink">{t("task.customEnvVars")}</span>
          <VoxelButton
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setEnvRows((prev) => [...prev, { key: "", value: "" }])}
          >
            <Plus className="w-3 h-3" />
            {t("task.addEnvVar")}
          </VoxelButton>
        </div>
        {envRows.length > 0 && (
          <div className="space-y-1.5">
            {envRows.map((row, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <input
                  value={row.key}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, key: e.target.value } : r)),
                    )
                  }
                  className="col-span-5 voxel-input font-metric text-xs"
                  placeholder="TARGET_ENV"
                />
                <input
                  value={row.value}
                  onChange={(e) =>
                    setEnvRows((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                    )
                  }
                  className="col-span-6 voxel-input font-metric text-xs"
                  placeholder="production"
                />
                <button
                  type="button"
                  onClick={() => setEnvRows((prev) => prev.filter((_, i) => i !== idx))}
                  className="col-span-1 p-1.5 rounded hover:bg-surface-muted text-lava-coral flex justify-center"
                  aria-label="Remove env var"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const renderDestinationList = (
    dests: BackupDestDraft[],
    onUpdate: (idx: number, patch: Partial<BackupDestDraft>) => void,
    onAdd: () => void,
    onRemove: (idx: number) => void,
  ) => (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="block text-xs font-bold text-ink">{t("task.backupDestinations")}</label>
        <VoxelButton type="button" size="sm" variant="secondary" onClick={onAdd}>
          <Plus className="w-3 h-3" />
          {t("task.addDestination")}
        </VoxelButton>
      </div>
      <div className="space-y-2.5">
        {dests.map((dest, idx) => (
          <div
            key={idx}
            className="p-3 rounded-control bg-surface border border-border-voxel space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-metric text-[11px] font-bold text-ink-secondary">
                Destination #{idx + 1}
              </span>
              {dests.length > 1 && (
                <button
                  type="button"
                  onClick={() => onRemove(idx)}
                  className="p-1 rounded hover:bg-surface-muted text-lava-coral"
                  aria-label="Remove destination"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[11px] font-bold text-ink">{t("task.destType")}</label>
                <VoxelSelect
                  value={dest.type}
                  onChange={(v) =>
                    onUpdate(idx, {
                      type: v as BackupDestDraft["type"],
                      connectionId:
                        v === "rclone"
                          ? rcloneConns[0]
                            ? String(rcloneConns[0].id)
                            : ""
                          : v === "sftp"
                            ? sshConns[0]
                              ? String(sshConns[0].id)
                              : ""
                            : v === "notifier_file"
                              ? notifyConns[0]
                                ? String(notifyConns[0].id)
                                : ""
                              : "",
                    })
                  }
                  className="text-xs"
                  options={[
                    { value: "local", label: "Local / NAS Mount (/backups)" },
                    { value: "rclone", label: "Cloud Storage (rclone: GDrive/OneDrive/S3)" },
                    { value: "sftp", label: "Remote Server (SFTP / SSH / rsync)" },
                    { value: "notifier_file", label: "Telegram / Discord / Webhook File" },
                  ]}
                />
              </div>

              {dest.type === "local" && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-ink">
                    {t("task.destLocalPath")}
                  </label>
                  <input
                    value={dest.path}
                    onChange={(e) => onUpdate(idx, { path: e.target.value })}
                    className="voxel-input font-metric text-xs"
                    placeholder="postgres-prod or /mnt/nas/backups"
                  />
                </div>
              )}

              {dest.type === "rclone" && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-ink">
                    {t("task.destVaultConn")} (rclone_remote)
                  </label>
                  <VoxelSelect
                    value={dest.connectionId}
                    onChange={(v) => onUpdate(idx, { connectionId: v })}
                    className="text-xs"
                    placeholder="Select rclone remote..."
                    emptyMessage={t("task.noVaultForType")}
                    options={rcloneConns.map((c) => ({
                      value: String(c.id),
                      label: c.name,
                      description: c.masked_config.remote_name ?? "rclone",
                    }))}
                  />
                </div>
              )}

              {dest.type === "sftp" && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-ink">
                    {t("task.destVaultConn")} (ssh)
                  </label>
                  <VoxelSelect
                    value={dest.connectionId}
                    onChange={(v) => onUpdate(idx, { connectionId: v })}
                    className="text-xs"
                    placeholder="Select SSH host..."
                    emptyMessage={t("task.noVaultForType")}
                    options={sshConns.map((c) => ({
                      value: String(c.id),
                      label: c.name,
                      description: c.masked_config.host ?? "ssh",
                    }))}
                  />
                </div>
              )}

              {dest.type === "notifier_file" && (
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-ink">
                    {t("task.destVaultConn")}
                  </label>
                  <VoxelSelect
                    value={dest.connectionId}
                    onChange={(v) => onUpdate(idx, { connectionId: v })}
                    className="text-xs"
                    placeholder="Select Telegram/Discord/Webhook..."
                    emptyMessage={t("task.noVaultForType")}
                    options={notifyConns.map((c) => ({
                      value: String(c.id),
                      label: c.name,
                      description: c.provider,
                    }))}
                  />
                </div>
              )}
            </div>

            {(dest.type === "rclone" || dest.type === "sftp") && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                <div className="space-y-1">
                  <label className="block text-[11px] font-bold text-ink">
                    {t("task.destRemotePath")}
                  </label>
                  <input
                    value={dest.remotePath}
                    onChange={(e) => onUpdate(idx, { remotePath: e.target.value })}
                    className="voxel-input font-metric text-xs"
                    placeholder={
                      dest.type === "rclone" ? "backups/postgres" : "/srv/backups/postgres"
                    }
                  />
                </div>
                {dest.type === "sftp" && (
                  <label className="inline-flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer pb-2">
                    <input
                      type="checkbox"
                      checked={dest.useRsync}
                      onChange={(e) => onUpdate(idx, { useRsync: e.target.checked })}
                      className="accent-voxel-green"
                    />
                    {t("task.destUseRsync")}
                  </label>
                )}
              </div>
            )}

            {dest.type === "notifier_file" && (
              <div className="max-w-xs space-y-1">
                <label className="block text-[11px] font-bold text-ink">
                  {t("task.destMaxMb")}
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={dest.maxSizeMb}
                  onChange={(e) => onUpdate(idx, { maxSizeMb: Number(e.target.value) })}
                  className="voxel-input font-metric text-xs"
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[300] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 w-full max-w-3xl max-h-[92dvh] overflow-y-auto voxel-card voxel-enter p-5 sm:p-6 space-y-5">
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
            {/* Starter Templates Bar (New Tasks only) */}
            {!isEditing && templates.length > 0 && (
              <div className="p-3.5 rounded-control bg-canvas/75 border border-border-voxel space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-ink">
                  <Sparkles className="w-3.5 h-3.5 text-sunny-amber shrink-0" />
                  <span>{t("task.templatesTitle")}</span>
                </div>
                <p className="text-[11px] text-ink-secondary">{t("task.templatesHint")}</p>
                <div className="flex flex-wrap gap-1.5">
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => applyTemplate(tpl)}
                      title={tpl.description}
                      className="px-2.5 py-1.5 rounded-control text-[11px] font-bold bg-surface border border-border-voxel text-ink hover:border-voxel-green hover:bg-voxel-green-tint/40 transition-colors"
                    >
                      {tpl.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-bold text-ink">{t("task.name")}</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="voxel-input"
                  placeholder="Nightly Production Postgres Backup"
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

            {/* Action Type Selector (6 Universal Types) */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-ink">{t("task.actionType")}</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {actionButtons.map((opt) => {
                  const Icon = opt.icon;
                  const active = actionType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setActionType(opt.id);
                        if (!isEditing) {
                          if (opt.id === "db_backup") setTimeoutSec(300);
                          else if (opt.id === "pipeline") setTimeoutSec(600);
                          else if (opt.id === "ssh") setTimeoutSec(120);
                          else setTimeoutSec(60);
                        }
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-control text-xs font-extrabold border-[1.5px] transition-colors ${
                        active
                          ? "bg-voxel-green text-surface border-voxel-green-deep shadow-[0_2px_0_var(--green-deep)]"
                          : "bg-surface text-ink-secondary border-border-voxel hover:bg-surface-muted"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 1. SHELL */}
            {actionType === "shell" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3">
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">
                    {t("task.shellCommand")}
                  </label>
                  <textarea
                    required
                    rows={4}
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
                {renderVaultAndEnvBlock()}
              </div>
            )}

            {/* 2. DATABASE BACKUP */}
            {actionType === "db_backup" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupSource")}
                    </label>
                    <VoxelSelect
                      value={backupSourceConnId}
                      onChange={setBackupSourceConnId}
                      className="text-xs"
                      placeholder="Select Database Vault connection..."
                      emptyMessage={t("task.noVaultForType")}
                      options={dbConns.map((c) => ({
                        value: String(c.id),
                        label: c.name,
                        description: `${c.masked_config.engine ?? "db"} · ${c.masked_config.host ?? c.masked_config.database ?? ""}`,
                      }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupExecMode")}
                    </label>
                    <VoxelSelect
                      value={backupExecMode}
                      onChange={(v) => setBackupExecMode(v as "direct" | "ssh")}
                      className="text-xs"
                      options={[
                        { value: "direct", label: t("task.backupExecDirect") },
                        { value: "ssh", label: t("task.backupExecSsh") },
                      ]}
                    />
                  </div>
                </div>

                {backupExecMode === "ssh" && (
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupSshOverride")}
                    </label>
                    <VoxelSelect
                      value={backupSshConnId}
                      onChange={setBackupSshConnId}
                      className="text-xs"
                      placeholder="Select SSH host connection..."
                      emptyMessage={t("task.noVaultForType")}
                      options={sshConns.map((c) => ({
                        value: String(c.id),
                        label: c.name,
                        description: c.masked_config.host ?? "ssh",
                      }))}
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupFilenamePrefix")}
                    </label>
                    <input
                      value={backupPrefix}
                      onChange={(e) => setBackupPrefix(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="prod-postgres"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupCompression")}
                    </label>
                    <VoxelSelect
                      value={backupCompression}
                      onChange={(v) => setBackupCompression(v as "gzip" | "none")}
                      className="font-metric text-xs"
                      options={[
                        { value: "gzip", label: "gzip (.gz)" },
                        { value: "none", label: "none (raw)" },
                      ]}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.timeout")}</label>
                    <input
                      type="number"
                      min={5}
                      max={3600}
                      required
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Number(e.target.value))}
                      className="voxel-input font-metric text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupDbOverride")}
                    </label>
                    <input
                      value={backupDbOverride}
                      onChange={(e) => setBackupDbOverride(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="Leave blank to use Vault DB"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.backupExtraFlags")}
                    </label>
                    <input
                      value={backupExtraFlags}
                      onChange={(e) => setBackupExtraFlags(e.target.value)}
                      className="voxel-input font-metric text-xs"
                      placeholder="--no-owner --schema=public"
                    />
                  </div>
                </div>

                {renderDestinationList(
                  backupDestinations,
                  updateBackupDest,
                  () => setBackupDestinations((prev) => [...prev, makeDefaultDest()]),
                  (idx) => setBackupDestinations((prev) => prev.filter((_, i) => i !== idx)),
                )}

                {/* Retention Policy */}
                <div className="pt-2 border-t border-border-voxel/80 space-y-2">
                  <div className="text-xs font-bold text-ink">{t("task.retentionTitle")}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-ink-secondary">
                        {t("task.retentionKeepLast")}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={backupKeepLast}
                        onChange={(e) => setBackupKeepLast(Number(e.target.value))}
                        className="voxel-input font-metric text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-ink-secondary">
                        {t("task.retentionMaxDays")}
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={3650}
                        value={backupMaxDays}
                        onChange={(e) => setBackupMaxDays(Number(e.target.value))}
                        className="voxel-input font-metric text-xs"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 3. SSH REMOTE */}
            {actionType === "ssh" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">{t("task.sshConn")}</label>
                    <VoxelSelect
                      value={sshConnId}
                      onChange={setSshConnId}
                      className="text-xs"
                      placeholder="Select SSH Vault connection..."
                      emptyMessage={t("task.noVaultForType")}
                      options={sshConns.map((c) => ({
                        value: String(c.id),
                        label: c.name,
                        description: `${c.masked_config.username ?? "user"}@${c.masked_config.host ?? ""}`,
                      }))}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.sshRemoteShell")}
                    </label>
                    <VoxelSelect
                      value={sshRemoteShell}
                      onChange={(v) => setSshRemoteShell(parseRemoteShell(v))}
                      className="text-xs"
                      options={SSH_SHELL_OPTIONS}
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
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("task.sshCommand")}</label>
                  <textarea
                    required
                    rows={4}
                    value={sshCommand}
                    onChange={(e) => setSshCommand(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder={
                      sshRemoteShell === "powershell"
                        ? "hostname; Get-PSDrive C"
                        : sshRemoteShell === "cmd"
                          ? "hostname && ver && dir C:\\"
                          : "docker compose ps && df -h /"
                    }
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-ink">{t("task.sshCwd")}</label>
                  <input
                    value={sshCwd}
                    onChange={(e) => setSshCwd(e.target.value)}
                    className="voxel-input font-metric text-xs"
                    placeholder={sshRemoteShell === "sh" ? "/srv/app" : "C:\\srv\\app"}
                  />
                </div>
                {renderVaultAndEnvBlock()}
              </div>
            )}

            {/* 4. MULTI-STEP PIPELINE */}
            {actionType === "pipeline" && (
              <div className="p-4 rounded-control bg-surface-muted/50 border border-border-voxel space-y-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-ink">
                      {t("task.totalTimeout")}
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={3600}
                      required
                      value={timeoutSec}
                      onChange={(e) => setTimeoutSec(Number(e.target.value))}
                      className="voxel-input font-metric text-xs w-40"
                    />
                  </div>
                  <VoxelButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      setPipelineSteps((prev) => [
                        ...prev,
                        makeDefaultStep(prev.length + 1, containers[0]?.name ?? ""),
                      ])
                    }
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t("task.addStep")}
                  </VoxelButton>
                </div>

                <div className="space-y-3">
                  <div className="text-xs font-bold text-ink">{t("task.pipelineSteps")}</div>
                  {pipelineSteps.map((st, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 rounded-control bg-surface border-[1.5px] border-border-voxel space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border-voxel/70">
                        <span className="font-metric text-xs font-extrabold text-voxel-green-deep">
                          #{idx + 1}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveStep(idx, -1)}
                            className="p-1 rounded hover:bg-surface-muted text-ink-secondary disabled:opacity-30"
                            aria-label="Move step up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === pipelineSteps.length - 1}
                            onClick={() => moveStep(idx, 1)}
                            className="p-1 rounded hover:bg-surface-muted text-ink-secondary disabled:opacity-30"
                            aria-label="Move step down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          {pipelineSteps.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setPipelineSteps((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="p-1 rounded hover:bg-surface-muted text-lava-coral"
                              aria-label="Remove step"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <div className="sm:col-span-2 space-y-1">
                          <label className="block text-[11px] font-bold text-ink">
                            {t("task.stepName")}
                          </label>
                          <input
                            required
                            value={st.name}
                            onChange={(e) => updateStep(idx, { name: e.target.value })}
                            className="voxel-input text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-[11px] font-bold text-ink">
                            {t("task.actionType")}
                          </label>
                          <VoxelSelect
                            value={st.actionType}
                            onChange={(v) =>
                              updateStep(idx, {
                                actionType: v as Exclude<TaskActionType, "pipeline">,
                              })
                            }
                            className="font-metric text-xs"
                            options={[
                              { value: "db_backup", label: "db_backup" },
                              { value: "shell", label: "shell" },
                              { value: "ssh", label: "ssh" },
                              { value: "http", label: "http" },
                              { value: "docker", label: "docker" },
                            ]}
                          />
                        </div>
                      </div>

                      {st.actionType === "shell" && (
                        <div className="space-y-2">
                          <textarea
                            required
                            rows={2}
                            value={st.command}
                            onChange={(e) => updateStep(idx, { command: e.target.value })}
                            className="voxel-input font-metric text-xs"
                            placeholder="Shell command..."
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <input
                              value={st.cwd}
                              onChange={(e) => updateStep(idx, { cwd: e.target.value })}
                              className="voxel-input font-metric text-xs"
                              placeholder="cwd (optional)"
                            />
                            <input
                              type="number"
                              min={1}
                              max={3600}
                              value={st.timeoutSec}
                              onChange={(e) => updateStep(idx, { timeoutSec: Number(e.target.value) })}
                              className="voxel-input font-metric text-xs"
                              placeholder="Timeout sec"
                            />
                          </div>
                        </div>
                      )}

                      {st.actionType === "ssh" && (
                        <div className="space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <VoxelSelect
                              value={st.sshConnId}
                              onChange={(v) => updateStep(idx, { sshConnId: v })}
                              className="text-xs"
                              placeholder="Select SSH Vault connection..."
                              options={sshConns.map((c) => ({
                                value: String(c.id),
                                label: c.name,
                                description: c.masked_config.host ?? "ssh",
                              }))}
                            />
                            <VoxelSelect
                              value={st.sshRemoteShell}
                              onChange={(v) =>
                                updateStep(idx, { sshRemoteShell: parseRemoteShell(v) })
                              }
                              className="text-xs"
                              options={SSH_SHELL_OPTIONS}
                            />
                          </div>
                          <textarea
                            required
                            rows={2}
                            value={st.command}
                            onChange={(e) => updateStep(idx, { command: e.target.value })}
                            className="voxel-input font-metric text-xs"
                            placeholder={
                              st.sshRemoteShell === "powershell"
                                ? "hostname; Get-PSDrive C"
                                : st.sshRemoteShell === "cmd"
                                  ? "hostname && ver"
                                  : "Remote SSH command..."
                            }
                          />
                        </div>
                      )}

                      {st.actionType === "http" && (
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                          <VoxelSelect
                            value={st.httpMethod}
                            onChange={(v) => updateStep(idx, { httpMethod: v })}
                            className="font-metric text-xs"
                            options={["GET", "POST", "PUT", "DELETE"].map((m) => ({
                              value: m,
                              label: m,
                            }))}
                          />
                          <input
                            required
                            value={st.httpUrl}
                            onChange={(e) => updateStep(idx, { httpUrl: e.target.value })}
                            className="sm:col-span-3 voxel-input font-metric text-xs"
                            placeholder={`http://${lanIp}:8080/hook`}
                          />
                        </div>
                      )}

                      {st.actionType === "docker" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <VoxelCombobox
                            required
                            value={st.dockerContainer}
                            onChange={(v) => updateStep(idx, { dockerContainer: v })}
                            placeholder="Container name"
                            className="font-metric text-xs"
                            options={containers.map((c) => ({
                              value: c.name,
                              label: c.name,
                              meta: c.status,
                            }))}
                          />
                          <VoxelSelect
                            value={st.dockerOp}
                            onChange={(v) =>
                              updateStep(idx, { dockerOp: v as "restart" | "start" | "stop" })
                            }
                            className="font-metric text-xs"
                            options={[
                              { value: "restart", label: "restart" },
                              { value: "start", label: "start" },
                              { value: "stop", label: "stop" },
                            ]}
                          />
                        </div>
                      )}

                      {st.actionType === "db_backup" && (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <VoxelSelect
                              value={st.backupSourceConnId}
                              onChange={(v) => updateStep(idx, { backupSourceConnId: v })}
                              className="text-xs"
                              placeholder="Select Database Vault connection..."
                              options={dbConns.map((c) => ({
                                value: String(c.id),
                                label: c.name,
                                description: c.masked_config.engine ?? "db",
                              }))}
                            />
                            <input
                              value={st.backupPrefix}
                              onChange={(e) => updateStep(idx, { backupPrefix: e.target.value })}
                              className="voxel-input font-metric text-xs"
                              placeholder="Filename prefix"
                            />
                          </div>
                          {renderDestinationList(
                            st.backupDestinations,
                            (dIdx, patch) =>
                              updateStep(idx, {
                                backupDestinations: st.backupDestinations.map((d, i) =>
                                  i === dIdx ? { ...d, ...patch } : d,
                                ),
                              }),
                            () =>
                              updateStep(idx, {
                                backupDestinations: [...st.backupDestinations, makeDefaultDest()],
                              }),
                            (dIdx) =>
                              updateStep(idx, {
                                backupDestinations: st.backupDestinations.filter(
                                  (_, i) => i !== dIdx,
                                ),
                              }),
                          )}
                        </div>
                      )}

                      <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-ink-secondary cursor-pointer">
                        <input
                          type="checkbox"
                          checked={st.continueOnError}
                          onChange={(e) => updateStep(idx, { continueOnError: e.target.checked })}
                          className="accent-sunny-amber"
                        />
                        {t("task.continueOnError")}
                      </label>
                    </div>
                  ))}
                </div>

                {renderVaultAndEnvBlock()}
              </div>
            )}

            {/* 5. HTTP */}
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
                {renderVaultAndEnvBlock()}
              </div>
            )}

            {/* 6. DOCKER */}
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
                {notifyConns.length > 0 && notifyOn !== "never" && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {notifyConns.map((c) => {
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

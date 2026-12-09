import type {
  ApiKeyItem,
  ApprovalItem,
  BackupArtifactItem,
  ConnectionItem,
  ConnectionProvider,
  ContainerInspect,
  ContainersResponse,
  GitHubIssueItem,
  GitHubRepoActivityResponse,
  GitHubRepoItem,
  GitHubWorkflowRun,
  HealthResponse,
  HostMetrics,
  MonitorItem,
  OverviewResponse,
  PortMapResponse,
  RuntimeToolsResponse,
  ServiceConfigResponse,
  TaskActionType,
  TaskItem,
  TaskRunItem,
  TaskTemplateItem,
  User,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const data = (await res.json()) as { detail?: string };
      if (data.detail) detail = data.detail;
    } catch {
      // Fallback to status text
    }
    throw new ApiError(res.status, detail);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export const api = {
  // Auth
  login: (username: string, password: string) =>
    request<User>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  me: () => request<User>("/api/auth/me"),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ current_password, new_password }),
    }),

  // System
  health: () => request<HealthResponse>("/api/health"),
  getMetrics: () => request<HostMetrics>("/api/system/metrics"),
  getOverview: () => request<OverviewResponse>("/api/system/overview"),
  getPorts: () => request<PortMapResponse>("/api/system/ports"),

  // Containers
  getContainers: (includeIgnored = false) =>
    request<ContainersResponse>(`/api/containers?include_ignored=${includeIgnored}`),
  inspectContainer: (name: string) =>
    request<ContainerInspect>(`/api/containers/${encodeURIComponent(name)}/inspect`),
  containerAction: (name: string, action: "start" | "stop" | "restart") =>
    request<{ name: string; action: string; status: string; run_id: number }>(
      `/api/containers/${encodeURIComponent(name)}/${action}`,
      { method: "POST" },
    ),
  updateContainerConfig: (
    name: string,
    payload: {
      custom_url: string | null;
      display_name: string | null;
      group_name: string | null;
    },
  ) =>
    request<ServiceConfigResponse>(`/api/containers/${encodeURIComponent(name)}/config`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  resetContainerConfig: (name: string) =>
    request<{ ok: boolean; container_name: string }>(
      `/api/containers/${encodeURIComponent(name)}/config`,
      { method: "DELETE" },
    ),

  // Monitors
  getMonitors: () => request<MonitorItem[]>("/api/monitors"),
  createMonitor: (payload: {
    name: string;
    group_name: string;
    check_type: "http" | "tcp";
    target_url: string;
    expected_status: number;
    interval_sec: number;
    timeout_sec: number;
    notify_connection_id: number | null;
    enabled: boolean;
  }) =>
    request<MonitorItem>("/api/monitors", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateMonitor: (id: number, payload: Partial<MonitorItem>) =>
    request<MonitorItem>(`/api/monitors/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteMonitor: (id: number) =>
    request<{ ok: boolean }>(`/api/monitors/${id}`, { method: "DELETE" }),
  checkMonitorNow: (id: number) =>
    request<{ monitor_id: number; status: string; latency_ms: number | null; detail: string }>(
      `/api/monitors/${id}/check`,
      { method: "POST" },
    ),

  // Connections Vault
  getConnections: () => request<ConnectionItem[]>("/api/connections"),
  createConnection: (payload: {
    name: string;
    provider: ConnectionProvider;
    config: Record<string, unknown>;
  }) =>
    request<ConnectionItem>("/api/connections", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateConnection: (
    id: number,
    payload: { name?: string; provider?: ConnectionProvider; config?: Record<string, unknown> },
  ) =>
    request<ConnectionItem>(`/api/connections/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteConnection: (id: number) =>
    request<{ ok: boolean }>(`/api/connections/${id}`, { method: "DELETE" }),
  testConnection: (id: number) =>
    request<{ ok: boolean; message: string; latency_ms: number | null }>(
      `/api/connections/${id}/test`,
      { method: "POST" },
    ),

  // Dynamic Tasks, Templates & Audit Log
  getTasks: () => request<TaskItem[]>("/api/tasks"),
  getTaskTemplates: () => request<TaskTemplateItem[]>("/api/tasks/templates"),
  createTask: (payload: Record<string, unknown>) =>
    request<TaskItem>("/api/tasks", { method: "POST", body: JSON.stringify(payload) }),
  updateTask: (id: number, payload: Record<string, unknown>) =>
    request<TaskItem>(`/api/tasks/${id}`, { method: "PUT", body: JSON.stringify(payload) }),
  deleteTask: (id: number) => request<{ ok: boolean }>(`/api/tasks/${id}`, { method: "DELETE" }),
  runTask: (id: number) =>
    request<{ run_id: number; status: string }>(`/api/tasks/${id}/run`, { method: "POST" }),
  testRunTask: (payload: {
    name: string;
    action_type: TaskActionType;
    action_config: Record<string, unknown>;
  }) =>
    request<{ run_id: number; status: string }>("/api/tasks/test-run", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getTaskRuns: (limit = 50) => request<TaskRunItem[]>(`/api/task-runs?limit=${limit}`),

  // Backup Artifacts & Runtime Tools
  getBackups: (params?: { limit?: number; destination_type?: string; status_filter?: string }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.destination_type && params.destination_type !== "all") {
      qs.set("destination_type", params.destination_type);
    }
    if (params?.status_filter && params.status_filter !== "all") {
      qs.set("status_filter", params.status_filter);
    }
    const q = qs.toString();
    return request<BackupArtifactItem[]>(`/api/backups${q ? `?${q}` : ""}`);
  },
  getRuntimeTools: () => request<RuntimeToolsResponse>("/api/backups/tools"),
  deleteBackupArtifact: (id: number) =>
    request<{ ok: boolean; file_removed: boolean }>(`/api/backups/${id}`, { method: "DELETE" }),
  backupDownloadUrl: (id: number) => `/api/backups/${id}/download`,

  // GitHub Ops
  getGitHubRepos: () => request<GitHubRepoItem[]>("/api/github/repos"),
  createGitHubRepo: (payload: {
    full_name: string;
    local_path: string | null;
    linked_container: string | null;
    branch: string;
    connection_id: number;
    webhook_secret: string | null;
    deploy_task_id: number | null;
  }) =>
    request<GitHubRepoItem>("/api/github/repos", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateGitHubRepo: (
    id: number,
    payload: {
      full_name?: string;
      local_path?: string | null;
      linked_container?: string | null;
      branch?: string;
      connection_id?: number;
      webhook_secret?: string | null;
      deploy_task_id?: number | null;
    },
  ) =>
    request<GitHubRepoItem>(`/api/github/repos/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteGitHubRepo: (id: number) =>
    request<{ ok: boolean }>(`/api/github/repos/${id}`, { method: "DELETE" }),
  syncGitHubRepo: (id: number) =>
    request<GitHubRepoItem>(`/api/github/repos/${id}/sync`, { method: "POST" }),
  pullRebuildGitHubRepo: (id: number) =>
    request<{ run_id: number; status: string }>(`/api/github/repos/${id}/pull-rebuild`, {
      method: "POST",
    }),
  getGitHubRepoActivity: (id: number) =>
    request<GitHubRepoActivityResponse>(`/api/github/repos/${id}/activity`),
  getGitHubActions: (id: number) =>
    request<GitHubWorkflowRun[]>(`/api/github/repos/${id}/actions`),
  rerunGitHubAction: (id: number, payload: { run_id?: number; workflow_id?: string; ref?: string }) =>
    request<{ ok: boolean; message: string }>(`/api/github/repos/${id}/actions/rerun`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getGitHubIssues: (id: number, state: "open" | "closed" | "all" = "open") =>
    request<GitHubIssueItem[]>(`/api/github/repos/${id}/issues?state=${state}`),
  createGitHubIssue: (
    id: number,
    payload: { title: string; body: string; labels: string[] },
  ) =>
    request<GitHubIssueItem>(`/api/github/repos/${id}/issues`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  patchGitHubIssue: (
    id: number,
    payload: { issue_number: number; state: "open" | "closed" },
  ) =>
    request<GitHubIssueItem>(`/api/github/repos/${id}/issues`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // API Keys & Approvals
  getApiKeys: () => request<ApiKeyItem[]>("/api/api-keys"),
  createApiKey: (payload: { name: string; scopes: string[] }) =>
    request<ApiKeyItem & { plaintext_key: string }>("/api/api-keys", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateApiKey: (
    id: number,
    payload: { name?: string; scopes?: string[]; is_active?: boolean },
  ) =>
    request<ApiKeyItem>(`/api/api-keys/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  revokeApiKey: (id: number) =>
    request<{ ok: boolean }>(`/api/api-keys/${id}`, { method: "DELETE" }),
  getApprovals: (statusFilter?: string) =>
    request<ApprovalItem[]>(
      statusFilter ? `/api/approvals?status_filter=${statusFilter}` : "/api/approvals",
    ),
  resolveApproval: (id: number, decision: "approve" | "reject") =>
    request<{ ok: boolean; approval: ApprovalItem; run_id?: number }>(
      `/api/approvals/${id}/${decision}`,
      { method: "POST" },
    ),
};

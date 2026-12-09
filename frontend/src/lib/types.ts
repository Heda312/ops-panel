export interface User {
  id: number;
  username: string;
  created_at: string;
  last_login_at: string | null;
}

export interface HealthResponse {
  status: string;
  service: string;
  boot_id?: string;
  build_id?: string;
  entry_script?: string | null;
}

export interface HostMetrics {
  timestamp: string;
  hostname: string;
  platform: string;
  arch?: string;
  device_model?: string | null;
  cpu_model?: string | null;
  lan_ip?: string;
  detected_ips?: Array<{ interface: string; ip: string }>;
  cpu_pct: number;
  cpu_per_core: number[];
  cpu_count: number;
  ram_pct: number;
  ram_used_bytes: number;
  ram_total_bytes: number;
  disk_pct: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  load_avg: number[];
  temp_c: number | null;
  net_rx_bps: number;
  net_tx_bps: number;
  net_rx_total: number;
  net_tx_total: number;
  uptime_sec: number;
  uptime_hours: number;
}

export interface ContainerPort {
  host_ip: string | null;
  host_port: number | null;
  container_port: string;
  protocol: string;
  url: string | null;
}

export interface ContainerGitHubSync {
  repo_id: number;
  full_name: string;
  branch: string;
  behind_count: number;
  last_local_sha: string | null;
  last_remote_sha: string | null;
  last_action_status: string | null;
  last_synced_at: string | null;
}

export interface ContainerItem {
  id: string;
  name: string;
  display_name: string;
  group: string;
  ignore: boolean;
  image: string;
  status: string;
  health: string | null;
  exit_code: number | null;
  started_at: string | null;
  created_at: string | null;
  health_url: string | null;
  github_repo: string | null;
  custom_url?: string | null;
  label_custom_url?: string | null;
  label_display_name?: string;
  label_group?: string;
  has_override?: boolean;
  override_custom_url?: string | null;
  override_display_name?: string | null;
  override_group_name?: string | null;
  ports: ContainerPort[];
  labels: Record<string, string>;
  github_sync?: ContainerGitHubSync | null;
}

export interface ServiceConfigResponse {
  container_name: string;
  custom_url: string | null;
  display_name: string | null;
  group_name: string | null;
  has_override: boolean;
  updated_at: string | null;
}

export interface ContainerInspect extends ContainerItem {
  env: Array<{ key: string; value: string; masked: boolean }>;
  mounts: Array<{ type: string; source: string; destination: string; rw: boolean }>;
  networks: string[];
  restart_policy: string;
  network_mode: string | null;
  cmd: string[];
}

export interface ContainersResponse {
  docker_available: boolean;
  error: string | null;
  containers: ContainerItem[];
}

export interface PortMapEntry {
  port: number;
  protocol: string;
  bind_ip: string;
  source: "docker" | "host";
  service_name: string;
  container_name: string | null;
  container_port?: string;
  group: string;
  pid: number | null;
  url: string | null;
  custom_url?: string | null;
}

export interface PortMapResponse {
  lan_ip: string;
  docker_available: boolean;
  total: number;
  ports: PortMapEntry[];
}

export interface MonitorItem {
  id: number;
  name: string;
  group_name: string;
  check_type: "http" | "tcp";
  target_url: string;
  expected_status: number;
  interval_sec: number;
  timeout_sec: number;
  notify_connection_id: number | null;
  last_status: "up" | "down" | "unknown";
  last_latency_ms: number | null;
  last_checked_at: string | null;
  enabled: boolean;
}

export type ConnectionProvider =
  | "github"
  | "telegram"
  | "discord"
  | "hermes_webhook"
  | "generic_http"
  | "database"
  | "ssh"
  | "rclone_remote"
  | "custom_secret";

export type TaskActionType = "shell" | "http" | "docker" | "ssh" | "db_backup" | "pipeline";

export interface VaultBindingItem {
  connection_id: number;
  prefix?: string;
}

export interface BackupDestinationConfig {
  type: "local" | "rclone" | "sftp" | "notifier_file";
  path?: string;
  connection_id?: number | null;
  remote_path?: string;
  use_rsync?: boolean;
  max_size_mb?: number;
}

export interface PipelineStepConfig {
  name: string;
  action_type: Exclude<TaskActionType, "pipeline">;
  continue_on_error?: boolean;
  action_config: Record<string, unknown>;
}

export interface ConnectionItem {
  id: number;
  name: string;
  provider: ConnectionProvider;
  configured: boolean;
  masked_config: Record<string, string>;
  created_at: string;
  updated_at: string;
}

export interface TaskItem {
  id: number;
  name: string;
  description: string;
  action_type: TaskActionType;
  action_config: Record<string, unknown>;
  trigger_type: "manual" | "cron" | "webhook" | "system_event";
  trigger_config: Record<string, unknown>;
  notifier_connection_ids: number[];
  notify_on: "always" | "fail_only" | "never";
  allow_agent: boolean;
  requires_approval: boolean;
  enabled: boolean;
  created_at: string;
  updated_at: string;
  webhook_token_once?: string | null;
}

export interface BackupArtifactItem {
  id: number;
  task_id: number | null;
  task_run_id: number | null;
  task_name: string;
  db_engine: string;
  database_name: string;
  filename: string;
  destination_type: "local" | "rclone" | "sftp" | "notifier_file" | string;
  destination_label: string;
  storage_path: string;
  size_bytes: number;
  sha256: string;
  status: "available" | "pruned" | "deleted" | "failed" | string;
  downloadable: boolean;
  created_at: string;
}

export interface TaskTemplateItem {
  id: string;
  name: string;
  category: string;
  description: string;
  action_type: TaskActionType;
  action_config: Record<string, unknown>;
  trigger_type: "manual" | "cron" | "webhook" | "system_event";
  trigger_config: Record<string, unknown>;
  recommended_providers: string[];
}

export interface RuntimeToolInfo {
  name: string;
  available: boolean;
  path: string | null;
  purpose: string;
}

export interface RuntimeToolsResponse {
  backup_dir: string;
  tools: RuntimeToolInfo[];
}

export interface TaskRunItem {
  id: number;
  task_id: number | null;
  action_label: string;
  triggered_by: "user" | "cron" | "webhook" | "hermes_agent" | "system_event";
  status: "running" | "success" | "failed" | "timeout" | "cancelled";
  exit_code: number | null;
  output_tail: string;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
}

export interface GitHubWebhookSummary {
  event: string;
  status: string;
  deploy_status?: string | null;
  branch?: string | null;
  commit_sha?: string | null;
  commit_message?: string | null;
  pusher?: string | null;
  run_id?: number | null;
  action_label?: string | null;
  exit_code?: number | null;
  duration_ms?: number | null;
  reason?: string | null;
  received_at?: string | null;
  finished_at?: string | null;
}

export interface GitHubRepoItem {
  id: number;
  full_name: string;
  local_path: string | null;
  linked_container: string | null;
  branch: string;
  connection_id: number;
  webhook_configured: boolean;
  deploy_task_id: number | null;
  last_local_sha: string | null;
  last_remote_sha: string | null;
  behind_count: number;
  last_action_status: string | null;
  last_synced_at: string | null;
  last_webhook?: GitHubWebhookSummary | null;
}

export interface GitHubRepoActivityResponse {
  repo_id: number;
  full_name: string;
  branch: string;
  deploy_task_id: number | null;
  last_webhook: GitHubWebhookSummary | null;
  deploys: TaskRunItem[];
  workflow_runs: GitHubWorkflowRun[];
  actions_error: string | null;
}

export interface GitHubIssueItem {
  number: number;
  title: string;
  state: string;
  html_url: string;
  user: string;
  labels: string[];
  created_at: string;
  updated_at: string;
}

export interface GitHubWorkflowRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  head_branch: string;
  head_sha: string;
  html_url: string;
  created_at: string;
}

export interface ApiKeyItem {
  id: number;
  name: string;
  key_prefix: string;
  scopes: string[];
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
  plaintext_key?: string;
}

export interface ApprovalItem {
  id: number;
  requested_by: string;
  action_type: string;
  payload: Record<string, unknown>;
  reason: string;
  status: "pending" | "approved" | "rejected" | "expired";
  created_at: string;
  resolved_at: string | null;
}

export interface OverviewResponse {
  lan_ip: string;
  timezone: string;
  metrics: HostMetrics;
  docker_available: boolean;
  docker_error: string | null;
  containers: {
    total: number;
    running: number;
    issues: ContainerItem[];
    items: ContainerItem[];
  };
  monitors: {
    total: number;
    up: number;
    down: number;
    down_items: MonitorItem[];
  };
  github: {
    total_repos: number;
    behind_count: number;
    behind_repos: Array<{
      id: number;
      full_name: string;
      branch: string;
      linked_container: string | null;
      behind_count: number;
      last_action_status: string | null;
    }>;
  };
  pending_approvals: ApprovalItem[];
  recent_runs: TaskRunItem[];
}

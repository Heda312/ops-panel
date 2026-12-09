"""Pydantic request and response DTO schemas for Ops Panel API."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.models.tables import (
    ActionType,
    ApprovalStatus,
    CheckType,
    ConnectionProvider,
    MonitorStatus,
    NotifyOn,
    RunStatus,
    TriggeredBy,
    TriggerType,
)

VALID_API_SCOPES = (
    "read",
    "run_task",
    "docker_control",
    "github_sync",
    "manage_issues",
)


# --- Auth ---
class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=8, max_length=256)


class UserPublic(BaseModel):
    id: int
    username: str
    created_at: datetime
    last_login_at: datetime | None


# --- Monitors ---
class MonitorCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    group_name: str = Field(default="General", max_length=80)
    check_type: CheckType = CheckType.http
    target_url: str = Field(min_length=1, max_length=512)
    expected_status: int = Field(default=200, ge=100, le=599)
    interval_sec: int = Field(default=30, ge=5, le=86400)
    timeout_sec: int = Field(default=5, ge=1, le=60)
    notify_connection_id: int | None = None
    enabled: bool = True


class MonitorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    group_name: str | None = Field(default=None, max_length=80)
    check_type: CheckType | None = None
    target_url: str | None = Field(default=None, min_length=1, max_length=512)
    expected_status: int | None = Field(default=None, ge=100, le=599)
    interval_sec: int | None = Field(default=None, ge=5, le=86400)
    timeout_sec: int | None = Field(default=None, ge=1, le=60)
    notify_connection_id: int | None = None
    enabled: bool | None = None


class MonitorPublic(BaseModel):
    id: int
    name: str
    group_name: str
    check_type: CheckType
    target_url: str
    expected_status: int
    interval_sec: int
    timeout_sec: int
    notify_connection_id: int | None
    last_status: MonitorStatus
    last_latency_ms: int | None
    last_checked_at: datetime | None
    enabled: bool


# --- Connections Vault ---
class ConnectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    provider: ConnectionProvider
    config: dict[str, Any] = Field(default_factory=dict)


class ConnectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    provider: ConnectionProvider | None = None
    config: dict[str, Any] | None = None


class ConnectionPublic(BaseModel):
    id: int
    name: str
    provider: ConnectionProvider
    configured: bool = True
    masked_config: dict[str, str]
    created_at: datetime
    updated_at: datetime


class ConnectionTestResult(BaseModel):
    ok: bool
    message: str
    latency_ms: int | None = None


# --- Tasks & Task Runs ---
class TaskCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=500)
    action_type: ActionType
    action_config: dict[str, Any]
    trigger_type: TriggerType = TriggerType.manual
    trigger_config: dict[str, Any] = Field(default_factory=dict)
    notifier_connection_ids: list[int] = Field(default_factory=list)
    notify_on: NotifyOn = NotifyOn.fail_only
    allow_agent: bool = False
    requires_approval: bool = False
    enabled: bool = True


class TaskUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    action_type: ActionType | None = None
    action_config: dict[str, Any] | None = None
    trigger_type: TriggerType | None = None
    trigger_config: dict[str, Any] | None = None
    notifier_connection_ids: list[int] | None = None
    notify_on: NotifyOn | None = None
    allow_agent: bool | None = None
    requires_approval: bool | None = None
    enabled: bool | None = None
    rotate_webhook_token: bool = False


class TaskPublic(BaseModel):
    id: int
    name: str
    description: str
    action_type: ActionType
    action_config: dict[str, Any]
    trigger_type: TriggerType
    trigger_config: dict[str, Any]
    notifier_connection_ids: list[int]
    notify_on: NotifyOn
    allow_agent: bool
    requires_approval: bool
    enabled: bool
    created_at: datetime
    updated_at: datetime
    webhook_token_once: str | None = None


class TaskTestRunRequest(BaseModel):
    name: str = Field(default="Test Run", max_length=120)
    action_type: ActionType
    action_config: dict[str, Any]


class TaskRunPublic(BaseModel):
    id: int
    task_id: int | None
    action_label: str
    triggered_by: TriggeredBy
    status: RunStatus
    exit_code: int | None
    output_tail: str
    started_at: datetime
    finished_at: datetime | None
    duration_ms: int | None


# --- GitHub Ops ---
class GitHubRepoCreate(BaseModel):
    full_name: str = Field(min_length=3, max_length=200)
    local_path: str | None = Field(default=None, max_length=512)
    linked_container: str | None = Field(default=None, max_length=128)
    branch: str = Field(default="main", max_length=128)
    connection_id: int
    webhook_secret: str | None = None
    deploy_task_id: int | None = None


class GitHubRepoUpdate(BaseModel):
    full_name: str | None = Field(default=None, min_length=3, max_length=200)
    local_path: str | None = None
    linked_container: str | None = None
    branch: str | None = None
    connection_id: int | None = None
    webhook_secret: str | None = None
    deploy_task_id: int | None = None


class GitHubRepoPublic(BaseModel):
    id: int
    full_name: str
    local_path: str | None
    linked_container: str | None
    branch: str
    connection_id: int
    webhook_configured: bool
    deploy_task_id: int | None
    last_local_sha: str | None
    last_remote_sha: str | None
    behind_count: int
    last_action_status: str | None
    last_synced_at: datetime | None
    last_webhook: dict[str, Any] | None = None


class GitHubIssueCreate(BaseModel):
    title: str = Field(min_length=1, max_length=256)
    body: str = Field(default="")
    labels: list[str] = Field(default_factory=list)


class GitHubIssuePatch(BaseModel):
    issue_number: int | None = None
    state: Literal["open", "closed"] = "closed"
    title: str | None = None
    body: str | None = None


class GitHubActionsRerunRequest(BaseModel):
    run_id: int | None = None
    workflow_id: str | None = None
    ref: str | None = None


# --- API Keys ---
class ApiKeyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    scopes: list[str] = Field(default_factory=lambda: ["read"])


class ApiKeyUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    scopes: list[str] | None = None
    is_active: bool | None = None


class ApiKeyPublic(BaseModel):
    id: int
    name: str
    key_prefix: str
    scopes: list[str]
    is_active: bool
    last_used_at: datetime | None
    created_at: datetime


class ApiKeyCreated(ApiKeyPublic):
    plaintext_key: str


# --- Approvals ---
class ApprovalPublic(BaseModel):
    id: int
    requested_by: str
    action_type: str
    payload: dict[str, Any]
    reason: str
    status: ApprovalStatus
    created_at: datetime
    resolved_at: datetime | None


class AgentTaskRunRequest(BaseModel):
    reason: str = Field(default="", max_length=500)


class AgentContainerActionRequest(BaseModel):
    reason: str = Field(default="", max_length=500)


# --- Service Config Overrides ---
class ServiceConfigUpdate(BaseModel):
    custom_url: str | None = Field(default=None, max_length=512)
    display_name: str | None = Field(default=None, max_length=120)
    group_name: str | None = Field(default=None, max_length=80)


class ServiceConfigPublic(BaseModel):
    container_name: str
    custom_url: str | None = None
    display_name: str | None = None
    group_name: str | None = None
    has_override: bool = False
    updated_at: datetime | None = None


# --- Backup Artifacts, Templates & Runtime Tools ---
class BackupArtifactPublic(BaseModel):
    id: int
    task_id: int | None
    task_run_id: int | None
    task_name: str
    db_engine: str
    database_name: str
    filename: str
    destination_type: str
    destination_label: str
    storage_path: str
    size_bytes: int
    sha256: str
    status: str
    downloadable: bool = False
    created_at: datetime


class TaskTemplatePublic(BaseModel):
    id: str
    name: str
    category: str
    description: str
    action_type: ActionType
    action_config: dict[str, Any]
    trigger_type: TriggerType
    trigger_config: dict[str, Any]
    recommended_providers: list[str] = Field(default_factory=list)


class RuntimeToolInfo(BaseModel):
    name: str
    available: bool
    path: str | None = None
    purpose: str


class RuntimeToolsResponse(BaseModel):
    backup_dir: str
    tools: list[RuntimeToolInfo]

"""SQLModel table definitions matching PRD Section 3 (8 SQLite WAL tables)."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any

from sqlalchemy import JSON, Column, ForeignKey, Integer
from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    """Return current timezone-aware UTC timestamp."""
    return datetime.now(timezone.utc)


class ConnectionProvider(str, Enum):
    github = "github"
    telegram = "telegram"
    discord = "discord"
    hermes_webhook = "hermes_webhook"
    generic_http = "generic_http"
    database = "database"
    ssh = "ssh"
    rclone_remote = "rclone_remote"
    custom_secret = "custom_secret"


class CheckType(str, Enum):
    http = "http"
    tcp = "tcp"


class MonitorStatus(str, Enum):
    up = "up"
    down = "down"
    unknown = "unknown"


class ActionType(str, Enum):
    shell = "shell"
    http = "http"
    docker = "docker"
    ssh = "ssh"
    db_backup = "db_backup"
    pipeline = "pipeline"


class TriggerType(str, Enum):
    manual = "manual"
    cron = "cron"
    webhook = "webhook"
    system_event = "system_event"


class NotifyOn(str, Enum):
    always = "always"
    fail_only = "fail_only"
    never = "never"


class TriggeredBy(str, Enum):
    user = "user"
    cron = "cron"
    webhook = "webhook"
    hermes_agent = "hermes_agent"
    system_event = "system_event"


class RunStatus(str, Enum):
    running = "running"
    success = "success"
    failed = "failed"
    timeout = "timeout"
    cancelled = "cancelled"


class ApprovalStatus(str, Enum):
    pending = "pending"
    approved = "approved"
    rejected = "rejected"
    expired = "expired"


class User(SQLModel, table=True):
    """Primary owner account authenticated via Argon2id + HttpOnly session cookie."""

    __tablename__ = "users"

    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(index=True, unique=True, max_length=64)
    password_hash: str
    created_at: datetime = Field(default_factory=utcnow)
    last_login_at: datetime | None = Field(default=None)


class ApiKey(SQLModel, table=True):
    """Scoped API keys for Hermes Agent and external automation clients."""

    __tablename__ = "api_keys"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120)
    key_prefix: str = Field(max_length=16)
    key_hash: str = Field(index=True, unique=True, max_length=64)
    scopes: list[str] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    is_active: bool = Field(default=True)
    last_used_at: datetime | None = Field(default=None)
    created_at: datetime = Field(default_factory=utcnow)


class Connection(SQLModel, table=True):
    """Encrypted Connections Vault storing provider credentials as Fernet ciphertext."""

    __tablename__ = "connections"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120)
    provider: ConnectionProvider
    config_encrypted: str
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class Monitor(SQLModel, table=True):
    """Manual LAN / HTTP / TCP health check targets."""

    __tablename__ = "monitors"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120)
    group_name: str = Field(default="General", max_length=80)
    check_type: CheckType = Field(default=CheckType.http)
    target_url: str = Field(max_length=512)
    expected_status: int = Field(default=200)
    interval_sec: int = Field(default=30, ge=5, le=86400)
    timeout_sec: int = Field(default=5, ge=1, le=60)
    notify_connection_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("connections.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    last_status: MonitorStatus = Field(default=MonitorStatus.unknown)
    last_latency_ms: int | None = Field(default=None)
    last_checked_at: datetime | None = Field(default=None)
    enabled: bool = Field(default=True)


class Task(SQLModel, table=True):
    """Dynamic Task Engine definitions persisted in SQLite and hot-reloaded in APScheduler."""

    __tablename__ = "tasks"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120)
    description: str = Field(default="", max_length=500)
    action_type: ActionType
    action_config: dict[str, Any] = Field(
        default_factory=dict,
        sa_column=Column(JSON, nullable=False),
    )
    trigger_type: TriggerType = Field(default=TriggerType.manual)
    trigger_config: dict[str, Any] = Field(
        default_factory=dict,
        sa_column=Column(JSON, nullable=False),
    )
    notifier_connection_ids: list[int] = Field(
        default_factory=list,
        sa_column=Column(JSON, nullable=False),
    )
    notify_on: NotifyOn = Field(default=NotifyOn.fail_only)
    allow_agent: bool = Field(default=False)
    requires_approval: bool = Field(default=False)
    enabled: bool = Field(default=True)
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)


class GitHubRepo(SQLModel, table=True):
    """Mapping of GitHub repositories to local directories, containers, and deploy tasks."""

    __tablename__ = "github_repos"

    id: int | None = Field(default=None, primary_key=True)
    full_name: str = Field(index=True, unique=True, max_length=200)
    local_path: str | None = Field(default=None, max_length=512)
    linked_container: str | None = Field(default=None, max_length=128)
    branch: str = Field(default="main", max_length=128)
    connection_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("connections.id", ondelete="RESTRICT"),
            nullable=False,
        ),
    )
    webhook_secret_encrypted: str | None = Field(default=None)
    deploy_task_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("tasks.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    last_local_sha: str | None = Field(default=None, max_length=64)
    last_remote_sha: str | None = Field(default=None, max_length=64)
    behind_count: int = Field(default=0)
    last_action_status: str | None = Field(default=None, max_length=64)
    last_synced_at: datetime | None = Field(default=None)
    last_webhook_json: dict[str, Any] | None = Field(
        default=None,
        sa_column=Column(JSON, nullable=True),
    )


class TaskRun(SQLModel, table=True):
    """Execution history and audit log (output_tail capped at 10 KB)."""

    __tablename__ = "task_runs"

    id: int | None = Field(default=None, primary_key=True)
    task_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("tasks.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    action_label: str = Field(max_length=200)
    triggered_by: TriggeredBy
    status: RunStatus = Field(default=RunStatus.running)
    exit_code: int | None = Field(default=None)
    output_tail: str = Field(default="")
    started_at: datetime = Field(default_factory=utcnow)
    finished_at: datetime | None = Field(default=None)
    duration_ms: int | None = Field(default=None)


class ApprovalRequest(SQLModel, table=True):
    """Tier 3 safety gate queue for sensitive or destructive AI agent actions."""

    __tablename__ = "approval_requests"

    id: int | None = Field(default=None, primary_key=True)
    requested_by: str = Field(max_length=120)
    action_type: str = Field(max_length=64)
    payload: dict[str, Any] = Field(
        default_factory=dict,
        sa_column=Column(JSON, nullable=False),
    )
    reason: str = Field(default="", max_length=500)
    status: ApprovalStatus = Field(default=ApprovalStatus.pending)
    created_at: datetime = Field(default_factory=utcnow)
    resolved_at: datetime | None = Field(default=None)


class ServiceConfig(SQLModel, table=True):
    """Per-container UI overrides for custom website domain URL, display name, and group."""

    __tablename__ = "service_configs"

    id: int | None = Field(default=None, primary_key=True)
    container_name: str = Field(index=True, unique=True, max_length=128)
    custom_url: str | None = Field(default=None, max_length=512)
    display_name: str | None = Field(default=None, max_length=120)
    group_name: str | None = Field(default=None, max_length=80)
    updated_at: datetime = Field(default_factory=utcnow)


class BackupArtifact(SQLModel, table=True):
    """Metadata catalog of database/file backups produced by Dynamic Tasks."""

    __tablename__ = "backup_artifacts"

    id: int | None = Field(default=None, primary_key=True)
    task_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("tasks.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    task_run_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("task_runs.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    task_name: str = Field(default="", max_length=120)
    db_engine: str = Field(default="unknown", max_length=32)
    database_name: str = Field(default="", max_length=256)
    filename: str = Field(max_length=256)
    destination_type: str = Field(default="local", max_length=32)
    destination_label: str = Field(default="", max_length=256)
    storage_path: str = Field(default="", max_length=1024)
    size_bytes: int = Field(default=0)
    sha256: str = Field(default="", max_length=64)
    status: str = Field(default="available", max_length=32)
    created_at: datetime = Field(default_factory=utcnow)

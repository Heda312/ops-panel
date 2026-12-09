"""Application configuration loaded from environment variables."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings for Ops Panel backend."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    tz: str = "Asia/Jakarta"
    panel_port: int = 8090
    lan_ip: str = "auto"

    docker_host: str = "tcp://127.0.0.1:2375"
    host_proc: str = "/proc"
    host_sys: str = "/sys"

    database_url: str = "sqlite+aiosqlite:///./data/panel.db"
    deploy_log_dir: str = ""
    backup_dir: str = ""

    vault_master_key: str = ""
    session_secret: str = ""
    admin_username: str = "admin"
    admin_password: str = "changeme123"

    session_max_age_seconds: int = 60 * 60 * 24 * 7  # 7 days
    cookie_secure: bool = False
    login_rate_limit_max: int = 5
    login_rate_limit_window_sec: int = 60

    disk_alert_threshold_pct: float = 85.0
    github_sync_interval_min: int = 7

    static_dir: str = str(Path(__file__).resolve().parents[2] / "frontend" / "dist")
    scripts_dir: str = str(Path(__file__).resolve().parents[2] / "scripts")


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()


def ensure_data_dir(database_url: str) -> None:
    """Ensure parent directory exists for SQLite file URLs."""
    prefix = "sqlite+aiosqlite:///"
    if not database_url.startswith(prefix):
        return
    raw_path = database_url[len(prefix) :]
    if raw_path == ":memory:" or raw_path.startswith("file:"):
        return
    # On POSIX sqlite+aiosqlite:////data/panel.db -> /data/panel.db
    db_path = Path(raw_path)
    if db_path.parent and str(db_path.parent) not in ("", "."):
        os.makedirs(db_path.parent, exist_ok=True)


def resolve_deploy_log_dir(settings: Settings | None = None) -> Path:
    """Resolve the shared deploy-logs directory next to the SQLite database (or explicit override)."""
    cfg = settings or get_settings()
    if cfg.deploy_log_dir.strip():
        return Path(cfg.deploy_log_dir.strip())

    prefix = "sqlite+aiosqlite:///"
    if cfg.database_url.startswith(prefix):
        raw_path = cfg.database_url[len(prefix) :]
        if raw_path != ":memory:" and not raw_path.startswith("file:"):
            return Path(raw_path).parent / "deploy-logs"
    return Path("./data/deploy-logs")


def ensure_deploy_log_dir(settings: Settings | None = None) -> Path:
    """Create the shared deploy-logs directory and make it writable by the host deploy gate user."""
    log_dir = resolve_deploy_log_dir(settings)
    try:
        log_dir.mkdir(parents=True, exist_ok=True)
        # Allow host deploy gate user (non-root) to write handoff logs into ./data/deploy-logs
        if os.name != "nt":
            try:
                os.chmod(log_dir, 0o1777)
            except OSError:
                pass
    except OSError:
        pass
    return log_dir


def resolve_backup_dir(settings: Settings | None = None) -> Path:
    """Resolve the local backup root directory (explicit BACKUP_DIR or sibling of DB dir)."""
    cfg = settings or get_settings()
    if cfg.backup_dir.strip():
        return Path(cfg.backup_dir.strip())

    prefix = "sqlite+aiosqlite:///"
    if cfg.database_url.startswith(prefix):
        raw_path = cfg.database_url[len(prefix) :]
        if raw_path != ":memory:" and not raw_path.startswith("file:"):
            return Path(raw_path).parent / "backups"
    return Path("./backups")


def ensure_backup_dir(settings: Settings | None = None) -> Path:
    """Ensure the local backup storage directory exists."""
    bdir = resolve_backup_dir(settings)
    try:
        bdir.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return bdir

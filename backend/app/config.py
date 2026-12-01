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
    lan_ip: str = "192.168.1.6"

    docker_host: str = "tcp://127.0.0.1:2375"
    host_proc: str = "/proc"
    host_sys: str = "/sys"

    database_url: str = "sqlite+aiosqlite:///./data/panel.db"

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

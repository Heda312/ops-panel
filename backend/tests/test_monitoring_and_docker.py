"""Tests for Milestone 1: Auth, SQLite WAL, Host Metrics, Docker env masking, Ports, Monitors."""

from __future__ import annotations

import os

import psutil
import pytest
from httpx import AsyncClient
from sqlalchemy import text

from app.database import get_engine
from app.services.docker_client import classify_log_level, mask_env_list
from app.services.host_metrics import host_metrics_collector


@pytest.mark.asyncio
async def test_sqlite_wal_and_foreign_keys(test_client: AsyncClient) -> None:
    """Database engine initializes with WAL journaling and foreign keys enabled."""
    engine = get_engine()
    async with engine.connect() as conn:
        journal = (await conn.execute(text("PRAGMA journal_mode;"))).scalar()
        fk = (await conn.execute(text("PRAGMA foreign_keys;"))).scalar()
    assert str(journal).lower() == "wal"
    assert fk == 1


@pytest.mark.asyncio
async def test_auth_protection_and_login_rate_limit(test_client: AsyncClient) -> None:
    """Unauthenticated requests are blocked; login rate limits after 5 failed attempts."""
    unauth = await test_client.get("/api/auth/me")
    assert unauth.status_code == 401

    unauth_metrics = await test_client.get("/api/system/metrics")
    assert unauth_metrics.status_code == 401

    for _ in range(5):
        bad = await test_client.post(
            "/api/auth/login",
            json={"username": "admin", "password": "wrong-password"},
        )
        assert bad.status_code == 401

    throttled = await test_client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "wrong-password"},
    )
    assert throttled.status_code == 429


@pytest.mark.asyncio
async def test_login_cookie_flags_and_logout(test_client: AsyncClient) -> None:
    """Valid login sets HttpOnly SameSite=Lax cookie and unlocks protected routes."""
    res = await test_client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "supersecretpass123"},
    )
    assert res.status_code == 200
    set_cookie = res.headers.get("set-cookie", "").lower()
    assert "httponly" in set_cookie
    assert "samesite=lax" in set_cookie

    me = await test_client.get("/api/auth/me")
    assert me.status_code == 200
    assert me.json()["username"] == "admin"

    out = await test_client.post("/api/auth/logout")
    assert out.status_code == 200


@pytest.mark.asyncio
async def test_host_metrics_and_procfs_binding(authed_client: AsyncClient) -> None:
    """Host metrics endpoint returns telemetry and binds psutil.PROCFS_PATH to HOST_PROC."""
    expected_proc = os.getenv("HOST_PROC", "/proc")
    snap = host_metrics_collector.collect()
    assert psutil.PROCFS_PATH == expected_proc
    assert "cpu_pct" in snap
    assert "ram_pct" in snap
    assert "disk_pct" in snap

    res = await authed_client.get("/api/system/metrics")
    assert res.status_code == 200
    body = res.json()
    assert body["cpu_count"] >= 1


def test_container_env_masking_and_log_classifier() -> None:
    """Sensitive container env keys are masked while safe keys remain visible."""
    masked = mask_env_list(
        [
            "APP_ENV=production",
            "OPENAI_API_KEY=sk-1234567890",
            "DB_PASSWORD=topsecret",
            "WEBHOOK_SECRET=whsec_999",
            "GITHUB_TOKEN=ghp_abc",
            "ADMIN_PWD=hello",
            "CLOUD_CREDENTIAL=xyz",
        ]
    )
    by_key = {item["key"]: item for item in masked}
    assert by_key["APP_ENV"]["masked"] is False
    assert by_key["APP_ENV"]["value"] == "production"
    for secret_key in (
        "OPENAI_API_KEY",
        "DB_PASSWORD",
        "WEBHOOK_SECRET",
        "GITHUB_TOKEN",
        "ADMIN_PWD",
        "CLOUD_CREDENTIAL",
    ):
        assert by_key[secret_key]["masked"] is True
        assert by_key[secret_key]["value"] == "••••••••"

    assert classify_log_level("2026-12-01 ERROR connection refused") == "error"
    assert classify_log_level("2026-12-01 WARN slow query") == "warn"
    assert classify_log_level("2026-12-01 INFO server started") == "info"


@pytest.mark.asyncio
async def test_containers_graceful_degradation_and_ports(authed_client: AsyncClient) -> None:
    """Docker list and port map endpoints respond gracefully even when proxy is offline."""
    c_res = await authed_client.get("/api/containers")
    assert c_res.status_code == 200
    c_body = c_res.json()
    assert "docker_available" in c_body
    assert isinstance(c_body["containers"], list)

    p_res = await authed_client.get("/api/system/ports")
    assert p_res.status_code == 200
    p_body = p_res.json()
    assert p_body["lan_ip"] == "192.168.1.6"
    assert isinstance(p_body["ports"], list)


@pytest.mark.asyncio
async def test_monitor_crud(authed_client: AsyncClient) -> None:
    """LAN monitor CRUD persists in SQLite and supports update and deletion."""
    created = await authed_client.post(
        "/api/monitors",
        json={
            "name": "Local Postgres TCP",
            "group_name": "DB",
            "check_type": "tcp",
            "target_url": "127.0.0.1:1",
            "expected_status": 200,
            "interval_sec": 60,
            "timeout_sec": 1,
            "notify_connection_id": None,
            "enabled": False,
        },
    )
    assert created.status_code == 201
    mon_id = created.json()["id"]

    listed = await authed_client.get("/api/monitors")
    assert listed.status_code == 200
    assert any(m["id"] == mon_id for m in listed.json())

    updated = await authed_client.put(
        f"/api/monitors/{mon_id}",
        json={"name": "Updated Monitor", "group_name": "Core"},
    )
    assert updated.status_code == 200
    assert updated.json()["name"] == "Updated Monitor"

    deleted = await authed_client.delete(f"/api/monitors/{mon_id}")
    assert deleted.status_code == 200

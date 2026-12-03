"""Tests for Milestone 1: Auth, SQLite WAL, Host Metrics, Docker env masking, Ports, Monitors."""

from __future__ import annotations

import os
from pathlib import Path

import psutil
import pytest
from docker.errors import APIError
from httpx import AsyncClient
from sqlalchemy import text

from app.config import Settings
from app.database import get_engine
from app.services.docker_client import _serialize_container, classify_log_level, mask_env_list
from app.services.host_metrics import HostMetricsCollector, host_metrics_collector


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
    assert isinstance(p_body["lan_ip"], str) and len(p_body["lan_ip"]) > 0
    assert p_body["lan_ip"] != "auto"
    assert isinstance(p_body["ports"], list)

    health_res = await authed_client.get("/api/health")
    assert health_res.status_code == 200
    health_body = health_res.json()
    assert health_body["status"] == "ok"
    assert health_body["boot_id"]
    assert health_body["build_id"]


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


def test_cpu_temp_prioritizes_coretemp_and_x86_pkg_over_acpitz(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CPU temp prioritizes hwmon coretemp package, then x86_pkg_temp, and falls back to acpitz."""
    collector = HostMetricsCollector()
    monkeypatch.setenv("HOST_SYS", str(tmp_path))

    thermal = tmp_path / "class" / "thermal"
    (thermal / "thermal_zone0").mkdir(parents=True)
    (thermal / "thermal_zone0" / "type").write_text("acpitz\n", encoding="utf-8")
    (thermal / "thermal_zone0" / "temp").write_text("27800\n", encoding="utf-8")

    # Case C: Only acpitz exists -> fallback returns 27.8
    assert collector._read_cpu_temp_c() == 27.8

    # Case B: x86_pkg_temp exists alongside acpitz -> prefers 44.0
    (thermal / "thermal_zone2").mkdir(parents=True)
    (thermal / "thermal_zone2" / "type").write_text("x86_pkg_temp\n", encoding="utf-8")
    (thermal / "thermal_zone2" / "temp").write_text("44000\n", encoding="utf-8")
    assert collector._read_cpu_temp_c() == 44.0

    # Case A: hwmon coretemp Package id 0 exists -> prefers 45.0 over core 47.0 and zones
    hwmon3 = tmp_path / "class" / "hwmon" / "hwmon3"
    hwmon3.mkdir(parents=True)
    (hwmon3 / "name").write_text("coretemp\n", encoding="utf-8")
    (hwmon3 / "temp1_input").write_text("45000\n", encoding="utf-8")
    (hwmon3 / "temp1_label").write_text("Package id 0\n", encoding="utf-8")
    (hwmon3 / "temp2_input").write_text("47000\n", encoding="utf-8")
    (hwmon3 / "temp2_label").write_text("Core 0\n", encoding="utf-8")
    assert collector._read_cpu_temp_c() == 45.0


def test_serialize_container_does_not_access_image_endpoint() -> None:
    """_serialize_container reads Config.Image from attrs without calling GET /images/<id>/json."""

    class FakeContainer:
        short_id = "abc12345"
        name = "web-app"
        status = "running"
        attrs = {
            "Config": {"Image": "nginx:1.27", "Labels": {"panel.name": "Web"}},
            "State": {"Status": "running"},
            "NetworkSettings": {"Ports": {}},
        }

        @property
        def image(self) -> object:
            raise APIError("403 Forbidden: IMAGES=0")

    serialized = _serialize_container(FakeContainer(), "192.168.1.6")
    assert serialized["image"] == "nginx:1.27"
    assert serialized["display_name"] == "Web"


def test_default_settings_are_generic(monkeypatch: pytest.MonkeyPatch) -> None:
    """Settings defaults admin_username to 'admin' and lan_ip to 'auto' when unset."""
    monkeypatch.delenv("ADMIN_USERNAME", raising=False)
    monkeypatch.delenv("LAN_IP", raising=False)
    settings = Settings(_env_file=None)
    assert settings.admin_username == "admin"
    assert settings.lan_ip == "auto"

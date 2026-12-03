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
from app.services.docker_client import (
    _serialize_container,
    classify_log_level,
    docker_service,
    mask_env_list,
    normalize_service_url,
)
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
    assert "no-store" in health_res.headers.get("cache-control", "")
    health_body = health_res.json()
    assert health_body["status"] == "ok"
    assert health_body["boot_id"]
    assert health_body["build_id"]
    assert "entry_script" in health_body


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


def test_normalize_service_url_and_panel_url_label() -> None:
    """Service URLs auto-prepend https://, strip root slash, and block unsafe schemes."""
    assert normalize_service_url("immich.example.com", strict=True) == "https://immich.example.com"
    assert normalize_service_url("immich.example.com/", strict=True) == "https://immich.example.com"
    assert (
        normalize_service_url("http://192.168.1.2:2283/", strict=True)
        == "http://192.168.1.2:2283"
    )
    assert (
        normalize_service_url("https://app.example.com/subpath", strict=True)
        == "https://app.example.com/subpath"
    )
    assert normalize_service_url("   ", strict=True) is None
    assert normalize_service_url("javascript:alert(1)", strict=False) is None
    assert normalize_service_url("ftp://files.local", strict=False) is None

    with pytest.raises(ValueError):
        normalize_service_url("javascript:alert(1)", strict=True)
    with pytest.raises(ValueError):
        normalize_service_url("ftp://files.local", strict=True)

    class FakeLabeledContainer:
        short_id = "def67890"
        name = "immich_server"
        status = "running"
        attrs = {
            "Config": {
                "Image": "ghcr.io/immich-app/immich-server:release",
                "Labels": {
                    "panel.name": "Immich Label",
                    "panel.group": "Photos",
                    "panel.url": "photos.example.com",
                },
            },
            "State": {"Status": "running"},
            "NetworkSettings": {"Ports": {}},
        }

    serialized = _serialize_container(FakeLabeledContainer(), "192.168.1.2")
    assert serialized["custom_url"] == "https://photos.example.com"
    assert serialized["label_custom_url"] == "https://photos.example.com"
    assert serialized["has_override"] is False


@pytest.mark.asyncio
async def test_service_config_crud_and_overrides(
    authed_client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SQLite ServiceConfig overrides apply across containers, overview, and port map."""

    async def fake_list_containers(include_ignored: bool = False) -> dict[str, object]:
        return {
            "docker_available": True,
            "error": None,
            "containers": [
                {
                    "id": "abc12345",
                    "name": "immich_server",
                    "display_name": "immich_server",
                    "group": "immich",
                    "ignore": False,
                    "image": "ghcr.io/immich-app/immich-server:release",
                    "status": "running",
                    "health": "healthy",
                    "exit_code": 0,
                    "started_at": None,
                    "created_at": None,
                    "health_url": None,
                    "github_repo": None,
                    "custom_url": "https://label.example.com",
                    "label_custom_url": "https://label.example.com",
                    "label_display_name": "immich_server",
                    "label_group": "immich",
                    "has_override": False,
                    "override_custom_url": None,
                    "override_display_name": None,
                    "override_group_name": None,
                    "ports": [
                        {
                            "host_ip": "0.0.0.0",
                            "host_port": 2283,
                            "container_port": "2283",
                            "protocol": "tcp",
                            "url": "http://192.168.1.2:2283",
                        }
                    ],
                    "labels": {},
                }
            ],
        }

    monkeypatch.setattr(docker_service, "list_containers", fake_list_containers)

    # Reject unsafe scheme
    bad_res = await authed_client.put(
        "/api/containers/immich_server/config",
        json={"custom_url": "javascript:alert(1)", "display_name": None, "group_name": None},
    )
    assert bad_res.status_code == 422

    # Save bare domain + custom display name & group
    saved = await authed_client.put(
        "/api/containers/immich_server/config",
        json={
            "custom_url": "immich.myhome.io",
            "display_name": "Immich Photos",
            "group_name": "Media",
        },
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    assert saved_body["custom_url"] == "https://immich.myhome.io"
    assert saved_body["display_name"] == "Immich Photos"
    assert saved_body["group_name"] == "Media"
    assert saved_body["has_override"] is True

    # Verify GET /api/containers applies override
    c_res = await authed_client.get("/api/containers")
    assert c_res.status_code == 200
    item = c_res.json()["containers"][0]
    assert item["custom_url"] == "https://immich.myhome.io"
    assert item["display_name"] == "Immich Photos"
    assert item["group"] == "Media"
    assert item["has_override"] is True
    assert item["ports"][0]["url"] == "http://192.168.1.2:2283"

    # Verify GET /api/system/overview applies override
    ov_res = await authed_client.get("/api/system/overview")
    assert ov_res.status_code == 200
    ov_item = ov_res.json()["containers"]["items"][0]
    assert ov_item["custom_url"] == "https://immich.myhome.io"
    assert ov_item["display_name"] == "Immich Photos"

    # Verify GET /api/system/ports includes custom_url alongside host LAN IP url
    ports_res = await authed_client.get("/api/system/ports")
    assert ports_res.status_code == 200
    port_match = next(p for p in ports_res.json()["ports"] if p["port"] == 2283)
    assert port_match["service_name"] == "Immich Photos"
    assert port_match["custom_url"] == "https://immich.myhome.io"
    assert port_match["url"].endswith(":2283")

    # Reset back to Docker label defaults via DELETE
    del_res = await authed_client.delete("/api/containers/immich_server/config")
    assert del_res.status_code == 200
    c_after = await authed_client.get("/api/containers")
    reset_item = c_after.json()["containers"][0]
    assert reset_item["custom_url"] == "https://label.example.com"
    assert reset_item["display_name"] == "immich_server"
    assert reset_item["has_override"] is False

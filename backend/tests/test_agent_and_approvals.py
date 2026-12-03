"""Tests for Milestone 3: Scoped X-API-Key, Hermes Agent 3-tier permissions, OpenAPI & Approvals."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import sys
from unittest.mock import AsyncMock, patch

import pytest
from httpx import AsyncClient
from sqlmodel import select

from app.database import get_session_factory
from app.models.tables import ApiKey


@pytest.mark.asyncio
async def test_api_key_lifecycle_sha256_and_revoke(authed_client: AsyncClient) -> None:
    """API keys show plaintext once, store only SHA-256 hash in DB, and stop working on revoke."""
    created = await authed_client.post(
        "/api/api-keys",
        json={"name": "Hermes ReadOnly", "scopes": ["read"]},
    )
    assert created.status_code == 201
    body = created.json()
    plaintext = body["plaintext_key"]
    assert len(plaintext) == 64
    assert body["key_prefix"] == plaintext[:8]

    # DB stores SHA-256 hash, never plaintext
    factory = get_session_factory()
    async with factory() as session:
        rec = (await session.exec(select(ApiKey).where(ApiKey.id == body["id"]))).first()
        assert rec is not None
        assert rec.key_hash != plaintext
        assert len(rec.key_hash) == 64

    # List API keys never exposes plaintext or hash
    listed = await authed_client.get("/api/api-keys")
    assert listed.status_code == 200
    assert plaintext not in listed.text

    # Works for Tier 1 read endpoint
    ov = await authed_client.get("/api/agent/overview", headers={"X-API-Key": plaintext})
    assert ov.status_code == 200
    ov_json = ov.json()
    assert "host" in ov_json and "containers" in ov_json and "pending_approvals" in ov_json

    # Dedicated OpenAPI schema contains only /api/agent/* endpoints and no raw shell endpoint
    spec = await authed_client.get("/api/agent/openapi.json", headers={"X-API-Key": plaintext})
    assert spec.status_code == 200
    paths = list(spec.json()["paths"].keys())
    assert all(p.startswith("/api/agent/") for p in paths)
    assert "/api/agent/overview" in paths
    assert "/api/agent/tasks/{task_id}/run" in paths

    # Instant revoke invalidates key immediately
    rev = await authed_client.delete(f"/api/api-keys/{body['id']}")
    assert rev.status_code == 200
    after_revoke = await authed_client.get("/api/agent/overview", headers={"X-API-Key": plaintext})
    assert after_revoke.status_code == 401


@pytest.mark.asyncio
async def test_agent_three_tier_permission_gate_and_approvals(
    authed_client: AsyncClient,
) -> None:
    """Enforce scope checks, allow_agent gate, and Tier 3 202 Accepted Approval Queue."""
    py = sys.executable

    # Create 3 tasks: (1) blocked, (2) Tier 2 allowed, (3) Tier 3 requires_approval
    blocked_task = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "Owner Only Script",
                "action_type": "shell",
                "action_config": {"command": f'"{py}" -c "print(\'blocked\')"', "timeout_sec": 10},
                "trigger_type": "manual",
                "allow_agent": False,
                "requires_approval": False,
            },
        )
    ).json()

    tier2_task = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "Safe Diagnostic",
                "action_type": "shell",
                "action_config": {"command": f'"{py}" -c "print(\'agent-t2-ok\')"', "timeout_sec": 10},
                "trigger_type": "manual",
                "allow_agent": True,
                "requires_approval": False,
            },
        )
    ).json()

    tier3_task = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "High Impact Maintenance",
                "action_type": "shell",
                "action_config": {"command": f'"{py}" -c "print(\'agent-t3-ok\')"', "timeout_sec": 10},
                "trigger_type": "manual",
                "allow_agent": True,
                "requires_approval": True,
            },
        )
    ).json()

    # Issue read-only key first -> cannot run tasks (403)
    ro_key = (
        await authed_client.post("/api/api-keys", json={"name": "RO", "scopes": ["read"]})
    ).json()["plaintext_key"]

    forbidden_scope = await authed_client.post(
        f"/api/agent/tasks/{tier2_task['id']}/run",
        headers={"X-API-Key": ro_key},
    )
    assert forbidden_scope.status_code == 403

    # /api/agent/tasks exposes ONLY allow_agent=true tasks
    visible = (await authed_client.get("/api/agent/tasks", headers={"X-API-Key": ro_key})).json()
    visible_ids = {t["id"] for t in visible}
    assert blocked_task["id"] not in visible_ids
    assert tier2_task["id"] in visible_ids
    assert tier3_task["id"] in visible_ids

    # Issue agent key with read + run_task + docker_control
    agent_key = (
        await authed_client.post(
            "/api/api-keys",
            json={"name": "Hermes Agent", "scopes": ["read", "run_task", "docker_control"]},
        )
    ).json()["plaintext_key"]

    # Blocked task (allow_agent=false) -> 403 Forbidden
    blocked_attempt = await authed_client.post(
        f"/api/agent/tasks/{blocked_task['id']}/run",
        headers={"X-API-Key": agent_key},
    )
    assert blocked_attempt.status_code == 403

    # Tier 2 allowed task -> 200 OK & logged as hermes_agent
    t2_res = await authed_client.post(
        f"/api/agent/tasks/{tier2_task['id']}/run",
        headers={"X-API-Key": agent_key},
    )
    assert t2_res.status_code == 200
    assert t2_res.json()["triggered_by"] == "hermes_agent"
    t2_run_id = t2_res.json()["run_id"]
    await asyncio.sleep(0.5)

    # Tier 3 task (requires_approval=true) -> 202 Accepted + Approval Queue entry
    t3_res = await authed_client.post(
        f"/api/agent/tasks/{tier3_task['id']}/run",
        json={"reason": "Disk maintenance requested"},
        headers={"X-API-Key": agent_key},
    )
    assert t3_res.status_code == 202
    t3_body = t3_res.json()
    assert t3_body["status"] == "pending_approval"
    approval_id = t3_body["approval_id"]

    # Destructive container stop -> ALWAYS 202 Accepted Tier 3 Approval
    stop_res = await authed_client.post(
        "/api/agent/containers/demo-app/stop",
        json={"reason": "Memory spike containment"},
        headers={"X-API-Key": agent_key},
    )
    assert stop_res.status_code == 202
    stop_approval_id = stop_res.json()["approval_id"]

    # Owner approves Tier 3 task -> executes with triggered_by=hermes_agent
    approved = await authed_client.post(f"/api/approvals/{approval_id}/approve")
    assert approved.status_code == 200
    assert approved.json()["approval"]["status"] == "approved"
    assert approved.json()["run_id"] is not None

    # Owner rejects container stop -> stays rejected without executing
    rejected = await authed_client.post(f"/api/approvals/{stop_approval_id}/reject")
    assert rejected.status_code == 200
    assert rejected.json()["approval"]["status"] == "rejected"
    assert rejected.json()["run_id"] is None

    # Agent can poll approval status
    poll = await authed_client.get(
        f"/api/agent/approvals/{approval_id}",
        headers={"X-API-Key": agent_key},
    )
    assert poll.status_code == 200
    assert poll.json()["status"] == "approved"

    await asyncio.sleep(0.5)
    runs = (await authed_client.get("/api/task-runs")).json()
    assert any(r["id"] == t2_run_id and r["triggered_by"] == "hermes_agent" for r in runs)


@pytest.mark.asyncio
async def test_proactive_alert_push_to_hermes_webhook(authed_client: AsyncClient) -> None:
    """Notifier dispatches HMAC-SHA256 V2 signed JSON alert with error tail to hermes_webhook."""
    await authed_client.post(
        "/api/connections",
        json={
            "name": "Hermes Incident Receiver",
            "provider": "hermes_webhook",
            "config": {"webhook_url": "http://172.30.0.2:8644/webhooks/ops-panel", "token": "hermes-sec"},
        },
    )

    from app.services.notifier import dispatch_notification

    mock_resp = AsyncMock()
    mock_resp.status_code = 200
    with patch("httpx.AsyncClient.post", new=AsyncMock(return_value=mock_resp)) as mock_post:
        delivered = await dispatch_notification(
            connection_ids=[],
            title="Container Incident: rag-worker",
            summary="Container exited with code 137",
            severity="critical",
            event="container_incident",
            error_lines=[f"ERR line {i}" for i in range(20)],
            include_hermes_webhooks=True,
        )
        assert delivered == 1
        assert mock_post.await_count == 1
        call_kwargs = mock_post.await_args.kwargs
        raw_body = call_kwargs["content"]
        assert isinstance(raw_body, bytes)
        sent_json = json.loads(raw_body.decode("utf-8"))
        assert sent_json["event"] == "container_incident"
        assert len(sent_json["error_tail_lines"]) == 15

        headers = call_kwargs["headers"]
        ts = headers["X-Webhook-Timestamp"]
        assert ts.isdigit()
        expected_sig = hmac.new(
            b"hermes-sec",
            f"{ts}.".encode("utf-8") + raw_body,
            hashlib.sha256,
        ).hexdigest()
        assert headers["X-Webhook-Signature-V2"] == expected_sig
        assert headers["Authorization"] == "Bearer hermes-sec"


@pytest.mark.asyncio
async def test_hermes_webhook_connection_test_signs_hmac_v2(authed_client: AsyncClient) -> None:
    """POST /api/connections/{id}/test signs hermes_webhook probes with Hermes HMAC V2 headers."""
    created = await authed_client.post(
        "/api/connections",
        json={
            "name": "Hermes Live Route",
            "provider": "hermes_webhook",
            "config": {
                "webhook_url": "http://172.30.0.2:8644/webhooks/ops-panel",
                "token": "route-secret-xyz",
            },
        },
    )
    assert created.status_code == 201
    conn_id = created.json()["id"]

    mock_resp = AsyncMock()
    mock_resp.status_code = 200
    fake_client = AsyncMock()
    fake_client.post = AsyncMock(return_value=mock_resp)
    fake_cm = AsyncMock()
    fake_cm.__aenter__ = AsyncMock(return_value=fake_client)
    fake_cm.__aexit__ = AsyncMock(return_value=False)

    with patch("app.services.notifier.httpx.AsyncClient", return_value=fake_cm):
        res = await authed_client.post(f"/api/connections/{conn_id}/test")
        assert res.status_code == 200
        body = res.json()
        assert body["ok"] is True

        call_kwargs = fake_client.post.await_args.kwargs
        raw_body = call_kwargs["content"]
        headers = call_kwargs["headers"]
        ts = headers["X-Webhook-Timestamp"]
        expected_sig = hmac.new(
            b"route-secret-xyz",
            f"{ts}.".encode("utf-8") + raw_body,
            hashlib.sha256,
        ).hexdigest()
        assert headers["X-Webhook-Signature-V2"] == expected_sig
        assert json.loads(raw_body.decode("utf-8"))["event"] == "connection_test"

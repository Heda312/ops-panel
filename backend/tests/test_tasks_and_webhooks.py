"""Tests for Dynamic Task Engine (shell execution, timeout kill, 10KB cap) and HMAC webhooks."""

from __future__ import annotations

import asyncio
import json
import sys

import pytest
from httpx import AsyncClient

from app.models.tables import ActionType, RunStatus, TriggeredBy
from app.security.webhooks import compute_github_signature
from app.services.task_engine import MAX_OUTPUT_TAIL_BYTES, task_engine, truncate_output_tail


@pytest.mark.asyncio
async def test_shell_task_execution_and_audit_log(authed_client: AsyncClient) -> None:
    """Shell task executes cleanly, persists stdout in task_runs, and records triggered_by."""
    py = sys.executable
    created = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Echo Check",
            "description": "Prints hello",
            "action_type": "shell",
            "action_config": {
                "command": f'"{py}" -c "print(\'ops-panel-ok\')"',
                "timeout_sec": 10,
            },
            "trigger_type": "manual",
            "trigger_config": {},
            "allow_agent": True,
            "requires_approval": False,
            "enabled": True,
        },
    )
    assert created.status_code == 201
    task_id = created.json()["id"]

    run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.user, wait=True)
    assert run.status == RunStatus.success
    assert run.exit_code == 0
    assert "ops-panel-ok" in run.output_tail

    runs = await authed_client.get("/api/task-runs")
    assert runs.status_code == 200
    assert any(r["id"] == run.id and r["triggered_by"] == "user" for r in runs.json())


@pytest.mark.asyncio
async def test_shell_task_mandatory_timeout_kill(test_client: AsyncClient) -> None:
    """Hung shell commands are terminated after timeout_sec and marked RunStatus.timeout."""
    py = sys.executable
    run = await task_engine.start_ephemeral_run(
        action_label="Timeout Test",
        action_type=ActionType.shell,
        action_config={
            "command": f'"{py}" -c "import time; time.sleep(15)"',
            "timeout_sec": 1,
        },
        triggered_by=TriggeredBy.user,
        wait=True,
    )
    assert run.status == RunStatus.timeout
    assert "[TIMEOUT]" in run.output_tail


def test_output_tail_10kb_cap() -> None:
    """Stored output_tail never exceeds 10 KB."""
    big_text = "A" * (MAX_OUTPUT_TAIL_BYTES * 3) + "TAIL_END"
    capped = truncate_output_tail(big_text)
    assert len(capped.encode("utf-8")) <= MAX_OUTPUT_TAIL_BYTES
    assert capped.endswith("TAIL_END")


@pytest.mark.asyncio
async def test_github_hmac_webhook_verification_and_deploy_trigger(
    authed_client: AsyncClient,
) -> None:
    """GitHub webhook rejects invalid HMAC with 401 and runs deploy_task_id on valid push."""
    conn_res = await authed_client.post(
        "/api/connections",
        json={"name": "GH", "provider": "github", "config": {"token": "ghp_test1234"}},
    )
    conn_id = conn_res.json()["id"]

    py = sys.executable
    task_res = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Auto Deploy",
            "action_type": "shell",
            "action_config": {"command": f'"{py}" -c "print(\'deployed\')"', "timeout_sec": 10},
            "trigger_type": "manual",
            "trigger_config": {},
        },
    )
    deploy_task_id = task_res.json()["id"]

    webhook_secret = "my-github-hmac-secret-999"
    repo_res = await authed_client.post(
        "/api/github/repos",
        json={
            "full_name": "owner/demo-app",
            "branch": "main",
            "connection_id": conn_id,
            "deploy_task_id": deploy_task_id,
            "webhook_secret": webhook_secret,
        },
    )
    assert repo_res.status_code == 201
    repo_id = repo_res.json()["id"]

    payload = json.dumps({"ref": "refs/heads/main", "after": "abcdef1234567890"}).encode("utf-8")

    # 1) Missing signature -> 401
    missing = await authed_client.post(
        f"/api/hooks/github/{repo_id}",
        content=payload,
        headers={"Content-Type": "application/json", "X-GitHub-Event": "push"},
    )
    assert missing.status_code == 401

    # 2) Invalid signature -> 401
    invalid = await authed_client.post(
        f"/api/hooks/github/{repo_id}",
        content=payload,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "push",
            "X-Hub-Signature-256": "sha256=deadbeef",
        },
    )
    assert invalid.status_code == 401

    # 3) Valid HMAC signature -> 200 and triggers deploy task with triggered_by=webhook
    sig = compute_github_signature(webhook_secret, payload)
    valid = await authed_client.post(
        f"/api/hooks/github/{repo_id}",
        content=payload,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "push",
            "X-Hub-Signature-256": sig,
        },
    )
    assert valid.status_code == 200
    body = valid.json()
    assert body["triggered"] is True
    run_id = body["run_id"]

    # Wait briefly for background deploy task to finish
    await asyncio.sleep(0.6)
    runs = (await authed_client.get("/api/task-runs")).json()
    matched = [r for r in runs if r["id"] == run_id]
    assert matched and matched[0]["triggered_by"] == "webhook"


@pytest.mark.asyncio
async def test_task_webhook_token_auth(authed_client: AsyncClient) -> None:
    """Webhook-triggered tasks issue one-time token and enforce X-Webhook-Token header."""
    py = sys.executable
    created = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Webhook Echo",
            "action_type": "shell",
            "action_config": {"command": f'"{py}" -c "print(\'hook-ok\')"', "timeout_sec": 10},
            "trigger_type": "webhook",
            "trigger_config": {},
        },
    )
    assert created.status_code == 201
    task = created.json()
    token = task["webhook_token_once"]
    assert token and token.startswith("whk_")

    # Invalid token rejected
    bad = await authed_client.post(
        f"/api/hooks/task/{task['id']}",
        headers={"X-Webhook-Token": "wrong-token"},
    )
    assert bad.status_code == 401

    # Valid token accepted
    ok = await authed_client.post(
        f"/api/hooks/task/{task['id']}",
        headers={"X-Webhook-Token": token},
    )
    assert ok.status_code == 200
    assert ok.json()["ok"] is True

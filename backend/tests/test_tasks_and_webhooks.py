"""Tests for Dynamic Task Engine (shell execution, timeout kill, 10KB cap) and HMAC webhooks."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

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


def _run_git(cwd: Path, *args: str) -> str:
    """Run a git command in a temporary test repository."""
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        check=True,
        capture_output=True,
        text=True,
    )
    return proc.stdout.strip()


def _mock_http_response(status_code: int, payload: object) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.json.return_value = payload
    resp.text = json.dumps(payload)
    return resp


@pytest.mark.asyncio
async def test_github_sync_behind_count_and_api_error_reporting(
    authed_client: AsyncClient,
    tmp_path: Path,
) -> None:
    """GitHub sync computes behind_count against local git HEAD and surfaces HTTP 4xx errors."""
    repo_dir = tmp_path / "local-repo"
    repo_dir.mkdir()
    _run_git(repo_dir, "init", "-b", "main")
    _run_git(repo_dir, "config", "user.email", "test@ops.local")
    _run_git(repo_dir, "config", "user.name", "Ops Test")
    (repo_dir / "README.md").write_text("v1\n", encoding="utf-8")
    _run_git(repo_dir, "add", "README.md")
    _run_git(repo_dir, "commit", "-m", "initial")
    local_sha = _run_git(repo_dir, "rev-parse", "HEAD")
    remote_sha = "1111222233334444555566667777888899990000"

    conn_id = (
        await authed_client.post(
            "/api/connections",
            json={"name": "GH PAT", "provider": "github", "config": {"token": "github_pat_test"}},
        )
    ).json()["id"]

    repo_id = (
        await authed_client.post(
            "/api/github/repos",
            json={
                "full_name": "heda/demo-service",
                "branch": "main",
                "local_path": str(repo_dir),
                "connection_id": conn_id,
            },
        )
    ).json()["id"]

    async def fake_get_ok(_self: object, url: str, **_kwargs: object) -> MagicMock:
        if url.endswith("/commits/main"):
            return _mock_http_response(200, {"sha": remote_sha})
        if "/compare/" in url:
            return _mock_http_response(200, {"ahead_by": 2})
        if "/actions/runs" in url:
            return _mock_http_response(200, {"workflow_runs": [{"conclusion": "success"}]})
        return _mock_http_response(404, {"message": "Not Found"})

    with patch("httpx.AsyncClient.get", new=fake_get_ok):
        sync_res = await authed_client.post(f"/api/github/repos/{repo_id}/sync")
        assert sync_res.status_code == 200
        data = sync_res.json()
        assert data["last_local_sha"] == local_sha
        assert data["last_remote_sha"] == remote_sha
        assert data["behind_count"] == 2
        assert data["last_action_status"] == "success"

    async def fake_get_401(_self: object, _url: str, **_kwargs: object) -> MagicMock:
        return _mock_http_response(401, {"message": "Bad credentials"})

    with patch("httpx.AsyncClient.get", new=fake_get_401):
        err_res = await authed_client.post(f"/api/github/repos/{repo_id}/sync")
        assert err_res.status_code == 502
        assert "401" in err_res.text
        assert "Bad credentials" in err_res.text


@pytest.mark.asyncio
async def test_github_pull_rebuild_and_webhook_fallbacks(
    authed_client: AsyncClient,
    tmp_path: Path,
) -> None:
    """Webhook push & Pull & Rebuild run real git pull and restart linked_container automatically."""
    remote_dir = tmp_path / "remote.git"
    local_dir = tmp_path / "local"
    pusher_dir = tmp_path / "pusher"
    remote_dir.mkdir()
    _run_git(remote_dir, "init", "--bare", "-b", "main")

    _run_git(tmp_path, "clone", str(remote_dir), str(pusher_dir))
    _run_git(pusher_dir, "checkout", "-B", "main")
    _run_git(pusher_dir, "config", "user.email", "test@ops.local")
    _run_git(pusher_dir, "config", "user.name", "Ops Test")
    (pusher_dir / "app.txt").write_text("release-1\n", encoding="utf-8")
    _run_git(pusher_dir, "add", "app.txt")
    _run_git(pusher_dir, "commit", "-m", "release 1")
    _run_git(pusher_dir, "push", "-u", "origin", "main")

    _run_git(tmp_path, "clone", str(remote_dir), str(local_dir))

    # Push a 2nd commit to remote so local_dir is 1 commit behind
    (pusher_dir / "app.txt").write_text("release-2\n", encoding="utf-8")
    _run_git(pusher_dir, "add", "app.txt")
    _run_git(pusher_dir, "commit", "-m", "release 2")
    _run_git(pusher_dir, "push", "origin", "main")
    latest_sha = _run_git(pusher_dir, "rev-parse", "HEAD")

    conn_id = (
        await authed_client.post(
            "/api/connections",
            json={"name": "GH Auto", "provider": "github", "config": {"token": "ghp_auto"}},
        )
    ).json()["id"]

    secret = "webhook-secret-fallback"
    repo_id = (
        await authed_client.post(
            "/api/github/repos",
            json={
                "full_name": "heda/auto-app",
                "branch": "main",
                "local_path": str(local_dir),
                "linked_container": "demo-app",
                "connection_id": conn_id,
                "webhook_secret": secret,
            },
        )
    ).json()["id"]

    # 1) Ping event with valid HMAC
    ping_body = b'{"zen":"Keep it logically awesome."}'
    ping_res = await authed_client.post(
        f"/api/hooks/github/{repo_id}",
        content=ping_body,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "ping",
            "X-Hub-Signature-256": compute_github_signature(secret, ping_body),
        },
    )
    assert ping_res.status_code == 200
    assert ping_res.json()["event"] == "ping"

    # 2) Push to non-target branch is ignored
    other_branch = json.dumps({"ref": "refs/heads/dev", "after": latest_sha}).encode("utf-8")
    ignored = await authed_client.post(
        f"/api/hooks/github/{repo_id}",
        content=other_branch,
        headers={
            "Content-Type": "application/json",
            "X-GitHub-Event": "push",
            "X-Hub-Signature-256": compute_github_signature(secret, other_branch),
        },
    )
    assert ignored.status_code == 200
    assert ignored.json()["ignored"] is True

    # 3) Valid push to main runs git pull AND restarts linked_container
    push_body = json.dumps({"ref": "refs/heads/main", "after": latest_sha}).encode("utf-8")
    mock_restart = AsyncMock(return_value={"name": "demo-app", "action": "restart", "status": "running"})
    with patch("app.services.task_engine.docker_service.perform_action", new=mock_restart):
        triggered = await authed_client.post(
            f"/api/hooks/github/{repo_id}",
            content=push_body,
            headers={
                "Content-Type": "application/json",
                "X-GitHub-Event": "push",
                "X-Hub-Signature-256": compute_github_signature(secret, push_body),
            },
        )
        assert triggered.status_code == 200
        assert triggered.json()["triggered"] is True
        run_id = triggered.json()["run_id"]

        await asyncio.sleep(1.0)
        assert _run_git(local_dir, "rev-parse", "HEAD") == latest_sha
        mock_restart.assert_awaited_once_with("demo-app", "restart")

        runs = (await authed_client.get("/api/task-runs")).json()
        matched = [r for r in runs if r["id"] == run_id]
        assert matched and matched[0]["status"] == "success"
        assert matched[0]["triggered_by"] == "webhook"

        # 4) Manual 1-click Pull & Rebuild endpoint also works cleanly
        manual = await authed_client.post(f"/api/github/repos/{repo_id}/pull-rebuild")
        assert manual.status_code == 200
        assert manual.json()["run_id"] is not None
        await asyncio.sleep(0.6)


@pytest.mark.asyncio
async def test_github_actions_and_quick_issues_endpoints(authed_client: AsyncClient) -> None:
    """GitHub Actions list/rerun and Quick Issues list/create/close endpoints normalize payloads."""
    conn_id = (
        await authed_client.post(
            "/api/connections",
            json={"name": "GH Ops", "provider": "github", "config": {"token": "ghp_ops"}},
        )
    ).json()["id"]
    repo_id = (
        await authed_client.post(
            "/api/github/repos",
            json={"full_name": "heda/ops-demo", "branch": "main", "connection_id": conn_id},
        )
    ).json()["id"]

    async def fake_get(url: str, **_kwargs: object) -> MagicMock:
        if "/actions/runs" in url:
            return _mock_http_response(
                200,
                {
                    "workflow_runs": [
                        {
                            "id": 9001,
                            "name": "CI Build",
                            "status": "completed",
                            "conclusion": "failure",
                            "head_branch": "main",
                            "head_sha": "abc1234",
                            "html_url": "https://github.com/heda/ops-demo/actions/runs/9001",
                            "created_at": "2026-12-02T10:00:00Z",
                        }
                    ]
                },
            )
        if "/issues" in url:
            return _mock_http_response(
                200,
                [
                    {
                        "number": 7,
                        "title": "Fix cache bug",
                        "state": "open",
                        "html_url": "https://github.com/heda/ops-demo/issues/7",
                        "user": {"login": "heda"},
                        "labels": [{"name": "bug"}],
                        "created_at": "2026-12-02T10:00:00Z",
                        "updated_at": "2026-12-02T10:00:00Z",
                    },
                    {
                        "number": 8,
                        "title": "PR should be filtered out",
                        "state": "open",
                        "pull_request": {"url": "https://api.github.com/repos/heda/ops-demo/pulls/8"},
                    },
                ],
            )
        return _mock_http_response(404, {"message": "Not Found"})

    async def fake_post(url: str, **_kwargs: object) -> MagicMock:
        if url.endswith("/rerun"):
            return _mock_http_response(201, {})
        if url.endswith("/issues"):
            return _mock_http_response(
                201,
                {
                    "number": 9,
                    "title": "New alert issue",
                    "state": "open",
                    "html_url": "https://github.com/heda/ops-demo/issues/9",
                    "user": {"login": "heda"},
                    "labels": [],
                    "created_at": "2026-12-02T11:00:00Z",
                    "updated_at": "2026-12-02T11:00:00Z",
                },
            )
        return _mock_http_response(404, {"message": "Not Found"})

    async def fake_patch(_url: str, **_kwargs: object) -> MagicMock:
        return _mock_http_response(
            200,
            {
                "number": 9,
                "title": "New alert issue",
                "state": "closed",
                "html_url": "https://github.com/heda/ops-demo/issues/9",
                "user": {"login": "heda"},
                "labels": [],
                "created_at": "2026-12-02T11:00:00Z",
                "updated_at": "2026-12-02T11:05:00Z",
            },
        )

    fake_client = MagicMock()
    fake_client.get = fake_get
    fake_client.post = fake_post
    fake_client.patch = fake_patch
    fake_cm = MagicMock()
    fake_cm.__aenter__ = AsyncMock(return_value=fake_client)
    fake_cm.__aexit__ = AsyncMock(return_value=False)

    with patch("app.services.github_ops.httpx.AsyncClient", return_value=fake_cm):
        acts = await authed_client.get(f"/api/github/repos/{repo_id}/actions")
        assert acts.status_code == 200
        assert acts.json()[0]["id"] == 9001

        rerun = await authed_client.post(
            f"/api/github/repos/{repo_id}/actions/rerun",
            json={"run_id": 9001},
        )
        assert rerun.status_code == 200
        assert rerun.json()["ok"] is True

        issues = await authed_client.get(f"/api/github/repos/{repo_id}/issues")
        assert issues.status_code == 200
        assert len(issues.json()) == 1
        assert issues.json()[0]["number"] == 7

        created = await authed_client.post(
            f"/api/github/repos/{repo_id}/issues",
            json={"title": "New alert issue", "body": "Details", "labels": []},
        )
        assert created.status_code == 201
        assert created.json()["number"] == 9

        closed = await authed_client.patch(
            f"/api/github/repos/{repo_id}/issues",
            json={"issue_number": 9, "state": "closed"},
        )
        assert closed.status_code == 200
        assert closed.json()["state"] == "closed"

        activity = await authed_client.get(f"/api/github/repos/{repo_id}/activity")
        assert activity.status_code == 200
        act_body = activity.json()
        assert act_body["repo_id"] == repo_id
        assert len(act_body["workflow_runs"]) == 1
        assert isinstance(act_body["deploys"], list)


@pytest.mark.asyncio
async def test_handoff_reconciliation_and_orphan_recovery(
    authed_client: AsyncClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Startup & periodic reconciliation captures self-rebuild logs/exit code and resolves orphaned runs."""
    from app.config import get_settings, resolve_deploy_log_dir
    from app.database import get_session_factory
    from app.models.tables import TaskRun, utcnow

    monkeypatch.setenv("DEPLOY_LOG_DIR", str(tmp_path / "deploy-logs"))
    get_settings.cache_clear()
    log_dir = resolve_deploy_log_dir()
    log_dir.mkdir(parents=True, exist_ok=True)

    # Create a GitHub repo + deploy task to verify post-reconcile repo sync
    conn_id = (
        await authed_client.post(
            "/api/connections",
            json={"name": "GH Sync", "provider": "github", "config": {"token": "ghp_sync"}},
        )
    ).json()["id"]
    task_id = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "Deploy Ops Panel",
                "action_type": "shell",
                "action_config": {"command": "echo deploy", "timeout_sec": 300},
                "trigger_type": "manual",
                "trigger_config": {},
            },
        )
    ).json()["id"]
    repo_id = (
        await authed_client.post(
            "/api/github/repos",
            json={
                "full_name": "owner/ops-panel",
                "branch": "master",
                "linked_container": "ops-panel",
                "connection_id": conn_id,
            },
        )
    ).json()["id"]

    # Update repo via PUT to attach deploy_task_id
    updated_repo = await authed_client.put(
        f"/api/github/repos/{repo_id}",
        json={"deploy_task_id": task_id},
    )
    assert updated_repo.status_code == 200
    assert updated_repo.json()["deploy_task_id"] == task_id

    # Seed 3 running TaskRuns simulating container restart mid-execution
    factory = get_session_factory()
    async with factory() as db:
        r_handoff = TaskRun(
            task_id=task_id,
            action_label="Deploy Ops Panel",
            triggered_by=TriggeredBy.webhook,
            status=RunStatus.running,
            started_at=utcnow(),
        )
        r_restart = TaskRun(
            task_id=None,
            action_label="Rebuild Restart: ops-panel",
            triggered_by=TriggeredBy.webhook,
            status=RunStatus.running,
            started_at=utcnow(),
        )
        r_orphan = TaskRun(
            task_id=None,
            action_label="Interrupted Job",
            triggered_by=TriggeredBy.user,
            status=RunStatus.running,
            started_at=utcnow(),
        )
        db.add(r_handoff)
        db.add(r_restart)
        db.add(r_orphan)
        await db.commit()
        await db.refresh(r_handoff)
        await db.refresh(r_restart)
        await db.refresh(r_orphan)
        assert r_handoff.id and r_restart.id and r_orphan.id

    # Write handoff log + meta for r_handoff
    (log_dir / f"run-{r_handoff.id}.log").write_text(
        "[INFO] Pulling latest...\n[DEPLOY OK] ops-panel (master): aaa -> bbb\n",
        encoding="utf-8",
    )
    (log_dir / f"run-{r_handoff.id}.meta").write_text(
        "status=success\nexit_code=0\nproject=ops-panel\nbranch=master\nhead_sha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
        encoding="utf-8",
    )
    # Write self-restart marker for r_restart
    (log_dir / f"run-{r_restart.id}.self_restart").write_text("container=ops-panel\n", encoding="utf-8")

    reconciled = await task_engine.reconcile_runs(startup=True)
    assert reconciled == 3

    runs_map = {r["id"]: r for r in (await authed_client.get("/api/task-runs")).json()}
    assert runs_map[r_handoff.id]["status"] == "success"
    assert runs_map[r_handoff.id]["exit_code"] == 0
    assert "[DEPLOY OK]" in runs_map[r_handoff.id]["output_tail"]

    assert runs_map[r_restart.id]["status"] == "success"
    assert runs_map[r_restart.id]["exit_code"] == 0
    assert "restarted cleanly" in runs_map[r_restart.id]["output_tail"]

    assert runs_map[r_orphan.id]["status"] == "failed"
    assert "[INTERRUPTED]" in runs_map[r_orphan.id]["output_tail"]

    # Verify GitHubRepo local SHA was updated automatically from handoff head_sha
    repos_res = (await authed_client.get("/api/github/repos")).json()
    matched_repo = next(r for r in repos_res if r["id"] == repo_id)
    assert matched_repo["last_local_sha"] == "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"


@pytest.mark.asyncio
async def test_api_key_update_endpoint(authed_client: AsyncClient) -> None:
    """Owner can edit an issued Hermes API key's name, scopes, and active state."""
    created = await authed_client.post(
        "/api/api-keys",
        json={"name": "Hermes V1", "scopes": ["read"]},
    )
    assert created.status_code == 201
    key_id = created.json()["id"]

    updated = await authed_client.put(
        f"/api/api-keys/{key_id}",
        json={"name": "Hermes V2", "scopes": ["read", "run_task"], "is_active": False},
    )
    assert updated.status_code == 200
    body = updated.json()
    assert body["name"] == "Hermes V2"
    assert body["scopes"] == ["read", "run_task"]
    assert body["is_active"] is False


@pytest.mark.asyncio
async def test_task_runs_limit_all_and_sse_timestamps(authed_client: AsyncClient) -> None:
    """GET /api/task-runs supports explicit limits and limit=0 (all), and RunStreamHub stamps ts."""
    from app.database import get_session_factory
    from app.models.tables import TaskRun, utcnow

    factory = get_session_factory()
    async with factory() as db:
        for i in range(5):
            db.add(
                TaskRun(
                    task_id=None,
                    action_label=f"Batch Run {i}",
                    triggered_by=TriggeredBy.user,
                    status=RunStatus.success,
                    exit_code=0,
                    started_at=utcnow(),
                    finished_at=utcnow(),
                    duration_ms=10,
                )
            )
        await db.commit()

    limited = await authed_client.get("/api/task-runs?limit=2")
    assert limited.status_code == 200
    assert len(limited.json()) == 2

    all_runs = await authed_client.get("/api/task-runs?limit=0")
    assert all_runs.status_code == 200
    assert len(all_runs.json()) >= 5

    # Verify RunStreamHub automatically adds ISO timestamp `ts` to published SSE frames
    task_engine.hub.start_run(99991)
    task_engine.hub.publish(99991, {"type": "log", "line": "hello"})
    assert "ts" in task_engine.hub._buffers[99991][0]

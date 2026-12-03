"""GitHub Automation service: commit sync status, Pull & Rebuild, Actions control, and Quick Issues."""

from __future__ import annotations

import asyncio
import shlex
from pathlib import Path
from typing import Any

import httpx
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session_factory
from app.models.tables import (
    ActionType,
    Connection,
    GitHubRepo,
    TaskRun,
    TriggeredBy,
    utcnow,
)
from app.security.vault import decrypt_dict
from app.services.task_engine import task_engine

GITHUB_API_BASE = "https://api.github.com"


async def _get_github_token(session: AsyncSession, connection_id: int) -> str:
    """Decrypt GitHub token from Connections Vault."""
    conn = await session.get(Connection, connection_id)
    if conn is None:
        raise ValueError("Linked GitHub connection not found in Vault")
    config = decrypt_dict(conn.config_encrypted)
    token = str(config.get("token") or "").strip()
    if not token:
        raise ValueError("GitHub connection is missing 'token'")
    return token


def _github_headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ops-panel",
    }


async def _read_local_git_sha(local_path: str | None) -> str | None:
    """Read HEAD commit SHA from a local git repository path safely with timeout."""
    if not local_path:
        return None
    repo_dir = Path(local_path)
    if not repo_dir.is_dir():
        return None
    try:
        proc = await asyncio.create_subprocess_exec(
            "git",
            "-c",
            f"safe.directory={repo_dir}",
            "rev-parse",
            "HEAD",
            cwd=str(repo_dir),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=10.0)
        if proc.returncode == 0:
            sha = stdout.decode("utf-8", errors="replace").strip()
            return sha or None
    except Exception:
        return None
    return None


async def sync_github_repo(session: AsyncSession, repo: GitHubRepo) -> GitHubRepo:
    """Compare local git SHA against remote HEAD SHA and refresh latest GitHub Actions status."""
    token = await _get_github_token(session, repo.connection_id)
    headers = _github_headers(token)

    local_sha = await _read_local_git_sha(repo.local_path)
    if local_sha:
        repo.last_local_sha = local_sha

    async with httpx.AsyncClient(timeout=15.0) as client:
        # 1) Fetch remote HEAD commit for target branch
        commit_resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/commits/{repo.branch}",
            headers=headers,
        )
        if commit_resp.status_code >= 400:
            try:
                detail = str(commit_resp.json().get("message") or commit_resp.text[:200])
            except Exception:
                detail = commit_resp.text[:200]
            raise ValueError(
                f"GitHub API error ({commit_resp.status_code}) for "
                f"{repo.full_name}@{repo.branch}: {detail}"
            )
        remote_sha = str(commit_resp.json().get("sha") or "")
        if remote_sha:
            repo.last_remote_sha = remote_sha

        # 2) Compare local SHA -> remote SHA to determine behind_count
        if repo.last_local_sha and repo.last_remote_sha:
            if repo.last_local_sha == repo.last_remote_sha:
                repo.behind_count = 0
            else:
                cmp_resp = await client.get(
                    f"{GITHUB_API_BASE}/repos/{repo.full_name}/compare/{repo.last_local_sha}...{repo.last_remote_sha}",
                    headers=headers,
                )
                if cmp_resp.status_code == 200:
                    cmp_data = cmp_resp.json()
                    repo.behind_count = int(cmp_data.get("ahead_by", 0))
                else:
                    repo.behind_count = 1
        else:
            repo.behind_count = 0

        # 3) Fetch latest GitHub Actions workflow run status
        actions_resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/actions/runs?per_page=1",
            headers=headers,
        )
        if actions_resp.status_code == 200:
            runs = actions_resp.json().get("workflow_runs") or []
            if runs:
                latest = runs[0]
                repo.last_action_status = latest.get("conclusion") or latest.get("status")

    repo.last_synced_at = utcnow()
    session.add(repo)
    await session.commit()
    await session.refresh(repo)
    return repo


async def sync_all_github_repos_background() -> None:
    """Periodic background job syncing all tracked GitHub repos into SQLite cache."""
    factory = get_session_factory()
    async with factory() as session:
        repos = list((await session.exec(select(GitHubRepo))).all())
        for repo in repos:
            try:
                await sync_github_repo(session, repo)
            except Exception:
                continue


async def pull_and_rebuild_repo(
    session: AsyncSession,
    repo: GitHubRepo,
    triggered_by: TriggeredBy = TriggeredBy.user,
) -> TaskRun:
    """Run linked deploy_task_id or execute git pull + container restart for a repo."""
    if repo.deploy_task_id is not None:
        return await task_engine.start_task_by_id(repo.deploy_task_id, triggered_by=triggered_by)

    if repo.local_path:
        cmd = (
            f"git -c safe.directory={shlex.quote(repo.local_path)} "
            f"pull origin {shlex.quote(repo.branch)}"
        )
        return await task_engine.start_ephemeral_run(
            action_label=f"Git Pull: {repo.full_name}",
            action_type=ActionType.shell,
            action_config={"command": cmd, "cwd": repo.local_path, "timeout_sec": 120},
            triggered_by=triggered_by,
            post_restart_container=repo.linked_container or None,
        )

    if repo.linked_container:
        return await task_engine.start_ephemeral_run(
            action_label=f"Rebuild Restart: {repo.linked_container}",
            action_type=ActionType.docker,
            action_config={
                "container_name": repo.linked_container,
                "operation": "restart",
                "note": (
                    f"[INFO] Repo '{repo.full_name}' has no deploy_task_id or local_path configured; "
                    f"falling back to container restart for '{repo.linked_container}'. "
                    "Edit the repo to attach a Deploy Task for full git pull & image rebuild."
                ),
            },
            triggered_by=triggered_by,
        )

    raise ValueError("Configure deploy_task_id, local_path, or linked_container on this repo first")


async def get_repo_activity(session: AsyncSession, repo: GitHubRepo) -> dict[str, Any]:
    """Return combined Webhook & Deploy run history alongside GitHub Actions CI workflow runs."""
    recent_runs = list(
        (await session.exec(select(TaskRun).order_by(desc(TaskRun.started_at)).limit(80))).all()
    )
    repo_name_lower = repo.full_name.lower()
    repo_short_lower = repo.full_name.split("/")[-1].lower()
    container_lower = (repo.linked_container or "").lower()
    last_wh_run_id = (repo.last_webhook_json or {}).get("run_id")

    deploys: list[dict[str, Any]] = []
    for run in recent_runs:
        label_lower = (run.action_label or "").lower()
        is_match = (
            (repo.deploy_task_id is not None and run.task_id == repo.deploy_task_id)
            or (last_wh_run_id is not None and run.id == last_wh_run_id)
            or (repo_name_lower in label_lower)
            or (
                bool(container_lower)
                and container_lower in label_lower
                and (
                    run.triggered_by == TriggeredBy.webhook
                    or "rebuild" in label_lower
                    or "deploy" in label_lower
                )
            )
            or (
                repo_short_lower in label_lower
                and (
                    run.triggered_by == TriggeredBy.webhook
                    or "rebuild" in label_lower
                    or "deploy" in label_lower
                )
            )
        )
        if not is_match:
            continue
        deploys.append(
            {
                "id": run.id,
                "task_id": run.task_id,
                "action_label": run.action_label,
                "triggered_by": run.triggered_by.value,
                "status": run.status.value,
                "exit_code": run.exit_code,
                "duration_ms": run.duration_ms,
                "started_at": run.started_at.isoformat() if run.started_at else None,
                "finished_at": run.finished_at.isoformat() if run.finished_at else None,
                "output_tail": run.output_tail,
            }
        )
        if len(deploys) >= 15:
            break

    workflow_runs: list[dict[str, Any]] = []
    actions_error: str | None = None
    try:
        workflow_runs = await list_workflow_runs(session, repo)
    except Exception as exc:
        actions_error = str(exc)

    return {
        "repo_id": repo.id,
        "full_name": repo.full_name,
        "branch": repo.branch,
        "deploy_task_id": repo.deploy_task_id,
        "last_webhook": repo.last_webhook_json,
        "deploys": deploys,
        "workflow_runs": workflow_runs,
        "actions_error": actions_error,
    }


async def list_workflow_runs(session: AsyncSession, repo: GitHubRepo) -> list[dict[str, Any]]:
    """Fetch recent GitHub Actions workflow runs for a repository."""
    token = await _get_github_token(session, repo.connection_id)
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/actions/runs?per_page=10",
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            raise ValueError(f"GitHub Actions API error ({resp.status_code}): {resp.text[:200]}")
        runs = resp.json().get("workflow_runs") or []
        return [
            {
                "id": r.get("id"),
                "name": r.get("name"),
                "status": r.get("status"),
                "conclusion": r.get("conclusion"),
                "head_branch": r.get("head_branch"),
                "head_sha": r.get("head_sha"),
                "html_url": r.get("html_url"),
                "created_at": r.get("created_at"),
            }
            for r in runs
        ]


async def rerun_or_dispatch_workflow(
    session: AsyncSession,
    repo: GitHubRepo,
    run_id: int | None = None,
    workflow_id: str | None = None,
    ref: str | None = None,
) -> dict[str, Any]:
    """Re-run a GitHub Actions workflow run or trigger a workflow_dispatch event."""
    token = await _get_github_token(session, repo.connection_id)
    headers = _github_headers(token)
    async with httpx.AsyncClient(timeout=15.0) as client:
        if workflow_id:
            resp = await client.post(
                f"{GITHUB_API_BASE}/repos/{repo.full_name}/actions/workflows/{workflow_id}/dispatches",
                headers=headers,
                json={"ref": ref or repo.branch},
            )
            if resp.status_code not in (200, 201, 204):
                raise ValueError(f"Workflow dispatch failed ({resp.status_code}): {resp.text[:200]}")
            return {"ok": True, "message": f"Dispatched workflow '{workflow_id}' on {ref or repo.branch}"}

        target_run_id = run_id
        if target_run_id is None:
            runs = await list_workflow_runs(session, repo)
            if not runs:
                raise ValueError("No workflow runs found for this repository")
            target_run_id = int(runs[0]["id"])

        resp = await client.post(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/actions/runs/{target_run_id}/rerun",
            headers=headers,
        )
        if resp.status_code not in (200, 201, 204):
            raise ValueError(f"Workflow re-run failed ({resp.status_code}): {resp.text[:200]}")
        return {"ok": True, "message": f"Re-run triggered for workflow run #{target_run_id}"}


async def list_issues(
    session: AsyncSession,
    repo: GitHubRepo,
    state: str = "open",
) -> list[dict[str, Any]]:
    """List Quick GitHub Issues (filtering out pull requests)."""
    token = await _get_github_token(session, repo.connection_id)
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/issues",
            params={"state": state, "per_page": 25},
            headers=_github_headers(token),
        )
        if resp.status_code >= 400:
            raise ValueError(f"GitHub Issues API error ({resp.status_code}): {resp.text[:200]}")
        items = [i for i in resp.json() if "pull_request" not in i]
        return [
            {
                "number": i.get("number"),
                "title": i.get("title"),
                "state": i.get("state"),
                "html_url": i.get("html_url"),
                "user": (i.get("user") or {}).get("login", "unknown"),
                "labels": [lbl.get("name", "") for lbl in (i.get("labels") or [])],
                "created_at": i.get("created_at"),
                "updated_at": i.get("updated_at"),
            }
            for i in items
        ]


async def create_issue(
    session: AsyncSession,
    repo: GitHubRepo,
    title: str,
    body: str = "",
    labels: list[str] | None = None,
) -> dict[str, Any]:
    """Create a new GitHub Issue on the linked repository."""
    token = await _get_github_token(session, repo.connection_id)
    payload: dict[str, Any] = {"title": title, "body": body}
    if labels:
        payload["labels"] = labels
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/issues",
            headers=_github_headers(token),
            json=payload,
        )
        if resp.status_code >= 400:
            raise ValueError(f"Create issue failed ({resp.status_code}): {resp.text[:200]}")
        i = resp.json()
        return {
            "number": i.get("number"),
            "title": i.get("title"),
            "state": i.get("state"),
            "html_url": i.get("html_url"),
            "user": (i.get("user") or {}).get("login", "unknown"),
            "labels": [lbl.get("name", "") for lbl in (i.get("labels") or [])],
            "created_at": i.get("created_at"),
            "updated_at": i.get("updated_at"),
        }


async def update_issue(
    session: AsyncSession,
    repo: GitHubRepo,
    issue_number: int,
    state: str = "closed",
    title: str | None = None,
    body: str | None = None,
) -> dict[str, Any]:
    """Close, reopen, or update an existing GitHub Issue."""
    token = await _get_github_token(session, repo.connection_id)
    payload: dict[str, Any] = {"state": state}
    if title is not None:
        payload["title"] = title
    if body is not None:
        payload["body"] = body
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.patch(
            f"{GITHUB_API_BASE}/repos/{repo.full_name}/issues/{issue_number}",
            headers=_github_headers(token),
            json=payload,
        )
        if resp.status_code >= 400:
            raise ValueError(f"Update issue failed ({resp.status_code}): {resp.text[:200]}")
        i = resp.json()
        return {
            "number": i.get("number"),
            "title": i.get("title"),
            "state": i.get("state"),
            "html_url": i.get("html_url"),
            "user": (i.get("user") or {}).get("login", "unknown"),
            "labels": [lbl.get("name", "") for lbl in (i.get("labels") or [])],
            "created_at": i.get("created_at"),
            "updated_at": i.get("updated_at"),
        }

"""Inbound webhook router: GitHub HMAC-SHA256 auto-deploy and Task webhook tokens."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.tables import GitHubRepo, Task, TriggeredBy, TriggerType, utcnow
from app.security.vault import decrypt_secret
from app.security.webhooks import verify_github_signature, verify_webhook_token
from app.services import github_ops
from app.services.task_engine import task_engine

router = APIRouter(prefix="/api/hooks", tags=["hooks"])


@router.post("/github/{repo_id}")
async def github_webhook(
    repo_id: int,
    request: Request,
    x_hub_signature_256: str | None = Header(default=None, alias="X-Hub-Signature-256"),
    x_github_event: str = Header(default="push", alias="X-GitHub-Event"),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Verify GitHub HMAC-SHA256 signature and trigger linked deploy_task_id on matching branch push."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository mapping not found")

    if not repo.webhook_secret_encrypted:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Webhook secret not configured for this repository",
        )

    raw_body = await request.body()
    try:
        secret = decrypt_secret(repo.webhook_secret_encrypted)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Unable to decrypt repository webhook secret",
        )

    if not verify_github_signature(secret, raw_body, x_hub_signature_256):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-Hub-Signature-256",
        )

    if x_github_event == "ping":
        repo.last_webhook_json = {
            "event": "ping",
            "status": "ok",
            "branch": repo.branch,
            "received_at": utcnow().isoformat(),
            "reason": "Webhook ping verified",
        }
        session.add(repo)
        await session.commit()
        task_engine.publish_event(
            "github_webhook",
            {"repo_id": repo.id, "full_name": repo.full_name, "event": "ping"},
        )
        return {"ok": True, "event": "ping", "repo": repo.full_name}

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=400, detail="Malformed JSON payload")

    if x_github_event != "push":
        return {"ok": True, "ignored": True, "reason": f"Unhandled event '{x_github_event}'"}

    ref = str(payload.get("ref") or "")
    target_ref = f"refs/heads/{repo.branch}"
    head_sha = str(payload.get("after") or "")
    head_commit = payload.get("head_commit") if isinstance(payload.get("head_commit"), dict) else {}
    raw_msg = str(head_commit.get("message") or "")
    commit_msg = raw_msg.splitlines()[0][:180] if raw_msg else ""
    pusher_obj = payload.get("pusher") if isinstance(payload.get("pusher"), dict) else {}
    sender_obj = payload.get("sender") if isinstance(payload.get("sender"), dict) else {}
    pusher = str(pusher_obj.get("name") or sender_obj.get("login") or "github")
    pushed_branch = ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else ref

    if ref != target_ref:
        repo.last_webhook_json = {
            "event": "push",
            "status": "ignored",
            "branch": pushed_branch,
            "commit_sha": head_sha or None,
            "commit_message": commit_msg or None,
            "pusher": pusher,
            "received_at": utcnow().isoformat(),
            "reason": f"Push ref '{ref}' did not match target '{target_ref}'",
        }
        session.add(repo)
        await session.commit()
        task_engine.publish_event(
            "github_webhook",
            {"repo_id": repo.id, "full_name": repo.full_name, "event": "push", "ignored": True},
        )
        return {
            "ok": True,
            "ignored": True,
            "reason": f"Push ref '{ref}' did not match target '{target_ref}'",
        }

    if head_sha:
        repo.last_remote_sha = head_sha
        if repo.last_local_sha and repo.last_local_sha != head_sha:
            repo.behind_count = max(1, repo.behind_count)

    if repo.deploy_task_id is None and not repo.local_path and not repo.linked_container:
        repo.last_webhook_json = {
            "event": "push",
            "status": "unconfigured",
            "branch": repo.branch,
            "commit_sha": head_sha or None,
            "commit_message": commit_msg or None,
            "pusher": pusher,
            "received_at": utcnow().isoformat(),
            "reason": "No deploy_task_id, local_path, or linked_container configured on this repository",
        }
        session.add(repo)
        await session.commit()
        task_engine.publish_event(
            "github_webhook",
            {"repo_id": repo.id, "full_name": repo.full_name, "event": "push", "triggered": False},
        )
        return {
            "ok": True,
            "triggered": False,
            "reason": "No deploy_task_id, local_path, or linked_container configured on this repository",
        }

    run = await github_ops.pull_and_rebuild_repo(
        session,
        repo,
        triggered_by=TriggeredBy.webhook,
    )
    repo.last_webhook_json = {
        "event": "push",
        "status": "triggered",
        "deploy_status": run.status.value,
        "branch": repo.branch,
        "commit_sha": head_sha or None,
        "commit_message": commit_msg or None,
        "pusher": pusher,
        "run_id": run.id,
        "action_label": run.action_label,
        "received_at": utcnow().isoformat(),
    }
    session.add(repo)
    await session.commit()
    task_engine.publish_event(
        "github_webhook",
        {
            "repo_id": repo.id,
            "full_name": repo.full_name,
            "event": "push",
            "triggered": True,
            "run_id": run.id,
            "commit_sha": head_sha or None,
        },
    )
    return {
        "ok": True,
        "triggered": True,
        "repo": repo.full_name,
        "branch": repo.branch,
        "run_id": run.id,
    }


@router.post("/task/{task_id}")
async def task_webhook(
    task_id: int,
    x_webhook_token: str | None = Header(default=None, alias="X-Webhook-Token"),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Verify per-task X-Webhook-Token SHA-256 hash and trigger the task."""
    task = await session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if not task.enabled or task.trigger_type != TriggerType.webhook:
        raise HTTPException(status_code=403, detail="Task webhook trigger is disabled")

    expected_hash = str(task.trigger_config.get("webhook_token_hash") or "")
    if not verify_webhook_token(x_webhook_token, expected_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid X-Webhook-Token",
        )

    run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.webhook, wait=False)
    return {"ok": True, "task_id": task_id, "run_id": run.id, "status": run.status.value}

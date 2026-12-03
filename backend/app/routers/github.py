"""GitHub Ops router: tracked repos, commit sync, Pull & Rebuild, Actions control, and Quick Issues."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.schemas import (
    GitHubActionsRerunRequest,
    GitHubIssueCreate,
    GitHubIssuePatch,
    GitHubRepoCreate,
    GitHubRepoPublic,
    GitHubRepoUpdate,
)
from app.models.tables import Connection, ConnectionProvider, GitHubRepo, Task, TriggeredBy, User
from app.security.auth import get_current_user
from app.security.vault import encrypt_secret
from app.services import github_ops

router = APIRouter(prefix="/api/github", tags=["github"])


def _to_repo_public(repo: GitHubRepo) -> GitHubRepoPublic:
    assert repo.id is not None
    return GitHubRepoPublic(
        id=repo.id,
        full_name=repo.full_name,
        local_path=repo.local_path,
        linked_container=repo.linked_container,
        branch=repo.branch,
        connection_id=repo.connection_id,
        webhook_configured=bool(repo.webhook_secret_encrypted),
        deploy_task_id=repo.deploy_task_id,
        last_local_sha=repo.last_local_sha,
        last_remote_sha=repo.last_remote_sha,
        behind_count=repo.behind_count,
        last_action_status=repo.last_action_status,
        last_synced_at=repo.last_synced_at,
        last_webhook=repo.last_webhook_json,
    )


@router.get("/repos", response_model=list[GitHubRepoPublic])
async def list_repos(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[GitHubRepoPublic]:
    """List all mapped GitHub repositories and their cached sync status."""
    result = await session.exec(select(GitHubRepo).order_by(GitHubRepo.full_name))
    return [_to_repo_public(r) for r in result.all()]


@router.post("/repos", response_model=GitHubRepoPublic, status_code=status.HTTP_201_CREATED)
async def create_repo(
    body: GitHubRepoCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> GitHubRepoPublic:
    """Register a GitHub repository mapping with optional encrypted webhook secret."""
    if "/" not in body.full_name:
        raise HTTPException(status_code=400, detail="full_name must follow 'owner/repo' format")

    conn = await session.get(Connection, body.connection_id)
    if conn is None or conn.provider != ConnectionProvider.github:
        raise HTTPException(
            status_code=400, detail="connection_id must reference a GitHub entry in Connections Vault"
        )

    if body.deploy_task_id is not None:
        task = await session.get(Task, body.deploy_task_id)
        if task is None:
            raise HTTPException(status_code=400, detail="deploy_task_id not found")

    existing = (
        await session.exec(
            select(GitHubRepo).where(GitHubRepo.full_name == body.full_name.strip())
        )
    ).first()
    if existing is not None:
        raise HTTPException(status_code=409, detail="Repository already registered")

    repo = GitHubRepo(
        full_name=body.full_name.strip(),
        local_path=body.local_path.strip() if body.local_path else None,
        linked_container=body.linked_container.strip() if body.linked_container else None,
        branch=body.branch.strip() or "main",
        connection_id=body.connection_id,
        webhook_secret_encrypted=(
            encrypt_secret(body.webhook_secret.strip())
            if body.webhook_secret and body.webhook_secret.strip()
            else None
        ),
        deploy_task_id=body.deploy_task_id,
    )
    session.add(repo)
    await session.commit()
    await session.refresh(repo)
    return _to_repo_public(repo)


@router.put("/repos/{repo_id}", response_model=GitHubRepoPublic)
async def update_repo(
    repo_id: int,
    body: GitHubRepoUpdate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> GitHubRepoPublic:
    """Update a GitHub repo mapping."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")

    updates = body.model_dump(exclude_unset=True)
    if "full_name" in updates and updates["full_name"] is not None:
        cleaned_name = str(updates["full_name"]).strip()
        if "/" not in cleaned_name:
            raise HTTPException(status_code=400, detail="full_name must follow 'owner/repo' format")
        if cleaned_name != repo.full_name:
            dup = (
                await session.exec(select(GitHubRepo).where(GitHubRepo.full_name == cleaned_name))
            ).first()
            if dup is not None:
                raise HTTPException(status_code=409, detail="Repository already registered")
        updates["full_name"] = cleaned_name

    if "connection_id" in updates and updates["connection_id"] is not None:
        conn = await session.get(Connection, updates["connection_id"])
        if conn is None or conn.provider != ConnectionProvider.github:
            raise HTTPException(
                status_code=400,
                detail="connection_id must reference a GitHub entry in Connections Vault",
            )

    if "deploy_task_id" in updates and updates["deploy_task_id"] is not None:
        task = await session.get(Task, updates["deploy_task_id"])
        if task is None:
            raise HTTPException(status_code=400, detail="deploy_task_id not found")

    if "branch" in updates and updates["branch"] is not None:
        updates["branch"] = str(updates["branch"]).strip() or "main"
    if "local_path" in updates:
        updates["local_path"] = str(updates["local_path"]).strip() if updates["local_path"] else None
    if "linked_container" in updates:
        updates["linked_container"] = (
            str(updates["linked_container"]).strip() if updates["linked_container"] else None
        )

    if "webhook_secret" in updates:
        secret_val = updates.pop("webhook_secret")
        if secret_val and str(secret_val).strip():
            repo.webhook_secret_encrypted = encrypt_secret(str(secret_val).strip())
    for key, val in updates.items():
        setattr(repo, key, val)

    session.add(repo)
    await session.commit()
    await session.refresh(repo)
    return _to_repo_public(repo)


@router.delete("/repos/{repo_id}")
async def delete_repo(
    repo_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Delete a GitHub repo mapping."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    await session.delete(repo)
    await session.commit()
    return {"ok": True}


@router.post("/repos/{repo_id}/sync", response_model=GitHubRepoPublic)
async def sync_repo_now(
    repo_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> GitHubRepoPublic:
    """Immediately sync local vs remote commit SHA and GitHub Actions status."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        updated = await github_ops.sync_github_repo(session, repo)
        return _to_repo_public(updated)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"GitHub sync failed: {exc}")


@router.post("/repos/{repo_id}/pull-rebuild")
async def pull_and_rebuild(
    repo_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Execute 1-click Pull & Rebuild via linked deploy_task_id, git pull, or container restart."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        run = await github_ops.pull_and_rebuild_repo(session, repo, triggered_by=TriggeredBy.user)
        return {"run_id": run.id, "status": run.status.value}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/repos/{repo_id}/activity")
async def get_repo_activity(
    repo_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return combined Webhook/Deploy history and GitHub Actions workflow runs for a repository."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    return await github_ops.get_repo_activity(session, repo)


@router.get("/repos/{repo_id}/actions")
async def get_repo_actions(
    repo_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """List recent GitHub Actions workflow runs."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.list_workflow_runs(session, repo)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/repos/{repo_id}/actions/rerun")
async def rerun_repo_actions(
    repo_id: int,
    body: GitHubActionsRerunRequest,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Re-run a GitHub Actions workflow run or trigger a workflow_dispatch."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.rerun_or_dispatch_workflow(
            session,
            repo,
            run_id=body.run_id,
            workflow_id=body.workflow_id,
            ref=body.ref,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.get("/repos/{repo_id}/issues")
async def get_repo_issues(
    repo_id: int,
    state: str = Query(default="open", pattern="^(open|closed|all)$"),
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """List GitHub Issues for the Quick Issues widget."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.list_issues(session, repo, state=state)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.post("/repos/{repo_id}/issues", status_code=status.HTTP_201_CREATED)
async def create_repo_issue(
    repo_id: int,
    body: GitHubIssueCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Create a GitHub Issue directly from the panel."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.create_issue(
            session, repo, title=body.title, body=body.body, labels=body.labels
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.patch("/repos/{repo_id}/issues")
async def patch_repo_issue(
    repo_id: int,
    body: GitHubIssuePatch,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Close or reopen a GitHub Issue using issue_number in request body."""
    if body.issue_number is None:
        raise HTTPException(status_code=400, detail="issue_number is required")
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.update_issue(
            session,
            repo,
            issue_number=body.issue_number,
            state=body.state,
            title=body.title,
            body=body.body,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@router.patch("/repos/{repo_id}/issues/{issue_number}")
async def patch_repo_issue_by_path(
    repo_id: int,
    issue_number: int,
    body: GitHubIssuePatch,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Close or reopen a GitHub Issue by path parameter."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.update_issue(
            session,
            repo,
            issue_number=issue_number,
            state=body.state,
            title=body.title,
            body=body.body,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))

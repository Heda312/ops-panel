"""Docker containers router: list, inspect (masked env), live log SSE, and quick actions."""

from __future__ import annotations

import json
import os
import time
from collections.abc import AsyncGenerator
from typing import Any

from docker.errors import APIError, DockerException, NotFound
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession
from sse_starlette.sse import EventSourceResponse

from app.config import ensure_deploy_log_dir
from app.database import get_session
from app.models.tables import GitHubRepo, RunStatus, TaskRun, TriggeredBy, User, utcnow
from app.security.auth import get_current_user
from app.services.docker_client import docker_service
from app.services.task_engine import task_engine

router = APIRouter(prefix="/api/containers", tags=["containers"])


@router.get("")
async def list_containers(
    include_ignored: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """List discovered Docker containers enriched with linked GitHub sync badges."""
    result = await docker_service.list_containers(include_ignored=include_ignored)
    repos = list((await session.exec(select(GitHubRepo))).all())
    repo_by_container = {r.linked_container: r for r in repos if r.linked_container}
    repo_by_fullname = {r.full_name.lower(): r for r in repos}

    for container in result.get("containers", []):
        matched_repo = repo_by_container.get(container["name"])
        if matched_repo is None and container.get("github_repo"):
            matched_repo = repo_by_fullname.get(str(container["github_repo"]).lower())
        if matched_repo is not None:
            container["github_sync"] = {
                "repo_id": matched_repo.id,
                "full_name": matched_repo.full_name,
                "branch": matched_repo.branch,
                "behind_count": matched_repo.behind_count,
                "last_local_sha": matched_repo.last_local_sha,
                "last_remote_sha": matched_repo.last_remote_sha,
                "last_action_status": matched_repo.last_action_status,
                "last_synced_at": (
                    matched_repo.last_synced_at.isoformat() if matched_repo.last_synced_at else None
                ),
            }
        else:
            container["github_sync"] = None
    return result


@router.get("/{name}/inspect")
async def inspect_container(
    name: str,
    _user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Inspect a container returning metadata, ports, mounts, and masked env variables."""
    try:
        return await docker_service.inspect_container(name)
    except NotFound:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Container '{name}' not found",
        )
    except (APIError, DockerException) as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Docker proxy unavailable: {exc}",
        )


@router.get("/{name}/logs/stream")
async def stream_container_logs(
    name: str,
    request: Request,
    tail: int = Query(default=200, ge=1, le=1000),
    level: str = Query(default="all", pattern="^(all|error|warn)$"),
    _user: User = Depends(get_current_user),
) -> EventSourceResponse:
    """Stream container logs on-demand via SSE without persisting logs in SQLite."""

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        async for entry in docker_service.stream_logs(name=name, tail=tail, level=level):
            if await request.is_disconnected():
                break
            if "error" in entry:
                yield {"event": "error", "data": json.dumps(entry)}
                break
            yield {"event": "log", "data": json.dumps(entry)}

    return EventSourceResponse(event_generator(), ping=15)


@router.post("/{name}/{action}")
async def container_action(
    name: str,
    action: str,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Execute start, stop, or restart on a container and record an audit log entry."""
    if action not in ("start", "stop", "restart"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Action must be one of: start, stop, restart",
        )

    started = utcnow()
    t0 = time.perf_counter()
    run = TaskRun(
        task_id=None,
        action_label=f"Docker {action}: {name}",
        triggered_by=TriggeredBy.user,
        status=RunStatus.running,
        started_at=started,
    )
    session.add(run)
    await session.commit()
    await session.refresh(run)
    assert run.id is not None

    task_engine.publish_event(
        "run_started",
        {
            "run_id": run.id,
            "action_label": run.action_label,
            "triggered_by": run.triggered_by.value,
            "status": "running",
        },
    )

    self_container = os.getenv("SELF_CONTAINER_NAME", "ops-panel")
    _, _, restart_marker = task_engine._handoff_paths(run.id)
    wrote_marker = False
    if action == "restart" and name == self_container:
        try:
            ensure_deploy_log_dir()
            restart_marker.write_text(f"container={name}\n", encoding="utf-8")
            wrote_marker = True
        except OSError:
            pass

    try:
        res = await docker_service.perform_action(name, action)
        if wrote_marker and restart_marker.is_file():
            try:
                restart_marker.unlink()
            except OSError:
                pass
        run.status = RunStatus.success
        run.exit_code = 0
        run.output_tail = f"Container {name} {action} -> {res.get('status')}"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        task_engine.publish_event(
            "run_finished",
            {
                "run_id": run.id,
                "status": run.status.value,
                "exit_code": 0,
                "duration_ms": run.duration_ms,
                "action_label": run.action_label,
                "triggered_by": run.triggered_by.value,
            },
        )
        return {**res, "run_id": run.id}
    except NotFound:
        if wrote_marker and restart_marker.is_file():
            try:
                restart_marker.unlink()
            except OSError:
                pass
        run.status = RunStatus.failed
        run.exit_code = 1
        run.output_tail = f"Container '{name}' not found"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        task_engine.publish_event(
            "run_finished",
            {"run_id": run.id, "status": run.status.value, "exit_code": 1},
        )
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Container '{name}' not found",
        )
    except (APIError, DockerException) as exc:
        if wrote_marker and restart_marker.is_file():
            try:
                restart_marker.unlink()
            except OSError:
                pass
        run.status = RunStatus.failed
        run.exit_code = 1
        run.output_tail = f"Docker error: {exc}"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        task_engine.publish_event(
            "run_finished",
            {"run_id": run.id, "status": run.status.value, "exit_code": 1},
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Docker proxy error: {exc}",
        )

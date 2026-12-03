"""Hermes Agentic API (/api/agent/*) with Scoped X-API-Key, 3-Tier Permissions & Dedicated OpenAPI."""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from docker.errors import APIError, DockerException, NotFound
from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Query, status
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import get_settings
from app.database import get_session
from app.models.schemas import (
    AgentContainerActionRequest,
    AgentTaskRunRequest,
    GitHubIssueCreate,
)
from app.models.tables import (
    ApiKey,
    ApprovalRequest,
    ApprovalStatus,
    GitHubRepo,
    Monitor,
    MonitorStatus,
    RunStatus,
    ServiceConfig,
    Task,
    TaskRun,
    TriggeredBy,
    utcnow,
)
from app.security.api_keys import authenticate_api_key, require_agent_scope
from app.security.auth import SESSION_COOKIE_NAME, verify_session_token
from app.services import github_ops
from app.services.docker_client import apply_service_overrides, docker_service
from app.services.host_metrics import host_metrics_collector
from app.services.notifier import notify_owner_channels
from app.services.port_scanner import get_auto_port_map
from app.services.task_engine import task_engine

router = APIRouter(prefix="/api/agent", tags=["hermes-agent"])


def _format_local_iso(dt: datetime | None = None) -> str:
    """Format timestamp into Asia/Jakarta (+07:00) ISO-8601 string for agent ergonomics."""
    try:
        tz = ZoneInfo(get_settings().tz)
    except Exception:
        tz = timezone(timedelta(hours=7))
    target = dt or utcnow()
    if target.tzinfo is None:
        target = target.replace(tzinfo=timezone.utc)
    return target.astimezone(tz).isoformat(timespec="seconds")


@router.get(
    "/openapi.json",
    summary="Hermes Agent OpenAPI Schema",
    description="Dedicated OpenAPI 3.1 tool schema covering only /api/agent/* endpoints.",
)
async def agent_openapi_schema(
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    session_cookie: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return a clean OpenAPI schema scoped exclusively to Hermes Agent endpoints."""
    authorized = False
    if x_api_key:
        key = await authenticate_api_key(session, x_api_key)
        if "read" in (key.scopes or []):
            authorized = True
        else:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="API key lacks required scope 'read'",
            )
    elif session_cookie and verify_session_token(session_cookie):
        authorized = True

    if not authorized:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Valid X-API-Key (read scope) or owner session cookie required",
        )

    agent_routes = [
        route
        for route in router.routes
        if getattr(route, "path", "") != "/api/agent/openapi.json"
    ]
    schema = get_openapi(
        title="Ops Panel — Hermes Agent Tool API",
        version="1.0.0",
        description=(
            "Scoped, token-efficient operational API for Hermes Agent. "
            "Arbitrary shell execution is prohibited; only pre-allowlisted tasks, "
            "read telemetry, safe restarts, GitHub operations, and Tier 3 approval requests are exposed."
        ),
        routes=agent_routes,
    )
    schema.setdefault("components", {}).setdefault("securitySchemes", {})["ApiKeyAuth"] = {
        "type": "apiKey",
        "in": "header",
        "name": "X-API-Key",
    }
    schema["security"] = [{"ApiKeyAuth": []}]
    return schema


@router.get(
    "/overview",
    summary="Get compact server overview",
    description=(
        "Token-efficient snapshot of Linux host metrics, unhealthy/stopped containers, "
        "down LAN monitors, last 3 failed tasks, and pending Tier 3 approval count."
    ),
)
async def agent_overview(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return ultra-compact overview JSON optimized for minimal LLM token usage."""
    metrics, docker_info = await asyncio.gather(
        asyncio.to_thread(host_metrics_collector.collect),
        docker_service.list_containers(include_ignored=False),
    )

    containers = docker_info.get("containers", [])
    running_count = sum(1 for c in containers if c.get("status") == "running")
    issues = [
        {
            "name": c.get("name"),
            "status": c.get("status"),
            "exit_code": c.get("exit_code"),
            "group": c.get("group"),
        }
        for c in containers
        if c.get("status") != "running" or c.get("health") == "unhealthy"
    ]

    down_monitors = list(
        (
            await session.exec(
                select(Monitor).where(
                    Monitor.enabled == True,
                    Monitor.last_status == MonitorStatus.down,
                )
            )
        ).all()
    )

    failed_runs = list(
        (
            await session.exec(
                select(TaskRun)
                .where(TaskRun.status.in_([RunStatus.failed, RunStatus.timeout]))  # type: ignore[attr-defined]
                .order_by(desc(TaskRun.started_at))
                .limit(3)
            )
        ).all()
    )

    pending_approvals = list(
        (
            await session.exec(
                select(ApprovalRequest).where(ApprovalRequest.status == ApprovalStatus.pending)
            )
        ).all()
    )

    return {
        "timestamp": _format_local_iso(),
        "host": {
            "cpu_pct": metrics["cpu_pct"],
            "ram_pct": metrics["ram_pct"],
            "disk_pct": metrics["disk_pct"],
            "temp_c": metrics["temp_c"],
            "uptime_hours": metrics["uptime_hours"],
        },
        "containers": {
            "total": len(containers),
            "running": running_count,
            "issues": issues,
        },
        "monitors_down": [
            {
                "id": m.id,
                "name": m.name,
                "target_url": m.target_url,
                "last_checked_at": _format_local_iso(m.last_checked_at)
                if m.last_checked_at
                else None,
            }
            for m in down_monitors
        ],
        "recent_failed_tasks": [
            {
                "id": r.task_id or r.id,
                "name": r.action_label,
                "failed_at": _format_local_iso(r.finished_at or r.started_at),
                "exit_code": r.exit_code,
            }
            for r in failed_runs
        ],
        "pending_approvals": len(pending_approvals),
    }


@router.get(
    "/containers",
    summary="List Docker containers",
    description="Return compact status list of discovered non-ignored Docker containers.",
)
async def agent_containers(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return compact container inventory for Hermes Agent."""
    res = await docker_service.list_containers(include_ignored=False)
    configs = list((await session.exec(select(ServiceConfig))).all())
    containers = apply_service_overrides(res.get("containers", []), configs)
    compact = [
        {
            "name": c["name"],
            "display_name": c["display_name"],
            "group": c["group"],
            "status": c["status"],
            "health": c["health"],
            "exit_code": c["exit_code"],
            "ports": [p["host_port"] for p in c["ports"] if p.get("host_port")],
            "custom_url": c.get("custom_url"),
            "github_repo": c["github_repo"],
        }
        for c in containers
    ]
    return {
        "docker_available": res.get("docker_available", False),
        "error": res.get("error"),
        "containers": compact,
    }


@router.get(
    "/logs/{container_name}",
    summary="Fetch container log tail",
    description="Read recent container logs on-demand with optional error-only filtering.",
)
async def agent_container_logs(
    container_name: str,
    tail: int = Query(default=50, ge=1, le=200),
    errors_only: bool = Query(default=True),
    _key: ApiKey = Depends(require_agent_scope("read")),
) -> dict[str, Any]:
    """Fetch bounded tail logs on demand for a Docker container."""
    try:
        entries = await docker_service.tail_logs(
            name=container_name,
            tail=tail,
            errors_only=errors_only,
        )
        return {
            "container": container_name,
            "errors_only": errors_only,
            "count": len(entries),
            "lines": [e["line"] for e in entries],
        }
    except NotFound:
        raise HTTPException(status_code=404, detail=f"Container '{container_name}' not found")
    except (APIError, DockerException) as exc:
        raise HTTPException(status_code=503, detail=f"Docker proxy unavailable: {exc}")


@router.get(
    "/ports",
    summary="List open server ports",
    description="Return compact Auto Port Map of exposed Docker and host listening ports.",
)
async def agent_ports(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return compact port map for Hermes Agent."""
    data = await get_auto_port_map(session=session)
    return {
        "lan_ip": data["lan_ip"],
        "ports": [
            {
                "port": p["port"],
                "protocol": p["protocol"],
                "source": p["source"],
                "service": p["service_name"],
                "url": p["url"],
                "custom_url": p.get("custom_url"),
            }
            for p in data["ports"]
        ],
    }


@router.get(
    "/monitors",
    summary="List LAN monitors",
    description="Return current status and latency of configured LAN HTTP/TCP monitors.",
)
async def agent_monitors(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Return compact monitor statuses."""
    monitors = list((await session.exec(select(Monitor))).all())
    return [
        {
            "id": m.id,
            "name": m.name,
            "group": m.group_name,
            "type": m.check_type.value,
            "target": m.target_url,
            "status": m.last_status.value,
            "latency_ms": m.last_latency_ms,
        }
        for m in monitors
    ]


@router.get(
    "/github",
    summary="List tracked GitHub repositories",
    description="Return cached commit sync status and latest Actions conclusion for tracked repos.",
)
async def agent_github_repos(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Return compact GitHub sync state."""
    repos = list((await session.exec(select(GitHubRepo))).all())
    return [
        {
            "id": r.id,
            "full_name": r.full_name,
            "branch": r.branch,
            "linked_container": r.linked_container,
            "behind_count": r.behind_count,
            "last_action_status": r.last_action_status,
        }
        for r in repos
    ]


@router.get(
    "/tasks",
    summary="List allowlisted tasks",
    description="Return ONLY enabled tasks with allow_agent=true that Hermes Agent may invoke.",
)
async def agent_list_tasks(
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Return strictly allowlisted tasks (allow_agent=true and enabled=true)."""
    result = await session.exec(
        select(Task).where(Task.allow_agent == True, Task.enabled == True)
    )
    return [
        {
            "id": t.id,
            "name": t.name,
            "description": t.description,
            "action_type": t.action_type.value,
            "requires_approval": t.requires_approval,
        }
        for t in result.all()
    ]


@router.post(
    "/tasks/{task_id}/run",
    summary="Invoke an allowlisted task",
    description=(
        "Execute a pre-allowlisted task (allow_agent=true). Tasks with requires_approval=true "
        "return 202 Accepted and enter the Tier 3 Approval Queue. "
        "Arbitrary shell commands are never accepted."
    ),
)
async def agent_run_task(
    task_id: int,
    body: AgentTaskRunRequest | None = None,
    api_key: ApiKey = Depends(require_agent_scope("run_task")),
    session: AsyncSession = Depends(get_session),
) -> JSONResponse:
    """Invoke an allowlisted task or queue Tier 3 approval if requires_approval=true."""
    task = await session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    if not task.allow_agent or not task.enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task is not allowlisted for AI agent execution",
        )

    reason = (body.reason if body else "").strip()

    if task.requires_approval:
        approval = ApprovalRequest(
            requested_by=api_key.name,
            action_type="run_task",
            payload={"task_id": task.id, "task_name": task.name},
            reason=reason or f"Agent requested execution of '{task.name}'",
            status=ApprovalStatus.pending,
            created_at=utcnow(),
        )
        session.add(approval)
        await session.commit()
        await session.refresh(approval)

        await notify_owner_channels(
            title=f"Tier 3 Approval Required: {task.name}",
            summary=f"Requested by {api_key.name} (Approval #{approval.id}). Reason: {approval.reason}",
            severity="warning",
            event="approval_required",
            context={"approval_id": approval.id, "task_id": task.id},
        )
        return JSONResponse(
            status_code=status.HTTP_202_ACCEPTED,
            content={
                "status": "pending_approval",
                "approval_id": approval.id,
                "message": "Action requires owner approval in Tier 3 Approval Queue.",
            },
        )

    run = await task_engine.start_task_by_id(
        task_id,
        triggered_by=TriggeredBy.hermes_agent,
        wait=False,
    )
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={
            "status": run.status.value,
            "run_id": run.id,
            "task_id": task.id,
            "triggered_by": TriggeredBy.hermes_agent.value,
        },
    )


@router.post(
    "/containers/{name}/restart",
    summary="Restart a Docker container",
    description="Tier 2 safe action: restart a named container and record audit history.",
)
async def agent_restart_container(
    name: str,
    api_key: ApiKey = Depends(require_agent_scope("docker_control")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Restart a Docker container under docker_control scope and log to task_runs."""
    t0 = time.perf_counter()
    run = TaskRun(
        task_id=None,
        action_label=f"Agent Docker restart: {name}",
        triggered_by=TriggeredBy.hermes_agent,
        status=RunStatus.running,
        started_at=utcnow(),
    )
    session.add(run)
    await session.commit()
    await session.refresh(run)

    try:
        res = await docker_service.perform_action(name, "restart")
        run.status = RunStatus.success
        run.exit_code = 0
        run.output_tail = f"[{api_key.name}] Restarted {name} -> {res.get('status')}"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        return {**res, "run_id": run.id, "triggered_by": TriggeredBy.hermes_agent.value}
    except NotFound:
        run.status = RunStatus.failed
        run.exit_code = 1
        run.output_tail = f"Container '{name}' not found"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        raise HTTPException(status_code=404, detail=f"Container '{name}' not found")
    except (APIError, DockerException) as exc:
        run.status = RunStatus.failed
        run.exit_code = 1
        run.output_tail = f"Docker error: {exc}"
        run.finished_at = utcnow()
        run.duration_ms = int((time.perf_counter() - t0) * 1000)
        session.add(run)
        await session.commit()
        raise HTTPException(status_code=503, detail=f"Docker proxy unavailable: {exc}")


@router.post(
    "/containers/{name}/stop",
    summary="Request stopping a Docker container (Tier 3 Approval)",
    description="Destructive Tier 3 action: always returns 202 Accepted and queues owner approval.",
)
async def agent_stop_container_approval(
    name: str,
    body: AgentContainerActionRequest | None = None,
    api_key: ApiKey = Depends(require_agent_scope("docker_control")),
    session: AsyncSession = Depends(get_session),
) -> JSONResponse:
    """Queue a destructive container stop request in Tier 3 Approval Queue."""
    reason = (body.reason if body else "").strip() or f"Agent requested stopping container '{name}'"
    approval = ApprovalRequest(
        requested_by=api_key.name,
        action_type="docker_stop",
        payload={"container_name": name},
        reason=reason,
        status=ApprovalStatus.pending,
        created_at=utcnow(),
    )
    session.add(approval)
    await session.commit()
    await session.refresh(approval)

    await notify_owner_channels(
        title=f"Tier 3 Approval Required: Stop container {name}",
        summary=f"Requested by {api_key.name} (Approval #{approval.id}). Reason: {reason}",
        severity="warning",
        event="approval_required",
        context={"approval_id": approval.id, "container_name": name},
    )
    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content={
            "status": "pending_approval",
            "approval_id": approval.id,
            "message": f"Stopping container '{name}' requires owner approval.",
        },
    )


@router.post(
    "/github/{repo_id}/sync",
    summary="Sync GitHub repository status",
    description="Refresh commit behind-count and latest GitHub Actions status for a tracked repo.",
)
async def agent_sync_repo(
    repo_id: int,
    _key: ApiKey = Depends(require_agent_scope("github_sync")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Trigger GitHub sync under github_sync scope."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        updated = await github_ops.sync_github_repo(session, repo)
        return {
            "id": updated.id,
            "full_name": updated.full_name,
            "branch": updated.branch,
            "behind_count": updated.behind_count,
            "last_action_status": updated.last_action_status,
        }
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"GitHub sync failed: {exc}")


@router.post(
    "/github/{repo_id}/issues",
    status_code=status.HTTP_201_CREATED,
    summary="Create a GitHub Issue",
    description="Open a new GitHub Issue on a tracked repository for incident or task tracking.",
)
async def agent_create_issue(
    repo_id: int,
    body: GitHubIssueCreate,
    _key: ApiKey = Depends(require_agent_scope("manage_issues")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Create a GitHub Issue under manage_issues scope."""
    repo = await session.get(GitHubRepo, repo_id)
    if repo is None:
        raise HTTPException(status_code=404, detail="Repository not found")
    try:
        return await github_ops.create_issue(
            session,
            repo,
            title=body.title,
            body=body.body,
            labels=body.labels,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Create issue failed: {exc}")


@router.get(
    "/approvals/{approval_id}",
    summary="Check Tier 3 approval status",
    description="Poll whether an owner approved or rejected a queued Tier 3 request.",
)
async def agent_approval_status(
    approval_id: int,
    _key: ApiKey = Depends(require_agent_scope("read")),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return status of a Tier 3 approval request."""
    req = await session.get(ApprovalRequest, approval_id)
    if req is None:
        raise HTTPException(status_code=404, detail="Approval request not found")
    return {
        "id": req.id,
        "action_type": req.action_type,
        "status": req.status.value,
        "created_at": _format_local_iso(req.created_at),
        "resolved_at": _format_local_iso(req.resolved_at) if req.resolved_at else None,
    }

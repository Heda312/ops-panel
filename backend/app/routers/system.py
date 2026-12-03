"""Host telemetry SSE, Auto Port Map, and overview aggregation router."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from typing import Any

from fastapi import APIRouter, Depends, Request
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession
from sse_starlette.sse import EventSourceResponse

from app.config import get_settings
from app.database import get_session
from app.models.tables import (
    ApprovalRequest,
    ApprovalStatus,
    GitHubRepo,
    Monitor,
    MonitorStatus,
    ServiceConfig,
    TaskRun,
    User,
)
from app.security.auth import get_current_user
from app.services.docker_client import apply_service_overrides, docker_service
from app.services.host_metrics import host_metrics_collector, resolve_effective_lan_ip
from app.services.port_scanner import get_auto_port_map

router = APIRouter(prefix="/api/system", tags=["system"])


@router.get("/metrics")
async def get_metrics_snapshot(
    _user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Return a single point-in-time host telemetry snapshot."""
    return await asyncio.to_thread(host_metrics_collector.collect)


@router.get("/metrics/stream")
async def stream_metrics(
    request: Request,
    _user: User = Depends(get_current_user),
) -> EventSourceResponse:
    """Stream host CPU, RAM, disk, load, temperature, and network metrics every 2 seconds."""

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        while True:
            if await request.is_disconnected():
                break
            snapshot = await asyncio.to_thread(host_metrics_collector.collect)
            yield {"event": "metrics", "data": json.dumps(snapshot)}
            try:
                await asyncio.sleep(2.0)
            except asyncio.CancelledError:
                break

    return EventSourceResponse(
        event_generator(),
        ping=15,
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/ports")
async def get_ports(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return sorted Auto Port Map combining Docker ports and host listening sockets."""
    return await get_auto_port_map(session=session)


@router.get("/overview")
async def get_overview_summary(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Return structured dashboard overview summary for the Web UI."""
    settings = get_settings()
    metrics, docker_info = await asyncio.gather(
        asyncio.to_thread(host_metrics_collector.collect),
        docker_service.list_containers(include_ignored=False),
    )

    service_configs = list((await session.exec(select(ServiceConfig))).all())
    monitors = list((await session.exec(select(Monitor))).all())
    repos = list((await session.exec(select(GitHubRepo))).all())
    pending_approvals = list(
        (
            await session.exec(
                select(ApprovalRequest)
                .where(ApprovalRequest.status == ApprovalStatus.pending)
                .order_by(desc(ApprovalRequest.created_at))
            )
        ).all()
    )
    recent_runs = list(
        (
            await session.exec(
                select(TaskRun).order_by(desc(TaskRun.started_at)).limit(10)
            )
        ).all()
    )

    containers = apply_service_overrides(docker_info.get("containers", []), service_configs)
    running_count = sum(1 for c in containers if c.get("status") == "running")
    container_issues = [
        c
        for c in containers
        if c.get("status") != "running" or c.get("health") in ("unhealthy",)
    ]
    monitors_down = [m for m in monitors if m.enabled and m.last_status == MonitorStatus.down]
    repos_behind = [r for r in repos if r.behind_count > 0]

    return {
        "lan_ip": resolve_effective_lan_ip(),
        "timezone": settings.tz,
        "metrics": metrics,
        "docker_available": docker_info.get("docker_available", False),
        "docker_error": docker_info.get("error"),
        "containers": {
            "total": len(containers),
            "running": running_count,
            "issues": container_issues,
            "items": containers[:12],
        },
        "monitors": {
            "total": len(monitors),
            "up": sum(1 for m in monitors if m.last_status == MonitorStatus.up),
            "down": len(monitors_down),
            "down_items": [m.model_dump(mode="json") for m in monitors_down],
        },
        "github": {
            "total_repos": len(repos),
            "behind_count": len(repos_behind),
            "behind_repos": [
                {
                    "id": r.id,
                    "full_name": r.full_name,
                    "branch": r.branch,
                    "linked_container": r.linked_container,
                    "behind_count": r.behind_count,
                    "last_action_status": r.last_action_status,
                }
                for r in repos_behind
            ],
        },
        "pending_approvals": [a.model_dump(mode="json") for a in pending_approvals],
        "recent_runs": [r.model_dump(mode="json") for r in recent_runs],
    }

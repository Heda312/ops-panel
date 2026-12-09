"""Dynamic Task Engine router: hot-reload CRUD, manual/test runs, SSE live output, and Audit Log."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from typing import Any

from apscheduler.triggers.cron import CronTrigger
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession
from sse_starlette.sse import EventSourceResponse

from app.config import get_settings
from app.database import get_session, get_session_factory
from app.models.schemas import (
    TaskCreate,
    TaskPublic,
    TaskRunPublic,
    TaskTemplatePublic,
    TaskTestRunRequest,
    TaskUpdate,
)
from app.models.tables import (
    ActionType,
    RunStatus,
    Task,
    TaskRun,
    TriggeredBy,
    TriggerType,
    User,
    utcnow,
)
from app.security.auth import get_current_user
from app.security.webhooks import generate_webhook_token
from app.services.backup_engine import get_task_templates
from app.services.task_engine import format_sse_frame, task_engine

router = APIRouter(tags=["tasks"])


def _validate_action_config(action_type: ActionType, action_config: dict[str, Any]) -> None:
    """Validate action_config requirements for any single or pipeline-step action type."""
    if action_type == ActionType.shell and not str(action_config.get("command") or "").strip():
        raise HTTPException(status_code=400, detail="Shell task requires 'command' in action_config")
    if action_type == ActionType.http and not str(action_config.get("url") or "").strip():
        raise HTTPException(status_code=400, detail="HTTP task requires 'url' in action_config")
    if action_type == ActionType.docker and not str(action_config.get("container_name") or "").strip():
        raise HTTPException(
            status_code=400, detail="Docker task requires 'container_name' in action_config"
        )
    if action_type == ActionType.ssh:
        if not action_config.get("ssh_connection_id"):
            raise HTTPException(
                status_code=400, detail="SSH task requires 'ssh_connection_id' in action_config"
            )
        if not str(action_config.get("command") or "").strip():
            raise HTTPException(
                status_code=400, detail="SSH task requires 'command' in action_config"
            )
        remote_shell = str(action_config.get("remote_shell") or "sh").strip().lower()
        if remote_shell not in ("sh", "powershell", "cmd"):
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported SSH remote_shell '{remote_shell}' (allowed: sh, powershell, cmd)",
            )
    if action_type == ActionType.db_backup:
        if not action_config.get("source_connection_id"):
            raise HTTPException(
                status_code=400,
                detail="Database Backup task requires 'source_connection_id' in action_config",
            )
        destinations = action_config.get("destinations")
        if destinations is not None:
            if not isinstance(destinations, list) or len(destinations) == 0:
                raise HTTPException(
                    status_code=400,
                    detail="Database Backup 'destinations' must include at least one destination",
                )
            for idx, dest in enumerate(destinations, start=1):
                if not isinstance(dest, dict):
                    raise HTTPException(status_code=400, detail=f"Destination #{idx} must be an object")
                dtype = str(dest.get("type") or "local").strip().lower()
                if dtype not in ("local", "rclone", "sftp", "notifier_file"):
                    raise HTTPException(
                        status_code=400,
                        detail=f"Destination #{idx} has unsupported type '{dtype}'",
                    )
                if dtype in ("rclone", "sftp", "notifier_file") and not dest.get("connection_id"):
                    raise HTTPException(
                        status_code=400,
                        detail=f"Destination #{idx} ({dtype}) requires a Vault connection",
                    )
    if action_type == ActionType.pipeline:
        steps = action_config.get("steps")
        if not isinstance(steps, list) or len(steps) == 0:
            raise HTTPException(
                status_code=400, detail="Pipeline task requires at least one step in 'steps'"
            )
        if len(steps) > 20:
            raise HTTPException(status_code=400, detail="Pipeline supports at most 20 steps")
        for idx, step in enumerate(steps, start=1):
            if not isinstance(step, dict):
                raise HTTPException(status_code=400, detail=f"Pipeline step #{idx} must be an object")
            raw_type = str(step.get("action_type") or "").strip().lower()
            try:
                step_action = ActionType(raw_type)
            except ValueError:
                raise HTTPException(
                    status_code=400,
                    detail=f"Pipeline step #{idx} has unsupported action_type '{raw_type}'",
                )
            if step_action == ActionType.pipeline:
                raise HTTPException(
                    status_code=400,
                    detail=f"Pipeline step #{idx} cannot nest another pipeline",
                )
            step_cfg = step.get("action_config")
            if not isinstance(step_cfg, dict):
                raise HTTPException(
                    status_code=400,
                    detail=f"Pipeline step #{idx} requires 'action_config' object",
                )
            _validate_action_config(step_action, step_cfg)


def _validate_task_payload(
    action_type: ActionType,
    action_config: dict[str, Any],
    trigger_type: TriggerType,
    trigger_config: dict[str, Any],
) -> None:
    """Validate task action_config and cron syntax before saving."""
    _validate_action_config(action_type, action_config)

    if trigger_type == TriggerType.cron:
        cron_expr = str(trigger_config.get("cron_expr") or "").strip()
        if not cron_expr:
            raise HTTPException(
                status_code=400, detail="Cron trigger requires 'cron_expr' (5-field crontab)"
            )
        try:
            CronTrigger.from_crontab(cron_expr, timezone=get_settings().tz)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid cron expression: {exc}")


def _to_task_public(task: Task, webhook_token_once: str | None = None) -> TaskPublic:
    assert task.id is not None
    safe_trigger_cfg = dict(task.trigger_config)
    if "webhook_token_hash" in safe_trigger_cfg:
        safe_trigger_cfg["webhook_configured"] = True
        safe_trigger_cfg.pop("webhook_token_hash", None)
    return TaskPublic(
        id=task.id,
        name=task.name,
        description=task.description,
        action_type=task.action_type,
        action_config=task.action_config,
        trigger_type=task.trigger_type,
        trigger_config=safe_trigger_cfg,
        notifier_connection_ids=task.notifier_connection_ids,
        notify_on=task.notify_on,
        allow_agent=task.allow_agent,
        requires_approval=task.requires_approval,
        enabled=task.enabled,
        created_at=task.created_at,
        updated_at=task.updated_at,
        webhook_token_once=webhook_token_once,
    )


def _to_run_public(run: TaskRun) -> TaskRunPublic:
    assert run.id is not None
    return TaskRunPublic(
        id=run.id,
        task_id=run.task_id,
        action_label=run.action_label,
        triggered_by=run.triggered_by,
        status=run.status,
        exit_code=run.exit_code,
        output_tail=run.output_tail,
        started_at=run.started_at,
        finished_at=run.finished_at,
        duration_ms=run.duration_ms,
    )


@router.get("/api/tasks/templates", response_model=list[TaskTemplatePublic])
async def list_task_templates(
    _user: User = Depends(get_current_user),
) -> list[TaskTemplatePublic]:
    """Return curated automation starter templates (DB backups, SSH ops, scripts, pipelines)."""
    return get_task_templates()


@router.get("/api/tasks", response_model=list[TaskPublic])
async def list_tasks(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[TaskPublic]:
    """List all dynamic tasks stored in SQLite."""
    result = await session.exec(select(Task).order_by(desc(Task.created_at)))
    return [_to_task_public(t) for t in result.all()]


@router.post("/api/tasks", response_model=TaskPublic, status_code=status.HTTP_201_CREATED)
async def create_task(
    body: TaskCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> TaskPublic:
    """Create a dynamic task and immediately hot-reload its APScheduler job if cron."""
    trigger_config = dict(body.trigger_config)
    webhook_token_once: str | None = None
    if body.trigger_type == TriggerType.webhook:
        webhook_token_once, token_hash = generate_webhook_token()
        trigger_config["webhook_token_hash"] = token_hash

    _validate_task_payload(body.action_type, body.action_config, body.trigger_type, trigger_config)

    task = Task(
        name=body.name.strip(),
        description=body.description.strip(),
        action_type=body.action_type,
        action_config=body.action_config,
        trigger_type=body.trigger_type,
        trigger_config=trigger_config,
        notifier_connection_ids=body.notifier_connection_ids,
        notify_on=body.notify_on,
        allow_agent=body.allow_agent,
        requires_approval=body.requires_approval,
        enabled=body.enabled,
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    session.add(task)
    await session.commit()
    await session.refresh(task)

    task_engine.upsert_cron_job(task)
    return _to_task_public(task, webhook_token_once=webhook_token_once)


@router.put("/api/tasks/{task_id}", response_model=TaskPublic)
async def update_task(
    task_id: int,
    body: TaskUpdate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> TaskPublic:
    """Update a dynamic task and hot-reload its APScheduler schedule immediately."""
    task = await session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")

    updates = body.model_dump(exclude_unset=True, exclude={"rotate_webhook_token"})
    next_action_type = updates.get("action_type", task.action_type)
    next_action_config = updates.get("action_config", task.action_config)
    next_trigger_type = updates.get("trigger_type", task.trigger_type)
    next_trigger_config = dict(updates.get("trigger_config", task.trigger_config))

    webhook_token_once: str | None = None
    if next_trigger_type == TriggerType.webhook:
        existing_hash = task.trigger_config.get("webhook_token_hash")
        if body.rotate_webhook_token or not existing_hash:
            webhook_token_once, token_hash = generate_webhook_token()
            next_trigger_config["webhook_token_hash"] = token_hash
        else:
            next_trigger_config["webhook_token_hash"] = existing_hash

    _validate_task_payload(
        next_action_type, next_action_config, next_trigger_type, next_trigger_config
    )

    for key, val in updates.items():
        if key == "trigger_config":
            setattr(task, key, next_trigger_config)
        else:
            setattr(task, key, val)
    task.trigger_config = next_trigger_config
    task.updated_at = utcnow()

    session.add(task)
    await session.commit()
    await session.refresh(task)

    task_engine.upsert_cron_job(task)
    return _to_task_public(task, webhook_token_once=webhook_token_once)


@router.delete("/api/tasks/{task_id}")
async def delete_task(
    task_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Delete a dynamic task and remove any scheduled cron job."""
    task = await session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    task_engine.remove_cron_job(task_id)
    await session.delete(task)
    await session.commit()
    return {"ok": True}


@router.post("/api/tasks/{task_id}/run")
async def run_task_now(
    task_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Trigger immediate execution of a saved task and return run_id for live SSE streaming."""
    task = await session.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.user, wait=False)
    return {"run_id": run.id, "status": run.status.value}


@router.post("/api/tasks/test-run")
async def test_run_task(
    body: TaskTestRunRequest,
    _user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Execute an unsaved task configuration as a live-streamed Test Run."""
    _validate_task_payload(body.action_type, body.action_config, TriggerType.manual, {})
    run = await task_engine.start_ephemeral_run(
        action_label=f"Test Run: {body.name.strip() or 'Untitled'}",
        action_type=body.action_type,
        action_config=body.action_config,
        triggered_by=TriggeredBy.user,
        wait=False,
    )
    return {"run_id": run.id, "status": run.status.value}


@router.get("/api/task-runs", response_model=list[TaskRunPublic])
async def list_task_runs(
    limit: int = Query(default=50, ge=0, le=2000),
    task_id: int | None = Query(default=None),
    triggered_by: TriggeredBy | None = Query(default=None),
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[TaskRunPublic]:
    """List execution audit history from task_runs (limit=0 returns all records up to safety cap)."""
    stmt = select(TaskRun).order_by(desc(TaskRun.started_at))
    if task_id is not None:
        stmt = stmt.where(TaskRun.task_id == task_id)
    if triggered_by is not None:
        stmt = stmt.where(TaskRun.triggered_by == triggered_by)
    if limit > 0:
        stmt = stmt.limit(limit)
    else:
        stmt = stmt.limit(2000)
    result = await session.exec(stmt)
    return [_to_run_public(r) for r in result.all()]


@router.get("/api/task-runs/events")
async def stream_task_run_events(
    request: Request,
    _user: User = Depends(get_current_user),
) -> EventSourceResponse:
    """Stream real-time automation events (run_started, run_updated, run_finished, github_webhook)."""

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        yield {"event": "ready", "data": format_sse_frame({"type": "ready", "ts": utcnow().isoformat()})}
        async for frame in task_engine.subscribe_events():
            if await request.is_disconnected():
                break
            yield {"event": "update", "data": format_sse_frame(frame)}

    return EventSourceResponse(
        event_generator(),
        ping=15,
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.get("/api/task-runs/{run_id}/stream")
async def stream_task_run(
    run_id: int,
    request: Request,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> EventSourceResponse:
    """Stream live stdout/stderr output of a task run (or tail handoff log / replay persisted tail)."""
    run = await session.get(TaskRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Task run not found")

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        if run.status != RunStatus.running and run_id not in task_engine.hub._buffers:
            replay_ts = (run.finished_at or run.started_at or utcnow()).isoformat()
            for line in (run.output_tail or "").splitlines():
                yield {
                    "event": "output",
                    "data": format_sse_frame({"type": "log", "line": line, "ts": replay_ts}),
                }
            yield {
                "event": "done",
                "data": format_sse_frame(
                    {
                        "type": "done",
                        "run_id": run_id,
                        "status": run.status.value,
                        "exit_code": run.exit_code,
                        "duration_ms": run.duration_ms,
                        "ts": replay_ts,
                    }
                ),
            }
            return

        # Active run inherited across container restart (not in local memory hub): tail handoff log & DB
        if run.status == RunStatus.running and run_id not in task_engine.hub._buffers:
            sent_lines = 0
            factory = get_session_factory()
            while True:
                if await request.is_disconnected():
                    break
                handoff_text = task_engine.read_handoff_log(run_id)
                async with factory() as db:
                    fresh = await db.get(TaskRun, run_id)
                if fresh is None:
                    break
                combined = handoff_text if handoff_text is not None else (fresh.output_tail or "")
                lines = combined.splitlines()
                now_iso = utcnow().isoformat()
                if len(lines) > sent_lines:
                    for line in lines[sent_lines:]:
                        yield {
                            "event": "output",
                            "data": format_sse_frame({"type": "log", "line": line, "ts": now_iso}),
                        }
                    sent_lines = len(lines)
                if fresh.status != RunStatus.running:
                    yield {
                        "event": "done",
                        "data": format_sse_frame(
                            {
                                "type": "done",
                                "run_id": run_id,
                                "status": fresh.status.value,
                                "exit_code": fresh.exit_code,
                                "duration_ms": fresh.duration_ms,
                                "ts": (fresh.finished_at or utcnow()).isoformat(),
                            }
                        ),
                    }
                    return
                await asyncio.sleep(1.0)
            return

        async for frame in task_engine.hub.subscribe(run_id):
            if await request.is_disconnected():
                break
            ev_name = "done" if frame.get("type") == "done" else "output"
            yield {"event": ev_name, "data": format_sse_frame(frame)}

    return EventSourceResponse(
        event_generator(),
        ping=15,
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )

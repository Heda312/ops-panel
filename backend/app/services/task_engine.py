"""Dynamic Task Engine: APScheduler hot-reload, shell timeout kill, HTTP, Docker, and live SSE pubsub."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import time
from collections.abc import AsyncGenerator
from typing import Any

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from sqlmodel import select

from app.config import get_settings
from app.database import get_session_factory
from app.models.tables import (
    ActionType,
    Connection,
    NotifyOn,
    RunStatus,
    Task,
    TaskRun,
    TriggeredBy,
    TriggerType,
    utcnow,
)
from app.security.vault import decrypt_dict
from app.services.docker_client import docker_service
from app.services.host_metrics import host_metrics_collector
from app.services.notifier import (
    dispatch_notification,
    extract_error_tail_lines,
    notify_owner_channels,
)

MAX_OUTPUT_TAIL_BYTES = 10 * 1024  # Hard cap: 10 KB persisted in SQLite


def truncate_output_tail(text: str, max_bytes: int = MAX_OUTPUT_TAIL_BYTES) -> str:
    """Retain at most the trailing 10 KB of task output for SQLite persistence."""
    encoded = text.encode("utf-8", errors="replace")
    if len(encoded) <= max_bytes:
        return text
    return encoded[-max_bytes:].decode("utf-8", errors="ignore")


class RunStreamHub:
    """In-memory pub/sub buffer streaming live stdout/stderr frames for active task runs."""

    def __init__(self) -> None:
        self._buffers: dict[int, list[dict[str, Any]]] = {}
        self._subscribers: dict[int, list[asyncio.Queue[dict[str, Any] | None]]] = {}
        self._finished: set[int] = set()

    def start_run(self, run_id: int) -> None:
        self._buffers[run_id] = []
        self._subscribers.setdefault(run_id, [])
        self._finished.discard(run_id)
        # Keep memory bounded to last 100 runs
        if len(self._buffers) > 100:
            oldest = sorted(self._buffers.keys())[0]
            if oldest in self._finished:
                self._buffers.pop(oldest, None)
                self._subscribers.pop(oldest, None)
                self._finished.discard(oldest)

    def publish(self, run_id: int, event: dict[str, Any]) -> None:
        buf = self._buffers.setdefault(run_id, [])
        buf.append(event)
        if len(buf) > 1000:
            del buf[: len(buf) - 1000]
        for q in list(self._subscribers.get(run_id, [])):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def finish(self, run_id: int, summary: dict[str, Any]) -> None:
        self.publish(run_id, {"type": "done", **summary})
        self._finished.add(run_id)
        for q in list(self._subscribers.get(run_id, [])):
            try:
                q.put_nowait(None)
            except asyncio.QueueFull:
                pass

    async def subscribe(self, run_id: int) -> AsyncGenerator[dict[str, Any], None]:
        """Replay buffered lines and yield live events until the run completes."""
        q: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=500)
        subs = self._subscribers.setdefault(run_id, [])
        subs.append(q)
        try:
            existing = list(self._buffers.get(run_id, []))
            for ev in existing:
                yield ev
            if run_id in self._finished:
                return
            while True:
                item = await q.get()
                if item is None:
                    break
                yield item
        finally:
            if q in subs:
                subs.remove(q)


class TaskEngine:
    """Orchestrates dynamic tasks, APScheduler cron hot-reloads, timeouts, and system watchdogs."""

    def __init__(self) -> None:
        self.scheduler: AsyncIOScheduler | None = None
        self.hub = RunStreamHub()
        self._active_tasks: set[asyncio.Task[Any]] = set()
        self._last_disk_alert_ts: float = 0.0
        self._known_unhealthy_containers: set[str] = set()

    def attach_scheduler(self, scheduler: AsyncIOScheduler) -> None:
        self.scheduler = scheduler

    async def drain_active_tasks(self, timeout: float = 5.0) -> None:
        """Await or cancel any in-flight background task runs before shutdown."""
        if not self._active_tasks:
            return
        pending = list(self._active_tasks)
        _done, still_pending = await asyncio.wait(pending, timeout=timeout)
        for task in still_pending:
            task.cancel()
        if still_pending:
            await asyncio.gather(*still_pending, return_exceptions=True)

    def _cron_job_id(self, task_id: int) -> str:
        return f"dynamic_task_{task_id}"

    async def sync_all_cron_jobs(self) -> None:
        """Load all enabled cron tasks from SQLite into APScheduler."""
        if self.scheduler is None:
            return
        factory = get_session_factory()
        async with factory() as session:
            result = await session.exec(
                select(Task).where(Task.trigger_type == TriggerType.cron, Task.enabled == True)
            )
            for task in result.all():
                self.upsert_cron_job(task)

    def upsert_cron_job(self, task: Task) -> None:
        """Hot-add, hot-update, or remove a cron task in APScheduler without container restart."""
        if self.scheduler is None or task.id is None:
            return
        job_id = self._cron_job_id(task.id)
        if self.scheduler.get_job(job_id) is not None:
            self.scheduler.remove_job(job_id)

        if not task.enabled or task.trigger_type != TriggerType.cron:
            return

        cron_expr = str(task.trigger_config.get("cron_expr") or "").strip()
        if not cron_expr:
            return

        tz = get_settings().tz
        trigger = CronTrigger.from_crontab(cron_expr, timezone=tz)
        self.scheduler.add_job(
            self._run_cron_callback,
            trigger=trigger,
            id=job_id,
            args=[task.id],
            replace_existing=True,
            max_instances=1,
        )

    def remove_cron_job(self, task_id: int) -> None:
        """Remove a deleted task's cron job from APScheduler."""
        if self.scheduler is None:
            return
        job_id = self._cron_job_id(task_id)
        if self.scheduler.get_job(job_id) is not None:
            self.scheduler.remove_job(job_id)

    async def _run_cron_callback(self, task_id: int) -> None:
        await self.start_task_by_id(task_id, triggered_by=TriggeredBy.cron)

    async def _terminate_subprocess(self, proc: asyncio.subprocess.Process) -> None:
        """Gracefully send SIGTERM, wait briefly, then enforce SIGKILL on hung subprocesses."""
        if proc.returncode is not None:
            return
        try:
            if os.name != "nt":
                try:
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                except ProcessLookupError:
                    return
            else:
                proc.terminate()
        except ProcessLookupError:
            return

        try:
            await asyncio.wait_for(proc.wait(), timeout=3.0)
            return
        except asyncio.TimeoutError:
            pass

        if proc.returncode is None:
            try:
                if os.name != "nt":
                    os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                else:
                    proc.kill()
            except ProcessLookupError:
                return
            try:
                await asyncio.wait_for(proc.wait(), timeout=2.0)
            except asyncio.TimeoutError:
                pass

    async def _execute_shell(
        self,
        run_id: int,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Run a shell command with mandatory timeout_sec (default 60s) and SIGTERM->SIGKILL."""
        command = str(action_config.get("command") or "").strip()
        if not command:
            return RunStatus.failed, 1, "Shell task missing 'command' in action_config."

        cwd = str(action_config.get("cwd") or "").strip() or None
        raw_timeout = action_config.get("timeout_sec", 60)
        try:
            timeout_sec = max(1, min(int(raw_timeout), 3600))
        except (TypeError, ValueError):
            timeout_sec = 60

        kwargs: dict[str, Any] = {
            "stdout": asyncio.subprocess.PIPE,
            "stderr": asyncio.subprocess.STDOUT,
            "cwd": cwd,
        }
        if os.name != "nt":
            kwargs["start_new_session"] = True

        proc = await asyncio.create_subprocess_shell(command, **kwargs)
        output_chunks: list[str] = []

        async def _consume() -> None:
            assert proc.stdout is not None
            while True:
                raw_line = await proc.stdout.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                output_chunks.append(line)
                self.hub.publish(run_id, {"type": "log", "line": line})

        reader_task = asyncio.create_task(_consume())
        try:
            await asyncio.wait_for(proc.wait(), timeout=float(timeout_sec))
            await reader_task
            exit_code = int(proc.returncode or 0)
            status = RunStatus.success if exit_code == 0 else RunStatus.failed
            return status, exit_code, "\n".join(output_chunks)
        except asyncio.TimeoutError:
            await self._terminate_subprocess(proc)
            reader_task.cancel()
            try:
                await reader_task
            except (asyncio.CancelledError, Exception):
                pass
            timeout_msg = f"[TIMEOUT] Command exceeded {timeout_sec}s limit and was terminated."
            output_chunks.append(timeout_msg)
            self.hub.publish(run_id, {"type": "log", "line": timeout_msg})
            return RunStatus.timeout, -9, "\n".join(output_chunks)

    async def _execute_http(
        self,
        run_id: int,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Execute an HTTP request task with optional Connections Vault credential injection."""
        method = str(action_config.get("method") or "GET").upper()
        url = str(action_config.get("url") or "").strip()
        if not url:
            return RunStatus.failed, 1, "HTTP task missing 'url' in action_config."

        headers: dict[str, str] = {}
        raw_headers = action_config.get("headers")
        if isinstance(raw_headers, dict):
            headers = {str(k): str(v) for k, v in raw_headers.items()}

        body = action_config.get("body")
        conn_id = action_config.get("connection_id")
        vault_secrets: dict[str, str] = {}
        if conn_id:
            factory = get_session_factory()
            async with factory() as db:
                conn = await db.get(Connection, int(conn_id))
                if conn is not None:
                    decrypted = decrypt_dict(conn.config_encrypted)
                    vault_secrets = {str(k): str(v) for k, v in decrypted.items() if v is not None}
                    token = (
                        vault_secrets.get("token")
                        or vault_secrets.get("api_key")
                        or vault_secrets.get("secret")
                    )
                    if token and "Authorization" not in headers:
                        headers["Authorization"] = f"Bearer {token}"

        # Template substitution {{vault.<key>}} in URL/headers without leaking secrets to logs
        resolved_url = url
        resolved_headers = dict(headers)
        for k, v in vault_secrets.items():
            placeholder = f"{{{{vault.{k}}}}}"
            resolved_url = resolved_url.replace(placeholder, v)
            resolved_headers = {hk: hv.replace(placeholder, v) for hk, hv in resolved_headers.items()}

        timeout_sec = max(1, min(int(action_config.get("timeout_sec", 30)), 300))
        self.hub.publish(run_id, {"type": "log", "line": f"-> {method} {url}"})

        try:
            async with httpx.AsyncClient(timeout=float(timeout_sec), follow_redirects=True) as client:
                if isinstance(body, (dict, list)):
                    resp = await client.request(method, resolved_url, headers=resolved_headers, json=body)
                elif isinstance(body, str) and body.strip():
                    resp = await client.request(method, resolved_url, headers=resolved_headers, content=body)
                else:
                    resp = await client.request(method, resolved_url, headers=resolved_headers)

            preview = resp.text[:4000]
            out = f"HTTP {resp.status_code}\n{preview}"
            self.hub.publish(run_id, {"type": "log", "line": f"<- HTTP {resp.status_code}"})
            if preview:
                self.hub.publish(run_id, {"type": "log", "line": preview[:1200]})
            ok = 200 <= resp.status_code < 400
            return (RunStatus.success if ok else RunStatus.failed), resp.status_code, out
        except Exception as exc:
            msg = f"HTTP request failed: {exc}"
            self.hub.publish(run_id, {"type": "log", "line": msg})
            return RunStatus.failed, 1, msg

    async def _execute_docker(
        self,
        run_id: int,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Execute a Docker container lifecycle action via docker-socket-proxy."""
        container_name = str(action_config.get("container_name") or "").strip()
        operation = str(action_config.get("operation") or "restart").strip().lower()
        if not container_name:
            return RunStatus.failed, 1, "Docker task missing 'container_name'."
        if operation not in ("start", "stop", "restart"):
            return RunStatus.failed, 1, f"Unsupported Docker operation: {operation}"

        self.hub.publish(run_id, {"type": "log", "line": f"Docker {operation} -> {container_name}"})
        try:
            res = await docker_service.perform_action(container_name, operation)
            msg = f"Container '{container_name}' {operation} succeeded (status: {res.get('status')})"
            self.hub.publish(run_id, {"type": "log", "line": msg})
            return RunStatus.success, 0, msg
        except Exception as exc:
            msg = f"Docker {operation} failed for '{container_name}': {exc}"
            self.hub.publish(run_id, {"type": "log", "line": msg})
            return RunStatus.failed, 1, msg

    async def _run_execution_pipeline(
        self,
        run_id: int,
        action_type: ActionType,
        action_config: dict[str, Any],
        action_label: str,
        notifier_connection_ids: list[int],
        notify_on: NotifyOn,
        triggered_by: TriggeredBy,
        post_restart_container: str | None = None,
    ) -> TaskRun:
        """Execute task action, persist output tail (<=10KB), publish SSE done, and dispatch alerts."""
        t0 = time.perf_counter()
        self.hub.start_run(run_id)
        try:
            if action_type == ActionType.shell:
                run_status, exit_code, raw_output = await self._execute_shell(run_id, action_config)
            elif action_type == ActionType.http:
                run_status, exit_code, raw_output = await self._execute_http(run_id, action_config)
            elif action_type == ActionType.docker:
                run_status, exit_code, raw_output = await self._execute_docker(run_id, action_config)
            else:
                run_status, exit_code, raw_output = RunStatus.failed, 1, f"Unknown action_type {action_type}"

            if run_status == RunStatus.success and post_restart_container:
                restart_status, restart_code, restart_out = await self._execute_docker(
                    run_id,
                    {"container_name": post_restart_container, "operation": "restart"},
                )
                raw_output = f"{raw_output}\n{restart_out}" if raw_output else restart_out
                if restart_status != RunStatus.success:
                    run_status = restart_status
                    exit_code = restart_code
        except Exception as exc:
            run_status, exit_code, raw_output = RunStatus.failed, 1, f"Unhandled execution error: {exc}"
            self.hub.publish(run_id, {"type": "log", "line": raw_output})

        duration_ms = int((time.perf_counter() - t0) * 1000)
        capped_tail = truncate_output_tail(raw_output)

        factory = get_session_factory()
        async with factory() as db:
            run = await db.get(TaskRun, run_id)
            assert run is not None
            run.status = run_status
            run.exit_code = exit_code
            run.output_tail = capped_tail
            run.finished_at = utcnow()
            run.duration_ms = duration_ms
            db.add(run)
            await db.commit()
            await db.refresh(run)

        self.hub.finish(
            run_id,
            {
                "run_id": run_id,
                "status": run_status.value,
                "exit_code": exit_code,
                "duration_ms": duration_ms,
            },
        )

        failed = run_status in (RunStatus.failed, RunStatus.timeout)
        should_notify = notify_on == NotifyOn.always or (notify_on == NotifyOn.fail_only and failed)
        if should_notify and (notifier_connection_ids or failed):
            error_lines = extract_error_tail_lines(capped_tail, max_lines=15)
            await dispatch_notification(
                connection_ids=notifier_connection_ids,
                title=f"Task {run_status.value.upper()}: {action_label}",
                summary=(
                    f"Triggered by {triggered_by.value} | "
                    f"exit_code={exit_code} | duration={duration_ms}ms"
                ),
                severity="critical" if failed else "info",
                event="task_failed" if failed else "task_completed",
                error_lines=error_lines,
                context={
                    "run_id": run_id,
                    "action_label": action_label,
                    "status": run_status.value,
                    "exit_code": exit_code,
                },
                include_hermes_webhooks=failed,
            )

        return run

    async def start_task_by_id(
        self,
        task_id: int,
        triggered_by: TriggeredBy,
        wait: bool = False,
    ) -> TaskRun:
        """Create a TaskRun record for a saved task and run it in the background (or await if wait=True)."""
        factory = get_session_factory()
        async with factory() as db:
            task = await db.get(Task, task_id)
            if task is None:
                raise ValueError(f"Task {task_id} not found")
            run = TaskRun(
                task_id=task.id,
                action_label=task.name,
                triggered_by=triggered_by,
                status=RunStatus.running,
                started_at=utcnow(),
            )
            db.add(run)
            await db.commit()
            await db.refresh(run)
            assert run.id is not None

            coro = self._run_execution_pipeline(
                run_id=run.id,
                action_type=task.action_type,
                action_config=dict(task.action_config),
                action_label=task.name,
                notifier_connection_ids=list(task.notifier_connection_ids),
                notify_on=task.notify_on,
                triggered_by=triggered_by,
            )

        if wait:
            return await coro

        bg = asyncio.create_task(coro)
        self._active_tasks.add(bg)
        bg.add_done_callback(self._active_tasks.discard)
        return run

    async def start_ephemeral_run(
        self,
        action_label: str,
        action_type: ActionType,
        action_config: dict[str, Any],
        triggered_by: TriggeredBy = TriggeredBy.user,
        wait: bool = False,
        post_restart_container: str | None = None,
    ) -> TaskRun:
        """Start an ad-hoc execution (Test Run or Pull & Rebuild) with live SSE output streaming."""
        factory = get_session_factory()
        async with factory() as db:
            run = TaskRun(
                task_id=None,
                action_label=action_label,
                triggered_by=triggered_by,
                status=RunStatus.running,
                started_at=utcnow(),
            )
            db.add(run)
            await db.commit()
            await db.refresh(run)
            assert run.id is not None

        coro = self._run_execution_pipeline(
            run_id=run.id,
            action_type=action_type,
            action_config=dict(action_config),
            action_label=action_label,
            notifier_connection_ids=[],
            notify_on=NotifyOn.never,
            triggered_by=triggered_by,
            post_restart_container=post_restart_container,
        )
        if wait:
            return await coro

        bg = asyncio.create_task(coro)
        self._active_tasks.add(bg)
        bg.add_done_callback(self._active_tasks.discard)
        return run

    async def run_system_watchdog_tick(self) -> None:
        """Check disk threshold and container failures; fire alerts with log tails and event tasks."""
        settings = get_settings()
        metrics = await asyncio.to_thread(host_metrics_collector.collect)
        disk_pct = float(metrics.get("disk_pct", 0.0))
        now = time.monotonic()

        # 1) Disk threshold alert (cooldown 30 minutes)
        if disk_pct >= settings.disk_alert_threshold_pct and (now - self._last_disk_alert_ts) > 1800:
            self._last_disk_alert_ts = now
            summary = (
                f"Root disk usage reached {disk_pct:.1f}% "
                f"(threshold {settings.disk_alert_threshold_pct:.0f}%)."
            )
            await notify_owner_channels(
                title="High Disk Usage Alert",
                summary=summary,
                severity="warning",
                event="disk_high",
                context={"disk_pct": disk_pct},
            )
            await dispatch_notification(
                connection_ids=[],
                title="High Disk Usage Alert",
                summary=summary,
                severity="warning",
                event="disk_high",
                context={"disk_pct": disk_pct},
                include_hermes_webhooks=True,
            )
            await self._trigger_system_event_tasks("disk_high", value=disk_pct)

        # 2) Container crash / unhealthy transition detection
        docker_info = await docker_service.list_containers(include_ignored=False)
        if not docker_info.get("docker_available"):
            return

        current_unhealthy: set[str] = set()
        for c in docker_info.get("containers", []):
            name = str(c.get("name", ""))
            is_bad = c.get("status") in ("exited", "dead", "restarting") or c.get("health") == "unhealthy"
            if is_bad:
                current_unhealthy.add(name)
                if name not in self._known_unhealthy_containers:
                    try:
                        log_entries = await docker_service.tail_logs(name, tail=30, errors_only=False)
                        tail_lines = [entry["line"] for entry in log_entries][-15:]
                    except Exception:
                        tail_lines = []
                    summary = (
                        f"Container '{name}' status={c.get('status')} "
                        f"health={c.get('health')} exit_code={c.get('exit_code')}"
                    )
                    await notify_owner_channels(
                        title=f"Container Incident: {name}",
                        summary=summary,
                        severity="critical",
                        event="container_incident",
                        error_lines=tail_lines,
                        context={"container": name, "status": c.get("status")},
                    )
                    await dispatch_notification(
                        connection_ids=[],
                        title=f"Container Incident: {name}",
                        summary=summary,
                        severity="critical",
                        event="container_incident",
                        error_lines=tail_lines,
                        context={"container": name, "status": c.get("status")},
                        include_hermes_webhooks=True,
                    )
                    await self._trigger_system_event_tasks("container_down")

        self._known_unhealthy_containers = current_unhealthy

    async def _trigger_system_event_tasks(self, event_type: str, value: float | None = None) -> None:
        """Trigger enabled tasks subscribed to a matching system_event."""
        factory = get_session_factory()
        async with factory() as db:
            res = await db.exec(
                select(Task).where(
                    Task.trigger_type == TriggerType.system_event,
                    Task.enabled == True,
                )
            )
            tasks = list(res.all())
        for task in tasks:
            if task.id is None:
                continue
            if str(task.trigger_config.get("event_type", "")).strip() != event_type:
                continue
            threshold = task.trigger_config.get("threshold")
            if value is not None and threshold is not None:
                try:
                    if value < float(threshold):
                        continue
                except (TypeError, ValueError):
                    pass
            await self.start_task_by_id(task.id, triggered_by=TriggeredBy.system_event)


def format_sse_frame(data: dict[str, Any]) -> str:
    """Serialize SSE data frame cleanly."""
    return json.dumps(data)


task_engine = TaskEngine()

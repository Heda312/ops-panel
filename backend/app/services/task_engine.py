"""Dynamic Task Engine: APScheduler hot-reload, shell timeout kill, HTTP, Docker, and live SSE pubsub."""

from __future__ import annotations

import asyncio
import json
import os
import shlex
import signal
import time
from collections.abc import AsyncGenerator
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from sqlmodel import select

from app.config import (
    ensure_backup_dir,
    ensure_deploy_log_dir,
    get_settings,
    resolve_deploy_log_dir,
)
from app.database import get_session_factory
from app.models.tables import (
    ActionType,
    GitHubRepo,
    NotifyOn,
    RunStatus,
    Task,
    TaskRun,
    TriggeredBy,
    TriggerType,
    utcnow,
)
from app.services.backup_engine import execute_db_backup_action
from app.services.docker_client import docker_service
from app.services.host_metrics import host_metrics_collector
from app.services.notifier import (
    dispatch_notification,
    extract_error_tail_lines,
    notify_owner_channels,
)
from app.services.secret_injector import (
    VaultExecutionContext,
    normalize_vault_bindings,
)

MAX_OUTPUT_TAIL_BYTES = 10 * 1024  # Hard cap: 10 KB persisted in SQLite
HANDOFF_STALE_TIMEOUT_SEC = 1200  # 20 minutes max wait for external host deploy handoff


def _as_utc(dt: datetime) -> datetime:
    """Normalize naive or aware datetime to UTC aware datetime for safe arithmetic."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_handoff_meta(meta_path: Path) -> dict[str, str]:
    """Parse simple key=value lines written by host_deploy_gate.sh into a dict."""
    data: dict[str, str] = {}
    try:
        for raw_line in meta_path.read_text(encoding="utf-8", errors="replace").splitlines():
            if "=" not in raw_line:
                continue
            key, val = raw_line.split("=", 1)
            data[key.strip()] = val.strip()
    except OSError:
        return {}
    return data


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
        stamped = event if "ts" in event else {**event, "ts": utcnow().isoformat()}
        buf.append(stamped)
        if len(buf) > 1000:
            del buf[: len(buf) - 1000]
        for q in list(self._subscribers.get(run_id, [])):
            try:
                q.put_nowait(stamped)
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
        self._active_run_ids: set[int] = set()
        self._event_subscribers: list[asyncio.Queue[dict[str, Any]]] = []
        self._last_disk_alert_ts: float = 0.0
        self._known_unhealthy_containers: set[str] = set()

    def attach_scheduler(self, scheduler: AsyncIOScheduler) -> None:
        self.scheduler = scheduler

    def publish_event(self, event_type: str, payload: dict[str, Any] | None = None) -> None:
        """Broadcast a lightweight automation/audit event to live UI SSE subscribers."""
        frame: dict[str, Any] = {
            "type": event_type,
            "ts": utcnow().isoformat(),
            **(payload or {}),
        }
        for q in list(self._event_subscribers):
            try:
                q.put_nowait(frame)
            except asyncio.QueueFull:
                pass

    async def subscribe_events(self) -> AsyncGenerator[dict[str, Any], None]:
        """Yield live automation events (run_started, run_updated, run_finished, github_webhook)."""
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=200)
        self._event_subscribers.append(q)
        try:
            while True:
                item = await q.get()
                yield item
        finally:
            if q in self._event_subscribers:
                self._event_subscribers.remove(q)

    def _handoff_paths(self, run_id: int) -> tuple[Path, Path, Path]:
        """Return (log_path, meta_path, self_restart_marker) for a run_id."""
        log_dir = resolve_deploy_log_dir()
        return (
            log_dir / f"run-{run_id}.log",
            log_dir / f"run-{run_id}.meta",
            log_dir / f"run-{run_id}.self_restart",
        )

    def has_handoff_files(self, run_id: int) -> bool:
        """Check whether host deploy or self-restart handoff files exist for run_id."""
        log_path, meta_path, restart_marker = self._handoff_paths(run_id)
        return meta_path.is_file() or log_path.is_file() or restart_marker.is_file()

    def read_handoff_log(self, run_id: int) -> str | None:
        """Read trailing 10KB of host deploy log file for run_id if present."""
        log_path, _meta_path, _restart_marker = self._handoff_paths(run_id)
        if not log_path.is_file():
            return None
        try:
            raw = log_path.read_text(encoding="utf-8", errors="replace")
            return truncate_output_tail(raw)
        except OSError:
            return None

    def _cleanup_handoff_files(self, run_id: int) -> None:
        """Remove consumed deploy handoff artifacts for run_id."""
        for path in self._handoff_paths(run_id):
            try:
                if path.is_file():
                    path.unlink()
            except OSError:
                pass

    async def _persist_partial_output(self, run_id: int, raw_output: str) -> None:
        """Flush incremental output tail to SQLite while a run is still executing."""
        capped = truncate_output_tail(raw_output)
        try:
            factory = get_session_factory()
            async with factory() as db:
                run = await db.get(TaskRun, run_id)
                if run is not None and run.status == RunStatus.running:
                    run.output_tail = capped
                    db.add(run)
                    await db.commit()
        except Exception:
            pass

    async def _sync_repo_after_run(
        self,
        db: Any,
        run: TaskRun,
        head_sha: str | None = None,
        project_hint: str | None = None,
    ) -> None:
        """Update linked GitHubRepo sync metadata and last_webhook status after a deploy run completes."""
        try:
            repos = list((await db.exec(select(GitHubRepo))).all())
        except Exception:
            return

        matched: list[GitHubRepo] = []
        for repo in repos:
            if run.task_id is not None and repo.deploy_task_id == run.task_id:
                matched.append(repo)
                continue
            if repo.full_name and repo.full_name.lower() in (run.action_label or "").lower():
                matched.append(repo)
                continue
            if project_hint and (
                (repo.linked_container and repo.linked_container == project_hint)
                or repo.full_name.lower().endswith(f"/{project_hint.lower()}")
            ):
                matched.append(repo)
                continue
            if repo.last_webhook_json and repo.last_webhook_json.get("run_id") == run.id:
                matched.append(repo)

        changed = False
        for repo in matched:
            if head_sha and run.status == RunStatus.success:
                repo.last_local_sha = head_sha
                if repo.last_remote_sha and (
                    repo.last_remote_sha == head_sha or repo.last_remote_sha.startswith(head_sha)
                ):
                    repo.behind_count = 0
                repo.last_synced_at = utcnow()
                changed = True

            if repo.last_webhook_json and repo.last_webhook_json.get("run_id") == run.id:
                wh = dict(repo.last_webhook_json)
                wh["deploy_status"] = run.status.value
                wh["exit_code"] = run.exit_code
                wh["duration_ms"] = run.duration_ms
                wh["finished_at"] = run.finished_at.isoformat() if run.finished_at else None
                repo.last_webhook_json = wh
                changed = True

            if changed:
                db.add(repo)

        if changed:
            await db.commit()

    async def reconcile_runs(self, startup: bool = False) -> int:
        """Reconcile running TaskRuns using deploy-log handoff files and recover orphaned runs."""
        ensure_deploy_log_dir()
        factory = get_session_factory()
        updated_count = 0
        now_utc = utcnow()

        async with factory() as db:
            running_runs = list(
                (await db.exec(select(TaskRun).where(TaskRun.status == RunStatus.running))).all()
            )
            for run in running_runs:
                if run.id is None or run.id in self._active_run_ids:
                    continue

                log_path, meta_path, restart_marker = self._handoff_paths(run.id)

                # Case 1: Host deploy gate handoff metadata exists
                if meta_path.is_file():
                    meta = _parse_handoff_meta(meta_path)
                    handoff_log = self.read_handoff_log(run.id)
                    if handoff_log is not None and len(handoff_log) >= len(run.output_tail or ""):
                        run.output_tail = handoff_log

                    meta_status = meta.get("status", "").lower()
                    if meta_status in ("success", "failed", "timeout", "cancelled"):
                        status_map = {
                            "success": RunStatus.success,
                            "failed": RunStatus.failed,
                            "timeout": RunStatus.timeout,
                            "cancelled": RunStatus.cancelled,
                        }
                        run.status = status_map[meta_status]
                        try:
                            run.exit_code = int(meta.get("exit_code", "0"))
                        except ValueError:
                            run.exit_code = 0 if run.status == RunStatus.success else 1

                        finished_dt = now_utc
                        if meta.get("finished_epoch"):
                            try:
                                finished_dt = datetime.fromtimestamp(
                                    float(meta["finished_epoch"]), tz=timezone.utc
                                )
                            except ValueError:
                                finished_dt = now_utc
                        run.finished_at = finished_dt
                        elapsed_ms = int(
                            max(0.0, (_as_utc(finished_dt) - _as_utc(run.started_at)).total_seconds())
                            * 1000
                        )
                        run.duration_ms = elapsed_ms
                        db.add(run)
                        await db.commit()
                        await db.refresh(run)

                        await self._sync_repo_after_run(
                            db,
                            run,
                            head_sha=meta.get("head_sha") or None,
                            project_hint=meta.get("project") or None,
                        )
                        self._cleanup_handoff_files(run.id)
                        self.hub.finish(
                            run.id,
                            {
                                "run_id": run.id,
                                "status": run.status.value,
                                "exit_code": run.exit_code,
                                "duration_ms": run.duration_ms,
                            },
                        )
                        self.publish_event(
                            "run_finished",
                            {
                                "run_id": run.id,
                                "status": run.status.value,
                                "exit_code": run.exit_code,
                                "duration_ms": run.duration_ms,
                                "action_label": run.action_label,
                                "triggered_by": run.triggered_by.value,
                            },
                        )
                        updated_count += 1
                        continue

                    # Still running externally: check staleness
                    try:
                        age_sec = time.time() - meta_path.stat().st_mtime
                    except OSError:
                        age_sec = 0.0
                    if age_sec > HANDOFF_STALE_TIMEOUT_SEC:
                        run.status = RunStatus.timeout
                        run.exit_code = -9
                        run.finished_at = now_utc
                        run.duration_ms = int(
                            max(0.0, (_as_utc(now_utc) - _as_utc(run.started_at)).total_seconds())
                            * 1000
                        )
                        suffix = "[TIMEOUT] External deploy handoff exceeded maximum wait time."
                        run.output_tail = truncate_output_tail(
                            f"{run.output_tail}\n{suffix}" if run.output_tail else suffix
                        )
                        db.add(run)
                        await db.commit()
                        self._cleanup_handoff_files(run.id)
                        self.publish_event(
                            "run_finished",
                            {
                                "run_id": run.id,
                                "status": run.status.value,
                                "exit_code": run.exit_code,
                            },
                        )
                        updated_count += 1
                    else:
                        # Persist latest live tail from host deploy log
                        db.add(run)
                        await db.commit()
                        self.publish_event("run_updated", {"run_id": run.id, "status": "running"})
                    continue

                # Case 2: Self-restart marker (ops-panel restarted itself via Docker action)
                if restart_marker.is_file():
                    msg = "Container restarted cleanly (confirmed after ops-panel startup)."
                    run.status = RunStatus.success
                    run.exit_code = 0
                    run.finished_at = now_utc
                    run.duration_ms = int(
                        max(0.0, (_as_utc(now_utc) - _as_utc(run.started_at)).total_seconds()) * 1000
                    )
                    run.output_tail = truncate_output_tail(
                        f"{run.output_tail}\n{msg}" if run.output_tail else msg
                    )
                    db.add(run)
                    await db.commit()
                    await self._sync_repo_after_run(db, run)
                    self._cleanup_handoff_files(run.id)
                    self.publish_event(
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
                    updated_count += 1
                    continue

                # Case 3: Orphaned running record with no active task or handoff file
                age_from_start = (_as_utc(now_utc) - _as_utc(run.started_at)).total_seconds()
                if startup or age_from_start > 15.0:
                    handoff_log = self.read_handoff_log(run.id)
                    if handoff_log:
                        run.output_tail = handoff_log
                    note = (
                        "[INTERRUPTED] Execution ended before reporting final status "
                        "(ops-panel container restarted or process was terminated)."
                    )
                    run.status = RunStatus.failed
                    run.exit_code = -1
                    run.finished_at = now_utc
                    run.duration_ms = int(max(0.0, age_from_start) * 1000)
                    run.output_tail = truncate_output_tail(
                        f"{run.output_tail}\n{note}" if run.output_tail else note
                    )
                    db.add(run)
                    await db.commit()
                    await self._sync_repo_after_run(db, run)
                    self._cleanup_handoff_files(run.id)
                    self.publish_event(
                        "run_finished",
                        {
                            "run_id": run.id,
                            "status": run.status.value,
                            "exit_code": run.exit_code,
                            "duration_ms": run.duration_ms,
                            "action_label": run.action_label,
                            "triggered_by": run.triggered_by.value,
                        },
                    )
                    updated_count += 1

        return updated_count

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
        """Run a shell command with Vault secret injection, log redaction, timeout, and SIGTERM->SIGKILL."""
        command = str(action_config.get("command") or "").strip()
        if not command:
            return RunStatus.failed, 1, "Shell task missing 'command' in action_config."

        cwd = str(action_config.get("cwd") or "").strip() or None
        raw_timeout = action_config.get("timeout_sec", 60)
        try:
            timeout_sec = max(1, min(int(raw_timeout), 3600))
        except (TypeError, ValueError):
            timeout_sec = 60

        bindings = normalize_vault_bindings(action_config)
        env_vars = action_config.get("env_vars") if isinstance(action_config.get("env_vars"), dict) else {}

        async with VaultExecutionContext(vault_bindings=bindings, env_vars=env_vars) as vault_ctx:
            deploy_log_dir = ensure_deploy_log_dir()
            backup_dir = ensure_backup_dir()
            sub_env = dict(os.environ)
            sub_env.update(vault_ctx.env)
            sub_env["OPS_RUN_ID"] = str(run_id)
            sub_env["OPS_DEPLOY_LOG_DIR"] = str(deploy_log_dir)
            sub_env["OPS_BACKUP_DIR"] = str(backup_dir)

            output_chunks: list[str] = []
            if vault_ctx.bound_summaries:
                header = f"[VAULT] Bound secrets: {', '.join(vault_ctx.bound_summaries)}"
                output_chunks.append(header)
                self.hub.publish(run_id, {"type": "log", "line": header})

            kwargs: dict[str, Any] = {
                "stdout": asyncio.subprocess.PIPE,
                "stderr": asyncio.subprocess.STDOUT,
                "cwd": cwd,
                "env": sub_env,
            }
            if os.name != "nt":
                kwargs["start_new_session"] = True

            proc = await asyncio.create_subprocess_shell(command, **kwargs)

            async def _consume() -> None:
                assert proc.stdout is not None
                last_flush = time.monotonic()
                pending_lines = 0
                while True:
                    raw_line = await proc.stdout.readline()
                    if not raw_line:
                        break
                    decoded = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    line = vault_ctx.redact(decoded)
                    output_chunks.append(line)
                    self.hub.publish(run_id, {"type": "log", "line": line})
                    pending_lines += 1
                    now_ts = time.monotonic()
                    if pending_lines >= 15 or (now_ts - last_flush) >= 1.5:
                        await self._persist_partial_output(run_id, "\n".join(output_chunks))
                        last_flush = now_ts
                        pending_lines = 0

            reader_task = asyncio.create_task(_consume())
            try:
                await asyncio.wait_for(proc.wait(), timeout=float(timeout_sec))
                await reader_task
                exit_code = int(proc.returncode or 0)
                status = RunStatus.success if exit_code == 0 else RunStatus.failed
                return status, exit_code, vault_ctx.redact("\n".join(output_chunks))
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
                return RunStatus.timeout, -9, vault_ctx.redact("\n".join(output_chunks))
            except asyncio.CancelledError:
                reader_task.cancel()
                try:
                    await reader_task
                except (asyncio.CancelledError, Exception):
                    pass
                if output_chunks:
                    await self._persist_partial_output(
                        run_id, vault_ctx.redact("\n".join(output_chunks))
                    )
                raise

    @staticmethod
    def _build_ssh_shell_invocation(
        remote_shell: str,
        command: str,
        cwd: str,
        env_vars: dict[str, str],
    ) -> tuple[str, bytes, str]:
        """Build (remote_shell_cmd, stdin_payload, shell_label) for sh, powershell, or cmd."""
        shell = (remote_shell or "sh").strip().lower()
        if shell not in ("sh", "powershell", "cmd"):
            shell = "sh"

        filtered_env = {
            k: v
            for k, v in env_vars.items()
            if not (k.endswith("_KEY_FILE") or k.endswith("RCLONE_CONFIG"))
        }

        if shell == "powershell":
            lines: list[str] = [
                "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
            ]
            for env_k, env_v in filtered_env.items():
                safe_k = env_k.replace("'", "''")
                safe_v = env_v.replace("'", "''")
                lines.append(f"Set-Item -Path 'Env:{safe_k}' -Value '{safe_v}'")
            if cwd:
                safe_cwd = cwd.replace("'", "''")
                lines.append(f"Set-Location -LiteralPath '{safe_cwd}'")
            lines.append(command)
            lines.append("$__ops_ok = $?")
            lines.append("if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE }")
            lines.append("if (-not $__ops_ok) { exit 1 }")
            payload = ("\r\n".join(lines) + "\r\n").encode("utf-8")
            return "powershell -NoProfile -NonInteractive -Command -", payload, "PowerShell"

        if shell == "cmd":
            lines = ["@echo off"]
            for env_k, env_v in filtered_env.items():
                clean_v = env_v.replace("\r", "").replace("\n", " ").replace('"', '""')
                lines.append(f'set "{env_k}={clean_v}"')
            if cwd:
                clean_cwd = cwd.replace('"', "")
                lines.append(f'cd /d "{clean_cwd}" || exit %ERRORLEVEL%')
            lines.append(command)
            lines.append("exit %ERRORLEVEL%")
            payload = ("\r\n".join(lines) + "\r\n").encode("utf-8")
            return "cmd /Q /D", payload, "Windows CMD"

        # Default: POSIX sh (Linux / macOS)
        lines = []
        for env_k, env_v in filtered_env.items():
            lines.append(f"export {env_k}={shlex.quote(env_v)}")
        if cwd:
            lines.append(f"cd {shlex.quote(cwd)}")
        lines.append(command)
        payload = ("\n".join(lines) + "\n").encode("utf-8")
        return "sh -s", payload, "POSIX sh"

    async def _execute_ssh(
        self,
        run_id: int,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Run a remote command over SSH using a Vault SSH connection, timeout kill & log redaction."""
        ssh_conn_raw = action_config.get("ssh_connection_id")
        command = str(action_config.get("command") or "").strip()
        if not ssh_conn_raw:
            return RunStatus.failed, 1, "SSH task missing 'ssh_connection_id' in action_config."
        if not command:
            return RunStatus.failed, 1, "SSH task missing 'command' in action_config."

        ssh_conn_id = int(ssh_conn_raw)
        cwd = str(action_config.get("cwd") or "").strip()
        remote_shell = str(action_config.get("remote_shell") or "sh").strip().lower()
        if remote_shell not in ("sh", "powershell", "cmd"):
            return (
                RunStatus.failed,
                1,
                f"Unsupported SSH remote_shell '{remote_shell}' (allowed: sh, powershell, cmd).",
            )
        raw_timeout = action_config.get("timeout_sec", 120)
        try:
            timeout_sec = max(1, min(int(raw_timeout), 3600))
        except (TypeError, ValueError):
            timeout_sec = 120

        bindings = normalize_vault_bindings(action_config)
        env_vars = action_config.get("env_vars") if isinstance(action_config.get("env_vars"), dict) else {}

        async with VaultExecutionContext(
            vault_bindings=bindings,
            env_vars=env_vars,
            extra_connection_ids=[ssh_conn_id],
        ) as vault_ctx:
            output_chunks: list[str] = []
            remote_shell_cmd, stdin_payload, shell_label = self._build_ssh_shell_invocation(
                remote_shell=remote_shell,
                command=command,
                cwd=cwd,
                env_vars=vault_ctx.env,
            )
            try:
                ssh_argv, ssh_env, target_label = vault_ctx.prepare_ssh_command(
                    ssh_conn_id, remote_shell_cmd
                )
            except Exception as exc:
                msg = vault_ctx.redact(f"[SSH ERROR] {exc}")
                self.hub.publish(run_id, {"type": "log", "line": msg})
                return RunStatus.failed, 1, msg

            connect_line = (
                f"[SSH] Executing remote command on {target_label} via {shell_label} "
                f"(timeout {timeout_sec}s)"
            )
            output_chunks.append(connect_line)
            self.hub.publish(run_id, {"type": "log", "line": connect_line})
            if vault_ctx.bound_summaries:
                header = f"[VAULT] Bound secrets: {', '.join(vault_ctx.bound_summaries)}"
                output_chunks.append(header)
                self.hub.publish(run_id, {"type": "log", "line": header})

            sub_env = {**os.environ, **ssh_env}
            kwargs: dict[str, Any] = {
                "stdin": asyncio.subprocess.PIPE,
                "stdout": asyncio.subprocess.PIPE,
                "stderr": asyncio.subprocess.STDOUT,
                "env": sub_env,
            }
            if os.name != "nt":
                kwargs["start_new_session"] = True

            proc = await asyncio.create_subprocess_exec(*ssh_argv, **kwargs)
            assert proc.stdin is not None
            proc.stdin.write(stdin_payload)
            await proc.stdin.drain()
            proc.stdin.close()

            async def _consume() -> None:
                assert proc.stdout is not None
                last_flush = time.monotonic()
                pending_lines = 0
                while True:
                    raw_line = await proc.stdout.readline()
                    if not raw_line:
                        break
                    decoded = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
                    line = vault_ctx.redact(decoded)
                    output_chunks.append(line)
                    self.hub.publish(run_id, {"type": "log", "line": line})
                    pending_lines += 1
                    now_ts = time.monotonic()
                    if pending_lines >= 15 or (now_ts - last_flush) >= 1.5:
                        await self._persist_partial_output(run_id, "\n".join(output_chunks))
                        last_flush = now_ts
                        pending_lines = 0

            reader_task = asyncio.create_task(_consume())
            try:
                await asyncio.wait_for(proc.wait(), timeout=float(timeout_sec))
                await reader_task
                exit_code = int(proc.returncode or 0)
                status = RunStatus.success if exit_code == 0 else RunStatus.failed
                return status, exit_code, vault_ctx.redact("\n".join(output_chunks))
            except asyncio.TimeoutError:
                await self._terminate_subprocess(proc)
                reader_task.cancel()
                try:
                    await reader_task
                except (asyncio.CancelledError, Exception):
                    pass
                timeout_msg = f"[TIMEOUT] SSH command exceeded {timeout_sec}s limit and was terminated."
                output_chunks.append(timeout_msg)
                self.hub.publish(run_id, {"type": "log", "line": timeout_msg})
                return RunStatus.timeout, -9, vault_ctx.redact("\n".join(output_chunks))
            except asyncio.CancelledError:
                reader_task.cancel()
                try:
                    await reader_task
                except (asyncio.CancelledError, Exception):
                    pass
                if output_chunks:
                    await self._persist_partial_output(
                        run_id, vault_ctx.redact("\n".join(output_chunks))
                    )
                raise

    async def _execute_db_backup(
        self,
        run_id: int,
        task_id: int | None,
        action_label: str,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Run a guided Database Backup action with live SSE streaming and artifact cataloging."""

        def _publish(line: str) -> None:
            self.hub.publish(run_id, {"type": "log", "line": line})

        return await execute_db_backup_action(
            run_id=run_id,
            task_id=task_id,
            task_name=action_label,
            action_config=action_config,
            publish_line=_publish,
        )

    async def _execute_pipeline(
        self,
        run_id: int,
        task_id: int | None,
        action_label: str,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Execute a multi-step automation pipeline sequentially with shared Vault bindings & timeout."""
        steps = action_config.get("steps")
        if not isinstance(steps, list) or len(steps) == 0:
            return RunStatus.failed, 1, "Pipeline task requires a non-empty 'steps' array."

        raw_timeout = action_config.get("timeout_sec", 600)
        try:
            total_timeout = max(5, min(int(raw_timeout), 3600))
        except (TypeError, ValueError):
            total_timeout = 600

        shared_bindings = normalize_vault_bindings(action_config)
        shared_env = (
            dict(action_config.get("env_vars"))
            if isinstance(action_config.get("env_vars"), dict)
            else {}
        )

        deadline = time.monotonic() + float(total_timeout)
        combined_lines: list[str] = []
        any_failed = False
        timed_out = False
        last_exit = 0

        for idx, raw_step in enumerate(steps, start=1):
            if not isinstance(raw_step, dict):
                continue
            step_name = str(raw_step.get("name") or f"Step {idx}").strip()
            step_type_raw = str(raw_step.get("action_type") or "").strip().lower()
            continue_on_error = bool(raw_step.get("continue_on_error", False))
            step_cfg = (
                dict(raw_step.get("action_config"))
                if isinstance(raw_step.get("action_config"), dict)
                else {}
            )

            remaining = deadline - time.monotonic()
            if remaining <= 1.0:
                msg = f"[TIMEOUT] Pipeline exceeded total {total_timeout}s limit before '{step_name}'."
                combined_lines.append(msg)
                self.hub.publish(run_id, {"type": "log", "line": msg})
                timed_out = True
                last_exit = -9
                break

            # Inherit pipeline-level Vault bindings & env vars unless overridden by step
            if shared_bindings:
                step_bindings = normalize_vault_bindings(step_cfg)
                merged_bindings = [*shared_bindings, *step_bindings]
                step_cfg["vault_bindings"] = merged_bindings
            if shared_env:
                step_env = dict(shared_env)
                if isinstance(step_cfg.get("env_vars"), dict):
                    step_env.update(step_cfg["env_vars"])
                step_cfg["env_vars"] = step_env

            # Cap per-step timeout to remaining pipeline budget
            step_timeout_raw = step_cfg.get("timeout_sec")
            try:
                step_timeout = int(step_timeout_raw) if step_timeout_raw is not None else int(remaining)
            except (TypeError, ValueError):
                step_timeout = int(remaining)
            step_cfg["timeout_sec"] = max(1, min(step_timeout, int(remaining)))

            banner = f"=== [Step {idx}/{len(steps)}] {step_name} ({step_type_raw}) ==="
            combined_lines.append(banner)
            self.hub.publish(run_id, {"type": "log", "line": banner})

            try:
                step_action = ActionType(step_type_raw)
            except ValueError:
                step_status, step_code, step_out = (
                    RunStatus.failed,
                    1,
                    f"Unsupported pipeline step action_type '{step_type_raw}'",
                )
                self.hub.publish(run_id, {"type": "log", "line": step_out})
            else:
                if step_action == ActionType.pipeline:
                    step_status, step_code, step_out = (
                        RunStatus.failed,
                        1,
                        "Nested pipeline steps are not allowed.",
                    )
                    self.hub.publish(run_id, {"type": "log", "line": step_out})
                elif step_action == ActionType.shell:
                    step_status, step_code, step_out = await self._execute_shell(run_id, step_cfg)
                elif step_action == ActionType.http:
                    step_status, step_code, step_out = await self._execute_http(run_id, step_cfg)
                elif step_action == ActionType.docker:
                    step_status, step_code, step_out = await self._execute_docker(run_id, step_cfg)
                elif step_action == ActionType.ssh:
                    step_status, step_code, step_out = await self._execute_ssh(run_id, step_cfg)
                elif step_action == ActionType.db_backup:
                    step_status, step_code, step_out = await self._execute_db_backup(
                        run_id, task_id, f"{action_label} / {step_name}", step_cfg
                    )
                else:
                    step_status, step_code, step_out = (
                        RunStatus.failed,
                        1,
                        f"Unknown step action_type '{step_action}'",
                    )

            if step_out:
                combined_lines.append(step_out)
            footer = f"--- [Step {idx}/{len(steps)} {step_status.value.upper()}] exit={step_code} ---"
            combined_lines.append(footer)
            self.hub.publish(run_id, {"type": "log", "line": footer})
            await self._persist_partial_output(run_id, "\n".join(combined_lines))

            if step_status == RunStatus.timeout:
                timed_out = True
                last_exit = step_code if step_code is not None else -9
                if not continue_on_error:
                    break
            elif step_status != RunStatus.success:
                any_failed = True
                last_exit = step_code if step_code is not None else 1
                if not continue_on_error:
                    break

        if timed_out:
            return RunStatus.timeout, last_exit, "\n".join(combined_lines)
        if any_failed:
            return RunStatus.failed, last_exit, "\n".join(combined_lines)
        return RunStatus.success, 0, "\n".join(combined_lines)

    async def _execute_http(
        self,
        run_id: int,
        action_config: dict[str, Any],
    ) -> tuple[RunStatus, int | None, str]:
        """Execute an HTTP request task with Connections Vault secret injection & log redaction."""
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
        bindings = normalize_vault_bindings(action_config)
        env_vars = action_config.get("env_vars") if isinstance(action_config.get("env_vars"), dict) else {}
        extra_ids = [int(conn_id)] if conn_id else []

        async with VaultExecutionContext(
            vault_bindings=bindings,
            env_vars=env_vars,
            extra_connection_ids=extra_ids,
        ) as vault_ctx:
            vault_secrets: dict[str, str] = {}
            if conn_id and int(conn_id) in vault_ctx.connections:
                _conn, decrypted = vault_ctx.connections[int(conn_id)]
                vault_secrets = {
                    str(k): str(v)
                    for k, v in decrypted.items()
                    if v is not None and not isinstance(v, (dict, list))
                }
                token = (
                    vault_secrets.get("token")
                    or vault_secrets.get("api_key")
                    or vault_secrets.get("secret")
                )
                if token and "Authorization" not in headers:
                    headers["Authorization"] = f"Bearer {token}"

            # Template substitution {{vault.<key>}}, {{vault.<id>.<key>}}, {{env.<KEY>}}
            resolved_url = vault_ctx.render_template(url)
            resolved_headers = {hk: vault_ctx.render_template(hv) for hk, hv in headers.items()}
            for k, v in vault_secrets.items():
                placeholder = f"{{{{vault.{k}}}}}"
                resolved_url = resolved_url.replace(placeholder, v)
                resolved_headers = {
                    hk: hv.replace(placeholder, v) for hk, hv in resolved_headers.items()
                }

            resolved_body = body
            if isinstance(body, str) and body.strip():
                resolved_body = vault_ctx.render_template(body)
                for k, v in vault_secrets.items():
                    resolved_body = resolved_body.replace(f"{{{{vault.{k}}}}}", v)

            timeout_sec = max(1, min(int(action_config.get("timeout_sec", 30)), 300))
            self.hub.publish(run_id, {"type": "log", "line": f"-> {method} {vault_ctx.redact(url)}"})

            try:
                async with httpx.AsyncClient(timeout=float(timeout_sec), follow_redirects=True) as client:
                    if isinstance(resolved_body, (dict, list)):
                        resp = await client.request(
                            method, resolved_url, headers=resolved_headers, json=resolved_body
                        )
                    elif isinstance(resolved_body, str) and resolved_body.strip():
                        resp = await client.request(
                            method, resolved_url, headers=resolved_headers, content=resolved_body
                        )
                    else:
                        resp = await client.request(method, resolved_url, headers=resolved_headers)

                preview = vault_ctx.redact(resp.text[:4000])
                out = f"HTTP {resp.status_code}\n{preview}"
                self.hub.publish(run_id, {"type": "log", "line": f"<- HTTP {resp.status_code}"})
                if preview:
                    self.hub.publish(run_id, {"type": "log", "line": preview[:1200]})
                ok = 200 <= resp.status_code < 400
                return (RunStatus.success if ok else RunStatus.failed), resp.status_code, out
            except Exception as exc:
                msg = vault_ctx.redact(f"HTTP request failed: {exc}")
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
        note = str(action_config.get("note") or "").strip()
        if not container_name:
            return RunStatus.failed, 1, "Docker task missing 'container_name'."
        if operation not in ("start", "stop", "restart"):
            return RunStatus.failed, 1, f"Unsupported Docker operation: {operation}"

        pre_lines: list[str] = []
        if note:
            pre_lines.append(note)
            self.hub.publish(run_id, {"type": "log", "line": note})
        start_line = f"Docker {operation} -> {container_name}"
        pre_lines.append(start_line)
        self.hub.publish(run_id, {"type": "log", "line": start_line})
        await self._persist_partial_output(run_id, "\n".join(pre_lines))

        # Write a self-restart marker if ops-panel is about to restart itself
        self_container = os.getenv("SELF_CONTAINER_NAME", "ops-panel")
        _, _, restart_marker = self._handoff_paths(run_id)
        wrote_marker = False
        if operation == "restart" and container_name == self_container:
            try:
                ensure_deploy_log_dir()
                restart_marker.write_text(f"container={container_name}\n", encoding="utf-8")
                wrote_marker = True
            except OSError:
                pass

        try:
            res = await docker_service.perform_action(container_name, operation)
            if wrote_marker and restart_marker.is_file():
                try:
                    restart_marker.unlink()
                except OSError:
                    pass
            msg = f"Container '{container_name}' {operation} succeeded (status: {res.get('status')})"
            pre_lines.append(msg)
            self.hub.publish(run_id, {"type": "log", "line": msg})
            return RunStatus.success, 0, "\n".join(pre_lines)
        except Exception as exc:
            if wrote_marker and restart_marker.is_file():
                try:
                    restart_marker.unlink()
                except OSError:
                    pass
            msg = f"Docker {operation} failed for '{container_name}': {exc}"
            pre_lines.append(msg)
            self.hub.publish(run_id, {"type": "log", "line": msg})
            return RunStatus.failed, 1, "\n".join(pre_lines)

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
        task_id: int | None = None,
    ) -> TaskRun:
        """Execute task action, persist output tail (<=10KB), publish SSE done, and dispatch alerts."""
        t0 = time.perf_counter()
        self._active_run_ids.add(run_id)
        self.hub.start_run(run_id)
        self.publish_event(
            "run_started",
            {
                "run_id": run_id,
                "action_label": action_label,
                "triggered_by": triggered_by.value,
                "status": "running",
            },
        )
        try:
            if action_type == ActionType.shell:
                run_status, exit_code, raw_output = await self._execute_shell(run_id, action_config)
            elif action_type == ActionType.http:
                run_status, exit_code, raw_output = await self._execute_http(run_id, action_config)
            elif action_type == ActionType.docker:
                run_status, exit_code, raw_output = await self._execute_docker(run_id, action_config)
            elif action_type == ActionType.ssh:
                run_status, exit_code, raw_output = await self._execute_ssh(run_id, action_config)
            elif action_type == ActionType.db_backup:
                run_status, exit_code, raw_output = await self._execute_db_backup(
                    run_id, task_id, action_label, action_config
                )
            elif action_type == ActionType.pipeline:
                run_status, exit_code, raw_output = await self._execute_pipeline(
                    run_id, task_id, action_label, action_config
                )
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
        except asyncio.CancelledError:
            self._active_run_ids.discard(run_id)
            # If a host deploy handoff or self-restart marker exists, keep status='running'
            # so the restarted ops-panel instance finishes reconciling logs and exit status.
            if not self.has_handoff_files(run_id):
                duration_ms = int((time.perf_counter() - t0) * 1000)
                factory = get_session_factory()
                try:
                    async with factory() as db:
                        run = await db.get(TaskRun, run_id)
                        if run is not None and run.status == RunStatus.running:
                            run.status = RunStatus.cancelled
                            run.exit_code = -15
                            run.finished_at = utcnow()
                            run.duration_ms = duration_ms
                            suffix = "[CANCELLED] Execution interrupted during service shutdown."
                            run.output_tail = truncate_output_tail(
                                f"{run.output_tail}\n{suffix}" if run.output_tail else suffix
                            )
                            db.add(run)
                            await db.commit()
                except Exception:
                    pass
            raise
        except Exception as exc:
            run_status, exit_code, raw_output = RunStatus.failed, 1, f"Unhandled execution error: {exc}"
            self.hub.publish(run_id, {"type": "log", "line": raw_output})

        # Merge any richer log / head_sha captured by host_deploy_gate.sh on normal completion
        _log_path, meta_path, _restart_marker = self._handoff_paths(run_id)
        handoff_meta = _parse_handoff_meta(meta_path) if meta_path.is_file() else {}
        handoff_log = self.read_handoff_log(run_id)
        if handoff_log and len(handoff_log) > len(raw_output or ""):
            raw_output = handoff_log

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

            await self._sync_repo_after_run(
                db,
                run,
                head_sha=handoff_meta.get("head_sha") or None,
                project_hint=handoff_meta.get("project") or None,
            )

        self._cleanup_handoff_files(run_id)
        self._active_run_ids.discard(run_id)

        self.hub.finish(
            run_id,
            {
                "run_id": run_id,
                "status": run_status.value,
                "exit_code": exit_code,
                "duration_ms": duration_ms,
            },
        )
        self.publish_event(
            "run_finished",
            {
                "run_id": run_id,
                "status": run_status.value,
                "exit_code": exit_code,
                "duration_ms": duration_ms,
                "action_label": action_label,
                "triggered_by": triggered_by.value,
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
            self._active_run_ids.add(run.id)
            self.hub.start_run(run.id)

            coro = self._run_execution_pipeline(
                run_id=run.id,
                action_type=task.action_type,
                action_config=dict(task.action_config),
                action_label=task.name,
                notifier_connection_ids=list(task.notifier_connection_ids),
                notify_on=task.notify_on,
                triggered_by=triggered_by,
                task_id=task.id,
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
            self._active_run_ids.add(run.id)
            self.hub.start_run(run.id)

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

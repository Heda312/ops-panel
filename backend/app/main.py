"""FastAPI application entrypoint, lifecycle hooks, background scheduler, and static SPA server."""

from __future__ import annotations

import hashlib
import re
import secrets
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.config import ensure_backup_dir, ensure_deploy_log_dir, get_settings
from app.database import create_db_and_tables, dispose_engine, get_session_factory, init_engine
from app.routers import agent, auth, backups, containers, github, hooks, monitors, system, tasks, vault
from app.security.auth import bootstrap_admin_user
from app.services.github_ops import sync_all_github_repos_background
from app.services.host_metrics import resolve_effective_lan_ip
from app.services.monitor_runner import run_due_monitors, set_monitor_alert_callback
from app.services.notifier import handle_monitor_down_alert
from app.services.task_engine import task_engine

scheduler = AsyncIOScheduler(timezone=get_settings().tz)
BOOT_ID = secrets.token_hex(8)
ENTRY_SCRIPT_PATTERN = re.compile(r'<script[^>]+src="(/assets/[^"]+\.js)"')
NO_CACHE_HEADERS = {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Pragma": "no-cache",
    "Expires": "0",
}
NO_CACHE_STATIC_NAMES = {"index.html", "sw.js", "registerSW.js", "manifest.webmanifest"}


def _compute_build_id(static_dir: str) -> str:
    """Compute a stable fingerprint of the built SPA bundle to detect container rebuilds."""
    index_file = Path(static_dir) / "index.html"
    if index_file.is_file():
        try:
            digest = hashlib.sha256(index_file.read_bytes()).hexdigest()[:12]
            return digest
        except OSError:
            pass
    return "dev"


def _extract_entry_script(static_dir: str) -> str | None:
    """Extract the hashed entry JS bundle path from dist/index.html for stale-SW detection."""
    index_file = Path(static_dir) / "index.html"
    if index_file.is_file():
        try:
            html = index_file.read_text(encoding="utf-8", errors="ignore")
            match = ENTRY_SCRIPT_PATTERN.search(html)
            if match:
                return match.group(1)
        except OSError:
            pass
    return None


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    """Initialize SQLite WAL DB, bootstrap initial admin, and manage background scheduler."""
    settings = get_settings()
    ensure_deploy_log_dir(settings)
    ensure_backup_dir(settings)
    init_engine()
    await create_db_and_tables()
    factory = get_session_factory()
    async with factory() as session:
        await bootstrap_admin_user(session)

    # Reconcile any in-flight host deploy handoffs or orphaned running records from prior restarts
    await task_engine.reconcile_runs(startup=True)

    set_monitor_alert_callback(handle_monitor_down_alert)
    task_engine.attach_scheduler(scheduler)

    if not scheduler.running:
        scheduler.add_job(
            task_engine.reconcile_runs,
            trigger="interval",
            seconds=3,
            id="reconcile_runs_tick",
            replace_existing=True,
            max_instances=1,
        )
        scheduler.add_job(
            run_due_monitors,
            trigger="interval",
            seconds=10,
            id="system_monitor_tick",
            replace_existing=True,
            max_instances=1,
        )
        scheduler.add_job(
            task_engine.run_system_watchdog_tick,
            trigger="interval",
            seconds=30,
            id="system_watchdog_tick",
            replace_existing=True,
            max_instances=1,
        )
        scheduler.add_job(
            sync_all_github_repos_background,
            trigger="interval",
            minutes=max(5, settings.github_sync_interval_min),
            id="github_sync_tick",
            replace_existing=True,
            max_instances=1,
        )
        scheduler.start()

    await task_engine.sync_all_cron_jobs()

    try:
        yield
    finally:
        if scheduler.running:
            scheduler.shutdown(wait=False)
        await task_engine.drain_active_tasks(timeout=5.0)
        await dispose_engine()


def create_app() -> FastAPI:
    """Construct and configure the FastAPI modular monolith application."""
    settings = get_settings()
    app = FastAPI(
        title="Ops Panel — Personal Server Command Center",
        version="1.0.0",
        lifespan=lifespan,
    )

    effective_lan_ip = resolve_effective_lan_ip()
    build_id = _compute_build_id(settings.static_dir)
    entry_script = _extract_entry_script(settings.static_dir)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            f"http://{effective_lan_ip}:{settings.panel_port}",
        ],
        allow_origin_regex=(
            r"^https?://(localhost|127\.0\.0\.1|"
            r"10\.\d{1,3}\.\d{1,3}\.\d{1,3}|"
            r"172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|"
            r"192\.168\.\d{1,3}\.\d{1,3}|"
            r"100\.\d{1,3}\.\d{1,3}\.\d{1,3})(:\d+)?$"
        ),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health", tags=["health"])
    async def healthcheck() -> JSONResponse:
        return JSONResponse(
            content={
                "status": "ok",
                "service": "ops-panel",
                "boot_id": BOOT_ID,
                "build_id": build_id,
                "entry_script": entry_script,
            },
            headers=NO_CACHE_HEADERS,
        )

    # Web UI & Webhook routers
    app.include_router(auth.router)
    app.include_router(system.router)
    app.include_router(containers.router)
    app.include_router(monitors.router)
    app.include_router(vault.router)
    app.include_router(tasks.router)
    app.include_router(backups.router)
    app.include_router(github.router)
    app.include_router(hooks.router)
    app.include_router(agent.router)

    # Serve React static build (dist/) if built
    static_path = Path(settings.static_dir)
    if static_path.is_dir():
        assets_dir = static_path / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def serve_spa(full_path: str) -> FileResponse:
            if full_path.startswith("api/"):
                raise HTTPException(status_code=404, detail="API route not found")
            candidate = static_path / full_path
            if full_path and candidate.is_file():
                if candidate.name in NO_CACHE_STATIC_NAMES or candidate.name.startswith("workbox-"):
                    return FileResponse(str(candidate), headers=NO_CACHE_HEADERS)
                return FileResponse(str(candidate))
            return FileResponse(str(static_path / "index.html"), headers=NO_CACHE_HEADERS)

    return app


app = create_app()

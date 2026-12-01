"""FastAPI application entrypoint, lifecycle hooks, background scheduler, and static SPA server."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.config import get_settings
from app.database import create_db_and_tables, dispose_engine, get_session_factory, init_engine
from app.routers import agent, auth, containers, github, hooks, monitors, system, tasks, vault
from app.security.auth import bootstrap_admin_user
from app.services.github_ops import sync_all_github_repos_background
from app.services.monitor_runner import run_due_monitors, set_monitor_alert_callback
from app.services.notifier import handle_monitor_down_alert
from app.services.task_engine import task_engine

scheduler = AsyncIOScheduler(timezone="UTC")


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    """Initialize SQLite WAL DB, bootstrap initial admin, and manage background scheduler."""
    settings = get_settings()
    init_engine()
    await create_db_and_tables()
    factory = get_session_factory()
    async with factory() as session:
        await bootstrap_admin_user(session)

    set_monitor_alert_callback(handle_monitor_down_alert)
    task_engine.attach_scheduler(scheduler)

    if not scheduler.running:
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

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            f"http://{settings.lan_ip}:{settings.panel_port}",
        ],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/api/health", tags=["health"])
    async def healthcheck() -> dict[str, str]:
        return {"status": "ok", "service": "ops-panel"}

    # Web UI & Webhook routers
    app.include_router(auth.router)
    app.include_router(system.router)
    app.include_router(containers.router)
    app.include_router(monitors.router)
    app.include_router(vault.router)
    app.include_router(tasks.router)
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
                return FileResponse(str(candidate))
            return FileResponse(str(static_path / "index.html"))

    return app


app = create_app()

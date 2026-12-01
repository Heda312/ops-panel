"""Shared pytest fixtures for isolated SQLite WAL database and authenticated test clients."""

from __future__ import annotations

import os
from collections.abc import AsyncGenerator
from pathlib import Path

import pytest
import pytest_asyncio
from cryptography.fernet import Fernet
from httpx import ASGITransport, AsyncClient

# Ensure test secrets are present before app imports
os.environ.setdefault("VAULT_MASTER_KEY", Fernet.generate_key().decode())
os.environ.setdefault("SESSION_SECRET", "test-session-secret-0123456789abcdef0123456789abcdef")
os.environ.setdefault("ADMIN_USERNAME", "admin")
os.environ.setdefault("ADMIN_PASSWORD", "supersecretpass123")


@pytest_asyncio.fixture()
async def test_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncGenerator[AsyncClient, None]:
    """Yield an async HTTP client wired to a fresh per-test SQLite WAL database."""
    db_file = tmp_path / "test_panel.db"
    db_url = f"sqlite+aiosqlite:///{db_file.as_posix()}"

    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "supersecretpass123")
    monkeypatch.setenv("VAULT_MASTER_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv("SESSION_SECRET", "test-session-secret-0123456789abcdef0123456789abcdef")

    from app.config import get_settings
    from app.database import create_db_and_tables, dispose_engine, get_session_factory, init_engine
    from app.main import create_app
    from app.security.auth import bootstrap_admin_user, login_rate_limiter
    from app.services.task_engine import task_engine

    get_settings.cache_clear()
    login_rate_limiter.reset()
    await task_engine.drain_active_tasks(timeout=5.0)
    await dispose_engine()
    init_engine(db_url)
    await create_db_and_tables()

    factory = get_session_factory()
    async with factory() as session:
        await bootstrap_admin_user(session)

    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client

    await task_engine.drain_active_tasks(timeout=5.0)
    await dispose_engine()
    get_settings.cache_clear()
    login_rate_limiter.reset()


@pytest_asyncio.fixture()
async def authed_client(test_client: AsyncClient) -> AsyncClient:
    """Return an authenticated test client with active HttpOnly session cookie."""
    res = await test_client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "supersecretpass123"},
    )
    assert res.status_code == 200
    return test_client

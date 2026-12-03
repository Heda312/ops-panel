"""Async SQLite (WAL mode) engine and session management."""

from __future__ import annotations

from collections.abc import AsyncGenerator

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine
from sqlmodel import SQLModel
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import ensure_data_dir, get_settings

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None


def _configure_sqlite_pragmas(dbapi_connection: object, _connection_record: object) -> None:
    """Enable WAL journaling, foreign keys, and busy timeout on every SQLite connection."""
    cursor = dbapi_connection.cursor()  # type: ignore[attr-defined]
    try:
        cursor.execute("PRAGMA journal_mode=WAL;")
        cursor.execute("PRAGMA foreign_keys=ON;")
        cursor.execute("PRAGMA synchronous=NORMAL;")
        cursor.execute("PRAGMA busy_timeout=5000;")
    finally:
        cursor.close()


def init_engine(database_url: str | None = None) -> AsyncEngine:
    """Initialize global SQLAlchemy async engine and session factory."""
    global _engine, _session_factory
    url = database_url or get_settings().database_url
    ensure_data_dir(url)

    engine = create_async_engine(
        url,
        echo=False,
        future=True,
        connect_args={"check_same_thread": False},
    )
    event.listen(engine.sync_engine, "connect", _configure_sqlite_pragmas)

    _engine = engine
    _session_factory = async_sessionmaker(
        bind=engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )
    return engine


def get_engine() -> AsyncEngine:
    """Return initialized engine, creating one lazily if needed."""
    if _engine is None:
        return init_engine()
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return initialized async session factory."""
    if _session_factory is None:
        init_engine()
    assert _session_factory is not None
    return _session_factory


async def create_db_and_tables() -> None:
    """Create all SQLModel tables if they do not exist and apply idempotent column migrations."""
    # Ensure models are imported before metadata creation
    import app.models.tables  # noqa: F401

    engine = get_engine()
    async with engine.begin() as conn:
        await conn.run_sync(SQLModel.metadata.create_all)
        # Safe idempotent migration for existing SQLite databases
        cols_res = await conn.execute(text("PRAGMA table_info(github_repos);"))
        existing_cols = {row[1] for row in cols_res.fetchall()}
        if "last_webhook_json" not in existing_cols:
            await conn.execute(text("ALTER TABLE github_repos ADD COLUMN last_webhook_json JSON;"))


async def dispose_engine() -> None:
    """Dispose current async engine cleanly on shutdown."""
    global _engine, _session_factory
    if _engine is not None:
        await _engine.dispose()
        _engine = None
        _session_factory = None


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding an async SQLModel session."""
    factory = get_session_factory()
    async with factory() as session:
        yield session

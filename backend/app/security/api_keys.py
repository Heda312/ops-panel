"""Scoped X-API-Key generation, SHA-256 hashing, and FastAPI permission dependencies."""

from __future__ import annotations

import hashlib
import secrets
from collections.abc import Callable, Coroutine
from typing import Any

from fastapi import Depends, Header, HTTPException, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.tables import ApiKey, utcnow


def generate_api_key() -> tuple[str, str, str]:
    """Generate a 32-byte random hex API key returning (plaintext, key_prefix, sha256_hash)."""
    plaintext = secrets.token_hex(32)
    key_prefix = plaintext[:8]
    key_hash = hash_api_key(plaintext)
    return plaintext, key_prefix, key_hash


def hash_api_key(plaintext_key: str) -> str:
    """Compute SHA-256 hex digest of an API key."""
    return hashlib.sha256(plaintext_key.strip().encode("utf-8")).hexdigest()


async def authenticate_api_key(
    session: AsyncSession,
    x_api_key: str | None,
) -> ApiKey:
    """Validate X-API-Key against SHA-256 hashes in SQLite and update last_used_at."""
    if not x_api_key or not x_api_key.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing X-API-Key header",
        )
    digest = hash_api_key(x_api_key)
    result = await session.exec(select(ApiKey).where(ApiKey.key_hash == digest))
    key = result.first()
    if key is None or not key.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or revoked API key",
        )
    key.last_used_at = utcnow()
    session.add(key)
    await session.commit()
    await session.refresh(key)
    return key


def require_agent_scope(
    required_scope: str,
) -> Callable[..., Coroutine[Any, Any, ApiKey]]:
    """FastAPI dependency enforcing an active X-API-Key carrying the required scope."""

    async def _dependency(
        x_api_key: str | None = Header(default=None, alias="X-API-Key"),
        session: AsyncSession = Depends(get_session),
    ) -> ApiKey:
        key = await authenticate_api_key(session, x_api_key)
        if required_scope not in (key.scopes or []):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"API key lacks required scope '{required_scope}'",
            )
        return key

    return _dependency

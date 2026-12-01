"""Argon2id password hashing, signed HttpOnly session cookies, and login rate limiting."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import defaultdict, deque
from typing import Any

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Cookie, Depends, HTTPException, Request, Response, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import get_settings
from app.database import get_session
from app.models.tables import User

SESSION_COOKIE_NAME = "ops_panel_session"
_ph = PasswordHasher(time_cost=2, memory_cost=65536, parallelism=2)
_runtime_fallback_secret: str | None = None


class LoginRateLimiter:
    """In-memory sliding-window rate limiter for login attempts per client IP."""

    def __init__(self) -> None:
        self._attempts: dict[str, deque[float]] = defaultdict(deque)

    def check_and_record(self, client_key: str, max_attempts: int, window_sec: int) -> None:
        """Raise HTTP 429 if client exceeded login attempts within the sliding window."""
        now = time.monotonic()
        bucket = self._attempts[client_key]
        while bucket and now - bucket[0] > window_sec:
            bucket.popleft()
        if len(bucket) >= max_attempts:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many login attempts. Try again in {window_sec} seconds.",
            )
        bucket.append(now)

    def reset(self, client_key: str | None = None) -> None:
        """Clear attempts for a specific key or all keys (used on success or tests)."""
        if client_key is None:
            self._attempts.clear()
        else:
            self._attempts.pop(client_key, None)


login_rate_limiter = LoginRateLimiter()


def hash_password(password: str) -> str:
    """Hash a plaintext password using Argon2id."""
    return _ph.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    """Verify a plaintext password against an Argon2id hash."""
    try:
        return _ph.verify(password_hash, password)
    except (VerifyMismatchError, InvalidHashError):
        return False


def _get_session_secret() -> bytes:
    """Return signing key from SESSION_SECRET env var, or generate ephemeral key in dev."""
    global _runtime_fallback_secret
    secret = get_settings().session_secret.strip()
    if not secret or secret.startswith("REPLACE_WITH"):
        if _runtime_fallback_secret is None:
            _runtime_fallback_secret = secrets.token_hex(32)
        secret = _runtime_fallback_secret
    return secret.encode("utf-8")


def create_session_token(user_id: int, username: str) -> str:
    """Create an HMAC-SHA256 signed session token containing user id, username, and expiry."""
    settings = get_settings()
    payload = {
        "uid": user_id,
        "usr": username,
        "exp": int(time.time()) + settings.session_max_age_seconds,
        "nonce": secrets.token_hex(8),
    }
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(raw).decode("ascii")
    sig = hmac.new(_get_session_secret(), b64_payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64_payload}.{sig}"


def verify_session_token(token: str) -> dict[str, Any] | None:
    """Verify HMAC signature and expiry of a session token; return payload or None."""
    if not token or "." not in token:
        return None
    parts = token.split(".", 1)
    if len(parts) != 2:
        return None
    b64_payload, provided_sig = parts
    expected_sig = hmac.new(
        _get_session_secret(), b64_payload.encode("ascii"), hashlib.sha256
    ).hexdigest()
    if not hmac.compare_digest(expected_sig, provided_sig):
        return None
    try:
        payload = json.loads(base64.urlsafe_b64decode(b64_payload.encode("ascii")))
    except Exception:
        return None
    if not isinstance(payload, dict):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    return payload


def set_session_cookie(response: Response, token: str) -> None:
    """Attach HttpOnly + SameSite=Lax session cookie to HTTP response."""
    settings = get_settings()
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=settings.session_max_age_seconds,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    """Delete the session cookie from client browser."""
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")


async def bootstrap_admin_user(session: AsyncSession) -> User:
    """Create initial admin user from ADMIN_USERNAME and ADMIN_PASSWORD if no users exist."""
    result = await session.exec(select(User))
    existing = result.first()
    if existing is not None:
        return existing
    settings = get_settings()
    user = User(
        username=settings.admin_username,
        password_hash=hash_password(settings.admin_password),
    )
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


async def get_current_user(
    session: AsyncSession = Depends(get_session),
    session_cookie: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
) -> User:
    """FastAPI dependency enforcing authenticated Web UI session cookie."""
    if not session_cookie:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )
    payload = verify_session_token(session_cookie)
    if not payload or "uid" not in payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session",
        )
    user = await session.get(User, int(payload["uid"]))
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
        )
    return user


def get_client_ip(request: Request) -> str:
    """Extract client IP address safely for rate limiting."""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return "unknown"

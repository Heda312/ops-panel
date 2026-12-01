"""Authentication router: login, logout, session check, and password change."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.config import get_settings
from app.database import get_session
from app.models.schemas import LoginRequest, PasswordChangeRequest, UserPublic
from app.models.tables import User, utcnow
from app.security.auth import (
    clear_session_cookie,
    create_session_token,
    get_client_ip,
    get_current_user,
    hash_password,
    login_rate_limiter,
    set_session_cookie,
    verify_password,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/login", response_model=UserPublic)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
) -> UserPublic:
    """Authenticate owner credentials with Argon2id and issue HttpOnly session cookie."""
    settings = get_settings()
    client_ip = get_client_ip(request)
    login_rate_limiter.check_and_record(
        client_ip,
        max_attempts=settings.login_rate_limit_max,
        window_sec=settings.login_rate_limit_window_sec,
    )

    result = await session.exec(select(User).where(User.username == body.username.strip()))
    user = result.first()
    if user is None or not verify_password(user.password_hash, body.password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )

    login_rate_limiter.reset(client_ip)
    user.last_login_at = utcnow()
    session.add(user)
    await session.commit()
    await session.refresh(user)

    assert user.id is not None
    token = create_session_token(user.id, user.username)
    set_session_cookie(response, token)
    return UserPublic(
        id=user.id,
        username=user.username,
        created_at=user.created_at,
        last_login_at=user.last_login_at,
    )


@router.post("/logout")
async def logout(response: Response) -> dict[str, bool]:
    """Clear the authenticated session cookie."""
    clear_session_cookie(response)
    return {"ok": True}


@router.get("/me", response_model=UserPublic)
async def me(current_user: User = Depends(get_current_user)) -> UserPublic:
    """Return currently authenticated user details."""
    assert current_user.id is not None
    return UserPublic(
        id=current_user.id,
        username=current_user.username,
        created_at=current_user.created_at,
        last_login_at=current_user.last_login_at,
    )


@router.post("/password")
async def change_password(
    body: PasswordChangeRequest,
    current_user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Update owner account password after verifying current password."""
    if not verify_password(current_user.password_hash, body.current_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect",
        )
    current_user.password_hash = hash_password(body.new_password)
    session.add(current_user)
    await session.commit()
    return {"ok": True}

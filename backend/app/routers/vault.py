"""Connections Vault, Scoped API Keys, and Tier 3 Approval Queue router."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.schemas import (
    VALID_API_SCOPES,
    ApiKeyCreate,
    ApiKeyCreated,
    ApiKeyPublic,
    ApiKeyUpdate,
    ApprovalPublic,
    ConnectionCreate,
    ConnectionPublic,
    ConnectionTestResult,
    ConnectionUpdate,
)
from app.models.tables import (
    ActionType,
    ApiKey,
    ApprovalRequest,
    ApprovalStatus,
    Connection,
    GitHubRepo,
    TriggeredBy,
    User,
    utcnow,
)
from app.security.api_keys import generate_api_key
from app.security.auth import get_current_user
from app.security.vault import decrypt_dict, encrypt_dict, mask_connection_config
from app.services.notifier import test_connection_entry
from app.services.task_engine import task_engine

router = APIRouter(tags=["vault"])


def _to_connection_public(conn: Connection) -> ConnectionPublic:
    assert conn.id is not None
    try:
        raw = decrypt_dict(conn.config_encrypted)
        masked = mask_connection_config(raw)
        configured = len(raw) > 0
    except ValueError:
        masked = {"status": "key_mismatch"}
        configured = False
    return ConnectionPublic(
        id=conn.id,
        name=conn.name,
        provider=conn.provider,
        configured=configured,
        masked_config=masked,
        created_at=conn.created_at,
        updated_at=conn.updated_at,
    )


def _to_api_key_public(key: ApiKey) -> ApiKeyPublic:
    assert key.id is not None
    return ApiKeyPublic(
        id=key.id,
        name=key.name,
        key_prefix=key.key_prefix,
        scopes=list(key.scopes or []),
        is_active=key.is_active,
        last_used_at=key.last_used_at,
        created_at=key.created_at,
    )


def _to_approval_public(req: ApprovalRequest) -> ApprovalPublic:
    assert req.id is not None
    return ApprovalPublic(
        id=req.id,
        requested_by=req.requested_by,
        action_type=req.action_type,
        payload=dict(req.payload or {}),
        reason=req.reason,
        status=req.status,
        created_at=req.created_at,
        resolved_at=req.resolved_at,
    )


# --- Connections Vault ---


@router.get("/api/connections", response_model=list[ConnectionPublic])
async def list_connections(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ConnectionPublic]:
    """List Connections Vault entries with secrets strictly masked."""
    result = await session.exec(select(Connection).order_by(Connection.provider, Connection.name))
    return [_to_connection_public(c) for c in result.all()]


@router.post(
    "/api/connections",
    response_model=ConnectionPublic,
    status_code=status.HTTP_201_CREATED,
)
async def create_connection(
    body: ConnectionCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConnectionPublic:
    """Encrypt and store a new external connection in SQLite."""
    conn = Connection(
        name=body.name.strip(),
        provider=body.provider,
        config_encrypted=encrypt_dict(body.config),
        created_at=utcnow(),
        updated_at=utcnow(),
    )
    session.add(conn)
    await session.commit()
    await session.refresh(conn)
    return _to_connection_public(conn)


@router.put("/api/connections/{connection_id}", response_model=ConnectionPublic)
async def update_connection(
    connection_id: int,
    body: ConnectionUpdate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConnectionPublic:
    """Update a connection, merging non-empty config fields into encrypted Fernet payload."""
    conn = await session.get(Connection, connection_id)
    if conn is None:
        raise HTTPException(status_code=404, detail="Connection not found")

    if body.name is not None:
        conn.name = body.name.strip()
    if body.provider is not None:
        conn.provider = body.provider
    if body.config is not None:
        existing = decrypt_dict(conn.config_encrypted)
        merged = dict(existing)
        for key, val in body.config.items():
            if key == "remove_secret_keys" and isinstance(val, list):
                existing_secrets = dict(merged.get("secrets") or {})
                for rm_k in val:
                    existing_secrets.pop(str(rm_k), None)
                merged["secrets"] = existing_secrets
                continue
            if key == "secrets" and isinstance(val, dict):
                existing_secrets = dict(merged.get("secrets") or {})
                for sk, sv in val.items():
                    sk_clean = str(sk).strip()
                    if not sk_clean:
                        continue
                    if sv is None:
                        existing_secrets.pop(sk_clean, None)
                    elif str(sv).strip() != "":
                        existing_secrets[sk_clean] = str(sv)
                merged["secrets"] = existing_secrets
                continue
            if val is None and key in (
                "ssh_connection_id",
                "extra_args",
                "base_path",
                "env_prefix",
                "description",
            ):
                merged.pop(key, None)
            elif val is not None and str(val).strip() != "":
                merged[key] = val
        conn.config_encrypted = encrypt_dict(merged)

    conn.updated_at = utcnow()
    session.add(conn)
    await session.commit()
    await session.refresh(conn)
    return _to_connection_public(conn)


@router.delete("/api/connections/{connection_id}")
async def delete_connection(
    connection_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Delete a connection if not referenced by a GitHub repository."""
    conn = await session.get(Connection, connection_id)
    if conn is None:
        raise HTTPException(status_code=404, detail="Connection not found")

    linked_repo = (
        await session.exec(select(GitHubRepo).where(GitHubRepo.connection_id == connection_id))
    ).first()
    if linked_repo is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Connection is linked to GitHub repo '{linked_repo.full_name}'. "
                "Remove the repo mapping first."
            ),
        )

    await session.delete(conn)
    await session.commit()
    return {"ok": True}


@router.post("/api/connections/{connection_id}/test", response_model=ConnectionTestResult)
async def test_connection(
    connection_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ConnectionTestResult:
    """Execute a live connectivity probe using the decrypted connection credentials."""
    conn = await session.get(Connection, connection_id)
    if conn is None:
        raise HTTPException(status_code=404, detail="Connection not found")
    res = await test_connection_entry(conn)
    return ConnectionTestResult(**res)


# --- Scoped API Keys (Hermes Agent) ---


@router.get("/api/api-keys", response_model=list[ApiKeyPublic])
async def list_api_keys(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ApiKeyPublic]:
    """List issued Scoped API keys (prefix and scopes only; hashes never exposed)."""
    result = await session.exec(select(ApiKey).order_by(desc(ApiKey.created_at)))
    return [_to_api_key_public(k) for k in result.all()]


@router.post("/api/api-keys", response_model=ApiKeyCreated, status_code=status.HTTP_201_CREATED)
async def create_api_key(
    body: ApiKeyCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ApiKeyCreated:
    """Issue a new 32-byte random hex API key, store SHA-256 hash, and return plaintext once."""
    invalid = [s for s in body.scopes if s not in VALID_API_SCOPES]
    if invalid:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported scope(s): {', '.join(invalid)}. Valid: {', '.join(VALID_API_SCOPES)}",
        )
    if not body.scopes:
        raise HTTPException(status_code=400, detail="At least one scope is required")

    plaintext, prefix, key_hash = generate_api_key()
    dedup_scopes = list(dict.fromkeys(body.scopes))
    record = ApiKey(
        name=body.name.strip(),
        key_prefix=prefix,
        key_hash=key_hash,
        scopes=dedup_scopes,
        is_active=True,
        created_at=utcnow(),
    )
    session.add(record)
    await session.commit()
    await session.refresh(record)
    assert record.id is not None

    return ApiKeyCreated(
        id=record.id,
        name=record.name,
        key_prefix=record.key_prefix,
        scopes=dedup_scopes,
        is_active=record.is_active,
        last_used_at=record.last_used_at,
        created_at=record.created_at,
        plaintext_key=plaintext,
    )


@router.put("/api/api-keys/{key_id}", response_model=ApiKeyPublic)
async def update_api_key(
    key_id: int,
    body: ApiKeyUpdate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ApiKeyPublic:
    """Update an existing API key's label, granted scopes, or active status."""
    record = await session.get(ApiKey, key_id)
    if record is None:
        raise HTTPException(status_code=404, detail="API key not found")

    if body.name is not None:
        record.name = body.name.strip()
    if body.scopes is not None:
        invalid = [s for s in body.scopes if s not in VALID_API_SCOPES]
        if invalid:
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Unsupported scope(s): {', '.join(invalid)}. "
                    f"Valid: {', '.join(VALID_API_SCOPES)}"
                ),
            )
        if not body.scopes:
            raise HTTPException(status_code=400, detail="At least one scope is required")
        record.scopes = list(dict.fromkeys(body.scopes))
    if body.is_active is not None:
        record.is_active = body.is_active

    session.add(record)
    await session.commit()
    await session.refresh(record)
    return _to_api_key_public(record)


@router.delete("/api/api-keys/{key_id}")
async def revoke_api_key(
    key_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Instantly revoke and delete an API key."""
    record = await session.get(ApiKey, key_id)
    if record is None:
        raise HTTPException(status_code=404, detail="API key not found")
    await session.delete(record)
    await session.commit()
    return {"ok": True}


# --- Tier 3 Approval Queue ---


@router.get("/api/approvals", response_model=list[ApprovalPublic])
async def list_approvals(
    status_filter: ApprovalStatus | None = Query(default=None),
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ApprovalPublic]:
    """List Tier 3 approval requests ordered newest first."""
    stmt = select(ApprovalRequest).order_by(desc(ApprovalRequest.created_at))
    if status_filter is not None:
        stmt = stmt.where(ApprovalRequest.status == status_filter)
    result = await session.exec(stmt)
    return [_to_approval_public(a) for a in result.all()]


@router.post("/api/approvals/{approval_id}/{decision}")
async def resolve_approval(
    approval_id: int,
    decision: str,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Approve or reject a pending Tier 3 agent request and execute if approved."""
    if decision not in ("approve", "reject"):
        raise HTTPException(status_code=400, detail="Decision must be 'approve' or 'reject'")

    req = await session.get(ApprovalRequest, approval_id)
    if req is None:
        raise HTTPException(status_code=404, detail="Approval request not found")
    if req.status != ApprovalStatus.pending:
        raise HTTPException(
            status_code=409,
            detail=f"Approval request already resolved as '{req.status.value}'",
        )

    req.status = ApprovalStatus.approved if decision == "approve" else ApprovalStatus.rejected
    req.resolved_at = utcnow()
    session.add(req)
    await session.commit()
    await session.refresh(req)

    run_id: int | None = None
    if req.status == ApprovalStatus.approved:
        payload = req.payload or {}
        if req.action_type == "run_task" and payload.get("task_id"):
            run = await task_engine.start_task_by_id(
                int(payload["task_id"]),
                triggered_by=TriggeredBy.hermes_agent,
                wait=False,
            )
            run_id = run.id
        elif req.action_type == "docker_stop" and payload.get("container_name"):
            cname = str(payload["container_name"])
            run = await task_engine.start_ephemeral_run(
                action_label=f"Approved Docker stop: {cname}",
                action_type=ActionType.docker,
                action_config={"container_name": cname, "operation": "stop"},
                triggered_by=TriggeredBy.hermes_agent,
                wait=False,
            )
            run_id = run.id

    return {
        "ok": True,
        "approval": _to_approval_public(req).model_dump(mode="json"),
        "run_id": run_id,
    }

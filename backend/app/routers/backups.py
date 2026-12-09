"""Backup Artifacts Viewer & Runtime Tools router (list, safe download, delete, CLI tool status)."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from sqlmodel import desc, select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.schemas import BackupArtifactPublic, RuntimeToolsResponse
from app.models.tables import BackupArtifact, User
from app.security.auth import get_current_user
from app.services.backup_engine import get_runtime_tools_status

router = APIRouter(tags=["backups"])


def _is_local_downloadable(art: BackupArtifact) -> bool:
    if art.destination_type != "local" or art.status != "available" or not art.storage_path:
        return False
    try:
        return Path(art.storage_path).is_file()
    except OSError:
        return False


def _to_artifact_public(art: BackupArtifact) -> BackupArtifactPublic:
    assert art.id is not None
    return BackupArtifactPublic(
        id=art.id,
        task_id=art.task_id,
        task_run_id=art.task_run_id,
        task_name=art.task_name,
        db_engine=art.db_engine,
        database_name=art.database_name,
        filename=art.filename,
        destination_type=art.destination_type,
        destination_label=art.destination_label,
        storage_path=art.storage_path,
        size_bytes=art.size_bytes,
        sha256=art.sha256,
        status=art.status,
        downloadable=_is_local_downloadable(art),
        created_at=art.created_at,
    )


@router.get("/api/backups", response_model=list[BackupArtifactPublic])
async def list_backup_artifacts(
    limit: int = Query(default=50, ge=1, le=500),
    task_id: int | None = Query(default=None),
    destination_type: str | None = Query(default=None),
    status_filter: str | None = Query(default=None),
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[BackupArtifactPublic]:
    """List recorded backup artifacts ordered newest first."""
    stmt = select(BackupArtifact).order_by(desc(BackupArtifact.created_at))
    if task_id is not None:
        stmt = stmt.where(BackupArtifact.task_id == task_id)
    if destination_type:
        stmt = stmt.where(BackupArtifact.destination_type == destination_type)
    if status_filter:
        stmt = stmt.where(BackupArtifact.status == status_filter)
    stmt = stmt.limit(limit)
    result = await session.exec(stmt)
    return [_to_artifact_public(a) for a in result.all()]


@router.get("/api/backups/tools", response_model=RuntimeToolsResponse)
async def list_runtime_tools(
    _user: User = Depends(get_current_user),
) -> RuntimeToolsResponse:
    """Report installed backup & remote automation CLI binaries in the active runtime."""
    return get_runtime_tools_status()


@router.get("/api/backups/{artifact_id}/download")
async def download_backup_artifact(
    artifact_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> FileResponse:
    """Stream a local backup artifact file safely for owner download."""
    art = await session.get(BackupArtifact, artifact_id)
    if art is None:
        raise HTTPException(status_code=404, detail="Backup artifact not found")
    if art.destination_type != "local":
        raise HTTPException(
            status_code=400,
            detail=(
                f"Artifact stored at remote destination '{art.destination_type}' "
                "cannot be streamed directly"
            ),
        )
    target = Path(art.storage_path).resolve()
    if not target.is_file() or target.name != art.filename:
        raise HTTPException(status_code=404, detail="Local backup file no longer exists on disk")
    return FileResponse(
        path=str(target),
        filename=art.filename,
        media_type="application/octet-stream",
    )


@router.delete("/api/backups/{artifact_id}")
async def delete_backup_artifact(
    artifact_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, object]:
    """Delete a backup artifact catalog entry and remove its local file on disk if present."""
    art = await session.get(BackupArtifact, artifact_id)
    if art is None:
        raise HTTPException(status_code=404, detail="Backup artifact not found")

    file_removed = False
    if art.destination_type == "local" and art.storage_path:
        try:
            target = Path(art.storage_path).resolve()
            if target.is_file() and target.name == art.filename:
                target.unlink()
                file_removed = True
        except OSError:
            pass

    await session.delete(art)
    await session.commit()
    return {"ok": True, "file_removed": file_removed}

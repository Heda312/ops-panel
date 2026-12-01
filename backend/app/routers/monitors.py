"""Manual LAN / HTTP / TCP Monitors CRUD and instant probe router."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session
from app.models.schemas import MonitorCreate, MonitorPublic, MonitorUpdate
from app.models.tables import Connection, Monitor, User
from app.security.auth import get_current_user
from app.services.monitor_runner import check_and_persist_monitor

router = APIRouter(prefix="/api/monitors", tags=["monitors"])


def _to_public(mon: Monitor) -> MonitorPublic:
    assert mon.id is not None
    return MonitorPublic(
        id=mon.id,
        name=mon.name,
        group_name=mon.group_name,
        check_type=mon.check_type,
        target_url=mon.target_url,
        expected_status=mon.expected_status,
        interval_sec=mon.interval_sec,
        timeout_sec=mon.timeout_sec,
        notify_connection_id=mon.notify_connection_id,
        last_status=mon.last_status,
        last_latency_ms=mon.last_latency_ms,
        last_checked_at=mon.last_checked_at,
        enabled=mon.enabled,
    )


@router.get("", response_model=list[MonitorPublic])
async def list_monitors(
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[MonitorPublic]:
    """List all configured LAN/HTTP/TCP monitors."""
    result = await session.exec(select(Monitor).order_by(Monitor.group_name, Monitor.name))
    return [_to_public(m) for m in result.all()]


@router.post("", response_model=MonitorPublic, status_code=status.HTTP_201_CREATED)
async def create_monitor(
    body: MonitorCreate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MonitorPublic:
    """Create a new monitor and execute an initial probe immediately."""
    if body.notify_connection_id is not None:
        conn = await session.get(Connection, body.notify_connection_id)
        if conn is None:
            raise HTTPException(status_code=400, detail="Notification connection not found")

    mon = Monitor(**body.model_dump())
    session.add(mon)
    await session.commit()
    await session.refresh(mon)

    if mon.enabled:
        await check_and_persist_monitor(session, mon)
        await session.refresh(mon)

    return _to_public(mon)


@router.put("/{monitor_id}", response_model=MonitorPublic)
async def update_monitor(
    monitor_id: int,
    body: MonitorUpdate,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> MonitorPublic:
    """Update monitor settings."""
    mon = await session.get(Monitor, monitor_id)
    if mon is None:
        raise HTTPException(status_code=404, detail="Monitor not found")

    updates = body.model_dump(exclude_unset=True)
    if "notify_connection_id" in updates and updates["notify_connection_id"] is not None:
        conn = await session.get(Connection, updates["notify_connection_id"])
        if conn is None:
            raise HTTPException(status_code=400, detail="Notification connection not found")

    for field, val in updates.items():
        setattr(mon, field, val)
    session.add(mon)
    await session.commit()
    await session.refresh(mon)
    return _to_public(mon)


@router.delete("/{monitor_id}")
async def delete_monitor(
    monitor_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, bool]:
    """Delete a monitor by ID."""
    mon = await session.get(Monitor, monitor_id)
    if mon is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    await session.delete(mon)
    await session.commit()
    return {"ok": True}


@router.post("/{monitor_id}/check")
async def probe_monitor_now(
    monitor_id: int,
    _user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> dict[str, object]:
    """Run an immediate probe against a monitor and return updated status."""
    mon = await session.get(Monitor, monitor_id)
    if mon is None:
        raise HTTPException(status_code=404, detail="Monitor not found")
    return await check_and_persist_monitor(session, mon)

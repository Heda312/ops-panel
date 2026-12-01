"""HTTP and TCP LAN monitor health check runner with state transition alerting."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable
from urllib.parse import urlparse

import httpx
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session_factory
from app.models.tables import CheckType, Monitor, MonitorStatus, utcnow

AlertCallback = Callable[[Monitor, str], Awaitable[None]]
_alert_callback: AlertCallback | None = None


def set_monitor_alert_callback(cb: AlertCallback | None) -> None:
    """Register callback invoked when a monitor transitions to DOWN."""
    global _alert_callback
    _alert_callback = cb


def _parse_tcp_target(target_url: str) -> tuple[str, int]:
    """Parse host:port or tcp://host:port target into (host, port)."""
    cleaned = target_url.strip()
    if "://" in cleaned:
        parsed = urlparse(cleaned)
        host = parsed.hostname or ""
        port = parsed.port or 80
        return host, port
    if ":" in cleaned:
        host, port_str = cleaned.rsplit(":", 1)
        return host.strip("[]"), int(port_str)
    raise ValueError(f"Invalid TCP target (expected host:port): {target_url}")


async def execute_monitor_check(monitor: Monitor) -> tuple[MonitorStatus, int | None, str]:
    """Run a single HTTP or TCP probe and return (status, latency_ms, detail)."""
    start = time.perf_counter()
    try:
        if monitor.check_type == CheckType.http:
            async with httpx.AsyncClient(
                timeout=float(monitor.timeout_sec),
                follow_redirects=True,
                verify=False,
            ) as client:
                resp = await client.get(monitor.target_url)
            latency_ms = int((time.perf_counter() - start) * 1000)
            if resp.status_code == monitor.expected_status:
                return MonitorStatus.up, latency_ms, f"HTTP {resp.status_code}"
            return (
                MonitorStatus.down,
                latency_ms,
                f"Expected HTTP {monitor.expected_status}, got {resp.status_code}",
            )
        else:
            host, port = _parse_tcp_target(monitor.target_url)
            conn_coro = asyncio.open_connection(host, port)
            _reader, writer = await asyncio.wait_for(conn_coro, timeout=float(monitor.timeout_sec))
            latency_ms = int((time.perf_counter() - start) * 1000)
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
            return MonitorStatus.up, latency_ms, f"TCP {host}:{port} reachable"
    except Exception as exc:
        latency_ms = int((time.perf_counter() - start) * 1000)
        return MonitorStatus.down, latency_ms, str(exc)


async def check_and_persist_monitor(session: AsyncSession, monitor: Monitor) -> dict[str, object]:
    """Execute check for a monitor, persist status in SQLite, and trigger alert on DOWN."""
    prev_status = monitor.last_status
    new_status, latency_ms, detail = await execute_monitor_check(monitor)
    monitor.last_status = new_status
    monitor.last_latency_ms = latency_ms
    monitor.last_checked_at = utcnow()
    session.add(monitor)
    await session.commit()
    await session.refresh(monitor)

    if new_status == MonitorStatus.down and prev_status != MonitorStatus.down:
        if _alert_callback is not None:
            try:
                await _alert_callback(monitor, detail)
            except Exception:
                pass

    return {
        "monitor_id": monitor.id,
        "status": new_status.value,
        "latency_ms": latency_ms,
        "detail": detail,
    }


async def run_due_monitors() -> None:
    """Periodic scheduler tick that checks enabled monitors whose interval has elapsed."""
    factory = get_session_factory()
    async with factory() as session:
        result = await session.exec(select(Monitor).where(Monitor.enabled == True))  # noqa: E712
        monitors = list(result.all())
        now = utcnow()
        for mon in monitors:
            if mon.last_checked_at is not None:
                checked = mon.last_checked_at
                if checked.tzinfo is None:
                    checked = checked.replace(tzinfo=now.tzinfo)
                elapsed = (now - checked).total_seconds()
                if elapsed < mon.interval_sec:
                    continue
            await check_and_persist_monitor(session, mon)

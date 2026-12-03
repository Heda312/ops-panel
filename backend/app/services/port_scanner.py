"""Auto Port Map aggregator combining Docker exposed ports and host listening sockets."""

from __future__ import annotations

import asyncio
from typing import Any

import psutil
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session_factory
from app.models.tables import ServiceConfig
from app.services.docker_client import apply_service_overrides, docker_service
from app.services.host_metrics import resolve_effective_lan_ip


def _scan_host_sockets_sync() -> list[dict[str, Any]]:
    """Scan listening INET sockets on the host with graceful AccessDenied handling."""
    entries: list[dict[str, Any]] = []
    pid_names: dict[int, str] = {}
    try:
        connections = psutil.net_connections(kind="inet")
    except (psutil.AccessDenied, PermissionError, OSError):
        return entries

    for conn in connections:
        if conn.status != psutil.CONN_LISTEN and conn.type != 2:  # SOCK_DGRAM = 2
            continue
        if not conn.laddr:
            continue
        port = int(conn.laddr.port)
        ip = str(conn.laddr.ip)
        proto = "udp" if conn.type == 2 else "tcp"
        proc_name = "host-process"
        if conn.pid:
            if conn.pid not in pid_names:
                try:
                    pid_names[conn.pid] = psutil.Process(conn.pid).name()
                except (psutil.NoSuchProcess, psutil.AccessDenied, OSError):
                    pid_names[conn.pid] = f"pid-{conn.pid}"
            proc_name = pid_names[conn.pid]
        entries.append(
            {
                "port": port,
                "protocol": proto,
                "bind_ip": ip,
                "source": "host",
                "service_name": proc_name,
                "container_name": None,
                "group": "Host",
                "pid": conn.pid,
            }
        )
    return entries


async def _load_service_configs(session: AsyncSession | None) -> list[ServiceConfig]:
    """Load persisted ServiceConfig overrides using an active or short-lived SQLite session."""
    if session is not None:
        return list((await session.exec(select(ServiceConfig))).all())
    factory = get_session_factory()
    async with factory() as temp_session:
        return list((await temp_session.exec(select(ServiceConfig))).all())


async def get_auto_port_map(session: AsyncSession | None = None) -> dict[str, Any]:
    """Merge Docker published ports and host listening sockets into a sorted port map."""
    lan_ip = resolve_effective_lan_ip()

    docker_result, host_sockets, service_configs = await asyncio.gather(
        docker_service.list_containers(include_ignored=True),
        asyncio.to_thread(_scan_host_sockets_sync),
        _load_service_configs(session),
    )

    containers = apply_service_overrides(docker_result.get("containers", []), service_configs)
    merged: dict[tuple[int, str], dict[str, Any]] = {}

    for sock in host_sockets:
        key = (sock["port"], sock["protocol"])
        if key not in merged:
            merged[key] = {
                **sock,
                "url": f"http://{lan_ip}:{sock['port']}" if sock["protocol"] == "tcp" else None,
                "custom_url": None,
            }

    for container in containers:
        if container.get("status") != "running":
            continue
        for p in container.get("ports", []):
            host_port = p.get("host_port")
            if not host_port:
                continue
            proto = p.get("protocol", "tcp")
            key = (int(host_port), proto)
            merged[key] = {
                "port": int(host_port),
                "protocol": proto,
                "bind_ip": p.get("host_ip") or "0.0.0.0",
                "source": "docker",
                "service_name": container.get("display_name") or container.get("name"),
                "container_name": container.get("name"),
                "container_port": p.get("container_port"),
                "group": container.get("group") or "Docker",
                "pid": None,
                "url": f"http://{lan_ip}:{host_port}" if proto == "tcp" else None,
                "custom_url": container.get("custom_url"),
            }

    sorted_ports = sorted(merged.values(), key=lambda item: (item["port"], item["protocol"]))
    return {
        "lan_ip": lan_ip,
        "docker_available": docker_result.get("docker_available", False),
        "total": len(sorted_ports),
        "ports": sorted_ports,
    }

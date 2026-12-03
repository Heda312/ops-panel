"""Docker socket proxy wrapper with label auto-discovery, masked env, and SSE log streaming."""

from __future__ import annotations

import asyncio
import queue
import re
import threading
from collections.abc import AsyncGenerator
from typing import Any

import docker
from docker.errors import APIError, DockerException, NotFound

from app.config import get_settings
from app.services.host_metrics import resolve_effective_lan_ip

SENSITIVE_ENV_KEYWORDS = ("KEY", "SECRET", "TOKEN", "PASS", "PWD", "CREDENTIAL")
ERROR_LOG_PATTERN = re.compile(
    r"\b(error|err|fatal|critical|crit|exception|traceback|panic|failed|fail)\b",
    re.IGNORECASE,
)
WARN_LOG_PATTERN = re.compile(r"\b(warn|warning|deprecated)\b", re.IGNORECASE)


def mask_env_list(env_entries: list[str]) -> list[dict[str, Any]]:
    """Parse KEY=VALUE container env entries and mask sensitive values."""
    masked_items: list[dict[str, Any]] = []
    for entry in env_entries:
        if "=" in entry:
            key, value = entry.split("=", 1)
        else:
            key, value = entry, ""
        upper_key = key.upper()
        is_sensitive = any(kw in upper_key for kw in SENSITIVE_ENV_KEYWORDS)
        masked_items.append(
            {
                "key": key,
                "value": "••••••••" if is_sensitive else value,
                "masked": is_sensitive,
            }
        )
    masked_items.sort(key=lambda item: item["key"])
    return masked_items


def classify_log_level(line: str) -> str:
    """Classify a log line as error, warn, or info for filtering."""
    if ERROR_LOG_PATTERN.search(line):
        return "error"
    if WARN_LOG_PATTERN.search(line):
        return "warn"
    return "info"


def _extract_ports(attrs: dict[str, Any], lan_ip: str) -> list[dict[str, Any]]:
    """Extract container port bindings from Docker inspect attrs."""
    ports_map = attrs.get("NetworkSettings", {}).get("Ports") or {}
    result: list[dict[str, Any]] = []
    seen: set[tuple[int | None, str, str]] = set()
    for container_port_proto, bindings in ports_map.items():
        proto = "tcp"
        container_port = container_port_proto
        if "/" in container_port_proto:
            container_port, proto = container_port_proto.split("/", 1)
        if bindings:
            for binding in bindings:
                host_ip = binding.get("HostIp") or "0.0.0.0"
                host_port_raw = binding.get("HostPort")
                try:
                    host_port = int(host_port_raw) if host_port_raw else None
                except ValueError:
                    host_port = None
                dedup_key = (host_port, container_port, proto)
                if dedup_key in seen:
                    continue
                seen.add(dedup_key)
                result.append(
                    {
                        "host_ip": host_ip,
                        "host_port": host_port,
                        "container_port": container_port,
                        "protocol": proto,
                        "url": f"http://{lan_ip}:{host_port}" if host_port else None,
                    }
                )
        else:
            dedup_key = (None, container_port, proto)
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            result.append(
                {
                    "host_ip": None,
                    "host_port": None,
                    "container_port": container_port,
                    "protocol": proto,
                    "url": None,
                }
            )
    return result


def _serialize_container(container: Any, lan_ip: str) -> dict[str, Any]:
    """Convert docker SDK container object into normalized dictionary with panel.* labels."""
    attrs = container.attrs or {}
    config = attrs.get("Config") or {}
    state = attrs.get("State") or {}
    labels: dict[str, str] = config.get("Labels") or {}

    ignore_flag = str(labels.get("panel.ignore", "false")).strip().lower() in ("true", "1", "yes")
    display_name = labels.get("panel.name") or container.name
    group_name = labels.get("panel.group") or labels.get("com.docker.compose.project") or "General"
    health_url = labels.get("panel.health_url")
    github_repo = labels.get("panel.github_repo")

    health_info = state.get("Health") or {}
    health_status = health_info.get("Status")
    status_str = str(state.get("Status") or container.status or "unknown").lower()
    exit_code = state.get("ExitCode")

    raw_image = config.get("Image") or attrs.get("Image") or "unknown"
    image_name = str(raw_image).strip() or "unknown"

    return {
        "id": container.short_id,
        "name": container.name,
        "display_name": display_name,
        "group": group_name,
        "ignore": ignore_flag,
        "image": image_name,
        "status": status_str,
        "health": health_status,
        "exit_code": exit_code,
        "started_at": state.get("StartedAt"),
        "created_at": attrs.get("Created"),
        "health_url": health_url,
        "github_repo": github_repo,
        "ports": _extract_ports(attrs, lan_ip),
        "labels": labels,
    }


class DockerProxyService:
    """Async-safe client wrapper around tecnativa/docker-socket-proxy."""

    def _get_client(self) -> docker.DockerClient:
        settings = get_settings()
        return docker.DockerClient(base_url=settings.docker_host, timeout=8)

    def _list_containers_sync(self, include_ignored: bool = False) -> dict[str, Any]:
        settings = get_settings()
        lan_ip = resolve_effective_lan_ip()
        client: docker.DockerClient | None = None
        try:
            client = self._get_client()
            raw_containers = client.containers.list(all=True)
            items = [_serialize_container(c, lan_ip) for c in raw_containers]
            if not include_ignored:
                items = [c for c in items if not c["ignore"]]
            items.sort(key=lambda c: (c["status"] != "running", c["group"].lower(), c["name"]))
            return {"docker_available": True, "error": None, "containers": items}
        except DockerException as exc:
            return {
                "docker_available": False,
                "error": f"Docker proxy unreachable at {settings.docker_host}: {exc}",
                "containers": [],
            }
        except Exception as exc:
            return {
                "docker_available": False,
                "error": f"Docker client error: {exc}",
                "containers": [],
            }
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    async def list_containers(self, include_ignored: bool = False) -> dict[str, Any]:
        """List Docker containers asynchronously with graceful degradation."""
        return await asyncio.to_thread(self._list_containers_sync, include_ignored)

    def _inspect_container_sync(self, name: str) -> dict[str, Any]:
        lan_ip = resolve_effective_lan_ip()
        client: docker.DockerClient | None = None
        try:
            client = self._get_client()
            container = client.containers.get(name)
            attrs = container.attrs or {}
            config = attrs.get("Config") or {}
            host_config = attrs.get("HostConfig") or {}
            net_settings = attrs.get("NetworkSettings") or {}

            base = _serialize_container(container, lan_ip)
            mounts = [
                {
                    "type": m.get("Type"),
                    "source": m.get("Source"),
                    "destination": m.get("Destination"),
                    "rw": m.get("RW", True),
                }
                for m in (attrs.get("Mounts") or [])
            ]
            networks = list((net_settings.get("Networks") or {}).keys())
            return {
                **base,
                "env": mask_env_list(config.get("Env") or []),
                "mounts": mounts,
                "networks": networks,
                "restart_policy": (host_config.get("RestartPolicy") or {}).get("Name", "no"),
                "network_mode": host_config.get("NetworkMode"),
                "cmd": config.get("Cmd") or [],
            }
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    async def inspect_container(self, name: str) -> dict[str, Any]:
        """Inspect a container with automatic masking of sensitive env variables."""
        return await asyncio.to_thread(self._inspect_container_sync, name)

    def _perform_action_sync(self, name: str, action: str) -> dict[str, Any]:
        client: docker.DockerClient | None = None
        try:
            client = self._get_client()
            container = client.containers.get(name)
            if action == "start":
                container.start()
            elif action == "stop":
                container.stop(timeout=10)
            elif action == "restart":
                container.restart(timeout=10)
            else:
                raise ValueError(f"Unsupported container action: {action}")
            container.reload()
            return {
                "name": container.name,
                "action": action,
                "status": container.status,
            }
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    async def perform_action(self, name: str, action: str) -> dict[str, Any]:
        """Execute start, stop, or restart on a Docker container."""
        return await asyncio.to_thread(self._perform_action_sync, name, action)

    def _tail_logs_sync(
        self,
        name: str,
        tail: int = 50,
        errors_only: bool = False,
    ) -> list[dict[str, Any]]:
        client: docker.DockerClient | None = None
        try:
            client = self._get_client()
            container = client.containers.get(name)
            raw = container.logs(tail=max(1, min(tail, 500)), timestamps=True)
            text = raw.decode("utf-8", errors="replace") if isinstance(raw, bytes) else str(raw)
            lines: list[dict[str, Any]] = []
            for raw_line in text.splitlines():
                line = raw_line.strip()
                if not line:
                    continue
                lvl = classify_log_level(line)
                if errors_only and lvl != "error":
                    continue
                lines.append({"line": line, "level": lvl})
            return lines
        finally:
            if client is not None:
                try:
                    client.close()
                except Exception:
                    pass

    async def tail_logs(
        self,
        name: str,
        tail: int = 50,
        errors_only: bool = False,
    ) -> list[dict[str, Any]]:
        """Fetch recent container log lines on demand (never stored in SQLite)."""
        return await asyncio.to_thread(self._tail_logs_sync, name, tail, errors_only)

    async def stream_logs(
        self,
        name: str,
        tail: int = 200,
        level: str = "all",
    ) -> AsyncGenerator[dict[str, Any], None]:
        """Yield container log lines via a cancellable background thread queue."""
        stop_event = threading.Event()
        line_queue: queue.Queue[dict[str, Any] | None] = queue.Queue(maxsize=500)
        level_filter = level.lower().strip()

        def _reader() -> None:
            client: docker.DockerClient | None = None
            stream: Any = None
            try:
                client = self._get_client()
                container = client.containers.get(name)
                stream = container.logs(
                    stream=True,
                    follow=True,
                    tail=max(1, min(tail, 1000)),
                    timestamps=True,
                )
                for chunk in stream:
                    if stop_event.is_set():
                        break
                    decoded = chunk.decode("utf-8", errors="replace")
                    for subline in decoded.splitlines():
                        if stop_event.is_set():
                            break
                        lvl = classify_log_level(subline)
                        if level_filter == "error" and lvl != "error":
                            continue
                        if level_filter == "warn" and lvl not in ("warn", "error"):
                            continue
                        try:
                            line_queue.put({"line": subline, "level": lvl}, timeout=1.0)
                        except queue.Full:
                            pass
            except NotFound:
                line_queue.put({"error": f"Container '{name}' not found"})
            except (APIError, DockerException) as exc:
                line_queue.put({"error": f"Docker log stream unavailable: {exc}"})
            except Exception as exc:
                line_queue.put({"error": f"Log stream error: {exc}"})
            finally:
                if stream is not None and hasattr(stream, "close"):
                    try:
                        stream.close()
                    except Exception:
                        pass
                if client is not None:
                    try:
                        client.close()
                    except Exception:
                        pass
                line_queue.put(None)

        thread = threading.Thread(target=_reader, daemon=True)
        thread.start()
        try:
            while True:
                try:
                    item = await asyncio.to_thread(line_queue.get, True, 0.5)
                except queue.Empty:
                    if not thread.is_alive():
                        break
                    continue
                if item is None:
                    break
                yield item
        finally:
            stop_event.set()


docker_service = DockerProxyService()

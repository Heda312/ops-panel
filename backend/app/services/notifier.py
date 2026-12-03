"""Universal Notifier dispatcher for Telegram, Discord, Hermes Webhook, and Generic HTTP."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
from datetime import datetime, timezone
from typing import Any

import httpx
from sqlmodel import select
from sqlmodel.ext.asyncio.session import AsyncSession

from app.database import get_session_factory
from app.models.tables import Connection, ConnectionProvider, Monitor
from app.security.vault import decrypt_dict
from app.services.host_metrics import resolve_effective_lan_ip


def _build_hermes_webhook_request(
    payload: dict[str, Any],
    secret: str,
) -> tuple[bytes, dict[str, str]]:
    """Serialize Hermes webhook JSON and attach HMAC-SHA256 V2 + Bearer headers."""
    raw_body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    headers: dict[str, str] = {"Content-Type": "application/json"}
    if secret:
        timestamp = str(int(time.time()))
        signature = hmac.new(
            secret.encode("utf-8"),
            f"{timestamp}.".encode("utf-8") + raw_body,
            hashlib.sha256,
        ).hexdigest()
        headers["X-Webhook-Timestamp"] = timestamp
        headers["X-Webhook-Signature-V2"] = signature
        headers["Authorization"] = f"Bearer {secret}"
    return raw_body, headers


def extract_error_tail_lines(raw_text: str, max_lines: int = 15) -> list[str]:
    """Extract the last 10-15 non-empty lines from an output or log snippet."""
    if not raw_text:
        return []
    lines = [line.rstrip() for line in raw_text.splitlines() if line.strip()]
    return lines[-max_lines:]


async def test_connection_entry(conn: Connection) -> dict[str, Any]:
    """Test live connectivity for a vaulted connection without leaking credentials."""
    config = decrypt_dict(conn.config_encrypted)
    t0 = time.perf_counter()

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if conn.provider == ConnectionProvider.github:
                token = str(config.get("token") or "").strip()
                if not token:
                    return {"ok": False, "message": "Missing GitHub personal access token"}
                resp = await client.get(
                    "https://api.github.com/user",
                    headers={
                        "Authorization": f"Bearer {token}",
                        "Accept": "application/vnd.github+json",
                        "User-Agent": "ops-panel",
                    },
                )
                latency = int((time.perf_counter() - t0) * 1000)
                if resp.status_code == 200:
                    login = resp.json().get("login", "authenticated")
                    return {"ok": True, "message": f"Authenticated as @{login}", "latency_ms": latency}
                return {
                    "ok": False,
                    "message": f"GitHub API returned HTTP {resp.status_code}",
                    "latency_ms": latency,
                }

            if conn.provider == ConnectionProvider.telegram:
                bot_token = str(config.get("bot_token") or config.get("token") or "").strip()
                chat_id = str(config.get("chat_id") or "").strip()
                if not bot_token:
                    return {"ok": False, "message": "Missing Telegram bot_token"}
                resp = await client.get(f"https://api.telegram.org/bot{bot_token}/getMe")
                latency = int((time.perf_counter() - t0) * 1000)
                if resp.status_code != 200:
                    return {
                        "ok": False,
                        "message": f"Telegram getMe failed (HTTP {resp.status_code})",
                        "latency_ms": latency,
                    }
                if chat_id:
                    send_resp = await client.post(
                        f"https://api.telegram.org/bot{bot_token}/sendMessage",
                        json={
                            "chat_id": chat_id,
                            "text": "[Ops Panel] Connection test succeeded.",
                        },
                    )
                    if send_resp.status_code != 200:
                        return {
                            "ok": False,
                            "message": (
                                "Bot valid, but sendMessage to chat_id failed "
                                f"(HTTP {send_resp.status_code})"
                            ),
                            "latency_ms": latency,
                        }
                bot_name = resp.json().get("result", {}).get("username", "bot")
                return {
                    "ok": True,
                    "message": f"Telegram @{bot_name} verified",
                    "latency_ms": latency,
                }

            if conn.provider == ConnectionProvider.discord:
                webhook_url = str(config.get("webhook_url") or config.get("url") or "").strip()
                if not webhook_url:
                    return {"ok": False, "message": "Missing Discord webhook_url"}
                resp = await client.post(
                    webhook_url,
                    json={"content": "[Ops Panel] Discord connection test succeeded."},
                )
                latency = int((time.perf_counter() - t0) * 1000)
                if 200 <= resp.status_code < 300:
                    return {"ok": True, "message": "Discord webhook delivered", "latency_ms": latency}
                return {
                    "ok": False,
                    "message": f"Discord webhook returned HTTP {resp.status_code}",
                    "latency_ms": latency,
                }

            if conn.provider == ConnectionProvider.hermes_webhook:
                webhook_url = str(config.get("webhook_url") or config.get("url") or "").strip()
                if not webhook_url:
                    return {"ok": False, "message": "Missing Hermes webhook_url"}
                secret = str(config.get("token") or config.get("secret") or "").strip()
                test_payload = {
                    "event": "connection_test",
                    "source": "ops-panel",
                    "lan_ip": resolve_effective_lan_ip(),
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
                raw_body, headers = _build_hermes_webhook_request(test_payload, secret)
                resp = await client.post(
                    webhook_url,
                    headers=headers,
                    content=raw_body,
                )
                latency = int((time.perf_counter() - t0) * 1000)
                if 200 <= resp.status_code < 300:
                    return {
                        "ok": True,
                        "message": f"Hermes webhook accepted (HTTP {resp.status_code})",
                        "latency_ms": latency,
                    }
                return {
                    "ok": False,
                    "message": f"Hermes webhook returned HTTP {resp.status_code}",
                    "latency_ms": latency,
                }

            # generic_http
            url = str(config.get("url") or config.get("base_url") or "").strip()
            if not url:
                return {"ok": False, "message": "Missing HTTP target url"}
            headers = {}
            token = str(config.get("token") or config.get("api_key") or "").strip()
            if token:
                headers["Authorization"] = f"Bearer {token}"
            resp = await client.get(url, headers=headers)
            latency = int((time.perf_counter() - t0) * 1000)
            ok = 200 <= resp.status_code < 400
            return {
                "ok": ok,
                "message": f"Endpoint responded HTTP {resp.status_code}",
                "latency_ms": latency,
            }
    except Exception as exc:
        latency = int((time.perf_counter() - t0) * 1000)
        return {"ok": False, "message": f"Connection error: {exc}", "latency_ms": latency}


async def _send_to_connection(
    conn: Connection,
    title: str,
    summary: str,
    severity: str,
    event: str,
    error_lines: list[str],
    context: dict[str, Any] | None = None,
) -> bool:
    """Deliver a single notification payload to a vaulted connection."""
    try:
        config = decrypt_dict(conn.config_encrypted)
    except ValueError:
        return False

    tail_block = "\n".join(error_lines[-15:]) if error_lines else ""
    text_body = f"[{severity.upper()}] {title}\n{summary}"
    if tail_block:
        text_body += f"\n\nLast {len(error_lines[-15:])} log lines:\n{tail_block}"

    payload_json: dict[str, Any] = {
        "event": event,
        "severity": severity,
        "title": title,
        "summary": summary,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "lan_ip": resolve_effective_lan_ip(),
        "error_tail_lines": error_lines[-15:],
        "context": context or {},
    }

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if conn.provider == ConnectionProvider.telegram:
                bot_token = str(config.get("bot_token") or config.get("token") or "").strip()
                chat_id = str(config.get("chat_id") or "").strip()
                if not bot_token or not chat_id:
                    return False
                resp = await client.post(
                    f"https://api.telegram.org/bot{bot_token}/sendMessage",
                    json={"chat_id": chat_id, "text": text_body[:4000]},
                )
                return 200 <= resp.status_code < 300

            if conn.provider == ConnectionProvider.discord:
                webhook_url = str(config.get("webhook_url") or config.get("url") or "").strip()
                if not webhook_url:
                    return False
                color = (
                    0xF26A4B
                    if severity == "critical"
                    else 0xF5A623
                    if severity == "warning"
                    else 0x43B869
                )
                embed_desc = summary
                if tail_block:
                    embed_desc += f"\n```text\n{tail_block[:1600]}\n```"
                resp = await client.post(
                    webhook_url,
                    json={
                        "embeds": [
                            {
                                "title": f"[Ops Panel] {title}",
                                "description": embed_desc[:4000],
                                "color": color,
                            }
                        ]
                    },
                )
                return 200 <= resp.status_code < 300

            if conn.provider == ConnectionProvider.hermes_webhook:
                url = str(
                    config.get("webhook_url") or config.get("url") or config.get("base_url") or ""
                ).strip()
                if not url:
                    return False
                secret = str(
                    config.get("token") or config.get("secret") or config.get("api_key") or ""
                ).strip()
                raw_body, headers = _build_hermes_webhook_request(payload_json, secret)
                resp = await client.post(url, headers=headers, content=raw_body)
                return 200 <= resp.status_code < 300

            if conn.provider == ConnectionProvider.generic_http:
                url = str(
                    config.get("webhook_url") or config.get("url") or config.get("base_url") or ""
                ).strip()
                if not url:
                    return False
                headers = {"Content-Type": "application/json"}
                secret = str(
                    config.get("token") or config.get("secret") or config.get("api_key") or ""
                ).strip()
                if secret:
                    headers["Authorization"] = f"Bearer {secret}"
                resp = await client.post(url, headers=headers, json=payload_json)
                return 200 <= resp.status_code < 300
    except Exception:
        return False
    return False


async def dispatch_notification(
    connection_ids: list[int],
    title: str,
    summary: str,
    severity: str = "info",
    event: str = "ops_alert",
    error_lines: list[str] | None = None,
    context: dict[str, Any] | None = None,
    include_hermes_webhooks: bool = False,
    session: AsyncSession | None = None,
) -> int:
    """Dispatch notifications to selected vault connections and optionally all Hermes webhooks."""
    lines = (error_lines or [])[-15:]

    async def _run(db: AsyncSession) -> int:
        targets: dict[int, Connection] = {}
        if connection_ids:
            res = await db.exec(select(Connection).where(Connection.id.in_(connection_ids)))  # type: ignore[attr-defined]
            for c in res.all():
                if c.id is not None:
                    targets[c.id] = c

        if include_hermes_webhooks:
            h_res = await db.exec(
                select(Connection).where(Connection.provider == ConnectionProvider.hermes_webhook)
            )
            for c in h_res.all():
                if c.id is not None:
                    targets[c.id] = c

        delivered = 0
        for conn in targets.values():
            ok = await _send_to_connection(
                conn=conn,
                title=title,
                summary=summary,
                severity=severity,
                event=event,
                error_lines=lines,
                context=context,
            )
            if ok:
                delivered += 1
        return delivered

    if session is not None:
        return await _run(session)
    factory = get_session_factory()
    async with factory() as db:
        return await _run(db)


async def notify_owner_channels(
    title: str,
    summary: str,
    severity: str = "warning",
    event: str = "approval_required",
    error_lines: list[str] | None = None,
    context: dict[str, Any] | None = None,
) -> int:
    """Notify all configured Telegram and Discord connections (used for Tier 3 Approvals and incidents)."""
    factory = get_session_factory()
    async with factory() as db:
        res = await db.exec(
            select(Connection).where(
                Connection.provider.in_([ConnectionProvider.telegram, ConnectionProvider.discord])  # type: ignore[attr-defined]
            )
        )
        ids = [c.id for c in res.all() if c.id is not None]
        if not ids:
            return 0
        return await dispatch_notification(
            connection_ids=ids,
            title=title,
            summary=summary,
            severity=severity,
            event=event,
            error_lines=error_lines,
            context=context,
            include_hermes_webhooks=False,
            session=db,
        )


async def handle_monitor_down_alert(monitor: Monitor, detail: str) -> None:
    """Alert callback triggered when a LAN monitor transitions to DOWN."""
    conn_ids = [monitor.notify_connection_id] if monitor.notify_connection_id else []
    await dispatch_notification(
        connection_ids=conn_ids,
        title=f"LAN Monitor Down: {monitor.name}",
        summary=f"Target {monitor.target_url} failed health check: {detail}",
        severity="critical",
        event="monitor_down",
        error_lines=[detail],
        context={
            "monitor_id": monitor.id,
            "monitor_name": monitor.name,
            "target_url": monitor.target_url,
            "group": monitor.group_name,
        },
        include_hermes_webhooks=True,
    )

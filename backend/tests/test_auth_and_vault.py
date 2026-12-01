"""Tests for Vault Fernet encryption, secret masking, and password change."""

from __future__ import annotations

import pytest
from httpx import AsyncClient
from sqlmodel import select

from app.database import get_session_factory
from app.models.tables import Connection
from app.security.vault import decrypt_dict, encrypt_dict


@pytest.mark.asyncio
async def test_vault_fernet_encryption_and_no_plaintext_leak(authed_client: AsyncClient) -> None:
    """Connections are encrypted at rest with Fernet and GET never returns raw secrets."""
    secret_token = "ghp_SuperSecretToken9876543210"
    created = await authed_client.post(
        "/api/connections",
        json={
            "name": "Primary GitHub",
            "provider": "github",
            "config": {"token": secret_token},
        },
    )
    assert created.status_code == 201
    data = created.json()
    assert data["configured"] is True
    assert secret_token not in str(data)
    assert data["masked_config"]["token"] == "••••3210"

    # Verify DB row contains Fernet ciphertext, not plaintext
    factory = get_session_factory()
    async with factory() as session:
        conn = (await session.exec(select(Connection).where(Connection.id == data["id"]))).first()
        assert conn is not None
        assert secret_token not in conn.config_encrypted
        decrypted = decrypt_dict(conn.config_encrypted)
        assert decrypted["token"] == secret_token

    # Verify GET list also masks secrets
    listed = await authed_client.get("/api/connections")
    assert listed.status_code == 200
    assert secret_token not in listed.text


def test_encrypt_decrypt_roundtrip() -> None:
    """Fernet encrypt/decrypt preserves arbitrary JSON dictionaries."""
    sample = {"bot_token": "123456:ABCDEF", "chat_id": "-100999"}
    cipher = encrypt_dict(sample)
    assert "123456:ABCDEF" not in cipher
    assert decrypt_dict(cipher) == sample


@pytest.mark.asyncio
async def test_password_change_flow(authed_client: AsyncClient) -> None:
    """Owner can change password and authenticate with the new Argon2id hash."""
    bad = await authed_client.post(
        "/api/auth/password",
        json={"current_password": "wrong", "new_password": "newstrongpassword123"},
    )
    assert bad.status_code == 400

    ok = await authed_client.post(
        "/api/auth/password",
        json={"current_password": "supersecretpass123", "new_password": "newstrongpassword123"},
    )
    assert ok.status_code == 200

    await authed_client.post("/api/auth/logout")
    relogin = await authed_client.post(
        "/api/auth/login",
        json={"username": "admin", "password": "newstrongpassword123"},
    )
    assert relogin.status_code == 200

"""Fernet encryption vault for Connections and webhook secrets."""

from __future__ import annotations

import base64
import hashlib
import json
from typing import Any

from cryptography.fernet import Fernet, InvalidToken

from app.config import get_settings

SECRET_FIELD_MARKERS = (
    "token",
    "secret",
    "key",
    "pass",
    "pwd",
    "auth",
    "webhook",
    "credential",
    "header",
)


def _build_fernet() -> Fernet:
    """Construct Fernet instance from VAULT_MASTER_KEY (deriving key only in dev fallback)."""
    raw = get_settings().vault_master_key.strip()
    if raw and not raw.startswith("REPLACE_WITH"):
        return Fernet(raw.encode("utf-8"))
    # Deterministic dev fallback derived from session secret if VAULT_MASTER_KEY unset
    fallback_seed = get_settings().session_secret.strip() or "ops-panel-dev-vault-key"
    digest = hashlib.sha256(fallback_seed.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_dict(payload: dict[str, Any]) -> str:
    """Serialize a dictionary as JSON and encrypt with Fernet."""
    fernet = _build_fernet()
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return fernet.encrypt(raw).decode("ascii")


def decrypt_dict(ciphertext: str) -> dict[str, Any]:
    """Decrypt Fernet ciphertext back into a dictionary."""
    fernet = _build_fernet()
    try:
        plaintext = fernet.decrypt(ciphertext.encode("ascii"))
    except InvalidToken as exc:
        raise ValueError("Unable to decrypt vault entry — verify VAULT_MASTER_KEY") from exc
    data = json.loads(plaintext.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Decrypted vault payload is not a JSON object")
    return data


def encrypt_secret(value: str) -> str:
    """Encrypt a single secret string with Fernet."""
    fernet = _build_fernet()
    return fernet.encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_secret(ciphertext: str) -> str:
    """Decrypt a single secret string with Fernet."""
    fernet = _build_fernet()
    try:
        return fernet.decrypt(ciphertext.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Unable to decrypt secret — verify VAULT_MASTER_KEY") from exc


def mask_secret_value(value: Any) -> str:
    """Mask a secret string leaving at most the last 4 characters visible."""
    text = str(value or "").strip()
    if not text:
        return ""
    if len(text) <= 4:
        return "••••"
    return f"••••{text[-4:]}"


def mask_connection_config(config: dict[str, Any]) -> dict[str, str]:
    """Return UI-safe masked representation of connection config (never full secrets)."""
    masked: dict[str, str] = {}
    for key, val in config.items():
        if val is None or val == "":
            continue
        lower = key.lower()
        if any(marker in lower for marker in SECRET_FIELD_MARKERS):
            masked[key] = mask_secret_value(val)
        elif isinstance(val, (dict, list)):
            masked[key] = "configured"
        else:
            # Show non-secret display metadata (e.g. chat_id, base_url) truncated safely
            text = str(val)
            masked[key] = text if len(text) <= 64 else f"{text[:40]}…{text[-8:]}"
    return masked

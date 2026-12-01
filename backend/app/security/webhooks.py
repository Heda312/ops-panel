"""Constant-time verification for GitHub HMAC-SHA256 webhooks and task webhook tokens."""

from __future__ import annotations

import hashlib
import hmac
import secrets


def compute_github_signature(secret: str, raw_body: bytes) -> str:
    """Compute GitHub X-Hub-Signature-256 header value for a raw payload."""
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"sha256={digest}"


def verify_github_signature(secret: str, raw_body: bytes, signature_header: str | None) -> bool:
    """Verify GitHub X-Hub-Signature-256 header using hmac.compare_digest."""
    if not secret or not signature_header:
        return False
    expected = compute_github_signature(secret, raw_body)
    return hmac.compare_digest(expected, signature_header.strip())


def generate_webhook_token() -> tuple[str, str]:
    """Generate a random task webhook token and its SHA-256 hex digest."""
    plaintext = f"whk_{secrets.token_hex(24)}"
    token_hash = hashlib.sha256(plaintext.encode("utf-8")).hexdigest()
    return plaintext, token_hash


def verify_webhook_token(provided_token: str | None, expected_hash: str | None) -> bool:
    """Verify X-Webhook-Token header against stored SHA-256 hash in constant time."""
    if not provided_token or not expected_hash:
        return False
    provided_hash = hashlib.sha256(provided_token.strip().encode("utf-8")).hexdigest()
    return hmac.compare_digest(provided_hash, expected_hash)

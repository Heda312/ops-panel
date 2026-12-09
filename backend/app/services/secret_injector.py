"""Universal Vault-to-Task Secret Injector, ephemeral key/config manager, SSH transport & log redactor."""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import signal
import socket
import tempfile
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

from sqlmodel import select

from app.database import get_session_factory
from app.models.tables import Connection, ConnectionProvider
from app.security.vault import SECRET_FIELD_MARKERS, decrypt_dict, redact_secrets

ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PREFIX_CLEAN_RE = re.compile(r"[^A-Za-z0-9_]+")


def sanitize_env_prefix(raw: str | None, fallback: str = "VAULT") -> str:
    """Normalize a user-supplied prefix or connection name into an uppercase ENV_PREFIX_ string."""
    cleaned = PREFIX_CLEAN_RE.sub("_", (raw or "").strip().upper()).strip("_")
    if not cleaned:
        cleaned = fallback.upper()
    if cleaned[0].isdigit():
        cleaned = f"V_{cleaned}"
    return f"{cleaned}_"


def sanitize_env_key(raw: str) -> str | None:
    """Return a valid POSIX env var identifier or None if invalid."""
    key = (raw or "").strip()
    if not key:
        return None
    if ENV_KEY_RE.match(key):
        return key
    fixed = PREFIX_CLEAN_RE.sub("_", key).strip("_")
    if fixed and fixed[0].isdigit():
        fixed = f"V_{fixed}"
    return fixed if fixed and ENV_KEY_RE.match(fixed) else None


def normalize_vault_bindings(action_config: dict[str, Any]) -> list[dict[str, Any]]:
    """Normalize vault_bindings / vault_connection_ids / connection_id into [{connection_id, prefix}]."""
    bindings: list[dict[str, Any]] = []
    seen_pairs: set[tuple[int, str]] = set()

    raw_bindings = action_config.get("vault_bindings")
    if isinstance(raw_bindings, list):
        for item in raw_bindings:
            if isinstance(item, dict) and item.get("connection_id") is not None:
                try:
                    cid = int(item["connection_id"])
                except (TypeError, ValueError):
                    continue
                prefix = str(item.get("prefix") or "").strip()
                key = (cid, prefix)
                if key not in seen_pairs:
                    seen_pairs.add(key)
                    bindings.append({"connection_id": cid, "prefix": prefix})
            elif isinstance(item, (int, str)):
                try:
                    cid = int(item)
                except (TypeError, ValueError):
                    continue
                key = (cid, "")
                if key not in seen_pairs:
                    seen_pairs.add(key)
                    bindings.append({"connection_id": cid, "prefix": ""})

    raw_ids = action_config.get("vault_connection_ids")
    if isinstance(raw_ids, list):
        for raw_cid in raw_ids:
            try:
                cid = int(raw_cid)
            except (TypeError, ValueError):
                continue
            key = (cid, "")
            if key not in seen_pairs:
                seen_pairs.add(key)
                bindings.append({"connection_id": cid, "prefix": ""})

    return bindings


def _extract_rclone_secrets(conf_text: str) -> set[str]:
    """Extract likely secret values from an rclone.conf snippet so they are redacted in logs."""
    found: set[str] = set()
    sensitive_keys = ("token", "pass", "secret", "key", "client_secret", "password", "access_token")
    for line in conf_text.splitlines():
        if "=" not in line:
            continue
        k, v = line.split("=", 1)
        k_low = k.strip().lower()
        v_clean = v.strip()
        if v_clean and any(m in k_low for m in sensitive_keys):
            found.add(v_clean)
    return found


def _build_database_url(cfg: dict[str, Any]) -> tuple[str, str | None]:
    """Construct a standard database URI and return (uri, url_encoded_password)."""
    engine = str(cfg.get("engine") or "postgresql").strip().lower()
    database = str(cfg.get("database") or "").strip()
    if engine == "sqlite":
        return f"sqlite:///{database}" if database else "", None

    host = str(cfg.get("host") or "127.0.0.1").strip()
    default_port = "5432" if engine == "postgresql" else "3306"
    port = str(cfg.get("port") or default_port).strip()
    user = str(cfg.get("username") or cfg.get("user") or "").strip()
    password = str(cfg.get("password") or "")
    scheme = "postgresql" if engine == "postgresql" else "mysql"

    encoded_pwd: str | None = None
    auth = ""
    if user:
        auth = quote_plus(user)
        if password:
            encoded_pwd = quote_plus(password)
            auth = f"{auth}:{encoded_pwd}"
        auth += "@"
    uri = f"{scheme}://{auth}{host}:{port}/{database}"
    ssl_mode = str(cfg.get("ssl_mode") or "").strip()
    if engine == "postgresql" and ssl_mode:
        uri += f"?sslmode={quote_plus(ssl_mode)}"
    return uri, encoded_pwd


class VaultExecutionContext:
    """Async context manager that decrypts bound Vault connections into ephemeral 0600 files & env vars."""

    def __init__(
        self,
        vault_bindings: list[dict[str, Any]] | None = None,
        env_vars: dict[str, Any] | None = None,
        extra_connection_ids: list[int] | None = None,
    ) -> None:
        self._bindings: list[dict[str, Any]] = list(vault_bindings or [])
        self._env_vars: dict[str, Any] = dict(env_vars or {})
        self._extra_ids: list[int] = [int(x) for x in (extra_connection_ids or []) if x]
        self.tmp_dir: Path | None = None
        self.env: dict[str, str] = {}
        self.secrets: set[str] = set()
        self.connections: dict[int, tuple[Connection, dict[str, Any]]] = {}
        self.bound_summaries: list[str] = []

    async def __aenter__(self) -> VaultExecutionContext:
        raw_dir = tempfile.mkdtemp(prefix="ops_vault_")
        self.tmp_dir = Path(raw_dir)
        if os.name != "nt":
            os.chmod(self.tmp_dir, 0o700)

        # Load all referenced connection IDs in one DB round-trip
        needed_ids: set[int] = set(self._extra_ids)
        for b in self._bindings:
            cid = b.get("connection_id")
            if cid is not None:
                try:
                    needed_ids.add(int(cid))
                except (TypeError, ValueError):
                    pass

        if needed_ids:
            factory = get_session_factory()
            async with factory() as db:
                res = await db.exec(
                    select(Connection).where(Connection.id.in_(list(needed_ids)))  # type: ignore[attr-defined]
                )
                for conn in res.all():
                    if conn.id is None:
                        continue
                    cfg = decrypt_dict(conn.config_encrypted)
                    self.connections[conn.id] = (conn, cfg)
                    self._collect_secrets(conn.provider, cfg)

        # Inject bound Vault connections as env vars + temp 0600 key/config files
        for idx, b in enumerate(self._bindings):
            cid = int(b["connection_id"])
            entry = self.connections.get(cid)
            if entry is None:
                continue
            conn, cfg = entry
            custom_prefix = str(b.get("prefix") or "").strip()
            self._inject_connection(conn, cfg, custom_prefix, idx)

        # Inject plain custom runtime env vars (never overriding OPS_ internals)
        for raw_k, raw_v in self._env_vars.items():
            key = sanitize_env_key(str(raw_k))
            if not key or key.startswith("OPS_"):
                continue
            self.env[key] = "" if raw_v is None else str(raw_v)

        return self

    async def __aexit__(self, _exc_type: Any, _exc: Any, _tb: Any) -> None:
        if self.tmp_dir and self.tmp_dir.exists():
            shutil.rmtree(self.tmp_dir, ignore_errors=True)
        self.tmp_dir = None

    def register_secret(self, value: str | None) -> None:
        """Add a secret value to the log redaction set."""
        if not value:
            return
        cleaned = str(value).strip()
        if len(cleaned) >= 4:
            self.secrets.add(cleaned)

    def _collect_secrets(self, provider: ConnectionProvider, cfg: dict[str, Any]) -> None:
        """Record all sensitive fields from a decrypted connection for real-time log redaction."""
        if provider == ConnectionProvider.custom_secret:
            raw_secrets = cfg.get("secrets")
            if isinstance(raw_secrets, dict):
                for val in raw_secrets.values():
                    self.register_secret(str(val) if val is not None else "")
            return

        if provider == ConnectionProvider.rclone_remote:
            conf_text = str(cfg.get("rclone_conf") or "")
            for s in _extract_rclone_secrets(conf_text):
                self.register_secret(s)
            return

        if provider == ConnectionProvider.ssh:
            self.register_secret(str(cfg.get("password") or ""))
            self.register_secret(str(cfg.get("passphrase") or ""))
            pkey = str(cfg.get("private_key") or "")
            for line in pkey.splitlines():
                stripped = line.strip()
                if stripped and not stripped.startswith("-----"):
                    self.register_secret(stripped)
            return

        if provider == ConnectionProvider.database:
            pwd = str(cfg.get("password") or "")
            self.register_secret(pwd)
            uri, enc_pwd = _build_database_url(cfg)
            if pwd:
                self.register_secret(uri)
            if enc_pwd:
                self.register_secret(enc_pwd)
            return

        for k, v in cfg.items():
            if v is None or isinstance(v, (dict, list)):
                continue
            if any(m in k.lower() for m in SECRET_FIELD_MARKERS):
                self.register_secret(str(v))

    def write_secret_file(self, filename: str, content: str) -> Path:
        """Write an ephemeral 0600 secret file inside the context's private temp directory."""
        assert self.tmp_dir is not None, "VaultExecutionContext must be entered first"
        safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", filename)
        target = self.tmp_dir / safe_name
        target.write_text(content, encoding="utf-8")
        if os.name != "nt":
            os.chmod(target, 0o600)
        return target

    def _inject_connection(
        self,
        conn: Connection,
        cfg: dict[str, Any],
        custom_prefix: str,
        index: int,
    ) -> None:
        """Populate environment variables & ephemeral files for one bound Vault connection."""
        assert conn.id is not None
        if conn.provider == ConnectionProvider.custom_secret:
            eff_prefix = (
                sanitize_env_prefix(custom_prefix, "")
                if custom_prefix
                else (
                    sanitize_env_prefix(str(cfg.get("env_prefix") or ""), "")
                    if str(cfg.get("env_prefix") or "").strip()
                    else ""
                )
            )
            raw_secrets = cfg.get("secrets")
            injected_keys: list[str] = []
            if isinstance(raw_secrets, dict):
                for raw_k, raw_v in raw_secrets.items():
                    env_k = sanitize_env_key(f"{eff_prefix}{raw_k}")
                    if env_k and raw_v is not None:
                        self.env[env_k] = str(raw_v)
                        injected_keys.append(env_k)
            self.bound_summaries.append(
                f"{conn.name} (custom_secret -> {len(injected_keys)} env vars)"
            )
            return

        prefix = (
            sanitize_env_prefix(custom_prefix)
            if custom_prefix
            else sanitize_env_prefix(conn.name, f"VAULT_{conn.id}")
        )

        if conn.provider == ConnectionProvider.database:
            engine = str(cfg.get("engine") or "postgresql").strip().lower()
            host = str(cfg.get("host") or "").strip()
            port = str(cfg.get("port") or ("5432" if engine == "postgresql" else "3306")).strip()
            database = str(cfg.get("database") or "").strip()
            user = str(cfg.get("username") or cfg.get("user") or "").strip()
            password = str(cfg.get("password") or "")
            ssl_mode = str(cfg.get("ssl_mode") or "").strip()
            uri, _ = _build_database_url(cfg)

            self.env[f"{prefix}ENGINE"] = engine
            if host:
                self.env[f"{prefix}HOST"] = host
            if port:
                self.env[f"{prefix}PORT"] = port
            if database:
                self.env[f"{prefix}DATABASE"] = database
            if user:
                self.env[f"{prefix}USER"] = user
            if password:
                self.env[f"{prefix}PASSWORD"] = password
            if ssl_mode:
                self.env[f"{prefix}SSL_MODE"] = ssl_mode
            if uri:
                self.env[f"{prefix}URL"] = uri
            self.bound_summaries.append(f"{conn.name} (database -> {prefix}*)")
            return

        if conn.provider == ConnectionProvider.ssh:
            host = str(cfg.get("host") or "").strip()
            port = str(cfg.get("port") or "22").strip()
            user = str(cfg.get("username") or cfg.get("user") or "root").strip()
            auth_type = str(cfg.get("auth_type") or "key").strip().lower()
            if host:
                self.env[f"{prefix}HOST"] = host
            self.env[f"{prefix}PORT"] = port
            self.env[f"{prefix}USER"] = user
            self.env[f"{prefix}AUTH_TYPE"] = auth_type

            pkey = str(cfg.get("private_key") or "").strip()
            if pkey:
                key_path = self.write_secret_file(f"ssh_key_{conn.id}_{index}.pem", pkey + "\n")
                self.env[f"{prefix}KEY_FILE"] = str(key_path)
            if cfg.get("password"):
                self.env[f"{prefix}PASSWORD"] = str(cfg["password"])
            if cfg.get("passphrase"):
                self.env[f"{prefix}PASSPHRASE"] = str(cfg["passphrase"])
            self.bound_summaries.append(f"{conn.name} (ssh -> {prefix}*)")
            return

        if conn.provider == ConnectionProvider.rclone_remote:
            remote_name = str(cfg.get("remote_name") or "").strip()
            base_path = str(cfg.get("base_path") or "").strip()
            rclone_conf = str(cfg.get("rclone_conf") or "").strip()
            if rclone_conf:
                conf_path = self.write_secret_file(f"rclone_{conn.id}_{index}.conf", rclone_conf + "\n")
                self.env[f"{prefix}RCLONE_CONFIG"] = str(conf_path)
                self.env.setdefault("RCLONE_CONFIG", str(conf_path))
            if remote_name:
                self.env[f"{prefix}REMOTE_NAME"] = remote_name
            if base_path:
                self.env[f"{prefix}BASE_PATH"] = base_path
            self.bound_summaries.append(f"{conn.name} (rclone_remote -> {prefix}*)")
            return

        # Standard providers: github, telegram, discord, hermes_webhook, generic_http
        for key, val in cfg.items():
            if val is None or isinstance(val, (dict, list)):
                continue
            env_k = sanitize_env_key(f"{prefix}{key.upper()}")
            if env_k:
                self.env[env_k] = str(val)
        self.bound_summaries.append(f"{conn.name} ({conn.provider.value} -> {prefix}*)")

    def redact(self, text: str) -> str:
        """Redact all registered Vault secret values from output text."""
        return redact_secrets(text, self.secrets)

    def render_template(self, text: str) -> str:
        """Replace {{env.KEY}} and {{vault.<conn_id>.<key>}} placeholders in strings."""
        if "{{" not in text:
            return text
        out = text
        for k, v in self.env.items():
            out = out.replace(f"{{{{env.{k}}}}}", v)
        for cid, (_conn, cfg) in self.connections.items():
            for k, v in cfg.items():
                if v is not None and not isinstance(v, (dict, list)):
                    out = out.replace(f"{{{{vault.{cid}.{k}}}}}", str(v))
        return out

    def prepare_ssh_command(
        self,
        ssh_conn_id: int,
        remote_command: str | None = None,
        extra_ssh_args: list[str] | None = None,
    ) -> tuple[list[str], dict[str, str], str]:
        """Build a secure ssh argv & env dict (0600 keyfile or sshpass -e, never argv passwords)."""
        entry = self.connections.get(ssh_conn_id)
        if entry is None:
            raise ValueError(f"SSH connection #{ssh_conn_id} not found in Vault")
        conn, cfg = entry
        if conn.provider != ConnectionProvider.ssh:
            raise ValueError(f"Connection '{conn.name}' is not an SSH connection")

        ssh_bin = shutil.which("ssh")
        if not ssh_bin:
            raise RuntimeError("OpenSSH client ('ssh') is not installed in this environment")

        host = str(cfg.get("host") or "").strip()
        user = str(cfg.get("username") or cfg.get("user") or "").strip()
        port = str(cfg.get("port") or "22").strip()
        auth_type = str(cfg.get("auth_type") or "key").strip().lower()
        policy = str(cfg.get("known_hosts_policy") or "accept_new").strip().lower()
        strict_val = "yes" if policy == "strict" else "accept-new"

        if not host or not user:
            raise ValueError(f"SSH connection '{conn.name}' requires both host and username")

        known_hosts = self.write_secret_file(f"known_hosts_{ssh_conn_id}", "")
        argv: list[str] = []
        extra_env: dict[str, str] = {}

        if auth_type == "password":
            password = str(cfg.get("password") or "")
            if not password:
                raise ValueError(f"SSH connection '{conn.name}' uses password auth but password is empty")
            sshpass_bin = shutil.which("sshpass")
            if not sshpass_bin:
                raise RuntimeError(
                    "SSH password auth requires 'sshpass' binary (install sshpass or switch to SSH key auth)"
                )
            argv.extend([sshpass_bin, "-e"])
            extra_env["SSHPASS"] = password
            self.register_secret(password)

        argv.extend(
            [
                ssh_bin,
                "-p",
                port,
                "-o",
                f"StrictHostKeyChecking={strict_val}",
                "-o",
                f"UserKnownHostsFile={known_hosts}",
                "-o",
                "ConnectTimeout=15",
                "-o",
                "ServerAliveInterval=15",
                "-o",
                "ServerAliveCountMax=3",
            ]
        )

        if auth_type != "password":
            pkey = str(cfg.get("private_key") or "").strip()
            if not pkey:
                raise ValueError(f"SSH connection '{conn.name}' uses key auth but private_key is empty")
            key_file = self.write_secret_file(f"ssh_exec_{ssh_conn_id}.pem", pkey + "\n")
            argv.extend(["-i", str(key_file), "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes"])
        else:
            argv.extend(["-o", "PubkeyAuthentication=no", "-o", "NumberOfPasswordPrompts=1"])

        if extra_ssh_args:
            argv.extend(extra_ssh_args)

        target = f"{user}@{host}"
        argv.append(target)
        if remote_command is not None:
            argv.append(remote_command)

        return argv, extra_env, f"{user}@{host}:{port}"

    def prepare_scp_command(
        self,
        ssh_conn_id: int,
        local_src: Path,
        remote_dest: str,
    ) -> tuple[list[str], dict[str, str]]:
        """Build a secure scp argv & env dict for uploading backup artifacts to a remote SSH host."""
        entry = self.connections.get(ssh_conn_id)
        if entry is None:
            raise ValueError(f"SSH connection #{ssh_conn_id} not found in Vault")
        conn, cfg = entry
        if conn.provider != ConnectionProvider.ssh:
            raise ValueError(f"Connection '{conn.name}' is not an SSH connection")

        scp_bin = shutil.which("scp")
        if not scp_bin:
            raise RuntimeError("OpenSSH 'scp' binary is not installed in this environment")

        host = str(cfg.get("host") or "").strip()
        user = str(cfg.get("username") or cfg.get("user") or "").strip()
        port = str(cfg.get("port") or "22").strip()
        auth_type = str(cfg.get("auth_type") or "key").strip().lower()
        policy = str(cfg.get("known_hosts_policy") or "accept_new").strip().lower()
        strict_val = "yes" if policy == "strict" else "accept-new"

        known_hosts = self.write_secret_file(f"known_hosts_scp_{ssh_conn_id}", "")
        argv: list[str] = []
        extra_env: dict[str, str] = {}

        if auth_type == "password":
            password = str(cfg.get("password") or "")
            sshpass_bin = shutil.which("sshpass")
            if not sshpass_bin:
                raise RuntimeError("SFTP/SCP password auth requires 'sshpass'")
            argv.extend([sshpass_bin, "-e"])
            extra_env["SSHPASS"] = password
            self.register_secret(password)

        argv.extend(
            [
                scp_bin,
                "-P",
                port,
                "-o",
                f"StrictHostKeyChecking={strict_val}",
                "-o",
                f"UserKnownHostsFile={known_hosts}",
                "-o",
                "ConnectTimeout=15",
            ]
        )

        if auth_type != "password":
            pkey = str(cfg.get("private_key") or "").strip()
            if not pkey:
                raise ValueError(f"SSH connection '{conn.name}' missing private_key")
            key_file = self.write_secret_file(f"scp_key_{ssh_conn_id}.pem", pkey + "\n")
            argv.extend(["-i", str(key_file), "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes"])
        else:
            argv.extend(["-o", "PubkeyAuthentication=no"])

        argv.extend([str(local_src), f"{user}@{host}:{remote_dest}"])
        return argv, extra_env

    @asynccontextmanager
    async def open_ssh_tunnel(
        self,
        ssh_conn_id: int,
        remote_host: str,
        remote_port: int,
        startup_timeout: float = 12.0,
    ) -> AsyncIterator[tuple[int, str]]:
        """Open an OS-agnostic ephemeral SSH local port-forwarding tunnel (-N -L) and clean up on exit."""
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.bind(("127.0.0.1", 0))
            local_port = int(sock.getsockname()[1])

        formatted_host = (
            f"[{remote_host}]"
            if ":" in remote_host and not remote_host.startswith("[")
            else remote_host
        )
        forward_spec = f"127.0.0.1:{local_port}:{formatted_host}:{remote_port}"
        argv, ssh_env, target_label = self.prepare_ssh_command(
            ssh_conn_id,
            remote_command=None,
            extra_ssh_args=[
                "-N",
                "-T",
                "-o",
                "ExitOnForwardFailure=yes",
                "-L",
                forward_spec,
            ],
        )

        kwargs: dict[str, Any] = {
            "stdin": asyncio.subprocess.DEVNULL,
            "stdout": asyncio.subprocess.PIPE,
            "stderr": asyncio.subprocess.PIPE,
            "env": {**os.environ, **ssh_env},
        }
        if os.name != "nt":
            kwargs["start_new_session"] = True

        proc = await asyncio.create_subprocess_exec(*argv, **kwargs)

        async def _terminate() -> None:
            if proc.returncode is not None:
                return
            try:
                if os.name != "nt":
                    os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
                else:
                    proc.terminate()
            except ProcessLookupError:
                return
            try:
                await asyncio.wait_for(proc.wait(), timeout=2.0)
                return
            except asyncio.TimeoutError:
                pass
            if proc.returncode is None:
                try:
                    if os.name != "nt":
                        os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
                    else:
                        proc.kill()
                except ProcessLookupError:
                    return
                try:
                    await asyncio.wait_for(proc.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    pass

        try:
            deadline = time.monotonic() + max(2.0, startup_timeout)
            ready = False
            while time.monotonic() < deadline:
                if proc.returncode is not None:
                    err_b = await proc.stderr.read() if proc.stderr else b""
                    err_text = self.redact(err_b.decode("utf-8", errors="replace").strip())
                    raise RuntimeError(
                        f"SSH tunnel via {target_label} failed (code {proc.returncode}): "
                        f"{err_text or 'process exited early'}"
                    )
                try:
                    reader, writer = await asyncio.wait_for(
                        asyncio.open_connection("127.0.0.1", local_port),
                        timeout=0.5,
                    )
                    writer.close()
                    await writer.wait_closed()
                    ready = True
                    break
                except OSError:
                    await asyncio.sleep(0.1)

            if not ready:
                await _terminate()
                err_b = await proc.stderr.read() if proc.stderr else b""
                err_text = self.redact(err_b.decode("utf-8", errors="replace").strip())
                raise TimeoutError(
                    f"SSH tunnel via {target_label} timed out after {int(startup_timeout)}s"
                    + (f": {err_text}" if err_text else "")
                )

            yield local_port, target_label
        finally:
            await _terminate()

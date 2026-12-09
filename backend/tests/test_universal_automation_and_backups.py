"""Tests for Universal Connections Vault, Vault-to-Task Secret Injection, DB Backups, SSH & Pipelines."""

from __future__ import annotations

import asyncio
import gzip
import sqlite3
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import AsyncClient

from app.config import get_settings
from app.models.tables import RunStatus, TriggeredBy
from app.services.task_engine import task_engine


@pytest.mark.asyncio
async def test_universal_vault_providers_encryption_masking_and_tests(
    authed_client: AsyncClient,
    tmp_path: Path,
) -> None:
    """New Vault providers encrypt secrets at rest, never leak plaintext, and validate cleanly."""
    # 1) database (sqlite)
    sample_db = tmp_path / "sample.db"
    conn_sq = sqlite3.connect(str(sample_db))
    conn_sq.execute("CREATE TABLE items (id INT, label TEXT)")
    conn_sq.execute("INSERT INTO items VALUES (1, 'voxel-ok')")
    conn_sq.commit()
    conn_sq.close()

    db_res = await authed_client.post(
        "/api/connections",
        json={
            "name": "Local SQLite",
            "provider": "database",
            "config": {"engine": "sqlite", "database": str(sample_db)},
        },
    )
    assert db_res.status_code == 201
    db_id = db_res.json()["id"]
    db_test = await authed_client.post(f"/api/connections/{db_id}/test")
    assert db_test.status_code == 200
    assert db_test.json()["ok"] is True

    # 2) database (postgresql password masked)
    pg_secret = "UltraSecretPgPass_998877"
    pg_res = await authed_client.post(
        "/api/connections",
        json={
            "name": "External PG",
            "provider": "database",
            "config": {
                "engine": "postgresql",
                "host": "192.168.1.99",
                "port": 5432,
                "database": "prod_app",
                "username": "dbadmin",
                "password": pg_secret,
            },
        },
    )
    assert pg_res.status_code == 201
    assert pg_secret not in pg_res.text
    assert pg_res.json()["masked_config"]["password"] == "••••8877"

    # 3) ssh (private key opaque masked)
    fake_pem = (
        "-----BEGIN OPENSSH PRIVATE KEY-----\n"
        "SUPERSECRETKEYBODY1234567890\n"
        "-----END OPENSSH PRIVATE KEY-----"
    )
    ssh_res = await authed_client.post(
        "/api/connections",
        json={
            "name": "VPS Jakarta",
            "provider": "ssh",
            "config": {
                "host": "203.0.113.10",
                "port": 22,
                "username": "deploy",
                "auth_type": "key",
                "private_key": fake_pem,
            },
        },
    )
    assert ssh_res.status_code == 201
    assert "SUPERSECRETKEYBODY" not in ssh_res.text
    assert ssh_res.json()["masked_config"]["private_key"] == "••••configured"

    # 4) rclone_remote (rclone_conf opaque masked + section validation)
    rclone_token = "ya29.SuperSecretGoogleDriveTokenXYZ"
    rclone_res = await authed_client.post(
        "/api/connections",
        json={
            "name": "Google Drive Backup",
            "provider": "rclone_remote",
            "config": {
                "remote_name": "gdrive",
                "base_path": "homelab",
                "rclone_conf": f"[gdrive]\ntype = drive\ntoken = {rclone_token}\n",
            },
        },
    )
    assert rclone_res.status_code == 201
    assert rclone_token not in rclone_res.text
    assert rclone_res.json()["masked_config"]["rclone_conf"] == "••••configured"

    # 5) custom_secret (KV values never returned, merge update works, test passes)
    kv_secret = "sk_live_TopSecretCustomValue_4455"
    kv_res = await authed_client.post(
        "/api/connections",
        json={
            "name": "App Env Secrets",
            "provider": "custom_secret",
            "config": {
                "env_prefix": "MYAPP_",
                "secrets": {"API_KEY": kv_secret, "WEBHOOK_SIGN": "whsec_99112233"},
            },
        },
    )
    assert kv_res.status_code == 201
    kv_id = kv_res.json()["id"]
    assert kv_secret not in kv_res.text
    assert "API_KEY" in kv_res.json()["masked_config"]["secret_keys"]

    # Merge a new secret key without wiping existing ones
    kv_upd = await authed_client.put(
        f"/api/connections/{kv_id}",
        json={"config": {"secrets": {"EXTRA_TOKEN": "tok_extra_7788"}}},
    )
    assert kv_upd.status_code == 200
    assert "EXTRA_TOKEN" in kv_upd.json()["masked_config"]["secret_keys"]
    assert "API_KEY" in kv_upd.json()["masked_config"]["secret_keys"]
    assert "tok_extra_7788" not in kv_upd.text

    kv_test = await authed_client.post(f"/api/connections/{kv_id}/test")
    assert kv_test.status_code == 200
    assert kv_test.json()["ok"] is True


@pytest.mark.asyncio
async def test_shell_vault_injection_and_realtime_secret_redaction(
    authed_client: AsyncClient,
) -> None:
    """Shell task receives decrypted Vault env vars & temp files, while logs strictly redact secrets."""
    secret_val = "SuperSecretInjectedToken_889900"
    db_pass = "PgVaultPassword_554433"

    kv_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Custom Job Secrets",
                "provider": "custom_secret",
                "config": {"env_prefix": "JOB_", "secrets": {"TOKEN": secret_val}},
            },
        )
    ).json()["id"]
    db_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Billing DB",
                "provider": "database",
                "config": {
                    "engine": "postgresql",
                    "host": "10.0.0.5",
                    "port": 5432,
                    "database": "billing",
                    "username": "billing_user",
                    "password": db_pass,
                },
            },
        )
    ).json()["id"]

    py = sys.executable
    # Subprocess verifies env values exist AND intentionally tries to print them to test log redaction
    script = (
        "import os; "
        f"assert os.environ['JOB_TOKEN'] == {secret_val!r}; "
        f"assert os.environ['SRC_PASSWORD'] == {db_pass!r}; "
        "assert os.environ['CUSTOM_TAG'] == 'nightly'; "
        "print('ENV_VERIFIED'); "
        "print('LEAK_ATTEMPT_1=' + os.environ['JOB_TOKEN']); "
        "print('LEAK_ATTEMPT_2=' + os.environ['SRC_PASSWORD'])"
    )
    created = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Vault Injected Shell",
            "action_type": "shell",
            "action_config": {
                "command": f'"{py}" -c "{script}"',
                "timeout_sec": 15,
                "vault_bindings": [
                    {"connection_id": kv_id},
                    {"connection_id": db_id, "prefix": "SRC_"},
                ],
                "env_vars": {"CUSTOM_TAG": "nightly"},
            },
            "trigger_type": "manual",
            "trigger_config": {},
        },
    )
    assert created.status_code == 201
    task_id = created.json()["id"]

    run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.user, wait=True)
    assert run.status == RunStatus.success
    assert "ENV_VERIFIED" in run.output_tail
    # Secrets MUST be redacted in both persisted output_tail and SSE memory buffer
    assert secret_val not in run.output_tail
    assert db_pass not in run.output_tail
    assert "[REDACTED]" in run.output_tail
    assert run.id is not None
    sse_text = "\n".join(str(ev.get("line", "")) for ev in task_engine.hub._buffers.get(run.id, []))
    assert secret_val not in sse_text
    assert db_pass not in sse_text


@pytest.mark.asyncio
async def test_sqlite_db_backup_retention_download_and_delete(
    authed_client: AsyncClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """SQLite db_backup creates gzipped snapshot, enforces keep_last retention, download & delete."""
    backup_root = tmp_path / "backups"
    monkeypatch.setenv("BACKUP_DIR", str(backup_root))
    get_settings.cache_clear()

    # Build a real SQLite source database
    src_db = tmp_path / "app_prod.sqlite"
    con = sqlite3.connect(str(src_db))
    con.execute("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")
    con.execute("INSERT INTO notes (body) VALUES ('ops-panel-backup-verified')")
    con.commit()
    con.close()

    conn_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "App SQLite DB",
                "provider": "database",
                "config": {"engine": "sqlite", "database": str(src_db)},
            },
        )
    ).json()["id"]

    task_res = await authed_client.post(
        "/api/tasks",
        json={
            "name": "SQLite Backup Task",
            "action_type": "db_backup",
            "action_config": {
                "source_connection_id": conn_id,
                "execution_mode": "direct",
                "compression": "gzip",
                "filename_prefix": "app-sqlite",
                "destinations": [{"type": "local", "path": "sqlite-suite"}],
                "retention_keep_last": 2,
                "timeout_sec": 30,
            },
            "trigger_type": "manual",
            "trigger_config": {},
        },
    )
    assert task_res.status_code == 201
    task_id = task_res.json()["id"]

    # Run 3 backups across distinct timestamps (>1s apart) to verify keep_last=2 pruning
    for i in range(3):
        if i > 0:
            await asyncio.sleep(1.1)
        run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.user, wait=True)
        assert run.status == RunStatus.success, run.output_tail

    list_res = await authed_client.get("/api/backups")
    assert list_res.status_code == 200
    artifacts = list_res.json()
    assert len(artifacts) == 3

    available = [a for a in artifacts if a["status"] == "available"]
    pruned = [a for a in artifacts if a["status"] == "pruned"]
    assert len(available) == 2
    assert len(pruned) == 1
    assert available[0]["downloadable"] is True
    assert available[0]["db_engine"] == "sqlite"
    assert len(available[0]["sha256"]) == 64

    # Verify disk actually has exactly 2 files left
    on_disk = list((backup_root / "sqlite-suite").glob("app-sqlite_*.db.gz"))
    assert len(on_disk) == 2

    # Download newest backup via API and decompress to verify SQLite integrity
    dl_res = await authed_client.get(f"/api/backups/{available[0]['id']}/download")
    assert dl_res.status_code == 200
    restored_path = tmp_path / "restored.sqlite"
    restored_path.write_bytes(gzip.decompress(dl_res.content))
    rcon = sqlite3.connect(str(restored_path))
    row = rcon.execute("SELECT body FROM notes").fetchone()
    rcon.close()
    assert row == ("ops-panel-backup-verified",)

    # Delete artifact via API and confirm file removed from disk
    target_path = Path(available[0]["storage_path"])
    assert target_path.is_file()
    del_res = await authed_client.delete(f"/api/backups/{available[0]['id']}")
    assert del_res.status_code == 200
    assert del_res.json()["file_removed"] is True
    assert not target_path.exists()


@pytest.mark.asyncio
async def test_db_backup_notifier_file_delivery_and_pg_env_password_safety(
    authed_client: AsyncClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Notifier delivers backup file via Telegram sendDocument; pg_dump keeps password out of argv."""
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "bks"))
    get_settings.cache_clear()

    src_db = tmp_path / "mini.sqlite"
    con = sqlite3.connect(str(src_db))
    con.execute("CREATE TABLE t (x INT)")
    con.execute("INSERT INTO t VALUES (42)")
    con.commit()
    con.close()

    db_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Mini SQLite",
                "provider": "database",
                "config": {"engine": "sqlite", "database": str(src_db)},
            },
        )
    ).json()["id"]
    tg_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Ops Telegram",
                "provider": "telegram",
                "config": {"bot_token": "123456:FAKE_TELEGRAM_TOKEN", "chat_id": "-10012345"},
            },
        )
    ).json()["id"]

    task_id = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "SQLite to Telegram",
                "action_type": "db_backup",
                "action_config": {
                    "source_connection_id": db_id,
                    "compression": "gzip",
                    "filename_prefix": "mini",
                    "destinations": [
                        {"type": "notifier_file", "connection_id": tg_id, "max_size_mb": 20}
                    ],
                    "timeout_sec": 30,
                },
                "trigger_type": "manual",
                "trigger_config": {},
            },
        )
    ).json()["id"]

    fake_resp = MagicMock(status_code=200, text='{"ok":true}')
    mock_post = AsyncMock(return_value=fake_resp)
    fake_client = MagicMock()
    fake_client.post = mock_post
    fake_cm = MagicMock()
    fake_cm.__aenter__ = AsyncMock(return_value=fake_client)
    fake_cm.__aexit__ = AsyncMock(return_value=False)

    with patch("app.services.backup_engine.httpx.AsyncClient", return_value=fake_cm):
        run = await task_engine.start_task_by_id(task_id, triggered_by=TriggeredBy.user, wait=True)
        assert run.status == RunStatus.success, run.output_tail
        assert mock_post.await_count == 1
        called_url = mock_post.await_args.args[0]
        assert called_url.endswith("/sendDocument")
        assert "FAKE_TELEGRAM_TOKEN" not in run.output_tail

    # Verify PostgreSQL direct dump passes PGPASSWORD via env, NEVER on CLI argv
    pg_pass = "NeverOnCliArgv_7744"
    pg_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Prod PG",
                "provider": "database",
                "config": {
                    "engine": "postgresql",
                    "host": "db.internal",
                    "port": 5432,
                    "database": "erp",
                    "username": "pguser",
                    "password": pg_pass,
                },
            },
        )
    ).json()["id"]
    pg_task_id = (
        await authed_client.post(
            "/api/tasks",
            json={
                "name": "PG Dump Check",
                "action_type": "db_backup",
                "action_config": {
                    "source_connection_id": pg_id,
                    "compression": "none",
                    "filename_prefix": "erp",
                    "destinations": [{"type": "local", "path": "pg"}],
                },
                "trigger_type": "manual",
                "trigger_config": {},
            },
        )
    ).json()["id"]

    captured: dict[str, object] = {}

    async def fake_stream(
        argv: list[str],
        env: dict[str, str],
        out_path: Path,
        **_kwargs: object,
    ) -> tuple[int, str]:
        captured["argv"] = argv
        captured["env_pgpass"] = env.get("PGPASSWORD")
        out_path.write_text("-- SQL DUMP OK\n", encoding="utf-8")
        return 0, ""

    with (
        patch("app.services.backup_engine.shutil.which", return_value="/usr/bin/pg_dump"),
        patch("app.services.backup_engine._stream_stdout_to_file", new=fake_stream),
    ):
        pg_run = await task_engine.start_task_by_id(
            pg_task_id, triggered_by=TriggeredBy.user, wait=True
        )
        assert pg_run.status == RunStatus.success, pg_run.output_tail
        assert pg_pass not in " ".join(captured["argv"])  # type: ignore[arg-type]
        assert captured["env_pgpass"] == pg_pass


@pytest.mark.asyncio
async def test_multi_step_pipeline_validation_execution_and_agent_guardrails(
    authed_client: AsyncClient,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pipeline runs steps sequentially, rejects nested pipelines, and enforces Agent Tier 3 gate."""
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "pipe-bks"))
    get_settings.cache_clear()

    # 1) Reject nested pipeline
    nested = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Bad Nested",
            "action_type": "pipeline",
            "action_config": {
                "steps": [{"name": "Nested", "action_type": "pipeline", "action_config": {"steps": []}}]
            },
        },
    )
    assert nested.status_code == 400

    # 2) Valid 2-step pipeline (SQLite backup -> Shell verification reading shared env_vars)
    src_db = tmp_path / "pipe.sqlite"
    con = sqlite3.connect(str(src_db))
    con.execute("CREATE TABLE kv (k TEXT)")
    con.execute("INSERT INTO kv VALUES ('ok')")
    con.commit()
    con.close()

    db_id = (
        await authed_client.post(
            "/api/connections",
            json={
                "name": "Pipe SQLite",
                "provider": "database",
                "config": {"engine": "sqlite", "database": str(src_db)},
            },
        )
    ).json()["id"]

    py = sys.executable
    pipe_res = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Backup And Verify Pipeline",
            "action_type": "pipeline",
            "action_config": {
                "timeout_sec": 60,
                "env_vars": {"PIPE_ENV": "staging"},
                "steps": [
                    {
                        "name": "Dump SQLite",
                        "action_type": "db_backup",
                        "continue_on_error": False,
                        "action_config": {
                            "source_connection_id": db_id,
                            "compression": "gzip",
                            "filename_prefix": "pipe-snap",
                            "destinations": [{"type": "local", "path": "pipe"}],
                        },
                    },
                    {
                        "name": "Verify Env",
                        "action_type": "shell",
                        "continue_on_error": False,
                        "action_config": {
                            "command": f'"{py}" -c "import os; print(\'STEP2_\' + os.environ[\'PIPE_ENV\'])"',
                            "timeout_sec": 10,
                        },
                    },
                ],
            },
            "trigger_type": "manual",
            "trigger_config": {},
            "allow_agent": True,
            "requires_approval": True,
        },
    )
    assert pipe_res.status_code == 201
    pipe_id = pipe_res.json()["id"]

    run = await task_engine.start_task_by_id(pipe_id, triggered_by=TriggeredBy.user, wait=True)
    assert run.status == RunStatus.success, run.output_tail
    assert "Step 1/2" in run.output_tail
    assert "STEP2_staging" in run.output_tail

    # 3) Templates & Runtime Tools endpoints work
    tpl_res = await authed_client.get("/api/tasks/templates")
    assert tpl_res.status_code == 200
    assert len(tpl_res.json()) >= 5

    tools_res = await authed_client.get("/api/backups/tools")
    assert tools_res.status_code == 200
    assert "tools" in tools_res.json()

    # 4) Hermes Agent invoking requires_approval=True pipeline returns 202 Accepted (never raw execution)
    key_res = await authed_client.post(
        "/api/api-keys",
        json={"name": "Hermes Backup Bot", "scopes": ["read", "run_task"]},
    )
    api_key = key_res.json()["plaintext_key"]
    agent_run = await authed_client.post(
        f"/api/agent/tasks/{pipe_id}/run",
        headers={"X-API-Key": api_key},
        json={"reason": "Scheduled safety backup"},
    )
    assert agent_run.status_code == 202
    assert agent_run.json()["status"] == "pending_approval"


@pytest.mark.asyncio
async def test_mysql_database_test_via_ssh_tunnel_handshake_and_eof(
    authed_client: AsyncClient,
) -> None:
    """SSH-tunneled MySQL probe verifies server greeting banner and rejects immediate EOF."""
    from contextlib import asynccontextmanager

    # Start a local mock MySQL server that sends a greeting banner
    async def _mysql_ok_handler(
        _reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        writer.write(b"\x4a\x00\x00\x00\x0a8.0.36-mock\x00")
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    ok_server = await asyncio.start_server(_mysql_ok_handler, "127.0.0.1", 0)
    ok_port = ok_server.sockets[0].getsockname()[1]

    # Start a local mock server that immediately closes (simulates SSH forward target refused)
    async def _eof_handler(_reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        writer.close()
        await writer.wait_closed()

    eof_server = await asyncio.start_server(_eof_handler, "127.0.0.1", 0)
    eof_port = eof_server.sockets[0].getsockname()[1]

    try:
        ssh_res = await authed_client.post(
            "/api/connections",
            json={
                "name": "Windows Jump",
                "provider": "ssh",
                "config": {
                    "host": "100.111.95.48",
                    "port": 22,
                    "username": "heda",
                    "auth_type": "password",
                    "password": "dummy-password",
                },
            },
        )
        assert ssh_res.status_code == 201
        ssh_id = ssh_res.json()["id"]

        db_res = await authed_client.post(
            "/api/connections",
            json={
                "name": "DB HRIS Mock",
                "provider": "database",
                "config": {
                    "engine": "mysql",
                    "host": "192.168.220.79",
                    "port": 3306,
                    "database": "db_hris",
                    "username": "vensys",
                    "password": "secret",
                    "ssh_connection_id": ssh_id,
                },
            },
        )
        assert db_res.status_code == 201
        db_id = db_res.json()["id"]

        @asynccontextmanager
        async def _fake_tunnel_ok(self, _ssh_id, _host, _port, startup_timeout=12.0):
            yield ok_port, "heda@100.111.95.48:22"

        with patch(
            "app.services.secret_injector.VaultExecutionContext.open_ssh_tunnel",
            new=_fake_tunnel_ok,
        ):
            res_ok = await authed_client.post(f"/api/connections/{db_id}/test")
            assert res_ok.status_code == 200
            body_ok = res_ok.json()
            assert body_ok["ok"] is True
            assert "via SSH tunnel" in body_ok["message"]

        @asynccontextmanager
        async def _fake_tunnel_eof(self, _ssh_id, _host, _port, startup_timeout=12.0):
            yield eof_port, "heda@100.111.95.48:22"

        with patch(
            "app.services.secret_injector.VaultExecutionContext.open_ssh_tunnel",
            new=_fake_tunnel_eof,
        ):
            res_fail = await authed_client.post(f"/api/connections/{db_id}/test")
            assert res_fail.status_code == 200
            body_fail = res_fail.json()
            assert body_fail["ok"] is False
            assert "closed immediately" in body_fail["message"]
    finally:
        ok_server.close()
        eof_server.close()
        await ok_server.wait_closed()
        await eof_server.wait_closed()


def test_legacy_mysql_fallback_detection_and_sql_output(tmp_path: Path) -> None:
    """Detect generation_expression error and generate valid gzipped SQL via PyMySQL fallback."""
    from app.services.backup_engine import (
        _dump_mysql_legacy_pymysql_sync,
        _is_legacy_generation_expression_error,
    )

    assert _is_legacy_generation_expression_error(
        "mariadb-dump: Unknown column 'generation_expression' in 'field list' (1054)"
    )
    assert not _is_legacy_generation_expression_error("Access denied for user")

    class _FakeCursor:
        def __init__(self, streaming: bool = False) -> None:
            self.streaming = streaming
            self._rows: list[tuple] = []
            self._done = False

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

        def execute(self, sql: str, _params=None) -> None:
            s = sql.upper()
            if s.startswith("SHOW FULL TABLES"):
                self._rows = [("absensi", "BASE TABLE")]
            elif s.startswith("SHOW CREATE TABLE"):
                self._rows = [("absensi", "CREATE TABLE `absensi` (`id` int, `name` varchar(50))")]
            elif s.startswith("SELECT * FROM"):
                self._rows = [(1, "Heda"), (2, None)]
                self._done = False
            else:
                self._rows = []

        def fetchall(self):
            return self._rows

        def fetchone(self):
            return self._rows[0] if self._rows else None

        def fetchmany(self, _n: int):
            if self._done:
                return []
            self._done = True
            return self._rows

    class _FakeConn:
        def cursor(self, cls=None):
            return _FakeCursor(streaming=cls is not None)

        def escape(self, val):
            if val is None:
                return "NULL"
            if isinstance(val, int):
                return str(val)
            return f"'{val}'"

        def close(self):
            pass

    out_gz = tmp_path / "legacy.sql.gz"
    with patch("pymysql.connect", return_value=_FakeConn()):
        tables, rows = _dump_mysql_legacy_pymysql_sync(
            host="127.0.0.1",
            port=3306,
            user="vensys",
            password="pw",
            db_name="db_hris",
            out_path=out_gz,
            compress_gzip=True,
            timeout_sec=30.0,
        )

    assert tables == 1
    assert rows == 2
    sql_text = gzip.open(out_gz, "rt", encoding="utf-8").read()
    assert "CREATE TABLE `absensi`" in sql_text
    assert "INSERT INTO `absensi` VALUES\n(1,'Heda'),\n(2,NULL);" in sql_text


def test_ssh_remote_shell_invocation_builders() -> None:
    """Verify POSIX sh, PowerShell, and Windows CMD payload builders & key-file filtering."""
    from app.services.task_engine import TaskEngine

    env = {"APP_ENV": "prod'1", "SSH_KEY_FILE": "/tmp/secret.pem", "RCLONE_CONFIG": "/tmp/rc"}

    sh_cmd, sh_in, sh_label = TaskEngine._build_ssh_shell_invocation(
        "sh", "hostname && df -h /", "/srv/app", env
    )
    assert sh_cmd == "sh -s"
    assert sh_label == "POSIX sh"
    sh_text = sh_in.decode("utf-8")
    assert "export APP_ENV=" in sh_text
    assert "SSH_KEY_FILE" not in sh_text
    assert "cd /srv/app" in sh_text
    assert "hostname && df -h /" in sh_text

    ps_cmd, ps_in, ps_label = TaskEngine._build_ssh_shell_invocation(
        "powershell", "hostname; Get-PSDrive C", "C:\\srv\\app", env
    )
    assert ps_cmd == "powershell -NoProfile -NonInteractive -Command -"
    assert ps_label == "PowerShell"
    ps_text = ps_in.decode("utf-8")
    assert "Set-Item -Path 'Env:APP_ENV' -Value 'prod''1'" in ps_text
    assert "Set-Location -LiteralPath 'C:\\srv\\app'" in ps_text
    assert "SSH_KEY_FILE" not in ps_text
    assert "hostname; Get-PSDrive C" in ps_text

    cmd_cmd, cmd_in, cmd_label = TaskEngine._build_ssh_shell_invocation(
        "cmd", "hostname && ver", "D:\\app", env
    )
    assert cmd_cmd == "cmd /Q /D"
    assert cmd_label == "Windows CMD"
    cmd_text = cmd_in.decode("utf-8")
    assert "@echo off" in cmd_text
    assert 'set "APP_ENV=prod\'1"' in cmd_text
    assert 'cd /d "D:\\app"' in cmd_text
    assert "hostname && ver" in cmd_text
    assert "exit %ERRORLEVEL%" in cmd_text


async def test_ssh_task_remote_shell_validation(authed_client: AsyncClient) -> None:
    """Creating SSH task accepts powershell/cmd/sh and rejects unsupported remote_shell."""
    ok_res = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Windows PowerShell Check",
            "action_type": "ssh",
            "action_config": {
                "ssh_connection_id": 1,
                "remote_shell": "powershell",
                "command": "hostname; Get-PSDrive C",
                "timeout_sec": 60,
            },
            "trigger_type": "manual",
        },
    )
    assert ok_res.status_code == 201
    assert ok_res.json()["action_config"]["remote_shell"] == "powershell"

    bad_res = await authed_client.post(
        "/api/tasks",
        json={
            "name": "Bad SSH Shell",
            "action_type": "ssh",
            "action_config": {
                "ssh_connection_id": 1,
                "remote_shell": "fish",
                "command": "hostname",
            },
            "trigger_type": "manual",
        },
    )
    assert bad_res.status_code == 400
    assert "Unsupported SSH remote_shell" in bad_res.json()["detail"]

"""Universal Database Backup Engine (PostgreSQL, MySQL/MariaDB, SQLite -> Local, rclone, SFTP, Notifier)."""

from __future__ import annotations

import asyncio
import gzip
import hashlib
import json
import os
import re
import shlex
import shutil
import signal
import sqlite3
import tempfile
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from sqlmodel import select

from app.config import ensure_backup_dir, get_settings, resolve_backup_dir
from app.database import get_session_factory
from app.models.schemas import RuntimeToolInfo, RuntimeToolsResponse, TaskTemplatePublic
from app.models.tables import (
    ActionType,
    BackupArtifact,
    ConnectionProvider,
    RunStatus,
    TriggerType,
    utcnow,
)
from app.services.secret_injector import VaultExecutionContext

SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")
SAFE_EXTRA_ARG_RE = re.compile(r"^[A-Za-z0-9_.,:=@/\-]+$")


def _sanitize_slug(raw: str, fallback: str = "backup") -> str:
    cleaned = SAFE_NAME_RE.sub("-", (raw or "").strip().lower()).strip("-._")
    return cleaned[:48] or fallback


def _human_size(num_bytes: int) -> str:
    size = float(num_bytes)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024.0 or unit == "GB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024.0
    return f"{num_bytes} B"


def _compute_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as fh:
        while chunk := fh.read(65536):
            digest.update(chunk)
    return digest.hexdigest()


def _parse_extra_args(raw: str | None) -> list[str]:
    """Split optional extra CLI flags safely using shlex."""
    text = (raw or "").strip()
    if not text:
        return []
    tokens = shlex.split(text)
    for tok in tokens:
        if any(bad in tok for bad in (";", "|", "&", "`", "$(", "\n", "\r")):
            raise ValueError(f"Unsafe shell metacharacter in extra_args token: {tok}")
    return tokens


async def _terminate_proc(proc: asyncio.subprocess.Process) -> None:
    """Terminate subprocess group cleanly (SIGTERM -> SIGKILL)."""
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
        await asyncio.wait_for(proc.wait(), timeout=3.0)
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


async def _run_argv_capture(
    argv: list[str],
    env: dict[str, str],
    timeout_sec: float,
    stdin_bytes: bytes | None = None,
) -> tuple[int, str, str]:
    """Run an argv subprocess with mandatory timeout and SIGTERM->SIGKILL."""
    kwargs: dict[str, Any] = {
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
        "env": env,
    }
    if stdin_bytes is not None:
        kwargs["stdin"] = asyncio.subprocess.PIPE
    if os.name != "nt":
        kwargs["start_new_session"] = True

    proc = await asyncio.create_subprocess_exec(*argv, **kwargs)
    try:
        stdout_b, stderr_b = await asyncio.wait_for(
            proc.communicate(input=stdin_bytes),
            timeout=max(1.0, float(timeout_sec)),
        )
        return (
            int(proc.returncode or 0),
            stdout_b.decode("utf-8", errors="replace"),
            stderr_b.decode("utf-8", errors="replace"),
        )
    except asyncio.TimeoutError:
        await _terminate_proc(proc)
        raise


async def _stream_stdout_to_file(
    argv: list[str],
    env: dict[str, str],
    out_path: Path,
    compress_gzip: bool,
    timeout_sec: float,
    stdin_bytes: bytes | None = None,
) -> tuple[int, str]:
    """Execute a dump command, streaming binary stdout directly to disk (optionally gzipped)."""
    kwargs: dict[str, Any] = {
        "stdout": asyncio.subprocess.PIPE,
        "stderr": asyncio.subprocess.PIPE,
        "env": env,
    }
    if stdin_bytes is not None:
        kwargs["stdin"] = asyncio.subprocess.PIPE
    if os.name != "nt":
        kwargs["start_new_session"] = True

    proc = await asyncio.create_subprocess_exec(*argv, **kwargs)
    stderr_chunks: list[bytes] = []

    async def _write_stdin() -> None:
        if stdin_bytes is not None and proc.stdin is not None:
            proc.stdin.write(stdin_bytes)
            await proc.stdin.drain()
            proc.stdin.close()

    async def _pump_stdout() -> None:
        assert proc.stdout is not None
        opener = gzip.open(out_path, "wb", compresslevel=6) if compress_gzip else out_path.open("wb")
        with opener as fh:
            while True:
                chunk = await proc.stdout.read(65536)
                if not chunk:
                    break
                await asyncio.to_thread(fh.write, chunk)

    async def _pump_stderr() -> None:
        assert proc.stderr is not None
        while True:
            chunk = await proc.stderr.read(16384)
            if not chunk:
                break
            stderr_chunks.append(chunk)

    tasks = [
        asyncio.create_task(_write_stdin()),
        asyncio.create_task(_pump_stdout()),
        asyncio.create_task(_pump_stderr()),
    ]
    try:
        await asyncio.wait_for(asyncio.gather(*tasks), timeout=max(1.0, float(timeout_sec)))
        rc = await asyncio.wait_for(proc.wait(), timeout=5.0)
        stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace")
        return int(rc or 0), stderr_text
    except asyncio.TimeoutError:
        await _terminate_proc(proc)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


def _is_legacy_generation_expression_error(stderr: str) -> bool:
    """Detect mariadb-dump >=10.2 failing against legacy MariaDB <=10.1 / MySQL <=5.6."""
    low = (stderr or "").lower()
    return "generation_expression" in low and "unknown column" in low


def _quote_mysql_ident(name: str) -> str:
    return "`" + name.replace("`", "``") + "`"


def _dump_mysql_legacy_pymysql_sync(
    host: str,
    port: int,
    user: str,
    password: str,
    db_name: str,
    out_path: Path,
    compress_gzip: bool,
    timeout_sec: float,
) -> tuple[int, int]:
    """Pure-Python consistent SQL dumper for legacy MariaDB <=10.1 / MySQL <=5.6 via PyMySQL."""
    import pymysql
    import pymysql.cursors

    read_timeout = int(max(30, min(timeout_sec, 3600)))
    conn = pymysql.connect(
        host=host,
        port=port,
        user=user or None,
        password=password,
        database=db_name,
        charset="utf8mb4",
        connect_timeout=15,
        read_timeout=read_timeout,
        autocommit=False,
    )
    table_count = 0
    row_count = 0
    try:
        with conn.cursor() as cur:
            cur.execute("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            cur.execute("START TRANSACTION WITH CONSISTENT SNAPSHOT")
            cur.execute("SHOW FULL TABLES")
            entries = list(cur.fetchall())

        base_tables = [str(r[0]) for r in entries if str(r[1]).upper() == "BASE TABLE"]
        views = [str(r[0]) for r in entries if str(r[1]).upper() == "VIEW"]

        opener = (
            gzip.open(out_path, "wt", encoding="utf-8", compresslevel=6)
            if compress_gzip
            else out_path.open("w", encoding="utf-8")
        )
        with opener as fh:
            fh.write("-- Ops Panel Legacy MySQL/MariaDB SQL Dump (PyMySQL fallback)\n")
            fh.write(f"-- Database: {_quote_mysql_ident(db_name)}\n")
            fh.write("SET NAMES utf8mb4;\n")
            fh.write("SET FOREIGN_KEY_CHECKS=0;\n")
            fh.write("SET SQL_MODE='NO_AUTO_VALUE_ON_ZERO';\n\n")

            for tbl in base_tables:
                table_count += 1
                q_tbl = _quote_mysql_ident(tbl)
                with conn.cursor() as cur:
                    cur.execute(f"SHOW CREATE TABLE {q_tbl}")
                    ddl_row = cur.fetchone()
                if ddl_row and len(ddl_row) >= 2:
                    fh.write(f"DROP TABLE IF EXISTS {q_tbl};\n")
                    fh.write(f"{ddl_row[1]};\n\n")

                with conn.cursor(pymysql.cursors.SSCursor) as ss_cur:
                    ss_cur.execute(f"SELECT * FROM {q_tbl}")
                    while True:
                        batch = ss_cur.fetchmany(100)
                        if not batch:
                            break
                        values_sql = ",\n".join(
                            "(" + ",".join(conn.escape(val) for val in row) + ")"
                            for row in batch
                        )
                        fh.write(f"INSERT INTO {q_tbl} VALUES\n{values_sql};\n")
                        row_count += len(batch)
                fh.write("\n")

            for view in views:
                q_view = _quote_mysql_ident(view)
                with conn.cursor() as cur:
                    cur.execute(f"SHOW CREATE VIEW {q_view}")
                    ddl_row = cur.fetchone()
                if ddl_row and len(ddl_row) >= 2:
                    fh.write(f"DROP VIEW IF EXISTS {q_view};\n")
                    fh.write(f"{ddl_row[1]};\n\n")

            # Best-effort triggers & routines (skip cleanly if user lacks SHOW privilege)
            try:
                with conn.cursor() as cur:
                    cur.execute("SHOW TRIGGERS")
                    triggers = list(cur.fetchall())
                for trig in triggers:
                    trig_name = str(trig[0])
                    q_trig = _quote_mysql_ident(trig_name)
                    with conn.cursor() as cur:
                        cur.execute(f"SHOW CREATE TRIGGER {q_trig}")
                        t_row = cur.fetchone()
                    if t_row and len(t_row) >= 3 and t_row[2]:
                        fh.write(f"DROP TRIGGER IF EXISTS {q_trig};\n")
                        fh.write(f"DELIMITER ;;\n{t_row[2]};;\nDELIMITER ;\n\n")
            except Exception:
                pass

            for rtype in ("PROCEDURE", "FUNCTION"):
                try:
                    with conn.cursor() as cur:
                        cur.execute(f"SHOW {rtype} STATUS WHERE Db = %s", (db_name,))
                        routines = list(cur.fetchall())
                    for rout in routines:
                        r_name = str(rout[1])
                        q_rout = _quote_mysql_ident(r_name)
                        with conn.cursor() as cur:
                            cur.execute(f"SHOW CREATE {rtype} {q_rout}")
                            r_row = cur.fetchone()
                        if r_row and len(r_row) >= 3 and r_row[2]:
                            fh.write(f"DROP {rtype} IF EXISTS {q_rout};\n")
                            fh.write(f"DELIMITER ;;\n{r_row[2]};;\nDELIMITER ;\n\n")
                except Exception:
                    pass

            fh.write("SET FOREIGN_KEY_CHECKS=1;\n")
    finally:
        conn.close()
    return table_count, row_count


def _backup_sqlite_local(source_path: Path, out_path: Path, compress_gzip: bool) -> None:
    """Create a WAL-safe atomic snapshot of a local SQLite database using Python sqlite3.backup."""
    if not source_path.is_file():
        raise FileNotFoundError(f"SQLite database file not found: {source_path}")

    if not compress_gzip:
        src_conn = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
        dst_conn = sqlite3.connect(str(out_path))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()
        return

    tmp_raw = out_path.with_suffix(".tmp_sqlite")
    try:
        src_conn = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
        dst_conn = sqlite3.connect(str(tmp_raw))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()
        with tmp_raw.open("rb") as src_f, gzip.open(out_path, "wb", compresslevel=6) as gz_f:
            shutil.copyfileobj(src_f, gz_f, length=65536)
    finally:
        if tmp_raw.exists():
            tmp_raw.unlink(missing_ok=True)


async def _dump_database_to_staging(
    ctx: VaultExecutionContext,
    db_cfg: dict[str, Any],
    action_config: dict[str, Any],
    staging_dir: Path,
    base_filename: str,
    timeout_sec: float,
    log: Callable[[str], None],
) -> tuple[Path, str, str]:
    """Dump PostgreSQL, MySQL/MariaDB, or SQLite (direct or via SSH) to a local staging file."""
    engine = str(db_cfg.get("engine") or "postgresql").strip().lower()
    db_name = str(action_config.get("database_override") or db_cfg.get("database") or "").strip()
    compression = str(action_config.get("compression") or "gzip").strip().lower()
    compress_gzip = compression != "none"

    execution_mode = str(action_config.get("execution_mode") or "direct").strip().lower()
    ssh_conn_id_raw = action_config.get("ssh_connection_id") or db_cfg.get("ssh_connection_id")
    ssh_conn_id = int(ssh_conn_id_raw) if ssh_conn_id_raw else None
    use_ssh = execution_mode == "ssh" or (ssh_conn_id is not None and execution_mode != "direct_only")
    if execution_mode == "ssh" and ssh_conn_id is None:
        raise ValueError("SSH execution mode selected, but no SSH connection is configured")

    ext = ".db" if engine == "sqlite" else ".sql"
    if compress_gzip:
        ext += ".gz"
    out_path = staging_dir / f"{base_filename}{ext}"

    extra_args = _parse_extra_args(
        str(action_config.get("extra_dump_args") or db_cfg.get("extra_args") or "")
    )
    host = str(db_cfg.get("host") or "127.0.0.1").strip()
    port = str(db_cfg.get("port") or ("5432" if engine == "postgresql" else "3306")).strip()
    user = str(db_cfg.get("username") or db_cfg.get("user") or "").strip()
    password = str(db_cfg.get("password") or "")
    ssl_mode = str(db_cfg.get("ssl_mode") or "").strip()

    # 1) SQLite backup
    if engine == "sqlite":
        if not db_name:
            raise ValueError("SQLite database connection requires file path in 'database'")
        if use_ssh and ssh_conn_id is not None:
            log(f"[SOURCE] Dumping remote SQLite '{db_name}' via SSH connection #{ssh_conn_id}...")
            remote_script = (
                "set -e\n"
                f"SRC={shlex.quote(db_name)}\n"
                "TMP=$(mktemp /tmp/ops_sqlite_XXXXXX.db)\n"
                'trap "rm -f $TMP" EXIT\n'
                'if command -v sqlite3 >/dev/null 2>&1; then sqlite3 "$SRC" ".backup $TMP"; '
                'elif command -v python3 >/dev/null 2>&1; then '
                'python3 -c "import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); '
                'd=sqlite3.connect(sys.argv[2]); s.backup(d); d.close(); s.close()" "$SRC" "$TMP"; '
                'else cp "$SRC" "$TMP"; fi\n'
                'cat "$TMP"\n'
            )
            ssh_argv, ssh_env, target_label = ctx.prepare_ssh_command(ssh_conn_id, "sh -s")
            log(f"[SSH] Target {target_label}")
            sub_env = {**os.environ, **ctx.env, **ssh_env}
            rc, stderr = await _stream_stdout_to_file(
                ssh_argv,
                sub_env,
                out_path,
                compress_gzip=compress_gzip,
                timeout_sec=timeout_sec,
                stdin_bytes=remote_script.encode("utf-8"),
            )
            if rc != 0:
                raise RuntimeError(f"Remote SQLite backup failed (rc={rc}): {stderr.strip()}")
        else:
            log(f"[SOURCE] Creating atomic snapshot of local SQLite '{db_name}'...")
            await asyncio.to_thread(_backup_sqlite_local, Path(db_name), out_path, compress_gzip)
        return out_path, engine, db_name

    # 2) PostgreSQL backup
    if engine == "postgresql":
        if not db_name:
            raise ValueError("PostgreSQL backup requires database name")
        pg_dump_bin = shutil.which("pg_dump")
        if use_ssh and ssh_conn_id is not None and pg_dump_bin:
            log(
                f"[SOURCE] Dumping PostgreSQL '{db_name}' on {host}:{port} "
                f"via SSH tunnel #{ssh_conn_id}..."
            )
            async with ctx.open_ssh_tunnel(ssh_conn_id, host, int(port)) as (
                local_port,
                target_label,
            ):
                log(f"[SSH] Tunnel {target_label} -> {host}:{port} (local 127.0.0.1:{local_port})")
                argv = [pg_dump_bin, "-h", "127.0.0.1", "-p", str(local_port), "--no-password"]
                if user:
                    argv.extend(["-U", user])
                argv.extend(extra_args)
                argv.append(db_name)
                sub_env = {**os.environ, **ctx.env}
                if password:
                    sub_env["PGPASSWORD"] = password
                if ssl_mode:
                    sub_env["PGSSLMODE"] = ssl_mode
                rc, stderr = await _stream_stdout_to_file(
                    argv,
                    sub_env,
                    out_path,
                    compress_gzip=compress_gzip,
                    timeout_sec=timeout_sec,
                )
                if rc != 0:
                    raise RuntimeError(f"pg_dump via SSH tunnel failed (rc={rc}): {stderr.strip()}")
            return out_path, engine, db_name

        if use_ssh and ssh_conn_id is not None:
            log(f"[SOURCE] Dumping PostgreSQL '{db_name}' on {host}:{port} via SSH #{ssh_conn_id}...")
            cmd_parts = [
                "pg_dump",
                "-h",
                host,
                "-p",
                port,
                "--no-password",
            ]
            if user:
                cmd_parts.extend(["-U", user])
            cmd_parts.extend(extra_args)
            cmd_parts.append(db_name)

            script_lines = ["set -e"]
            if password:
                script_lines.append(f"export PGPASSWORD={shlex.quote(password)}")
            if ssl_mode:
                script_lines.append(f"export PGSSLMODE={shlex.quote(ssl_mode)}")
            script_lines.append(" ".join(shlex.quote(p) for p in cmd_parts))
            remote_script = "\n".join(script_lines) + "\n"

            ssh_argv, ssh_env, target_label = ctx.prepare_ssh_command(ssh_conn_id, "sh -s")
            log(f"[SSH] Target {target_label}")
            sub_env = {**os.environ, **ctx.env, **ssh_env}
            rc, stderr = await _stream_stdout_to_file(
                ssh_argv,
                sub_env,
                out_path,
                compress_gzip=compress_gzip,
                timeout_sec=timeout_sec,
                stdin_bytes=remote_script.encode("utf-8"),
            )
            if rc != 0:
                raise RuntimeError(f"Remote pg_dump failed (rc={rc}): {stderr.strip()}")
            return out_path, engine, db_name

        pg_dump_bin = shutil.which("pg_dump")
        if not pg_dump_bin:
            raise RuntimeError(
                "pg_dump binary is not installed in this runtime. "
                "Rebuild the ops-panel Docker image or switch execution_mode to SSH."
            )
        log(f"[SOURCE] Running pg_dump against {host}:{port}/{db_name}...")
        argv = [pg_dump_bin, "-h", host, "-p", port, "--no-password"]
        if user:
            argv.extend(["-U", user])
        argv.extend(extra_args)
        argv.append(db_name)
        sub_env = {**os.environ, **ctx.env}
        if password:
            sub_env["PGPASSWORD"] = password
        if ssl_mode:
            sub_env["PGSSLMODE"] = ssl_mode
        rc, stderr = await _stream_stdout_to_file(
            argv,
            sub_env,
            out_path,
            compress_gzip=compress_gzip,
            timeout_sec=timeout_sec,
        )
        if rc != 0:
            raise RuntimeError(f"pg_dump failed (rc={rc}): {stderr.strip()}")
        return out_path, engine, db_name

    # 3) MySQL / MariaDB backup
    if engine in ("mysql", "mariadb"):
        if not db_name:
            raise ValueError(f"{engine} backup requires database name")
        dump_bin = shutil.which("mariadb-dump") or shutil.which("mysqldump")
        if use_ssh and ssh_conn_id is not None and dump_bin:
            log(
                f"[SOURCE] Dumping {engine} '{db_name}' on {host}:{port} "
                f"via SSH tunnel #{ssh_conn_id}..."
            )
            async with ctx.open_ssh_tunnel(ssh_conn_id, host, int(port)) as (
                local_port,
                target_label,
            ):
                log(f"[SSH] Tunnel {target_label} -> {host}:{port} (local 127.0.0.1:{local_port})")
                argv = [
                    dump_bin,
                    "--single-transaction",
                    "--routines",
                    "--triggers",
                    "--protocol=TCP",
                    "-h",
                    "127.0.0.1",
                    "-P",
                    str(local_port),
                ]
                if user:
                    argv.extend(["-u", user])
                argv.extend(extra_args)
                argv.append(db_name)
                sub_env = {**os.environ, **ctx.env}
                if password:
                    sub_env["MYSQL_PWD"] = password
                rc, stderr = await _stream_stdout_to_file(
                    argv,
                    sub_env,
                    out_path,
                    compress_gzip=compress_gzip,
                    timeout_sec=timeout_sec,
                )
                if rc != 0:
                    if _is_legacy_generation_expression_error(stderr):
                        log(
                            "[SOURCE] Legacy MariaDB/MySQL detected (no generation_expression); "
                            "switching to built-in PyMySQL SQL dumper..."
                        )
                        out_path.unlink(missing_ok=True)
                        t_cnt, r_cnt = await asyncio.wait_for(
                            asyncio.to_thread(
                                _dump_mysql_legacy_pymysql_sync,
                                "127.0.0.1",
                                int(local_port),
                                user,
                                password,
                                db_name,
                                out_path,
                                compress_gzip,
                                timeout_sec,
                            ),
                            timeout=max(10.0, float(timeout_sec)),
                        )
                        log(
                            f"[SOURCE] Legacy SQL dump completed "
                            f"({t_cnt} tables, {r_cnt} rows)."
                        )
                    else:
                        raise RuntimeError(
                            f"{Path(dump_bin).name} via SSH tunnel failed (rc={rc}): "
                            f"{stderr.strip()}"
                        )
            return out_path, engine, db_name

        if use_ssh and ssh_conn_id is not None:
            log(f"[SOURCE] Dumping {engine} '{db_name}' on {host}:{port} via SSH #{ssh_conn_id}...")
            base_flags = [
                "--single-transaction",
                "--routines",
                "--triggers",
                "-h",
                host,
                "-P",
                port,
            ]
            if user:
                base_flags.extend(["-u", user])
            base_flags.extend(extra_args)
            base_flags.append(db_name)
            quoted_flags = " ".join(shlex.quote(p) for p in base_flags)

            script_lines = ["set -e"]
            if password:
                script_lines.append(f"export MYSQL_PWD={shlex.quote(password)}")
            script_lines.append(
                'if command -v mariadb-dump >/dev/null 2>&1; then BIN=mariadb-dump; '
                "else BIN=mysqldump; fi"
            )
            script_lines.append(f"$BIN {quoted_flags}")
            remote_script = "\n".join(script_lines) + "\n"

            ssh_argv, ssh_env, target_label = ctx.prepare_ssh_command(ssh_conn_id, "sh -s")
            log(f"[SSH] Target {target_label}")
            sub_env = {**os.environ, **ctx.env, **ssh_env}
            rc, stderr = await _stream_stdout_to_file(
                ssh_argv,
                sub_env,
                out_path,
                compress_gzip=compress_gzip,
                timeout_sec=timeout_sec,
                stdin_bytes=remote_script.encode("utf-8"),
            )
            if rc != 0:
                raise RuntimeError(f"Remote {engine} dump failed (rc={rc}): {stderr.strip()}")
            return out_path, engine, db_name

        dump_bin = shutil.which("mariadb-dump") or shutil.which("mysqldump")
        if not dump_bin:
            raise RuntimeError(
                "Neither mariadb-dump nor mysqldump is installed in this runtime. "
                "Rebuild the ops-panel Docker image or switch execution_mode to SSH."
            )
        log(f"[SOURCE] Running {Path(dump_bin).name} against {host}:{port}/{db_name}...")
        argv = [
            dump_bin,
            "--single-transaction",
            "--routines",
            "--triggers",
            "-h",
            host,
            "-P",
            port,
        ]
        if user:
            argv.extend(["-u", user])
        argv.extend(extra_args)
        argv.append(db_name)
        sub_env = {**os.environ, **ctx.env}
        if password:
            sub_env["MYSQL_PWD"] = password
        rc, stderr = await _stream_stdout_to_file(
            argv,
            sub_env,
            out_path,
            compress_gzip=compress_gzip,
            timeout_sec=timeout_sec,
        )
        if rc != 0:
            if _is_legacy_generation_expression_error(stderr):
                log(
                    "[SOURCE] Legacy MariaDB/MySQL detected (no generation_expression); "
                    "switching to built-in PyMySQL SQL dumper..."
                )
                out_path.unlink(missing_ok=True)
                t_cnt, r_cnt = await asyncio.wait_for(
                    asyncio.to_thread(
                        _dump_mysql_legacy_pymysql_sync,
                        host,
                        int(port),
                        user,
                        password,
                        db_name,
                        out_path,
                        compress_gzip,
                        timeout_sec,
                    ),
                    timeout=max(10.0, float(timeout_sec)),
                )
                log(f"[SOURCE] Legacy SQL dump completed ({t_cnt} tables, {r_cnt} rows).")
            else:
                raise RuntimeError(f"{Path(dump_bin).name} failed (rc={rc}): {stderr.strip()}")
        return out_path, engine, db_name

    raise ValueError(
        f"Unsupported database engine '{engine}' (supported: postgresql, mysql, mariadb, sqlite)"
    )


async def _apply_local_retention(
    target_dir: Path,
    prefix: str,
    keep_last: int | None,
    max_days: int | None,
    log: Callable[[str], None],
) -> list[str]:
    """Prune expired local backup files matching prefix according to keep_last / max_days."""
    if not keep_last and not max_days:
        return []
    candidates = sorted(
        [p for p in target_dir.iterdir() if p.is_file() and p.name.startswith(f"{prefix}_")],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    to_remove: list[Path] = []
    cutoff_ts = (
        (datetime.now(timezone.utc) - timedelta(days=int(max_days))).timestamp()
        if max_days and int(max_days) > 0
        else None
    )

    for idx, fpath in enumerate(candidates):
        if keep_last and int(keep_last) > 0 and idx >= int(keep_last):
            to_remove.append(fpath)
            continue
        if cutoff_ts is not None and fpath.stat().st_mtime < cutoff_ts:
            to_remove.append(fpath)

    removed_paths: list[str] = []
    for fpath in to_remove:
        try:
            fpath.unlink()
            removed_paths.append(str(fpath))
            log(f"[RETENTION] Pruned local backup: {fpath.name}")
        except OSError as exc:
            log(f"[RETENTION WARN] Could not delete {fpath.name}: {exc}")
    return removed_paths


async def _deliver_rclone(
    ctx: VaultExecutionContext,
    staging_file: Path,
    dest: dict[str, Any],
    prefix: str,
    keep_last: int | None,
    max_days: int | None,
    timeout_sec: float,
    log: Callable[[str], None],
) -> tuple[str, str]:
    """Upload backup file to a cloud remote via rclone and enforce optional retention."""
    rclone_bin = shutil.which("rclone")
    if not rclone_bin:
        raise RuntimeError("rclone binary is not installed in this runtime")

    conn_id = int(dest.get("connection_id") or 0)
    entry = ctx.connections.get(conn_id)
    if entry is None:
        raise ValueError(f"rclone destination connection #{conn_id} not found in Vault")
    conn, cfg = entry
    if conn.provider != ConnectionProvider.rclone_remote:
        raise ValueError(f"Connection '{conn.name}' is not an rclone_remote provider")

    remote_name = str(cfg.get("remote_name") or "").strip().rstrip(":")
    base_path = str(cfg.get("base_path") or "").strip().strip("/")
    rclone_conf = str(cfg.get("rclone_conf") or "").strip()
    if not remote_name or not rclone_conf:
        raise ValueError(f"rclone connection '{conn.name}' missing remote_name or rclone_conf")

    conf_file = ctx.write_secret_file(f"rclone_dest_{conn_id}.conf", rclone_conf + "\n")
    sub_path = str(dest.get("remote_path") or "").strip().strip("/")
    combined_dir = "/".join(p for p in (base_path, sub_path) if p)
    remote_dir_spec = f"{remote_name}:{combined_dir}" if combined_dir else f"{remote_name}:"
    remote_file_spec = f"{remote_dir_spec.rstrip('/')}/{staging_file.name}"

    log(f"[DEST rclone] Uploading {staging_file.name} -> {remote_file_spec}...")
    sub_env = {**os.environ, **ctx.env}
    rc, stdout, stderr = await _run_argv_capture(
        [rclone_bin, "copyto", str(staging_file), remote_file_spec, "--config", str(conf_file)],
        sub_env,
        timeout_sec=timeout_sec,
    )
    if rc != 0:
        raise RuntimeError(f"rclone upload failed (rc={rc}): {(stderr or stdout).strip()}")
    log(f"[DEST rclone] Uploaded successfully to {remote_file_spec}")

    # Optional retention pruning on remote
    if keep_last or max_days:
        rc_ls, out_ls, _err_ls = await _run_argv_capture(
            [rclone_bin, "lsjson", remote_dir_spec, "--files-only", "--config", str(conf_file)],
            sub_env,
            timeout_sec=min(60.0, timeout_sec),
        )
        if rc_ls == 0 and out_ls.strip():
            try:
                items = json.loads(out_ls)
                matched = [
                    it
                    for it in items
                    if isinstance(it, dict) and str(it.get("Name", "")).startswith(f"{prefix}_")
                ]
                matched.sort(key=lambda it: str(it.get("ModTime", "")), reverse=True)
                cutoff = (
                    datetime.now(timezone.utc) - timedelta(days=int(max_days))
                    if max_days and int(max_days) > 0
                    else None
                )
                for idx, item in enumerate(matched):
                    name = str(item.get("Name", ""))
                    should_delete = bool(keep_last and int(keep_last) > 0 and idx >= int(keep_last))
                    if not should_delete and cutoff is not None and item.get("ModTime"):
                        try:
                            mt = datetime.fromisoformat(str(item["ModTime"]).replace("Z", "+00:00"))
                            if mt < cutoff:
                                should_delete = True
                        except ValueError:
                            pass
                    if should_delete and name:
                        target_del = f"{remote_dir_spec.rstrip('/')}/{name}"
                        d_rc, _, _ = await _run_argv_capture(
                            [rclone_bin, "deletefile", target_del, "--config", str(conf_file)],
                            sub_env,
                            timeout_sec=30.0,
                        )
                        if d_rc == 0:
                            log(f"[RETENTION] Pruned rclone remote file: {name}")
            except Exception as exc:
                log(f"[RETENTION WARN] Remote rclone pruning skipped: {exc}")

    return f"{conn.name} ({remote_dir_spec})", remote_file_spec


async def _deliver_sftp(
    ctx: VaultExecutionContext,
    staging_file: Path,
    dest: dict[str, Any],
    prefix: str,
    keep_last: int | None,
    max_days: int | None,
    timeout_sec: float,
    log: Callable[[str], None],
) -> tuple[str, str]:
    """Upload backup file to a remote server via SCP or rsync-over-SSH and enforce retention."""
    conn_id = int(dest.get("connection_id") or 0)
    remote_dir = str(dest.get("remote_path") or "/tmp/ops-backups").strip().rstrip("/") or "/tmp/ops-backups"
    use_rsync = bool(dest.get("use_rsync", False))

    # 1) Ensure remote directory exists
    mkdir_argv, ssh_env, target_label = ctx.prepare_ssh_command(
        conn_id, f"mkdir -p {shlex.quote(remote_dir)}"
    )
    sub_env = {**os.environ, **ctx.env, **ssh_env}
    rc, _out, err = await _run_argv_capture(mkdir_argv, sub_env, timeout_sec=min(30.0, timeout_sec))
    if rc != 0:
        raise RuntimeError(f"Failed to create remote dir '{remote_dir}' on {target_label}: {err.strip()}")

    remote_file = f"{remote_dir}/{staging_file.name}"

    # 2) Transfer file via rsync (if enabled & available) or scp
    rsync_bin = shutil.which("rsync") if use_rsync else None
    if rsync_bin:
        ssh_argv, rsync_env, _ = ctx.prepare_ssh_command(conn_id, None)
        # ssh_argv ends with user@host; separate sshpass/ssh flags from target
        target_host = ssh_argv[-1]
        ssh_transport_parts = ssh_argv[:-1]
        prefix_cmd: list[str] = []
        if ssh_transport_parts and Path(ssh_transport_parts[0]).name == "sshpass":
            prefix_cmd = ssh_transport_parts[:2]
            ssh_transport_parts = ssh_transport_parts[2:]
        ssh_e_cmd = " ".join(shlex.quote(x) for x in ssh_transport_parts)
        transfer_argv = [
            *prefix_cmd,
            rsync_bin,
            "-az",
            "-e",
            ssh_e_cmd,
            str(staging_file),
            f"{target_host}:{remote_file}",
        ]
        log(f"[DEST rsync] Syncing {staging_file.name} -> {target_label}:{remote_file}...")
        t_rc, t_out, t_err = await _run_argv_capture(
            transfer_argv, {**os.environ, **ctx.env, **rsync_env}, timeout_sec=timeout_sec
        )
    else:
        scp_argv, scp_env = ctx.prepare_scp_command(conn_id, staging_file, remote_file)
        log(f"[DEST sftp/scp] Uploading {staging_file.name} -> {target_label}:{remote_file}...")
        t_rc, t_out, t_err = await _run_argv_capture(
            scp_argv, {**os.environ, **ctx.env, **scp_env}, timeout_sec=timeout_sec
        )

    if t_rc != 0:
        raise RuntimeError(f"Remote upload to {target_label} failed (rc={t_rc}): {(t_err or t_out).strip()}")
    log(f"[DEST sftp] Uploaded successfully to {target_label}:{remote_file}")

    # 3) Remote retention cleanup via SSH
    if keep_last or max_days:
        cleanup_parts = [f"cd {shlex.quote(remote_dir)}"]
        if max_days and int(max_days) > 0:
            cleanup_parts.append(
                f"find . -maxdepth 1 -type f -name {shlex.quote(prefix + '_*')} "
                f"-mtime +{int(max_days)} -delete"
            )
        if keep_last and int(keep_last) > 0:
            tail_start = int(keep_last) + 1
            cleanup_parts.append(
                f"ls -1t {shlex.quote(prefix)}_* 2>/dev/null | tail -n +{tail_start} | xargs -r rm -f"
            )
        prune_argv, prune_env, _ = ctx.prepare_ssh_command(conn_id, " && ".join(cleanup_parts))
        p_rc, _, p_err = await _run_argv_capture(
            prune_argv, {**os.environ, **ctx.env, **prune_env}, timeout_sec=30.0
        )
        if p_rc == 0:
            log(f"[RETENTION] Enforced remote retention on {target_label}:{remote_dir}")
        else:
            log(f"[RETENTION WARN] Remote retention cleanup note: {p_err.strip()}")

    return f"{target_label}:{remote_dir}", remote_file


async def _deliver_notifier_file(
    ctx: VaultExecutionContext,
    staging_file: Path,
    dest: dict[str, Any],
    db_engine: str,
    db_name: str,
    size_bytes: int,
    sha256_hex: str,
    timeout_sec: float,
    log: Callable[[str], None],
) -> tuple[str, str]:
    """Deliver backup file (or summary if over size limit) to Telegram, Discord, or Webhook."""
    conn_id = int(dest.get("connection_id") or 0)
    entry = ctx.connections.get(conn_id)
    if entry is None:
        raise ValueError(f"Notifier destination connection #{conn_id} not found in Vault")
    conn, cfg = entry

    default_max_mb = 45 if conn.provider == ConnectionProvider.telegram else 8
    max_mb = max(1, min(int(dest.get("max_size_mb") or default_max_mb), 50))
    max_bytes = max_mb * 1024 * 1024
    caption = (
        f"[Ops Panel Backup] {staging_file.name}\n"
        f"Engine: {db_engine} | DB: {db_name}\n"
        f"Size: {_human_size(size_bytes)} | SHA256: {sha256_hex[:12]}"
    )

    async with httpx.AsyncClient(timeout=min(120.0, max(15.0, float(timeout_sec)))) as client:
        if conn.provider == ConnectionProvider.telegram:
            bot_token = str(cfg.get("bot_token") or cfg.get("token") or "").strip()
            chat_id = str(cfg.get("chat_id") or "").strip()
            if not bot_token or not chat_id:
                raise ValueError(f"Telegram connection '{conn.name}' missing bot_token or chat_id")

            if size_bytes <= max_bytes:
                log(
                    f"[DEST telegram] Sending {staging_file.name} "
                    f"({_human_size(size_bytes)}) to {conn.name}..."
                )
                file_bytes = await asyncio.to_thread(staging_file.read_bytes)
                resp = await client.post(
                    f"https://api.telegram.org/bot{bot_token}/sendDocument",
                    data={"chat_id": chat_id, "caption": caption[:1000]},
                    files={"document": (staging_file.name, file_bytes, "application/octet-stream")},
                )
                if resp.status_code >= 300:
                    raise RuntimeError(f"Telegram sendDocument failed (HTTP {resp.status_code})")
                log(f"[DEST telegram] Delivered document to {conn.name}")
                return f"Telegram: {conn.name}", f"telegram://{chat_id}/{staging_file.name}"

            log(
                f"[DEST telegram] File ({_human_size(size_bytes)}) exceeds {max_mb} MB limit; "
                "sending summary notice instead."
            )
            resp = await client.post(
                f"https://api.telegram.org/bot{bot_token}/sendMessage",
                json={
                    "chat_id": chat_id,
                    "text": f"{caption}\n(File omitted: exceeds {max_mb} MB Telegram attachment limit)",
                },
            )
            if resp.status_code >= 300:
                raise RuntimeError(f"Telegram sendMessage failed (HTTP {resp.status_code})")
            return f"Telegram summary: {conn.name}", f"telegram://{chat_id}/summary-only"

        if conn.provider == ConnectionProvider.discord:
            webhook_url = str(cfg.get("webhook_url") or cfg.get("url") or "").strip()
            if not webhook_url:
                raise ValueError(f"Discord connection '{conn.name}' missing webhook_url")
            if size_bytes <= max_bytes:
                log(f"[DEST discord] Uploading {staging_file.name} to {conn.name}...")
                file_bytes = await asyncio.to_thread(staging_file.read_bytes)
                resp = await client.post(
                    webhook_url,
                    data={"payload_json": json.dumps({"content": caption})},
                    files={"file": (staging_file.name, file_bytes, "application/octet-stream")},
                )
                if resp.status_code >= 300:
                    raise RuntimeError(f"Discord file upload failed (HTTP {resp.status_code})")
                return f"Discord: {conn.name}", f"discord://{conn.id}/{staging_file.name}"

            log(f"[DEST discord] File exceeds {max_mb} MB limit; sending summary notice.")
            resp = await client.post(
                webhook_url,
                json={"content": f"{caption}\n(File omitted: exceeds {max_mb} MB limit)"},
            )
            if resp.status_code >= 300:
                raise RuntimeError(f"Discord webhook failed (HTTP {resp.status_code})")
            return f"Discord summary: {conn.name}", f"discord://{conn.id}/summary-only"

        if conn.provider in (ConnectionProvider.generic_http, ConnectionProvider.hermes_webhook):
            url = str(cfg.get("webhook_url") or cfg.get("url") or cfg.get("base_url") or "").strip()
            if not url:
                raise ValueError(f"HTTP connection '{conn.name}' missing URL")
            headers: dict[str, str] = {}
            token = str(cfg.get("token") or cfg.get("api_key") or cfg.get("secret") or "").strip()
            if token:
                headers["Authorization"] = f"Bearer {token}"
            if size_bytes <= max_bytes:
                log(f"[DEST webhook] Uploading {staging_file.name} to {conn.name}...")
                file_bytes = await asyncio.to_thread(staging_file.read_bytes)
                resp = await client.post(
                    url,
                    headers=headers,
                    data={
                        "filename": staging_file.name,
                        "db_engine": db_engine,
                        "database_name": db_name,
                        "sha256": sha256_hex,
                        "size_bytes": str(size_bytes),
                    },
                    files={"file": (staging_file.name, file_bytes, "application/octet-stream")},
                )
            else:
                resp = await client.post(
                    url,
                    headers=headers,
                    json={
                        "event": "backup_completed",
                        "filename": staging_file.name,
                        "db_engine": db_engine,
                        "database_name": db_name,
                        "sha256": sha256_hex,
                        "size_bytes": size_bytes,
                        "file_attached": False,
                    },
                )
            if resp.status_code >= 400:
                raise RuntimeError(f"Webhook delivery failed (HTTP {resp.status_code})")
            return f"Webhook: {conn.name}", f"http://{conn.id}/{staging_file.name}"

    raise ValueError(
        f"Provider '{conn.provider.value}' cannot be used as a notifier_file destination"
    )


async def execute_db_backup_action(
    run_id: int,
    task_id: int | None,
    task_name: str,
    action_config: dict[str, Any],
    publish_line: Callable[[str], None],
) -> tuple[RunStatus, int, str]:
    """Run a full Database Backup workflow: dump -> checksum -> multi-destination -> retention -> catalog."""
    lines: list[str] = []

    raw_timeout = action_config.get("timeout_sec", 300)
    try:
        timeout_sec = max(5, min(int(raw_timeout), 3600))
    except (TypeError, ValueError):
        timeout_sec = 300

    source_conn_id_raw = action_config.get("source_connection_id")
    if not source_conn_id_raw:
        return RunStatus.failed, 1, "Database backup task requires 'source_connection_id'."
    source_conn_id = int(source_conn_id_raw)

    destinations = action_config.get("destinations")
    if not isinstance(destinations, list) or len(destinations) == 0:
        destinations = [{"type": "local", "path": ""}]

    # Collect every Vault connection ID needed across source, SSH, and destinations
    needed_ids: list[int] = [source_conn_id]
    if action_config.get("ssh_connection_id"):
        needed_ids.append(int(action_config["ssh_connection_id"]))
    for d in destinations:
        if isinstance(d, dict) and d.get("connection_id"):
            needed_ids.append(int(d["connection_id"]))

    # Also preload source DB's linked ssh_connection_id if present
    factory = get_session_factory()
    async with VaultExecutionContext(extra_connection_ids=needed_ids) as initial_ctx:
        src_entry = initial_ctx.connections.get(source_conn_id)
        if src_entry is None:
            return RunStatus.failed, 1, f"Database connection #{source_conn_id} not found in Vault."
        _src_conn, src_cfg = src_entry
        if src_cfg.get("ssh_connection_id"):
            needed_ids.append(int(src_cfg["ssh_connection_id"]))

    staging_dir = Path(tempfile.mkdtemp(prefix="ops_backup_stage_"))
    try:
        async with VaultExecutionContext(
            vault_bindings=action_config.get("vault_bindings"),
            env_vars=action_config.get("env_vars"),
            extra_connection_ids=needed_ids,
        ) as ctx:

            def log(msg: str) -> None:
                safe = ctx.redact(msg)
                lines.append(safe)
                publish_line(safe)

            src_entry = ctx.connections.get(source_conn_id)
            if src_entry is None:
                log(f"[ERROR] Database connection #{source_conn_id} not found in Vault.")
                return RunStatus.failed, 1, "\n".join(lines)

            src_conn, db_cfg = src_entry
            if src_conn.provider != ConnectionProvider.database:
                log(
                    f"[ERROR] Connection '{src_conn.name}' has provider "
                    f"'{src_conn.provider.value}', expected 'database'."
                )
                return RunStatus.failed, 1, "\n".join(lines)

            prefix = _sanitize_slug(
                str(action_config.get("filename_prefix") or task_name or src_conn.name),
                fallback="db-backup",
            )
            try:
                app_tz = ZoneInfo(get_settings().tz)
            except ZoneInfoNotFoundError:
                app_tz = timezone.utc
            stamp = datetime.now(app_tz).strftime("%Y%m%d_%H%M%S")
            base_filename = f"{prefix}_{stamp}"

            log(f"[BACKUP] Starting backup '{task_name}' using Vault source '{src_conn.name}'...")
            try:
                staging_file, engine, db_name = await _dump_database_to_staging(
                    ctx=ctx,
                    db_cfg=db_cfg,
                    action_config=action_config,
                    staging_dir=staging_dir,
                    base_filename=base_filename,
                    timeout_sec=float(timeout_sec),
                    log=log,
                )
            except asyncio.TimeoutError:
                log(f"[TIMEOUT] Database dump exceeded {timeout_sec}s limit and was terminated.")
                return RunStatus.timeout, -9, "\n".join(lines)
            except Exception as exc:
                log(f"[ERROR] Database dump failed: {exc}")
                return RunStatus.failed, 1, "\n".join(lines)

            if not staging_file.is_file() or staging_file.stat().st_size == 0:
                log("[ERROR] Dump produced an empty backup file (0 bytes).")
                return RunStatus.failed, 1, "\n".join(lines)

            size_bytes = staging_file.stat().st_size
            sha256_hex = await asyncio.to_thread(_compute_sha256, staging_file)
            log(
                f"[VERIFIED] Created {staging_file.name} "
                f"({_human_size(size_bytes)}, sha256={sha256_hex[:12]})"
            )

            keep_last_raw = action_config.get("retention_keep_last")
            max_days_raw = action_config.get("retention_max_days")
            keep_last = int(keep_last_raw) if keep_last_raw not in (None, "", 0, "0") else None
            max_days = int(max_days_raw) if max_days_raw not in (None, "", 0, "0") else None

            dest_errors: list[str] = []
            recorded_artifacts: list[BackupArtifact] = []
            pruned_local_paths: list[str] = []

            for idx, dest in enumerate(destinations, start=1):
                if not isinstance(dest, dict):
                    continue
                dtype = str(dest.get("type") or "local").strip().lower()
                try:
                    if dtype == "local":
                        backup_root = ensure_backup_dir()
                        raw_sub = str(dest.get("path") or "").strip()
                        if raw_sub:
                            candidate = Path(raw_sub)
                            target_dir = candidate if candidate.is_absolute() else (backup_root / raw_sub)
                        else:
                            target_dir = backup_root / prefix
                        target_dir.mkdir(parents=True, exist_ok=True)
                        final_path = target_dir / staging_file.name
                        await asyncio.to_thread(shutil.copy2, staging_file, final_path)
                        log(f"[DEST local #{idx}] Saved to {final_path}")
                        dest_label = str(target_dir)
                        storage_path = str(final_path.resolve())
                        pruned = await _apply_local_retention(
                            target_dir, prefix, keep_last, max_days, log
                        )
                        pruned_local_paths.extend(pruned)
                    elif dtype == "rclone":
                        dest_label, storage_path = await _deliver_rclone(
                            ctx, staging_file, dest, prefix, keep_last, max_days, float(timeout_sec), log
                        )
                    elif dtype == "sftp":
                        dest_label, storage_path = await _deliver_sftp(
                            ctx, staging_file, dest, prefix, keep_last, max_days, float(timeout_sec), log
                        )
                    elif dtype == "notifier_file":
                        dest_label, storage_path = await _deliver_notifier_file(
                            ctx,
                            staging_file,
                            dest,
                            engine,
                            db_name,
                            size_bytes,
                            sha256_hex,
                            float(timeout_sec),
                            log,
                        )
                    else:
                        raise ValueError(f"Unsupported backup destination type '{dtype}'")

                    recorded_artifacts.append(
                        BackupArtifact(
                            task_id=task_id,
                            task_run_id=run_id,
                            task_name=task_name,
                            db_engine=engine,
                            database_name=db_name,
                            filename=staging_file.name,
                            destination_type=dtype,
                            destination_label=dest_label,
                            storage_path=storage_path,
                            size_bytes=size_bytes,
                            sha256=sha256_hex,
                            status="available",
                            created_at=utcnow(),
                        )
                    )
                except asyncio.TimeoutError:
                    err_msg = f"Destination #{idx} ({dtype}) timed out after {timeout_sec}s"
                    log(f"[TIMEOUT] {err_msg}")
                    dest_errors.append(err_msg)
                except Exception as exc:
                    err_msg = f"Destination #{idx} ({dtype}) failed: {exc}"
                    log(f"[ERROR] {err_msg}")
                    dest_errors.append(err_msg)

            # Persist catalog rows & mark pruned local artifacts
            async with factory() as db:
                for art in recorded_artifacts:
                    db.add(art)
                if pruned_local_paths:
                    pruned_set = {str(Path(p).resolve()) for p in pruned_local_paths}
                    existing = (
                        await db.exec(
                            select(BackupArtifact).where(
                                BackupArtifact.destination_type == "local",
                                BackupArtifact.status == "available",
                            )
                        )
                    ).all()
                    for row in existing:
                        try:
                            if str(Path(row.storage_path).resolve()) in pruned_set:
                                row.status = "pruned"
                                db.add(row)
                        except OSError:
                            pass
                await db.commit()

            if dest_errors:
                log(
                    f"[BACKUP FINISHED WITH ERRORS] {len(recorded_artifacts)} succeeded, "
                    f"{len(dest_errors)} failed."
                )
                return RunStatus.failed, 1, "\n".join(lines)

            log(
                f"[BACKUP OK] Completed '{staging_file.name}' across "
                f"{len(recorded_artifacts)} destination(s)."
            )
            return RunStatus.success, 0, "\n".join(lines)
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)


def get_runtime_tools_status() -> RuntimeToolsResponse:
    """Inspect which backup & remote automation CLI binaries are present in this runtime."""
    checks = [
        ("pg_dump", "PostgreSQL database dumps"),
        ("mariadb-dump", "MariaDB / MySQL database dumps"),
        ("mysqldump", "MySQL database dumps"),
        ("sqlite3", "SQLite CLI (Python native atomic backup always available)"),
        ("rclone", "Cloud storage sync (Google Drive, OneDrive, S3/R2, etc.)"),
        ("rsync", "Incremental file transfer over SSH"),
        ("ssh", "Remote Linux/VPS command execution & SFTP/SCP"),
        ("sshpass", "SSH password authentication helper"),
    ]
    tools: list[RuntimeToolInfo] = []
    for binary, purpose in checks:
        found = shutil.which(binary)
        tools.append(
            RuntimeToolInfo(
                name=binary,
                available=bool(found),
                path=found,
                purpose=purpose,
            )
        )
    return RuntimeToolsResponse(
        backup_dir=str(resolve_backup_dir()),
        tools=tools,
    )


def get_task_templates() -> list[TaskTemplatePublic]:
    """Return curated, zero-hardcode automation starter templates editable in the Task Form UI."""
    return [
        TaskTemplatePublic(
            id="pg-backup-local-cloud",
            name="PostgreSQL Daily Backup (Local + Cloud)",
            category="database_backup",
            description=(
                "Dump any LAN or external PostgreSQL database with gzip compression, "
                "save locally and sync to Google Drive/OneDrive via rclone with 7-backup retention."
            ),
            action_type=ActionType.db_backup,
            action_config={
                "source_connection_id": None,
                "execution_mode": "direct",
                "compression": "gzip",
                "filename_prefix": "postgres-prod",
                "destinations": [
                    {"type": "local", "path": "postgres-prod"},
                    {"type": "rclone", "connection_id": None, "remote_path": "backups/postgres"},
                ],
                "retention_keep_last": 7,
                "retention_max_days": 30,
                "timeout_sec": 300,
            },
            trigger_type=TriggerType.cron,
            trigger_config={"cron_expr": "0 2 * * *"},
            recommended_providers=["database", "rclone_remote"],
        ),
        TaskTemplatePublic(
            id="mysql-backup-sftp",
            name="MySQL / MariaDB Backup to Remote SFTP",
            category="database_backup",
            description=(
                "Snapshot MySQL/MariaDB (--single-transaction), archive locally, "
                "and push off-site via SFTP/rsync over SSH with 14-day retention."
            ),
            action_type=ActionType.db_backup,
            action_config={
                "source_connection_id": None,
                "execution_mode": "direct",
                "compression": "gzip",
                "filename_prefix": "mysql-app",
                "destinations": [
                    {"type": "local", "path": "mysql-app"},
                    {
                        "type": "sftp",
                        "connection_id": None,
                        "remote_path": "/srv/backups/mysql",
                        "use_rsync": True,
                    },
                ],
                "retention_keep_last": 14,
                "retention_max_days": 30,
                "timeout_sec": 300,
            },
            trigger_type=TriggerType.cron,
            trigger_config={"cron_expr": "30 2 * * *"},
            recommended_providers=["database", "ssh"],
        ),
        TaskTemplatePublic(
            id="sqlite-backup-telegram",
            name="SQLite Atomic Snapshot + Telegram File",
            category="database_backup",
            description=(
                "Create a WAL-safe SQLite snapshot (local or remote via SSH), store in /backups, "
                "and send the compressed archive directly to Telegram."
            ),
            action_type=ActionType.db_backup,
            action_config={
                "source_connection_id": None,
                "execution_mode": "direct",
                "compression": "gzip",
                "filename_prefix": "sqlite-snap",
                "destinations": [
                    {"type": "local", "path": "sqlite"},
                    {"type": "notifier_file", "connection_id": None, "max_size_mb": 45},
                ],
                "retention_keep_last": 10,
                "retention_max_days": 14,
                "timeout_sec": 120,
            },
            trigger_type=TriggerType.cron,
            trigger_config={"cron_expr": "0 3 * * *"},
            recommended_providers=["database", "telegram"],
        ),
        TaskTemplatePublic(
            id="ssh-remote-ops",
            name="Remote VPS / Server Maintenance (SSH)",
            category="remote_ops",
            description=(
                "Run any maintenance script, docker check, or disk cleanup on an external Linux server "
                "using encrypted SSH credentials from the Vault."
            ),
            action_type=ActionType.ssh,
            action_config={
                "ssh_connection_id": None,
                "command": "hostname && uptime && df -h /",
                "cwd": "",
                "timeout_sec": 60,
                "vault_bindings": [],
                "env_vars": {},
            },
            trigger_type=TriggerType.manual,
            trigger_config={},
            recommended_providers=["ssh"],
        ),
        TaskTemplatePublic(
            id="shell-vault-secrets",
            name="Custom Automation Script + Vault Secrets",
            category="universal_script",
            description=(
                "Run any bash/python/rclone/curl automation with encrypted Vault credentials "
                "injected safely as environment variables and auto-redacted from logs."
            ),
            action_type=ActionType.shell,
            action_config={
                "command": (
                    "echo \"Starting custom job for $TARGET_ENV\"\n"
                    "# Bound Vault secrets are injected automatically as env vars (e.g. $MY_SECRET_KEY)\n"
                ),
                "cwd": "/app/scripts",
                "timeout_sec": 120,
                "vault_bindings": [],
                "env_vars": {"TARGET_ENV": "production"},
            },
            trigger_type=TriggerType.manual,
            trigger_config={},
            recommended_providers=["custom_secret", "rclone_remote"],
        ),
        TaskTemplatePublic(
            id="pipeline-backup-sync-notify",
            name="Multi-Step Pipeline: Backup -> Verify -> Webhook",
            category="pipeline",
            description=(
                "Chain multiple actions inside one scheduled task: dump database, run a custom "
                "verification or cleanup script, and call a webhook or restart a container."
            ),
            action_type=ActionType.pipeline,
            action_config={
                "timeout_sec": 600,
                "vault_bindings": [],
                "env_vars": {},
                "steps": [
                    {
                        "name": "Step 1: Backup Database",
                        "action_type": "db_backup",
                        "continue_on_error": False,
                        "action_config": {
                            "source_connection_id": None,
                            "execution_mode": "direct",
                            "compression": "gzip",
                            "filename_prefix": "pipeline-db",
                            "destinations": [{"type": "local", "path": "pipeline"}],
                            "retention_keep_last": 7,
                            "timeout_sec": 300,
                        },
                    },
                    {
                        "name": "Step 2: Disk & Backup Check",
                        "action_type": "shell",
                        "continue_on_error": False,
                        "action_config": {
                            "command": "ls -lh /backups/pipeline 2>/dev/null || df -h /",
                            "timeout_sec": 30,
                        },
                    },
                ],
            },
            trigger_type=TriggerType.cron,
            trigger_config={"cron_expr": "0 4 * * *"},
            recommended_providers=["database", "rclone_remote"],
        ),
    ]

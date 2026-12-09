# Ops Panel — Personal Server Command Center & Agentic Ops Panel

**Ops Panel** is a lightweight, self-hosted **modular monolith** web dashboard (PWA) for managing a Linux homelab or personal server. It combines live host telemetry, Docker container discovery and real-time log streaming, automatic port mapping, a zero-hardcode **Universal Dynamic Task Engine** (Shell, Guided Database Backups, SSH Remote, Multi-Step Pipelines, HTTP, Docker), GitHub webhook auto-deploy with Quick Issues, a **9-provider Fernet-encrypted Connections Vault** with real-time log redaction, a **Backup Artifacts Viewer**, and a scoped 3-tier **Hermes Agent API**.

---

## Key Features

- **Automatic Host & Device Discovery:** Automatically detects the running Linux host's hostname, hardware model, CPU model, OS/kernel, and active LAN IPv4 address (`LAN_IP=auto`). Default container/port links always target the host's LAN IP (`http://<host-lan-ip>:<port>`) even when Ops Panel is opened behind a reverse-proxy domain, and each service can be assigned a **Custom Domain / Website URL** directly from the UI (or via the `panel.url` Docker label).
- **Live Host Telemetry (SSE) & System Watchdog:** Streams CPU usage (total and per-core), RAM, root disk, load averages, CPU temperature (via `/host/sys/class/hwmon` and `/host/sys/class/thermal`), network RX/TX rates, and uptime every 2 seconds. A background watchdog monitors disk thresholds (`>= 85%`) and container crash/unhealthy transitions, dispatching alerts with the last 15 error log lines and firing `system_event` tasks.
- **Docker Auto-Discovery & Live Logs:** Connects safely through `tecnativa/docker-socket-proxy` (never mounting the Docker socket directly in the app container). Supports `panel.*` labels, UI service overrides, `Start` / `Stop` / `Restart`, masked environment variable inspection, and live SSE container log streaming with `ALL` / `WARN` / `ERROR` filters and search.
- **Manual LAN / External Monitors & Auto Port Map:** Monitor HTTP endpoints or TCP ports (on LAN or external servers) with custom intervals and downtime alerts, alongside a sorted Auto Port Map combining Docker exposed ports and host listening sockets.
- **Universal Dynamic Task Engine (6 Action Types + Starter Templates):** Create, edit, test-run (live SSE output), and execute:
  - **`shell`**: Bash/Python/CLI automation with mandatory `timeout_sec` (`SIGTERM` -> `SIGKILL`), multi-connection **Vault Secret Injection** (env vars + ephemeral `0600` key/config files), custom `env_vars`, and real-time `[REDACTED]` secret scrubbing.
  - **`db_backup`**: Guided multi-destination database backups for **PostgreSQL** (`pg_dump` via `PGPASSWORD` env), **MySQL / MariaDB** (`mariadb-dump`/`mysqldump` via `MYSQL_PWD` env), and **SQLite** (atomic WAL-safe `sqlite3.backup()` locally or remote via SSH), with `.gz` compression, SHA-256 verification, multi-destination delivery (**Local/NAS `/backups`**, **Cloud via `rclone`**, **Remote SFTP/`rsync`**, and **Telegram/Discord/Webhook file delivery**), and automated **Retention Policies** (`keep_last` / `max_days`).
  - **`ssh`**: Remote Linux/VPS command execution over OpenSSH with encrypted key or `sshpass -e` credentials, mandatory timeout, and redacted live streaming.
  - **`pipeline`**: Chain up to 20 sequential steps (`db_backup` -> `shell` -> `ssh` -> `http` -> `docker`) under a single trigger with shared Vault bindings, total timeout budget, and per-step `continue_on_error`.
  - **`http`**: Generic REST/webhook requests with `{{vault.token}}`, `{{vault.<id>.<key>}}`, and `{{env.KEY}}` template substitution.
  - **`docker`**: Start, stop, or restart discovered Docker containers.
- **Backup Artifacts Viewer:** Catalogs every database backup in SQLite (`backup_artifacts`), displays bundled runtime CLI availability (`pg_dump`, `mariadb-dump`, `sqlite3`, `rclone`, `rsync`, `ssh`, `sshpass`), and offers destination filters, SHA-256 display, safe **Download** (local archives), and **Delete**.
- **GitHub Automation (Mini Git-Ops):** HMAC-SHA256 verified webhooks (`X-Hub-Signature-256`), commit sync status (`Behind N commits`), 1-click `Pull & Rebuild`, combined **Deploys & Webhooks** + **GitHub Actions CI** activity panel, self-rebuild safe log handoff, and **Quick GitHub Issues**.
- **Universal Fernet Connections Vault (9 Providers):** Encrypts credentials at rest in SQLite (`Fernet`) for `database`, `ssh`, `rclone_remote`, `custom_secret`, `telegram`, `discord`, `github`, `hermes_webhook`, and `generic_http` — complete with live **Test Connection** probes, strict masking in GET responses, and safe partial updates.
- **Hermes Agent 3-Tier API (`/api/agent/*`):** Token-efficient overview and scoped `X-API-Key` permissions (`read`, `run_task`, `docker_control`, `github_sync`, `manage_issues`) with a **Tier 3 Approval Queue** (`202 Accepted`) for sensitive actions and a dedicated `/api/agent/openapi.json` schema. Zero arbitrary shell execution endpoints.
- **In-App Bilingual Docs (`ID` / `EN`), URL Routing & PWA:** Built-in interactive documentation (`/docs`) with runtime flows and use cases, preserved routes/drawers across reloads, live cross-tab SSE synchronization, and smooth auto-reload after self-rebuilds.

---

## Architecture & Runtime Flows

Ops Panel intentionally avoids external database or queue sprawl — everything runs in **two containers**:

1. **`ops-panel` (Application Container):** Multi-stage build (Node 20 builds the React + Vite TypeScript PWA -> Python 3.12 slim runs FastAPI + Uvicorn serving `/api/*`, `/api/agent/*`, `/api/hooks/*`, and the SPA bundle). Bundles lightweight operational CLI clients (`git`, `curl`, `openssh-client`, `sshpass`, `postgresql-client`, `default-mysql-client`, `sqlite3`, `rclone`, `rsync`, `gzip`). Runs with `network_mode: host` to inspect host ports and reach LAN or external targets, with read-only `/proc:/host/proc:ro` and `/sys:/host/sys:ro` mounts plus persistent `./data:/data`, `./backups:/backups`, and `./scripts:/app/scripts`.
2. **`docker-socket-proxy` (Security Boundary):** `tecnativa/docker-socket-proxy` bound strictly to `127.0.0.1:2375` with `CONTAINERS=1`, `INFO=1`, `EVENTS=1`, `POST=1` and dangerous APIs disabled (`IMAGES=0`, `EXEC=0`, `SWARM=0`, `SECRETS=0`, `SYSTEM=0`, `AUTH=0`).
3. **Persistence:** Single SQLite database in WAL mode (`./data/panel.db`) with foreign keys enabled (tables: `users`, `api_keys`, `connections`, `monitors`, `tasks`, `github_repos`, `task_runs`, `approval_requests`, `service_configs`, `backup_artifacts`). Docker logs are streamed on demand via SSE and never stored in SQLite; task audit logs store at most the last 10 KB (`output_tail`).

### Background Loops & Real-Time Streams

| Loop / Stream | Cadence | Runtime Behavior |
|---|---|---|
| **Host Telemetry SSE** (`/api/system/metrics/stream`) | Every 2s (when Overview open) | Collects CPU/RAM/Disk/Temp/Net via `psutil` (`HOST_PROC=/host/proc`, `HOST_SYS=/host/sys`). |
| **Global Automation Events SSE** (`/api/task-runs/events`) | Real-time push | Pushes `run_started`, `run_updated`, `run_finished`, and `github_webhook` frames across tabs; triggers rebuild detection on reconnect. |
| **Run Reconciler** | APScheduler every 3s | Consumes `./data/deploy-logs/run-<id>.{log,meta}` handoffs after host deploys/self-rebuilds and recovers orphaned runs. |
| **LAN Monitor Runner** | APScheduler every 10s | Probes due HTTP/TCP monitors by `interval_sec`, updates latency, and sends alerts on `UP -> DOWN` transitions. |
| **System Watchdog** | APScheduler every 30s | Alerts on root disk `>= 85%` (30m cooldown) or container crash/unhealthy transition with 15 error lines; triggers matching `system_event` tasks. |
| **GitHub Background Sync** | APScheduler every 7m | Refreshes remote HEAD SHA, `behind_count`, and latest Actions workflow status. |
| **Dynamic Cron Jobs** | Instant Hot-Reload (`TZ`) | Creating, editing, toggling, or deleting a `cron` task immediately updates APScheduler in-memory without restarting the container. |

### Per-Feature Runtime Flows

1. **Dynamic Task Execution & Vault Secret Injection:**
   `Trigger (Manual / Cron / Webhook Token / System Event / Allowlisted Hermes Agent)` -> create `task_runs (running)` -> open `VaultExecutionContext` (decrypt bound Vault connections -> create `0700` temp dir -> write `0600` SSH key / `rclone.conf` files -> inject env vars + custom `env_vars`) -> execute action with mandatory `timeout_sec` (`SIGTERM` -> `SIGKILL`) -> scrub every stdout/stderr line through `redact_secrets()` (`[REDACTED]`) -> stream live SSE + persist trailing 10 KB -> wipe temp dir in `finally` -> dispatch notifications (`fail_only` / `always`) with last 15 error lines.
2. **Database Backup (`db_backup`) End-to-End Flow:**
   `Resolve Vault DB (+ optional SSH)` -> `Dump (Direct CLI or Remote SSH stream)` using env-only credentials (`PGPASSWORD` / `MYSQL_PWD`) or atomic WAL-safe `sqlite3.backup()` -> `Stream gzip compression + compute SHA-256` -> `Deliver to 1..N Destinations (Local /backups, rclone Cloud, Remote SFTP/rsync, Telegram/Discord/Webhook file)` -> `Enforce Retention Policy (keep_last / max_days)` across local & remote targets -> `Record in backup_artifacts` for Download/Delete in UI.
3. **GitHub Webhook Auto-Deploy & Self-Rebuild:**
   `GitHub Push` -> `POST /api/hooks/github/{repo_id}` -> verify `X-Hub-Signature-256` (`hmac.compare_digest`) -> match branch -> execute priority (`1. Deploy Task` -> `2. Local Path git pull + restart` -> `3. Linked Container restart`) -> `deploy_project.sh` invokes loopback SSH forced-command `host_deploy_gate.sh` (SIGHUP-proof for self-rebuilds) -> write logs & `head_sha` to `./data/deploy-logs/` -> `reconcile_runs` updates run status, SHA, and `behind_count=0`.
4. **Hermes Agent 3-Tier Safety Flow:**
   `X-API-Key (SHA-256 verified)` -> check granular scope (`read`, `run_task`, `docker_control`, `github_sync`, `manage_issues`) -> allowlisted `allow_agent=true` task with `requires_approval=false` runs immediately; `requires_approval=true` or container `stop` returns `202 Accepted` + queues `approval_requests` + notifies Telegram/Discord -> owner clicks **Approve & Execute** in UI to launch execution.

---

## Prerequisites

- **OS:** Linux host (Ubuntu, Debian, Raspberry Pi OS, etc.)
- **Docker Engine** and **Docker Compose v2** (`docker compose version`)
- **Python 3** (or `openssl`) on the host to generate encryption keys for `.env`
- *(Optional)* **OpenSSH Server** on the Linux host if you want GitHub webhooks or Dynamic Tasks to trigger host-side `git pull && docker compose up -d --build` via the restricted SSH deploy gate

---

## Installation & Setup

### 1. Clone the Repository

```bash
git clone https://github.com/<your-username>/ops-panel.git
cd ops-panel
```

### 2. Create and Configure `.env`

```bash
cp .env.example .env
```

Generate strong random values for `VAULT_MASTER_KEY` (valid Fernet base64 key) and `SESSION_SECRET` (64-character hex string):

```bash
# Generate VAULT_MASTER_KEY (uses Python stdlib only):
python3 -c "import base64, os; print('VAULT_MASTER_KEY=' + base64.urlsafe_b64encode(os.urandom(32)).decode())"

# Generate SESSION_SECRET:
python3 -c "import secrets; print('SESSION_SECRET=' + secrets.token_hex(32))"
```

Fill in `VAULT_MASTER_KEY`, `SESSION_SECRET`, `ADMIN_USERNAME`, and `ADMIN_PASSWORD` in `.env`.

> **Important:** Back up `VAULT_MASTER_KEY` safely. Changing it later makes previously encrypted entries in Connections Vault and GitHub webhook secrets unreadable until re-saved.

### 3. Build and Start the Containers

```bash
docker compose up -d --build
```

Verify both containers are running and healthy:

```bash
docker compose ps
curl -s http://127.0.0.1:8090/api/health
```

### 4. Sign In

Open the dashboard from any browser on your network:

```text
http://<your-server-ip>:8090
```

Sign in with the `ADMIN_USERNAME` and `ADMIN_PASSWORD` configured in `.env`. On first startup, Ops Panel bootstraps the owner account into SQLite (Argon2id hash). Change your password anytime from **Connections & Access -> Owner Account**.

---

## Environment Variables Reference (`.env`)

| Variable | Required | Default | Description |
|---|---|---|---|
| `TZ` | No | `UTC` | Container and cron scheduler timezone (e.g., `Asia/Jakarta`). |
| `PANEL_PORT` | No | `8090` | HTTP port Ops Panel listens on (`network_mode: host`). |
| `LAN_IP` | No | `auto` | Auto-detects the host's active LAN IPv4 address (ignores loopback & Docker bridges). Override with a fixed IP/hostname if needed. |
| `DOCKER_HOST` | No | `tcp://127.0.0.1:2375` | Endpoint of the `docker-socket-proxy` sidecar. |
| `HOST_PROC` | No | `/host/proc` | Read-only bind mount of host `/proc` used by `psutil.PROCFS_PATH`. |
| `HOST_SYS` | No | `/host/sys` | Read-only bind mount of host `/sys` used for CPU thermal sensors and hardware model detection. |
| `DATABASE_URL` | No | `sqlite+aiosqlite:////data/panel.db` | Async SQLite database path inside the container (persisted to `./data/panel.db`). |
| `BACKUP_DIR` | No | `/backups` | Root directory for local database backups inside the container (persisted to `./backups` on host). |
| `VAULT_MASTER_KEY` | **Yes** | — | Fernet key (32-byte URL-safe base64) encrypting Connections Vault and GitHub webhook secrets. |
| `SESSION_SECRET` | **Yes** | — | 64-character random hex secret signing `HttpOnly` session cookies. |
| `ADMIN_USERNAME` | **Yes** | `admin` | Initial owner username created on first boot when `users` is empty. |
| `ADMIN_PASSWORD` | **Yes** | — | Initial owner password (minimum 8 characters recommended). |
| `HOST_DEPLOY_USER` | No | *(empty)* | Linux username on the Docker host authorized for `scripts/host_deploy_gate.sh` via loopback SSH. |
| `COOKIE_SECURE` | No | `false` | Set `true` **only** when serving Ops Panel exclusively over HTTPS. Keep `false` for plain HTTP LAN access. |
| `SESSION_MAX_AGE_SECONDS` | No | `604800` | Session cookie lifetime in seconds (`604800` = 7 days). |
| `DISK_ALERT_THRESHOLD_PCT` | No | `85` | Root disk usage threshold triggering watchdog alerts and `disk_high` system event tasks. |
| `GITHUB_SYNC_INTERVAL_MIN` | No | `7` | Background GitHub commit/Actions sync interval in minutes (minimum 5). |

---

## Practical Use Cases & Recipes

### 1. External / LAN PostgreSQL Backup -> Local + Google Drive (7-Copy Retention)
1. **Connections & Access -> Add Connection (`database`):** Select `PostgreSQL`, enter host/IP/domain, port `5432`, DB name, user, and password, then click **Test Connection**.
2. **Connections & Access -> Add Connection (`rclone_remote`):** Run `rclone config show gdrive` on your machine, paste the `[gdrive]` block, set Remote Name `gdrive`, and click **Test Connection**.
3. **Automations -> New Task:** Click the **PostgreSQL Daily Backup (Local + Cloud)** starter template, bind both Vault entries, set **Keep Last = 7** and **Max Days = 30**, Cron `0 2 * * *`, and verify with **Test Run**.

### 2. MySQL / MariaDB Backup -> Local + Remote SFTP Server (`rsync`)
1. Add a `database` (`mysql` or `mariadb`) connection and an `ssh` connection for your secondary backup server/NAS in **Connections Vault**.
2. Create a `db_backup` task with Destination #1 `local` and Destination #2 `sftp` (check **Prefer rsync over SSH**), plus retention rules.

### 3. Atomic SQLite Snapshot -> Local + Telegram File Delivery
1. Add a `database` (`sqlite`) connection pointing to `/data/panel.db` (or any remote path paired with an `ssh` connection).
2. Create a `db_backup` task with `gzip` compression, Destination #1 `local`, and Destination #2 `notifier_file` pointing to your `telegram` Vault connection (auto-sends `.db.gz` via `sendDocument` up to 45 MB).

### 4. Firewalled / Private Database Backup via SSH
- If a VPS database only listens on `127.0.0.1`, link an `ssh` Vault connection inside the `database` Vault entry and set **Execution Mode = Run dump remotely via SSH host**. Ops Panel executes the dump remotely and streams the archive back over SSH without opening public DB ports.

### 5. Universal Custom Automation Script with Encrypted Vault Secrets
1. Add a `custom_secret` Vault entry containing arbitrary `KEY=VALUE` secrets (e.g., Cloudflare API tokens, S3 keys, custom webhook tokens) and optionally an `rclone_remote` entry.
2. Create a `shell` task, click **Attach Vault Connection**, and reference `$YOUR_KEY` or `$RCLONE_CONFIG` inside your script. Every secret value is injected at runtime and scrubbed as `[REDACTED]` in SSE logs and SQLite audit history.

### 6. Multi-Step Automation Pipeline (`pipeline`)
- Combine up to 20 actions in one scheduled task — for example: **Step 1 (`db_backup`)** dump production database -> **Step 2 (`shell`)** verify/cleanup artifacts -> **Step 3 (`http` or `docker`)** notify an external API or restart a worker container.

### 7. Optional: Host Auto-Rebuild Setup (GitHub Webhook -> `docker compose up -d --build`)

Because `ops-panel` runs inside an isolated container without direct access to `/var/run/docker.sock` (`IMAGES=0`, `EXEC=0`), rebuilding Docker Compose projects on the host (including **self-rebuilding `ops-panel` itself**) works through a **restricted loopback SSH forced-command gate**:

- **`scripts/deploy_project.sh`** (runs inside `ops-panel`): Connects to `127.0.0.1` via SSH and passes `<project_folder> [branch] [--dry-run] [--run-id=<id>]`.
- **`scripts/host_deploy_gate.sh`** (runs on the Linux host): Strictly validates arguments, runs `git fetch` + `git pull --ff-only` + `docker compose up -d --build`, traps `SIGHUP`/`SIGPIPE` for safe self-rebuilds, and writes full logs + `head_sha` to `./data/deploy-logs/`.

```bash
# 1. Generate a dedicated deploy key pair on the host
ssh-keygen -t ed25519 -N "" -C "ops-panel-deploy" -f ./secrets/ops_deploy_key
chmod 600 ./secrets/ops_deploy_key
ssh-keyscan -H 127.0.0.1 > ./secrets/ops_known_hosts
chmod 644 ./secrets/ops_known_hosts
chmod +x scripts/deploy_project.sh scripts/host_deploy_gate.sh
```

Add the public key (`./secrets/ops_deploy_key.pub`) to `~/.ssh/authorized_keys` with a forced-command restriction:

```text
from="127.0.0.1,::1",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty,command="/path/to/ops-panel/scripts/host_deploy_gate.sh" ssh-ed25519 AAAA... ops-panel-deploy
```

Set `HOST_DEPLOY_USER=<your-linux-user>` in `.env`, recreate the container (`docker compose up -d`), create a `shell` Deploy Task (`sh /app/scripts/deploy_project.sh <project_folder> <branch>`, timeout `300`–`600`), and attach it to your GitHub Repo in **Automations**.

---

## Navigation & UI Overview

1. **Overview (`/overview`):** Incident status banner, live SSE host telemetry hero card, active services with quick Drawer access, Tier 3 Pending Approvals, GitHub Sync alerts, and Recent Activity.
2. **Services & Ports (`/services`):** Auto-discovered Docker containers (with Custom Domain / Display Name / Group overrides and Slide-Over Container Drawer for Live Logs, Controls & Git Sync, and Masked Env), Manual HTTP/TCP Monitors, and sorted Auto Port Map.
3. **Automations (`/automations`):** Dynamic Task Engine (6 action types + Starter Templates + Test Run live console), **Backup Artifacts Viewer** (with Runtime CLI tool badges, Download, and Delete), GitHub Repos & Actions (Deploys/Webhooks + CI + Quick Issues), and live-synced Execution Audit Log.
4. **Connections & Access (`/connections`):** Tier 3 Approval Queue, 9-provider Fernet Connections Vault (with live Test Connection), Hermes Scoped API Keys (`/api/agent/openapi.json`), and Owner Account password settings.
5. **Docs (`/docs`):** Complete bilingual (`ID` / `EN`) in-app field guide, runtime flow diagrams, and practical use cases.
6. **Command Palette (`Ctrl + K` / `Cmd + K`) & PWA:** Instant jump to logs, websites, tasks, ports, docs, or language switch; installable as a desktop/mobile PWA.

---

## Optional Docker Labels

Attach labels to any container's `docker-compose.yml` to customize discovery (UI overrides in SQLite take precedence):

```yaml
labels:
  panel.name: "Ollama LLM"
  panel.group: "AI"
  panel.url: "https://ollama.example.com"
  panel.health_url: "http://127.0.0.1:11434/api/tags"
  panel.github_repo: "owner/repo"
  panel.ignore: "false"
```

---

## Troubleshooting

- **DB backup reports missing `pg_dump` / `mariadb-dump` / `rclone`:** Rebuild the container (`docker compose up -d --build`) so the updated `Dockerfile` CLI packages are installed, then check the **Runtime CLI Tools** strip under **Automations -> Backup Artifacts**.
- **Docker containers not showing ("Docker proxy unreachable"):** Ensure `ops-docker-proxy` is running (`docker compose ps`) and `DOCKER_HOST=tcp://127.0.0.1:2375` matches `docker-compose.yml`.
- **`rclone_remote` Test Connection fails (`does not contain section header`):** Ensure the **Remote Name** field matches the exact `[section]` header inside your pasted `rclone.conf` (without a trailing `:`).
- **GitHub webhook triggers restart instead of rebuild:** Edit the repository card under **Automations** and attach your shell **Deploy Task**.
- **Large DB backup or Docker build hits `TIMEOUT`:** Edit the task and increase **Mandatory Timeout (seconds)** to `300`–`1800` (max `3600`).
- **Login cookie not sticking over plain HTTP:** Set `COOKIE_SECURE=false` in `.env` for plain HTTP LAN access.

---

## Local Development & Verification

```bash
# Backend lint & unit tests
cd backend
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/ruff check app tests
.venv/bin/pytest -v

# Frontend TypeScript check & production build
cd frontend
npm install
npx tsc --noEmit
npm run build
```

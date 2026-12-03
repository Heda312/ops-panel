# Ops Panel — Personal Server Command Center & Agentic Ops Panel

**Ops Panel** is a lightweight, self-hosted **modular monolith** web dashboard (PWA) for managing a Linux homelab or personal server. It combines live host telemetry, Docker container discovery and real-time log streaming, automatic port mapping, a zero-hardcode dynamic task engine, GitHub webhook auto-deploy with Quick Issues, a Fernet-encrypted Connections Vault, and a scoped 3-tier **Hermes Agent API**.

---

## Key Features

- **Automatic Host & Device Discovery:** Automatically detects the running Linux host's hostname, hardware model, CPU model, OS/kernel, and active LAN IPv4 address (`LAN_IP=auto`). Default container/port links always target the host's LAN IP (`http://<host-lan-ip>:<port>`) even when Ops Panel is opened behind a reverse-proxy domain, and each service can be assigned a **Custom Domain / Website URL** directly from the UI (or via the `panel.url` Docker label).
- **Live Host Telemetry (SSE):** Streams CPU usage (total and per-core), RAM, root disk, load averages, CPU temperature (via `/host/sys/class/hwmon` and `/host/sys/class/thermal`), network RX/TX rates, and uptime every 2 seconds.
- **Docker Auto-Discovery & Live Logs:** Connects safely through `tecnativa/docker-socket-proxy` (never mounting the Docker socket directly in the app container). Supports `panel.*` labels, `Start` / `Stop` / `Restart`, masked environment variable inspection, and live SSE container log streaming with `ALL` / `WARN` / `ERROR` filters and search.
- **Manual LAN Monitors & Auto Port Map:** Monitor HTTP endpoints or TCP ports with custom intervals and downtime notifications, alongside a sorted Auto Port Map combining Docker exposed ports and host listening sockets.
- **Dynamic Task Engine (Hot-Reload):** Create, edit, test-run (live SSE output), and run `shell` (with mandatory `timeout_sec` and `SIGTERM` -> `SIGKILL`), `http` (with Vault secret injection), and `docker` tasks triggered manually, by hot-reloaded `cron`, inbound webhook tokens, or system events (`disk_high`, `container_down`).
- **GitHub Automation (Mini Git-Ops):** HMAC-SHA256 verified webhooks (`X-Hub-Signature-256`), commit sync status (`Behind N commits`), 1-click `Pull & Rebuild`, combined **Deploys & Webhooks** + **GitHub Actions CI** activity panel, self-rebuild safe log handoff, and **Quick GitHub Issues**.
- **Fernet Connections Vault:** Encrypts credentials (GitHub PAT, Telegram bot, Discord webhook, Hermes webhook, generic HTTP) at rest in SQLite using `Fernet`, with live **Test Connection** probes and full Edit support.
- **Hermes Agent 3-Tier API (`/api/agent/*`):** Token-efficient overview and scoped `X-API-Key` permissions (`read`, `run_task`, `docker_control`, `github_sync`, `manage_issues`) with a **Tier 3 Approval Queue** (`202 Accepted`) for sensitive actions and a dedicated `/api/agent/openapi.json` schema. Zero arbitrary shell execution endpoints.
- **URL Routing & PWA:** Preserves your active page, filters, selected repository, and open Container Drawer across browser reloads, auto-refreshes live on background events, and automatically reloads smoothly on the same page after a self-rebuild.

---

## Architecture

Ops Panel intentionally avoids external database or queue sprawl — everything runs in **two containers**:

1. **`ops-panel` (Application Container):** Multi-stage build (Node 20 builds the React + Vite TypeScript PWA -> Python 3.12 slim runs FastAPI + Uvicorn serving `/api/*`, `/api/agent/*`, `/api/hooks/*`, and the SPA bundle). Runs with `network_mode: host` to inspect host ports and reach local LAN targets, with read-only `/proc:/host/proc:ro` and `/sys:/host/sys:ro` mounts for accurate host telemetry.
2. **`docker-socket-proxy` (Security Boundary):** `tecnativa/docker-socket-proxy` bound strictly to `127.0.0.1:2375` with `CONTAINERS=1`, `INFO=1`, `EVENTS=1`, `POST=1` and dangerous APIs disabled (`IMAGES=0`, `EXEC=0`, `SWARM=0`, `SECRETS=0`, `SYSTEM=0`, `AUTH=0`).
3. **Persistence:** Single SQLite database in WAL mode (`./data/panel.db`) with foreign keys enabled. Docker logs are streamed on demand via SSE and are never stored in SQLite; task audit logs store at most the last 10 KB (`output_tail`).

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

Copy the template file:

```bash
cp .env.example .env
```

Generate strong random values for `VAULT_MASTER_KEY` (valid Fernet base64 key) and `SESSION_SECRET` (64-character hex string):

```bash
# Generate VAULT_MASTER_KEY (if cryptography is installed on host):
python3 -c "from cryptography.fernet import Fernet; print('VAULT_MASTER_KEY=' + Fernet.generate_key().decode())"

# Alternative without Python cryptography package (uses stdlib only):
python3 -c "import base64, os; print('VAULT_MASTER_KEY=' + base64.urlsafe_b64encode(os.urandom(32)).decode())"

# Generate SESSION_SECRET:
python3 -c "import secrets; print('SESSION_SECRET=' + secrets.token_hex(32))"
```

Open `.env` and fill in `VAULT_MASTER_KEY`, `SESSION_SECRET`, `ADMIN_USERNAME`, and `ADMIN_PASSWORD`.

> **Important:** Keep `VAULT_MASTER_KEY` backed up safely. Changing it later will make previously encrypted entries in Connections Vault and GitHub webhook secrets unreadable until re-saved.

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

Sign in with the `ADMIN_USERNAME` and `ADMIN_PASSWORD` you configured in `.env`. On first startup, Ops Panel bootstraps the owner account into SQLite (hashed with Argon2id). You can change your password anytime from **Connections & Access -> Owner Account**.

---

## Environment Variables Reference (`.env`)

| Variable | Required | Default | Description |
|---|---|---|---|
| `TZ` | No | `UTC` | Container and cron scheduler timezone (e.g., `Asia/Jakarta`, `Europe/London`, `America/New_York`). |
| `PANEL_PORT` | No | `8090` | HTTP port Ops Panel listens on (`network_mode: host`). |
| `LAN_IP` | No | `auto` | Set to `auto` to automatically detect the host's active LAN IPv4 address (ignores loopback and Docker bridge interfaces). Override with a fixed IP/hostname if needed. |
| `DOCKER_HOST` | No | `tcp://127.0.0.1:2375` | Endpoint of the `docker-socket-proxy` sidecar. |
| `HOST_PROC` | No | `/host/proc` | Read-only bind mount of host `/proc` used by `psutil.PROCFS_PATH`. |
| `HOST_SYS` | No | `/host/sys` | Read-only bind mount of host `/sys` used for CPU thermal sensors and hardware model detection. |
| `DATABASE_URL` | No | `sqlite+aiosqlite:////data/panel.db` | Async SQLite database path inside the container (persisted to `./data/panel.db`). |
| `VAULT_MASTER_KEY` | **Yes** | — | Fernet key (32-byte URL-safe base64) used to encrypt Connections Vault secrets and GitHub webhook secrets. |
| `SESSION_SECRET` | **Yes** | — | 64-character random hex secret used to sign `HttpOnly` session cookies. |
| `ADMIN_USERNAME` | **Yes** | `admin` | Initial owner username created on first boot when the database has no users. |
| `ADMIN_PASSWORD` | **Yes** | — | Initial owner password (minimum 8 characters recommended). |
| `HOST_DEPLOY_USER` | No | *(empty)* | Linux username on the Docker host used by `scripts/deploy_project.sh` when invoking the restricted host SSH deploy gate. |
| `COOKIE_SECURE` | No | `false` | Set to `true` **only** if serving Ops Panel strictly over HTTPS (e.g., behind a TLS reverse proxy like Traefik, Caddy, or Nginx). Keep `false` for plain HTTP LAN access. |
| `SESSION_MAX_AGE_SECONDS` | No | `604800` | Session cookie lifetime in seconds (`604800` = 7 days). |
| `DISK_ALERT_THRESHOLD_PCT` | No | `85` | Root disk usage percentage threshold that triggers watchdog alerts and `disk_high` system event tasks. |
| `GITHUB_SYNC_INTERVAL_MIN` | No | `7` | Background GitHub commit/Actions sync interval in minutes (minimum 5). |

---

## Optional: Host Auto-Rebuild Setup (GitHub Webhook -> `docker compose up -d --build`)

Because `ops-panel` runs inside an isolated container without direct access to `/var/run/docker.sock` (`IMAGES=0`, `EXEC=0`), rebuilding Docker Compose projects on the host (including **self-rebuilding `ops-panel` itself**) works through a **restricted loopback SSH forced-command gate**:

- **`scripts/deploy_project.sh`** (runs inside `ops-panel` container): Connects to `127.0.0.1` over SSH using a dedicated key and passes `<project_folder> [branch] [--dry-run] [--run-id=<id>]`.
- **`scripts/host_deploy_gate.sh`** (runs on the Linux host as your non-root Docker user): Strictly validates arguments, runs `git fetch` + `git pull --ff-only` + `docker compose up -d --build` inside `<parent-of-ops-panel>/<project_folder>`, ignores `SIGHUP`/`SIGPIPE` so self-rebuilds of `ops-panel` finish cleanly without interruption, and writes complete terminal logs + exit metadata to `./data/deploy-logs/` so Ops Panel automatically reconciles final status and logs after container restart.

### Step 1: Generate a Dedicated Deploy Key Pair on the Host

```bash
ssh-keygen -t ed25519 -N "" -C "ops-panel-deploy" -f ./secrets/ops_deploy_key
chmod 600 ./secrets/ops_deploy_key
ssh-keyscan -H 127.0.0.1 > ./secrets/ops_known_hosts
chmod 644 ./secrets/ops_known_hosts
```

*(Alternatively, if you store your deploy key elsewhere such as `~/.ssh/`, create a gitignored `docker-compose.override.yml` mounting your key to `/run/secrets/ops_deploy_key:ro` and known_hosts to `/run/secrets/ops_known_hosts:ro`.)*

### Step 2: Restrict the Key in `~/.ssh/authorized_keys`

Add the generated public key (`./secrets/ops_deploy_key.pub`) to your host user's `~/.ssh/authorized_keys` prefixed with a forced-command restriction (replace `/path/to/ops-panel` with your actual path):

```text
from="127.0.0.1,::1",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty,command="/path/to/ops-panel/scripts/host_deploy_gate.sh" ssh-ed25519 AAAA... ops-panel-deploy
```

Make sure the script is executable:

```bash
chmod +x scripts/deploy_project.sh scripts/host_deploy_gate.sh
```

### Step 3: Set `HOST_DEPLOY_USER` in `.env` and Restart

Set `HOST_DEPLOY_USER` to the Linux host username whose `authorized_keys` you configured (must belong to the `docker` group), then recreate the container:

```bash
# In .env:
HOST_DEPLOY_USER=your-linux-user

docker compose up -d
```

### Step 4: Create a Deploy Task & Link It to Your GitHub Repository

1. Go to **Automations -> New Task**:
   - **Action Type:** `shell`
   - **Shell Command:** `sh /app/scripts/deploy_project.sh <project_folder> <branch>` (for example, `sh /app/scripts/deploy_project.sh ops-panel main`)
   - **Mandatory Timeout (seconds):** Set to `300` (5 minutes) or higher so multi-stage Docker builds do not time out.
   - **Trigger Type:** `manual` (GitHub webhooks will invoke it via `deploy_task_id`, and you can also click **Run Now** or **Test Run** anytime).
   - Click **Test Run** with `--dry-run` first (`sh /app/scripts/deploy_project.sh <project_folder> <branch> --dry-run`) to confirm SSH connectivity and git fetch!
2. Go to **Connections & Access -> Add Connection** and add a **GitHub** Personal Access Token (`github`).
3. Go to **Automations -> Add Repo** (or click **Edit** on an existing repo):
   - **Repository:** `owner/repo`
   - **Branch:** target branch (e.g., `main` or `master`)
   - **GitHub Vault Connection:** select your GitHub PAT
   - **Linked Container:** select the Docker container name
   - **Deploy Task:** select the Deploy Task you created in step 1 (if left empty, webhooks will only restart the container without pulling or rebuilding!)
   - **Webhook HMAC Secret:** enter a strong shared secret
4. Click **Copy Webhook URL** on the repo card, then in GitHub open **Repository Settings -> Webhooks -> Add webhook**:
   - **Payload URL:** `<public-or-tunnel-url>/api/hooks/github/<repo_id>`
   - **Content type:** `application/json`
   - **Secret:** the exact same Webhook HMAC Secret
   - **Events:** Just the `push` event

Every push to the target branch is verified via constant-time HMAC-SHA256 (`X-Hub-Signature-256`), triggers the linked Deploy Task, updates **Deploys & Webhooks** live, streams output in **Execution Audit Log**, and captures full logs even when rebuilding `ops-panel` itself.

---

## Using Ops Panel

### 1. Overview (`/overview`)
- Displays an incident status banner (calm green when all containers and monitors are healthy, coral alert banner when any container or monitor has an issue).
- **Host Hero Card:** Automatically shows your host's hostname, detected LAN IP, hardware model, CPU model, kernel/architecture, uptime, load averages, CPU temperature, RX/TX bandwidth, and segmented voxel bars for CPU, RAM, and Disk.
- **Active Services:** Quick view of discovered containers with status badges, `Behind N` commit badges, direct port links, and click-to-open **Container Drawer**.
- **Right Column:** Tier 3 Pending Approvals (with instant Approve/Reject), GitHub Sync Status (with 1-click `Pull & Rebuild`), and Recent Activity.

### 2. Services & Ports (`/services`)
- **Docker Containers:** Search and filter discovered containers by group (`panel.group` or Compose project), click **Edit** on any container card to configure a **Custom Domain / Website URL** (automatically prepending `https://` for bare domains), custom display name, or custom group persisted in SQLite, run `Start` / `Restart` / `Stop`, or click any card to open the **Slide-Over Container Drawer** with:
  - **Live Logs:** Real-time SSE log streaming (`ALL` / `ERROR` / `WARN`) with compact `HH:MM:SS` timestamps, keyword filter, Pause/Resume, and **Copy Error**.
  - **Controls & Git Sync:** Container lifecycle actions, Service Website & Display configuration, linked GitHub commit SHA comparison, `Pull & Rebuild`, and runtime metadata.
  - **Env & Ports:** Direct Custom Website link (when configured), host LAN IP exposed port links (`http://<lan-ip>:<port>`), and environment variables with sensitive keys (`KEY`, `SECRET`, `TOKEN`, `PASS`, `PWD`, `CREDENTIAL`) automatically masked.
- **Manual LAN Monitors:** Create, **Edit**, enable/pause, probe on demand, or delete HTTP and TCP monitors with optional Telegram/Discord/Hermes alerts.
- **Auto Port Map:** Live sorted list of all exposed Docker ports and listening host sockets. Ports belonging to a service with a Custom Domain open the website directly while keeping the local `:port` link pointing to `http://<lan-ip>:<port>` as LAN fallback.

#### Optional Docker Labels
Attach labels to any container's `docker-compose.yml` to customize how it appears in Ops Panel (UI overrides in SQLite take precedence over labels):

```yaml
labels:
  panel.name: "Ollama LLM"
  panel.group: "AI"
  panel.url: "https://ollama.example.com"
  panel.health_url: "http://127.0.0.1:11434/api/tags"
  panel.github_repo: "owner/repo"
  panel.ignore: "false"
```

### 3. Automations (`/automations`)
- **Dynamic Task Engine:** Create, **Edit**, pause/enable, delete, or click **Run Now** on `shell`, `http`, and `docker` tasks. Cron schedules hot-reload immediately in APScheduler without restarting the container. HTTP tasks can inject encrypted Vault values via `{{vault.<key>}}`.
- **GitHub Repos & Actions:** Register, **Edit**, sync, or rebuild linked repositories. Below the repo list, switch between:
  - **Deploys & Webhooks:** Shows the latest verified GitHub webhook delivery (commit message, SHA, branch, pusher, status) and recent deploy runs with instant **Live** / **Log** buttons.
  - **GitHub Actions CI:** Lists remote workflow runs from `.github/workflows/` with 1-click **Re-run**.
- **Quick GitHub Issues:** View open issues, create new issues, and close issues directly from the panel.
- **Execution Audit Log:** Live-synced execution history filterable by trigger source (`all`, `user`, `cron`, `webhook`, `hermes_agent`, `system_event`). Click any row to inspect captured output, or click **Watch** on a `running` task to stream real-time SSE output.

### 4. Connections & Access (`/connections`)
- **Tier 3 Approval Queue:** Review, approve (triggers execution immediately), or reject high-impact AI agent requests.
- **Connections Vault:** Add, **Edit**, test, or delete encrypted credentials for `telegram`, `discord`, `github`, `hermes_webhook`, and `generic_http`. Secret fields can be left blank when editing to keep existing encrypted values.
- **Hermes API Keys:** Issue scoped `X-API-Key` tokens (plaintext shown once only; stored as SHA-256 hash), **Edit** label/scopes/active status, revoke instantly, and copy the `/api/agent/openapi.json` URL.
- **Owner Account:** Change the owner password securely.

### 5. Hermes Agent Integration (`/api/agent/*`)
1. Open **Connections & Access -> Hermes API Keys** and create a key with only the scopes your agent needs:
   - `read`: Tier 1 read-only overview, containers, error logs, ports, monitors, and allowlisted tasks.
   - `run_task`: Tier 2 execution of tasks explicitly marked `allow_agent=true`.
   - `docker_control`: Tier 2 container restart (destructive `stop` escalates to Tier 3 Approval Queue with `202 Accepted`).
   - `github_sync` / `manage_issues`: Tier 2 repository sync and GitHub Issue creation.
2. Import the agent OpenAPI schema from `GET http://<your-host>:8090/api/agent/openapi.json` with header `X-API-Key: <your-key>`.
3. *(Optional)* Add a `hermes_webhook` connection in **Connections Vault** so Ops Panel proactively pushes signed JSON incident alerts (with the last 15 error log lines) to your agent.

### 6. Command Palette & PWA
- Press **`Ctrl + K`** (or **`Cmd + K`**) anywhere to jump between pages, open container live logs, trigger dynamic tasks, or open exposed ports.
- Ops Panel includes a PWA manifest and service worker — click your browser's **Install App / Add to Home Screen** prompt to use it as a standalone desktop or mobile app.

---

## Troubleshooting

- **Docker containers not showing ("Docker proxy unreachable"):** Ensure `ops-docker-proxy` is running (`docker compose ps`) and `DOCKER_HOST=tcp://127.0.0.1:2375` matches `docker-compose.yml`. Because `ops-panel` uses `network_mode: host`, it reaches the proxy on loopback `127.0.0.1:2375`.
- **GitHub webhook triggers restart instead of rebuild:** Open **Automations**, click **Edit** on the repository card, and select your shell Deploy Task under **Deploy Task**.
- **Deploy task times out mid-build:** Edit the Deploy Task and raise **Mandatory Timeout (seconds)** from `60` to `300`–`600`.
- **Self-rebuild logs missing:** Verify `./data/deploy-logs` is writable by your `HOST_DEPLOY_USER` (Ops Panel sets permissions automatically on startup) and that `HOST_DEPLOY_USER` is set in `.env`.
- **Login cookie not sticking over plain HTTP:** Make sure `COOKIE_SECURE=false` in `.env` when accessing via `http://`.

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

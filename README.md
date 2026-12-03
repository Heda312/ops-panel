# Ops Panel — Personal Server Command Center & Agentic Ops Panel

Self-hosted modular monolith (FastAPI + SQLite WAL + React Vite PWA) designed for Linux servers (`192.168.1.6`, `Asia/Jakarta`), combining live host telemetry, Docker discovery & log streaming, Auto Port Map, Dynamic Task Engine, GitHub Ops, Fernet Connections Vault, and a scoped 3-tier **Hermes Agent API**.

## Architecture

- **`ops-panel` (1 app container):** Multi-stage build (Node 20 builds React PWA `dist/` -> Python 3.12 slim serves `/api/*`, `/api/agent/*`, `/api/hooks/*`, and static SPA). Runs with `network_mode: host` and read-only `/proc:/host/proc:ro` + `/sys:/host/sys:ro` mounts.
- **`docker-socket-proxy` (1 security proxy container):** `tecnativa/docker-socket-proxy` bound strictly to `127.0.0.1:2375` with `CONTAINERS=1, INFO=1, EVENTS=1, POST=1` and `EXEC=0, SWARM=0, SECRETS=0, SYSTEM=0, AUTH=0`.
- **Persistence:** Single SQLite database in WAL mode (`./data/panel.db`) — no external PostgreSQL, Redis, or log store required.

## Quick Start on Linux Server

1. Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```

2. Generatee strong `VAULT_MASTER_KEY` and `SESSION_SECRET` values:
   ```bash
   python3 -c "from cryptography.fernet import Fernet; print('VAULT_MASTER_KEY=' + Fernet.generate_key().decode())"
   python3 -c "import secrets; print('SESSION_SECRET=' + secrets.token_hex(32))"
   ```
   Paste those values and your `ADMIN_PASSWORD` into `.env`.

3. Build and launch:
   ```bash
   docker compose up -d --build
   ```

4. Access the dashboard at `http://192.168.1.6:8090` (installable as a PWA on desktop and mobile).

## Optional Docker Labels

Attach labels to any container for automatic grouping and metadata:
```yaml
labels:
  panel.name: "Ollama LLM"
  panel.group: "AI"
  panel.health_url: "http://192.168.1.6:11434/api/tags"
  panel.github_repo: "username/repo"
  panel.ignore: "false"
```

## Hermes Agent Integration

1. Navigate to **Connections & Access -> Hermes API Keys** and issue a Scoped `X-API-Key` (`read`, `run_task`, `docker_control`, `github_sync`, `manage_issues`).
2. Import the dedicated OpenAPI schema from `GET http://192.168.1.6:8090/api/agent/openapi.json` (passing header `X-API-Key: <key>`).
3. Add a `hermes_webhook` entry in **Connections Vault** to receive proactive JSON incident alerts (with the last 15 error log lines).
4. Tasks flagged `allow_agent=true` + `requires_approval=true` and destructive `POST /api/agent/containers/{name}/stop` requests return `202 Accepted` and wait in the **Tier 3 Approval Queue**.

## Local Development & Tests

```bash
# Backend tests & lint
cd backend
python -m venv .venv
.venv/bin/pip install -e ".[dev]"
.venv/bin/ruff check app tests
.venv/bin/pytest -v

# Frontend typecheck & production build
cd frontend
npm install
npm run build
```

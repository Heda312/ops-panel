# Stage 1: Build React + Vite PWA static assets
FROM node:20-alpine AS frontend-builder

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci || npm install

COPY frontend/ ./
RUN npm run build


# Stage 2: Python 3.12 Slim FastAPI Modular Monolith runtime
FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PANEL_PORT=8090 \
    STATIC_DIR=/app/frontend/dist \
    SCRIPTS_DIR=/app/scripts \
    BACKUP_DIR=/backups

WORKDIR /app

# Install git (GitHub Ops), curl (healthcheck), openssh-client/sshpass (SSH/SFTP),
# database dump clients (PostgreSQL, MySQL/MariaDB, SQLite), and transfer tools (rclone, rsync, gzip)
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        git curl ca-certificates tzdata openssh-client sshpass \
        postgresql-client default-mysql-client sqlite3 rsync rclone gzip \
    && rm -rf /var/lib/apt/lists/*

# Install Python backend dependencies
COPY backend/pyproject.toml /app/backend/pyproject.toml
COPY backend/app /app/backend/app
RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir /app/backend

# Copy built React PWA bundle
COPY --from=frontend-builder /build/frontend/dist /app/frontend/dist
COPY scripts /app/scripts

RUN mkdir -p /data /app/scripts /backups

WORKDIR /app/backend

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PANEL_PORT}/api/health" || exit 1

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PANEL_PORT:-8090}"]

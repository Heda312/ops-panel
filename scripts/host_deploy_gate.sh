#!/usr/bin/env bash
# Restricted SSH forced-command gate on the Linux host.
# Usage via SSH_ORIGINAL_COMMAND: <project_folder> [branch] [--dry-run] [--run-id=<id>]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PANEL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BASE_DIR="${OPS_BASE_DIR:-$(cd "$PANEL_DIR/.." && pwd)}"
DEPLOY_LOG_DIR="${OPS_DEPLOY_LOG_DIR:-$PANEL_DIR/data/deploy-logs}"

RAW_CMD="${SSH_ORIGINAL_COMMAND:-$*}"
read -r -a ARGS <<< "$RAW_CMD"

if [[ "${#ARGS[@]}" -lt 1 ]] || [[ "${#ARGS[@]}" -gt 4 ]]; then
  echo "[ERROR] Invalid arguments. Expected: <project_folder> [branch] [--dry-run] [--run-id=<id>]" >&2
  exit 2
fi

PROJECT="${ARGS[0]}"
BRANCH="main"
MODE=""
RUN_ID=""
BRANCH_SET=0

for ((i = 1; i < ${#ARGS[@]}; i++)); do
  ARG="${ARGS[$i]}"
  if [[ "$ARG" == "--dry-run" ]]; then
    MODE="--dry-run"
  elif [[ "$ARG" == --run-id=* ]]; then
    RUN_ID="${ARG#--run-id=}"
  elif [[ "$BRANCH_SET" -eq 0 ]]; then
    BRANCH="$ARG"
    BRANCH_SET=1
  else
    echo "[ERROR] Unexpected argument: '$ARG'" >&2
    exit 2
  fi
done

if [[ -z "${PROJECT:-}" ]] || [[ "$PROJECT" == "." ]] || [[ "$PROJECT" == ".." ]] || [[ ! "$PROJECT" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "[ERROR] Invalid project folder name: '${PROJECT:-}'" >&2
  exit 2
fi

if [[ "$BRANCH" == -* ]] || [[ "$BRANCH" == *".."* ]] || [[ ! "$BRANCH" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  echo "[ERROR] Invalid branch name: '$BRANCH'" >&2
  exit 2
fi

if [[ -n "$MODE" ]] && [[ "$MODE" != "--dry-run" ]]; then
  echo "[ERROR] Unsupported flag: '$MODE' (only --dry-run is allowed)" >&2
  exit 2
fi

if [[ -n "$RUN_ID" ]] && [[ ! "$RUN_ID" =~ ^[0-9]+$ ]]; then
  echo "[ERROR] Invalid run id: '$RUN_ID'" >&2
  exit 2
fi

LOG_FILE=""
META_FILE=""
TAIL_PID=""
NEW_FULL_SHA=""
STARTED_EPOCH="$(date +%s)"

write_meta() {
  local st="$1"
  local rc="$2"
  if [[ -z "$META_FILE" ]]; then
    return 0
  fi
  local tmp_file="${META_FILE}.tmp.$$"
  {
    printf 'status=%s\n' "$st"
    printf 'exit_code=%s\n' "$rc"
    printf 'started_epoch=%s\n' "$STARTED_EPOCH"
    printf 'finished_epoch=%s\n' "$(date +%s)"
    printf 'project=%s\n' "$PROJECT"
    printf 'branch=%s\n' "$BRANCH"
    if [[ -n "$NEW_FULL_SHA" ]]; then
      printf 'head_sha=%s\n' "$NEW_FULL_SHA"
    fi
  } > "$tmp_file" && mv -f "$tmp_file" "$META_FILE" || true
}

cleanup() {
  local rc=$?
  if [[ -n "$META_FILE" ]]; then
    if [[ "$rc" -eq 0 ]]; then
      write_meta "success" 0
    else
      write_meta "failed" "$rc"
    fi
  fi
  if [[ -n "$TAIL_PID" ]]; then
    sleep 0.25 || true
    kill "$TAIL_PID" 2>/dev/null || true
    wait "$TAIL_PID" 2>/dev/null || true
  fi
}

if [[ -n "$RUN_ID" ]]; then
  mkdir -p "$DEPLOY_LOG_DIR" 2>/dev/null || true
  if [[ -d "$DEPLOY_LOG_DIR" ]] && [[ -w "$DEPLOY_LOG_DIR" ]]; then
    LOG_FILE="${DEPLOY_LOG_DIR}/run-${RUN_ID}.log"
    META_FILE="${DEPLOY_LOG_DIR}/run-${RUN_ID}.meta"
    : > "$LOG_FILE"
    write_meta "running" ""
    # Detach deploy output from SSH pipe so self-rebuilding ops-panel cannot interrupt execution via SIGHUP/SIGPIPE
    trap '' HUP PIPE
    trap cleanup EXIT
    tail -n +1 -f "$LOG_FILE" < /dev/null 2>/dev/null &
    TAIL_PID=$!
    exec >> "$LOG_FILE" 2>&1
  fi
fi

TARGET_DIR="${BASE_DIR}/${PROJECT}"
if [[ ! -d "$TARGET_DIR" ]]; then
  echo "[ERROR] Project directory not found: $TARGET_DIR" >&2
  exit 1
fi

if [[ ! -d "$TARGET_DIR/.git" ]]; then
  echo "[ERROR] Not a git repository: $TARGET_DIR" >&2
  exit 1
fi

cd "$TARGET_DIR"
echo "[INFO] Project: $TARGET_DIR (branch: $BRANCH)"

OLD_SHA="$(git rev-parse --short HEAD 2>/dev/null || echo 'none')"
echo "[INFO] Local HEAD before fetch: $OLD_SHA"

echo "[INFO] Fetching origin/$BRANCH..."
git fetch --prune origin "$BRANCH"

REMOTE_SHA="$(git rev-parse --short "origin/$BRANCH" 2>/dev/null || echo 'unknown')"
echo "[INFO] Remote origin/$BRANCH: $REMOTE_SHA"

if [[ "$MODE" == "--dry-run" ]]; then
  echo "[DRY-RUN OK] Connectivity, git fetch, and path validation succeeded ($OLD_SHA -> $REMOTE_SHA)."
  exit 0
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [[ "$CURRENT_BRANCH" != "$BRANCH" ]]; then
  echo "[INFO] Switching branch $CURRENT_BRANCH -> $BRANCH"
  git checkout "$BRANCH"
fi

echo "[INFO] Pulling latest commits (fast-forward only)..."
git pull --ff-only origin "$BRANCH"

NEW_FULL_SHA="$(git rev-parse HEAD)"
NEW_SHA="$(git rev-parse --short HEAD)"
echo "[INFO] Local HEAD after pull: $NEW_SHA"

if [[ -f "docker-compose.yml" ]] || [[ -f "compose.yml" ]] || [[ -f "docker-compose.yaml" ]] || [[ -f "compose.yaml" ]]; then
  echo "[INFO] Running docker compose up -d --build..."
  trap '' HUP PIPE
  BUILDKIT_PROGRESS=plain docker compose up -d --build
else
  echo "[WARN] No docker-compose.yml found in $TARGET_DIR; skipped docker compose rebuild."
fi

echo "[DEPLOY OK] $PROJECT ($BRANCH): $OLD_SHA -> $NEW_SHA"

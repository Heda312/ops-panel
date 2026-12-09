#!/bin/sh
# Container-side wrapper executed by Ops Panel Deploy Tasks.
# Usage: sh /app/scripts/deploy_project.sh <project_folder> [branch] [--dry-run]
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 3 ]; then
  echo "Usage: sh /app/scripts/deploy_project.sh <project_folder> [branch] [--dry-run]" >&2
  exit 2
fi

PROJECT="$1"
BRANCH="${2:-main}"
MODE="${3:-}"

if [ -f "/run/secrets/ops-deploy/ops_deploy_key" ]; then
  KEY_PATH="/run/secrets/ops-deploy/ops_deploy_key"
else
  KEY_PATH="/run/secrets/ops_deploy_key"
fi

if [ -f "/run/secrets/ops-deploy/ops_known_hosts" ]; then
  KNOWN_HOSTS="/run/secrets/ops-deploy/ops_known_hosts"
else
  KNOWN_HOSTS="/run/secrets/ops_known_hosts"
fi

HOST_USER="${HOST_DEPLOY_USER:-}"
if [ -z "$HOST_USER" ]; then
  echo "[ERROR] HOST_DEPLOY_USER environment variable is not set. Set HOST_DEPLOY_USER in .env." >&2
  exit 1
fi

if [ ! -f "$KEY_PATH" ]; then
  echo "[ERROR] Missing SSH deploy key at $KEY_PATH" >&2
  exit 1
fi

if [ ! -f "$KNOWN_HOSTS" ]; then
  echo "[ERROR] Missing pinned known_hosts at $KNOWN_HOSTS" >&2
  exit 1
fi

REMOTE_ARGS="$PROJECT $BRANCH"
if [ -n "$MODE" ]; then
  REMOTE_ARGS="$REMOTE_ARGS $MODE"
fi

if [ -n "${OPS_RUN_ID:-}" ]; then
  case "$OPS_RUN_ID" in
    *[!0-9]*) ;;
    *) REMOTE_ARGS="$REMOTE_ARGS --run-id=$OPS_RUN_ID" ;;
  esac
fi

exec ssh \
  -i "$KEY_PATH" \
  -o "UserKnownHostsFile=$KNOWN_HOSTS" \
  -o "StrictHostKeyChecking=yes" \
  -o "BatchMode=yes" \
  -o "ConnectTimeout=10" \
  "${HOST_USER}@127.0.0.1" \
  "$REMOTE_ARGS"

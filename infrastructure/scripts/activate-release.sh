#!/usr/bin/env bash
# Activates an uploaded OpenGoal release on the server.
# Runs as the deploy user; never touches shared/.env, shared/opengoal.sqlite or logs.
set -euo pipefail
umask 0007

RELEASE_SHA="${1:-}"
if [ -z "$RELEASE_SHA" ]; then
  echo "usage: activate-release.sh <sha>" >&2
  exit 1
fi
case "$RELEASE_SHA" in
  *[!a-zA-Z0-9._-]*) echo "invalid release id" >&2; exit 1;;
esac

BASE=/var/www/opengoal
INCOMING="$BASE/incoming/$RELEASE_SHA.tar.gz"
RELEASE_DIR="$BASE/releases/$RELEASE_SHA"
NODE_BIN="${NODE_BIN:-/opt/node/bin/node}"
[ -x "$NODE_BIN" ] || NODE_BIN="$(command -v node)"
ENV_FILE="$BASE/shared/.env"

if [ ! -f "$INCOMING" ]; then
  echo "release archive not found: $INCOMING" >&2
  exit 1
fi

mkdir -p "$BASE/releases" "$BASE/shared/logs" "$BASE/shared/incoming"
rm -rf "$RELEASE_DIR"
mkdir -p "$RELEASE_DIR"
tar -xzf "$INCOMING" -C "$RELEASE_DIR"
rm -f "$INCOMING"

PREV_DIR=""
if [ -L "$BASE/current" ]; then
  PREV_DIR="$(readlink -f "$BASE/current" || true)"
fi

# Apply SQLite migrations before switching the symlink.
if [ ! -f "$ENV_FILE" ]; then
  echo "missing $ENV_FILE; run infrastructure/scripts/install.sh first" >&2
  exit 1
fi
DB_PATH="$(grep -E '^DATABASE_PATH=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
DB_PATH="${DB_PATH:-$BASE/shared/opengoal.sqlite}"
APP_URL_VALUE="$(grep -E '^APP_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- || true)"
if ! (
  cd "$RELEASE_DIR/backend"
  DATABASE_PATH="$DB_PATH" NODE_ENV=production "$NODE_BIN" dist/migrate.js
); then
  echo "migration failed; keeping previous release" >&2
  rm -rf "$RELEASE_DIR"
  exit 1
fi

ln -sfn "$RELEASE_DIR" "$BASE/current.new"
mv -Tf "$BASE/current.new" "$BASE/current"

if command -v sudo >/dev/null 2>&1; then
  sudo -n systemctl restart opengoal
else
  systemctl restart opengoal
fi

health_ok=0
for i in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:3100/api/health >/dev/null 2>&1; then
    health_ok=1
    break
  fi
  sleep 1
done

frontend_ok=1
if [ -n "$APP_URL_VALUE" ]; then
  if ! curl -fsS --max-time 5 -o /dev/null "$APP_URL_VALUE/"; then
    frontend_ok=0
  fi
fi

if [ "$health_ok" != "1" ] || [ "$frontend_ok" != "1" ]; then
  echo "activation failed (backend=$health_ok frontend=$frontend_ok); rolling back" >&2
  if [ -n "$PREV_DIR" ] && [ -d "$PREV_DIR" ]; then
    ln -sfn "$PREV_DIR" "$BASE/current.new"
    mv -Tf "$BASE/current.new" "$BASE/current"
    sudo -n systemctl restart opengoal || true
    sleep 2
  fi
  rm -rf "$RELEASE_DIR"
  exit 1
fi

# Keep only current and one previous successful release.
KEEP_CURRENT="$RELEASE_DIR"
for d in "$BASE"/releases/*; do
  [ -d "$d" ] || continue
  if [ "$d" = "$KEEP_CURRENT" ]; then continue; fi
  if [ -n "$PREV_DIR" ] && [ "$d" = "$PREV_DIR" ]; then continue; fi
  rm -rf "$d"
done
rm -f "$BASE"/incoming/*.tar.gz 2>/dev/null || true
rmdir "$BASE/incoming" 2>/dev/null || true
echo "OpenGoal release $RELEASE_SHA activated"

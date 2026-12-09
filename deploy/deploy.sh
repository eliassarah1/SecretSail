#!/usr/bin/env bash
# Push a new frontend build (and optionally server code) to the live VPS.
#
#   deploy/deploy.sh root@203.0.113.10           # frontend only (build.live)
#   deploy/deploy.sh root@203.0.113.10 code      # server/*.js + frontend
#
# Frontend: swapped atomically (new dir -> rename), old kept as build.live.old
# so a bad build can be rolled back with one mv.
# Data in server/data is never touched by this script.
set -euo pipefail

HOST="${1:?usage: deploy/deploy.sh root@SERVER_IP [code]}"
MODE="${2:-build}"
APP_DIR="/opt/secretsail"
cd "$(dirname "$0")/.."

STAMP="$(date +%Y%m%d_%H%M%S)"

echo "== packing build.live"
tar -czf /tmp/ss-build.tgz build.live
scp -q /tmp/ss-build.tgz "$HOST:/tmp/ss-build.tgz"

if [ "$MODE" = "code" ]; then
  echo "== packing server code"
  # server/*.js only: no data, no *.bak snapshots, no local tools
  tar -czf /tmp/ss-code.tgz \
    --exclude='server/data' --exclude='server/tools' \
    --exclude='*.bak-*' --exclude='*.pre-*' --exclude='*.broken-*' \
    server
  scp -q /tmp/ss-code.tgz "$HOST:/tmp/ss-code.tgz"
fi

echo "== swapping on server"
ssh "$HOST" MODE="$MODE" STAMP="$STAMP" APP_DIR="$APP_DIR" 'bash -s' <<'REMOTE'
set -euo pipefail

if [ "$MODE" = "code" ]; then
  install -d -o secretsail -g secretsail "$APP_DIR/server.code.new"
  rm -rf "$APP_DIR/server.code.new"/*
  tar -xzf /tmp/ss-code.tgz -C "$APP_DIR/server.code.new" --strip-components=1
  # pause the app while swapping code so no request sees a half-copied tree
  systemctl stop secretsail
  cp -a "$APP_DIR/server" "$APP_DIR/server.old.$STAMP"
  rsync -a --delete --exclude 'data/' "$APP_DIR/server.code.new/" "$APP_DIR/server/"
  rm -rf "$APP_DIR/server.code.new"
  chown -R secretsail:secretsail "$APP_DIR/server"
fi

rm -rf "$APP_DIR/build.live.new"
mkdir -p "$APP_DIR/build.live.new"
tar -xzf /tmp/ss-build.tgz -C "$APP_DIR/build.live.new" --strip-components=1
chown -R secretsail:secretsail "$APP_DIR/build.live.new"

rm -rf "$APP_DIR/build.live.old"
[ -d "$APP_DIR/build.live" ] && mv "$APP_DIR/build.live" "$APP_DIR/build.live.old"
mv "$APP_DIR/build.live.new" "$APP_DIR/build.live"

systemctl start secretsail
systemctl restart secretsail
sleep 2
systemctl is-active secretsail
curl -fsS -o /dev/null -w "health: %{http_code}\n" http://127.0.0.1:4000/api/health
RM

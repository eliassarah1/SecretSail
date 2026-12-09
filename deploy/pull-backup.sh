#!/usr/bin/env bash
# Copy the newest nightly data backup off the server into local backups/remote/.
#   deploy/pull-backup.sh root@203.0.113.10
set -euo pipefail

HOST="${1:?usage: deploy/pull-backup.sh root@SERVER_IP}"
cd "$(dirname "$0")/.."
mkdir -p backups/remote

LATEST="$(ssh "$HOST" 'ls -1t /var/backups/secretsail/data-*.tar.gz 2>/dev/null | head -1')"
[ -n "${LATEST:-}" ] || { echo "no backups on server yet"; exit 1; }

echo "pulling $LATEST"
scp -q "$HOST:$LATEST" "backups/remote/"
ls -la "backups/remote/$(basename "$LATEST")"

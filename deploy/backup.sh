#!/usr/bin/env bash
# Nightly SecretSail backup: the JSON store + the secrets it depends on.
# Keeps 14 days on the server; copy them off-box with deploy/pull-backup.sh.
set -euo pipefail

STAMP="$(date +%Y%m%d_%H%M%S)"
DEST="/var/backups/secretsail"
SRC="/opt/secretsail"

install -d -m 750 -o secretsail -g secretsail "$DEST"

tar -czf "$DEST/data-$STAMP.tar.gz" \
  -C "$SRC" server/data

chown secretsail:secretsail "$DEST/data-$STAMP.tar.gz"

# keep 14 days
find "$DEST" -name 'data-*.tar.gz' -mtime +14 -delete

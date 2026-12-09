#!/usr/bin/env bash
# Build the upload bundle for the VPS.
# Output: backups/deploy/secretsail-deploy-<stamp>.tar.gz
#
# Contains: build.live, the server code (no *.bak snapshots), the current JSON
# store and its two key files, deploy/ scripts and .env.
# NOT included: node_modules, src, backups (they stay on this machine).
#
# .env holds live secrets — the tarball is chmod 600 and must never be emailed
# or pushed to a public host.
set -euo pipefail

cd "$(dirname "$0")/.."
[ -d build.live ] || { echo "build.live missing — run: npm run build"; exit 1; }

STAMP="$(date +%Y%m%d_%H%M%S)"
OUT="backups/deploy/secretsail-deploy-$STAMP.tar.gz"
mkdir -p backups/deploy
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

mkdir -p "$STAGE/secretsail/server/data"

cp -a build.live          "$STAGE/secretsail/"
cp -a deploy              "$STAGE/secretsail/"
cp -a .env package.json README.md "$STAGE/secretsail/"

# server code: real files only
for f in server/*.js server/*.md; do
  [ -e "$f" ] || continue
  case "$f" in
    *.bak-*|*.pre-*|*.broken-*) continue ;;
  esac
  cp -a "$f" "$STAGE/secretsail/server/"
done

# the store + the keys that decrypt it / sign sessions
cp -a server/data/db.json "$STAGE/secretsail/server/data/"
cp -a server/data/.secret "$STAGE/secretsail/server/data/"
cp -a server/data/.msgkey "$STAGE/secretsail/server/data/"

tar -czf "$OUT" -C "$STAGE" secretsail
chmod 600 "$OUT"

echo "bundle: $OUT"
echo "size:   $(du -h "$OUT" | cut -f1)"
echo
echo "contents (top level):"
tar -tzf "$OUT" | awk -F/ 'NF<=3' | head -30

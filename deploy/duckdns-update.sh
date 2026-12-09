#!/usr/bin/env bash
# Point secretsail.duckdns.org at this machine (or at the IP given as $1).
#
#   deploy/duckdns-update.sh              # use this host's public IP
#   deploy/duckdns-update.sh 1.2.3.4      # explicit IP
#
# Reads DUCKDNS_DOMAIN / DUCKDNS_TOKEN from the repo-root .env (chmod 600),
# which is the single place secrets live. The old deploy/.duckdns file was
# removed in the pre-launch gate (finding F1) because it sat in the tree
# world-readable and was not covered by .gitignore.
# The record matters only until a real domain exists; the token can be
# regenerated on duckdns.org at any time, which invalidates it.
set -euo pipefail

cd "$(dirname "$0")/.."

# Load only the DUCKDNS_* lines from .env — never `source` the whole file, so a
# stray value in .env cannot run as shell code.
if [ -f .env ]; then
  DUCKDNS_DOMAIN="$(grep -E '^DUCKDNS_DOMAIN=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"'\r')"
  DUCKDNS_TOKEN="$(grep -E '^DUCKDNS_TOKEN=' .env | tail -1 | cut -d= -f2- | tr -d '"'"'"'\r')"
fi
: "${DUCKDNS_DOMAIN:?DUCKDNS_DOMAIN missing from .env}"
: "${DUCKDNS_TOKEN:?DUCKDNS_TOKEN missing from .env}"

IP="${1:-}"
if [ -z "$IP" ]; then
  IP="$(curl -fsS --max-time 10 https://api.ipify.org)"
fi

RESP="$(curl -fsS --max-time 15 \
  "https://www.duckdns.org/update?domains=${DUCKDNS_DOMAIN}&token=${DUCKDNS_TOKEN}&ip=${IP}&verbose=true")"

echo "$RESP"
echo "$RESP" | grep -qx 'OK' || { echo "duckdns update failed" >&2; exit 1; }

sleep 5
echo -n "public dns says: "
curl -fsS "https://dns.google/resolve?name=${DUCKDNS_DOMAIN}.duckdns.org&type=A" \
  | tr ',' '\n' | grep -o '"data":"[0-9.]*"' | head -1 | cut -d'"' -f4

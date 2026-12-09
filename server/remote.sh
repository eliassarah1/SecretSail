#!/usr/bin/env bash
#
# Start SecretSail for REMOTE access (phone / anywhere):
#   one port  = the production build + the API on the same origin
#   one URL   = a public HTTPS address via a Cloudflare quick tunnel
#
#   ./server/remote.sh
#
# Ctrl-C stops both. Re-running gives a NEW random URL — see README for the
# stable-URL options (named tunnel on your own domain, or a router port-forward).
#
set -euo pipefail

cd "$(dirname "$0")/.."
PORT="${PORT:-4000}"

command -v node >/dev/null || { echo "node not found in PATH"; exit 1; }

# cloudflared: ~/bin first, then PATH
CF="$(command -v cloudflared || true)"
[ -z "$CF" ] && [ -x "$HOME/bin/cloudflared" ] && CF="$HOME/bin/cloudflared"
[ -z "$CF" ] && { echo "cloudflared not found (expected at ~/bin/cloudflared)"; exit 1; }

if [ ! -f build/index.html ]; then
  echo "no build yet — running npm run build first..."
  npm run build
fi

CF_LOG="$(mktemp -t cloudflared.XXXXXX.log)"
URL_FILE="$HOME/.secretsail-url"

PORT="$PORT" node server/server.js &
API_PID=$!

"$CF" tunnel --url "http://localhost:$PORT" --no-autoupdate --logfile "$CF_LOG" &
CF_PID=$!

cleanup() {
  echo
  echo "stopping..."
  kill "$API_PID" "$CF_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup INT TERM

URL=""
for _ in $(seq 1 60); do
  URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$CF_LOG" 2>/dev/null | head -1 || true)"
  [ -n "$URL" ] && break
  kill -0 "$CF_PID" 2>/dev/null || break
  sleep 1
done

if [ -n "$URL" ]; then
  printf '%s\n' "$URL" > "$URL_FILE"
  echo
  echo "  ┌─────────────────────────────────────────────────────────────"
  echo "  │  SecretSail is live — open this on your phone:"
  echo "  │    $URL"
  echo "  │  (also saved to $URL_FILE)"
  echo "  │  Ctrl-C here to stop."
  echo "  └─────────────────────────────────────────────────────────────"
  echo
else
  echo
  echo "  could not read a tunnel URL — full cloudflared log: $CF_LOG"
  echo
fi

wait "$API_PID" 2>/dev/null || true
cleanup

#!/usr/bin/env bash
# Attach a real domain to the running SecretSail server via a named Cloudflare
# tunnel — the permanent replacement for the trycloudflare quick URL.
#
#   bash tools/attach-domain.sh mysecretsail.com
#   DRY_RUN=1 bash tools/attach-domain.sh mysecretsail.com   # show, change nothing
#
# Preconditions (two, both human, both free):
#   1. the domain is registered and its nameservers point at Cloudflare
#      (buying it *at* Cloudflare does this automatically);
#   2. `cloudflared tunnel login` has been run once — that opens a browser, you
#      pick the zone, and it drops cert.pem in ~/.cloudflared/. Nothing here can
#      forge that certificate.
#
# Everything after that is automated: tunnel create, DNS route, ingress config,
# PUBLIC_ORIGIN + ALLOWED_ORIGINS in .env, server restart, live verify.
set -euo pipefail

DOMAIN="${1:-mysecretsail.com}"
PORT="${PORT:-4000}"
TUNNEL="${TUNNEL:-secretsail}"
PROJECT="$(cd "$(dirname "$0")/.." && pwd)"
CFDIR="$HOME/.cloudflared"
DRY="${DRY_RUN:-0}"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
run()  { if [ "$DRY" = "1" ]; then echo "  [dry] $*"; else "$@"; fi }
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1"; exit 1; }; }

# cloudflared lives in ~/bin on this box and is not always on PATH.
case ":$PATH:" in *":$HOME/bin:"*) : ;; *) PATH="$HOME/bin:$PATH"; export PATH ;; esac

need cloudflared
need curl

say "1/6 checks"
echo "  domain : $DOMAIN"
echo "  tunnel : $TUNNEL"
echo "  target : http://localhost:$PORT"
echo "  project: $PROJECT"
# Does the machine already serve that port?
if curl -s -m 5 "http://127.0.0.1:$PORT/api/health" >/dev/null; then
  echo "  server : UP on $PORT"
else
  echo "  server : NOT responding on $PORT — start it before running this"; exit 1
fi
if [ -f "$CFDIR/cert.pem" ]; then
  echo "  cert   : $CFDIR/cert.pem present"
else
  cat <<EOF
  cert   : MISSING. Run this once, pick the $DOMAIN zone in the browser:

      cloudflared tunnel login

  Then run this script again.
EOF
  exit 2
fi
# Nameservers should already be Cloudflare's, or DNS routing below will fail.
if command -v host >/dev/null 2>&1; then
  NS="$(host -t NS "$DOMAIN" 2>/dev/null | awk '{print $4}' | head -3 | tr '\n' ' ')"
  echo "  ns     : ${NS:-<none yet>}"
  case "$NS" in
    *cloudflare*) : ;;
    "") echo "  (no NS yet — expected if the domain was just bought)" ;;
    *) echo "  WARNING: nameservers are not Cloudflare's; switch them first:"; echo "           $NS" ;;
  esac
fi

say "2/6 tunnel"
if cloudflared tunnel list 2>/dev/null | awk '{print $2}' | grep -qx "$TUNNEL"; then
  echo "  tunnel '$TUNNEL' already exists"
  TID="$(cloudflared tunnel list 2>/dev/null | awk -v n="$TUNNEL" '$2==n{print $1}' | head -1)"
else
  echo "  creating tunnel '$TUNNEL'"
  run cloudflared tunnel create "$TUNNEL"
  TID="$(cloudflared tunnel list 2>/dev/null | awk -v n="$TUNNEL" '$2==n{print $1}' | head -1)"
fi
echo "  id     : ${TID:-<dry>}"

say "3/6 ingress config"
CFG="$CFDIR/config.yml"
if [ "$DRY" = "1" ]; then
  echo "  [dry] write $CFG:"
  echo "        tunnel: $TUNNEL"
  echo "        ingress: $DOMAIN -> http://localhost:$PORT, catch-all 404"
else
  [ -f "$CFG" ] && cp -p "$CFG" "$CFG.bak-$(date +%Y%m%d_%H%M%S)"
  cat > "$CFG" <<EOF
# Managed by SecretSail tools/attach-domain.sh — rewritten on each run.
tunnel: $TUNNEL
credentials-file: $CFDIR/$TID.json
ingress:
  - hostname: $DOMAIN
    service: http://localhost:$PORT
  - service: http_status:404
EOF
  echo "  wrote $CFG (previous kept as .bak-*)"
fi

say "4/6 DNS route"
run cloudflared tunnel route dns "$TUNNEL" "$DOMAIN" || \
  echo "  (route already present — that error is harmless)"

say "5/6 server env"
ENVFILE="$PROJECT/.env"
if [ "$DRY" = "1" ]; then
  echo "  [dry] set PUBLIC_ORIGIN=https://$DOMAIN and ALLOWED_ORIGINS=https://$DOMAIN in $ENVFILE"
else
  cp -p "$ENVFILE" "$ENVFILE.bak-domain-$(date +%Y%m%d_%H%M%S)"
  # drop any previous values, then append the authoritative pair
  grep -vE '^(PUBLIC_ORIGIN|ALLOWED_ORIGINS)=' "$ENVFILE" > "$ENVFILE.tmp"
  {
    echo ""
    echo "# --- public origin (set by tools/attach-domain.sh on $(date -I)) ---"
    echo "PUBLIC_ORIGIN=https://$DOMAIN"
    echo "ALLOWED_ORIGINS=https://$DOMAIN"
  } >> "$ENVFILE.tmp"
  mv "$ENVFILE.tmp" "$ENVFILE"
  echo "  updated $ENVFILE"
fi

say "6/6 restart + verify"
if [ "$DRY" = "1" ]; then
  echo "  [dry] start 'cloudflared tunnel run $TUNNEL' in the background"
  echo "  [dry] restart 'node --env-file-if-exists=.env server/server.js'"
  echo "  [dry] curl https://$DOMAIN/api/health"
else
  # the tunnel
  if pgrep -f "tunnel run $TUNNEL" >/dev/null; then
    echo "  tunnel already running"
  else
    ( cd "$PROJECT" && nohup cloudflared tunnel run "$TUNNEL" >> /tmp/cf-$TUNNEL.log 2>&1 & )
    sleep 4
  fi
  # the app, so it picks up the new origins
  if pgrep -f "server/server.js" >/dev/null; then
    pkill -f "node --env-file-if-exists=.env server/server.js" || true
    sleep 2
  fi
  ( cd "$PROJECT" && nohup node --env-file-if-exists=.env server/server.js >> /tmp/secretsail-live.log 2>&1 & )
  sleep 5
  echo "  local : $(curl -s -m 8 "http://127.0.0.1:$PORT/api/health" || echo FAILED)"
  echo "  public: $(curl -s -m 20 "https://$DOMAIN/api/health" || echo 'FAILED — DNS may still be propagating')"
fi

cat <<EOF

Done. Two things this script cannot do for you:
  * Turnstile: add $DOMAIN to the allowed hostnames of the site key in the
    Cloudflare Turnstile dashboard, or signup will fail the bot check on the
  * new domain.
  * Brevo: verify $DOMAIN as a sending domain if you want mail from
    noreply@$DOMAIN rather than the current sender.

Keep the quick tunnel too, if you like — it costs nothing while you decide.
EOF

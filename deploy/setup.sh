#!/usr/bin/env bash
# SecretSail — one-shot provisioning for a fresh Ubuntu 24.04 / Debian 12 VPS.
#
# Run as root from inside /opt/secretsail AFTER the tarball has been unpacked:
#   DOMAIN=secretsail.pl LETSENCRYPT_EMAIL=you@example.com bash deploy/setup.sh
#
# DOMAIN may be left empty for an IP-only smoke test (no HTTPS then).
# Safe to re-run: every step is idempotent.
set -euo pipefail

DOMAIN="${DOMAIN:-}"
LETSENCRYPT_EMAIL="${LETSENCRYPT_EMAIL:-}"
APP_DIR="/opt/secretsail"

log() { printf '\n\033[1;36m== %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = "0" ] || die "run as root"
[ -f "$APP_DIR/server/server.js" ] || die "$APP_DIR/server/server.js missing — unpack the tarball into $APP_DIR first"

log "apt: base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg ufw fail2ban nginx certbot python3-certbot-nginx rsync

log "node 22"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
node -v

log "service user"
id -u secretsail >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin secretsail
install -d -o secretsail -g secretsail -m 755 "$APP_DIR" "$APP_DIR/server/data"
install -d -o secretsail -g secretsail -m 750 /var/backups/secretsail

log "runtime deps (sharp only — the React toolchain stays on the build box)"
install -d -o secretsail -g secretsail "$APP_DIR/runtime"
cp "$APP_DIR/deploy/runtime-package.json" "$APP_DIR/runtime/package.json"
cd "$APP_DIR/runtime"
npm install --omit=dev --no-audit --no-fund 2>&1 | tail -3
[ -d "$APP_DIR/runtime/node_modules/sharp" ] || die "sharp did not install — check npm output above"
ln -sfn "$APP_DIR/runtime/node_modules" "$APP_DIR/node_modules"

log "permissions"
chown -R secretsail:secretsail "$APP_DIR"
chmod 600 "$APP_DIR/.env" 2>/dev/null || true
chmod 700 "$APP_DIR/deploy" 2>/dev/null || true
chmod 700 "$APP_DIR/server/data"

log "systemd unit"
install -m 644 "$APP_DIR/deploy/secretsail.service" /etc/systemd/system/secretsail.service
systemctl daemon-reload
systemctl enable secretsail >/dev/null

log "nginx"
if [ -n "$DOMAIN" ]; then
  sed "s/__DOMAIN__/$DOMAIN/g" "$APP_DIR/deploy/nginx.conf.template" > /etc/nginx/sites-available/secretsail
  ln -sf /etc/nginx/sites-available/secretsail /etc/nginx/sites-enabled/secretsail
  rm -f /etc/nginx/sites-enabled/default
  nginx -t
  systemctl reload nginx
else
  echo "no DOMAIN given — nginx site not enabled (app still on 127.0.0.1:4000)"
fi

log "firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
systemctl enable --now fail2ban >/dev/null

log "app start"
systemctl restart secretsail
sleep 2
systemctl is-active secretsail
curl -fsS -o /dev/null -w "local health: %{http_code}\n" http://127.0.0.1:4000/api/health || true

log "nightly backups"
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/secretsail-backup
printf '15 4 * * * root /usr/local/bin/secretsail-backup >/dev/null 2>&1\n' > /etc/cron.d/secretsail-backup
chmod 644 /etc/cron.d/secretsail-backup

if [ -n "$DOMAIN" ] && [ -n "$LETSENCRYPT_EMAIL" ]; then
  log "TLS"
  certbot --nginx -d "$DOMAIN" -d "www.$DOMAIN" \
    --non-interactive --agree-tos -m "$LETSENCRYPT_EMAIL" --redirect || \
    echo "certbot failed — check that DNS A record for $DOMAIN points at this server, then rerun: certbot --nginx -d $DOMAIN"
fi

log "done"
echo "site:  http${DOMAIN:+s}://${DOMAIN:-<server-ip>:80}"
echo "logs:  journalctl -u secretsail -f"
echo "restart: systemctl restart secretsail"

# Deploying SecretSail to an always-on VPS

Everything here is already built and smoke-tested from a clean extract
(33 users / 56 messages loaded, `/api/health` ok, OG card PNG generated,
donate link present in the bundle).

## 0. What the app needs

- Ubuntu 24.04 or Debian 12, 1 vCPU, 1 GB RAM, 10 GB disk (2 GB is plenty of use)
- Inbound 80 + 443, outbound HTTPS (Brevo mail, Cloudflare Turnstile, nothing else)
- A writable directory for `server/data/db.json` (~70 KB, grows slowly)
- **No database server, no Docker.** Node 22 + `sharp` and that's it.

## 1. Buy a server

Either works; the setup script handles both identically.

- **Oracle Cloud "Always Free"** — 0 zł forever, ARM Ampere 4 cores / 24 GB.
  Card required at signup, free tier not charged. Signup rejects some cards.
- **Hetzner Cloud CX22** — about €5.99/mo (≈25 zł), Nuremberg/Helsinki, very stable.

Pick the smallest instance. Add your SSH public key at creation if offered,
otherwise the root password is fine.

## 2. Upload the bundle

```bash
cd "/mnt/d/New folder/Elias_D_Drive/SecretSail"
scp backups/deploy/secretsail-deploy-*.tar.gz root@SERVER_IP:/tmp/
ssh root@SERVER_IP 'mkdir -p /opt && tar -xzf /tmp/secretsail-deploy-*.tar.gz -C /opt && mv /opt/secretsail /opt/secretsail.tmp && mkdir -p /opt/secretsail && cp -a /opt/secretsail.tmp/. /opt/secretsail/ && rm -rf /opt/secretsail.tmp'
```

(Simpler: `tar -xzf ... -C /opt` already yields `/opt/secretsail` — the copy dance
above is only there in case `/opt/secretsail` already exists.)

## 3. Provision

```bash
ssh root@SERVER_IP
cd /opt/secretsail
DOMAIN=secretsail.pl LETSENCRYPT_EMAIL=you@example.com bash deploy/setup.sh
```

The script installs Node 22, nginx, ufw, fail2ban, certbot; creates the
`secretsail` user; installs `sharp` in `runtime/`; enables the systemd unit;
enables nginx with a reverse proxy to `127.0.0.1:4000`; obtains a Let's Encrypt
certificate; and schedules nightly backups to `/var/backups/secretsail`.

With no DOMAIN it still installs everything and leaves the app on
`127.0.0.1:4000` for an IP-only smoke test (use `ssh -L 4000:127.0.0.1:4000`
to look at it).

## 4. DNS

At the domain registrar: `A` record `@` → server IP, `A` record `www` → server IP.
Wait for propagation, then run certbot (setup.sh does it, or rerun it).

## 5. Everyday commands

```bash
systemctl status secretsail        # is it up
journalctl -u secretsail -f        # live logs
systemctl restart secretsail       # after a code change
```

## 6. Shipping a new build from this machine

```bash
npm run build                                  # writes build.live/
deploy/deploy.sh root@SERVER_IP                 # frontend only, atomic swap
deploy/deploy.sh root@SERVER_IP code            # + server/*.js
deploy/pull-backup.sh root@SERVER_IP            # copy last night's data off-box
```

## 7. Things that behave differently once hosted

- `STATIC_DIR`, `DATA_DIR`, `HOST` come from the systemd unit (absolute paths).
  `.env` in `/opt/secretsail` carries the rest (Turnstile, Brevo) — keep it `600`.
- The `.env` values are read twice: systemd passes the file to Node *and*
  `server.js` parses it itself. Not a problem, just don't set conflicting values.
- The app binds `127.0.0.1` in production; only nginx is exposed. nginx replaces
  `X-Forwarded-For` with the real peer address so per-IP rate limits keep working.
- Stripe: nothing to change — `donate.stripe.com` is hosted by Stripe. Just keep
  the domain on the business website field in the Stripe dashboard after the move.

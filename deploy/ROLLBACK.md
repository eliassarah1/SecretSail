# Rolling back a SecretSail deployment

Written 30 October 2026 (Task 6B finding 4). This describes how to undo a
deploy that went wrong. It assumes the layout created by `deploy/deploy.sh`
and `deploy/secretsail.service`.

Live layout on the server:

```
/opt/secretsail/
  server/              server code        (data lives in server/data/)
  server.old.<STAMP>/  previous code, kept by deploy.sh when code mode is used
  server/data/         the database (secretsail.db, .msgkey, .secret)
  build.live/          the served frontend build
  build.live.old/      the previous frontend build
  .env                 secrets (never in git, never in a backup tarball)
/var/backups/secretsail/data-<STAMP>.tar.gz   nightly data backups, 14 days
```

Everything below is run on the server as root unless stated.

---

## Rule zero

**Do not "quickly fix" production.** Roll back first, get the site healthy,
then investigate on staging. A half-rolled-back state is worse than either
end state.

---

## Order of steps

1. Decide: is this a **frontend**, a **code**, or a **data** problem?
2. Take a backup of the CURRENT broken state (so the evidence survives).
3. Roll back the smallest thing that explains the fault.
4. Restart, then verify.
5. Tell the owner.
6. Afterwards: reproduce on staging before retrying.

Roll back frontend before code, and code before data. Data rollback loses
everything written since the backup, so it is last.

---

## Step 1 — take a snapshot of the broken state

Never debug by overwriting. Copy first:

```bash
STAMP=$(date +%Y%m%d_%H%M%S)
install -d -m 750 /root/ss-broken-$STAMP
cp -a /opt/secretsail/server/data /root/ss-broken-$STAMP/data
cp -a /opt/secretsail/.env          /root/ss-broken-$STAMP/.env
systemctl status secretsail --no-pager > /root/ss-broken-$STAMP/status.txt 2>&1
journalctl -u secretsail -n 500 --no-pager > /root/ss-broken-$STAMP/journal.txt 2>&1
```

The journal is the single most useful artefact. Keep it.

---

## Step 2 — roll back the frontend only

`deploy.sh` keeps the previous build as `build.live.old`. Swapping is two
moves, and the old one stays available:

```bash
systemctl stop secretsail
cd /opt/secretsail
mv build.live build.live.new-$STAMP      # keep the bad one, do not delete
mv build.live.old build.live
chown -R secretsail:secretsail build.live
systemctl start secretsail
```

If `build.live.old` does not exist (two deploys in a row without checking),
rebuild the previous commit on the workstation and deploy that instead.

---

## Step 3 — roll back the server code

Only if the deploy used code mode, which leaves `server.old.<STAMP>`:

```bash
ls -d /opt/secretsail/server.old.*        # pick the one before the bad deploy
systemctl stop secretsail
cd /opt/secretsail
mv server server.bad.$STAMP
cp -a server.old.<STAMP> server
chown -R secretsail:secretsail server
# data/ is NOT inside the code backup and must still be present:
ls -la server/data/secretsail.db
systemctl start secretsail
```

**`server/data/` must never be restored from a code backup** — `deploy.sh`
excludes it on purpose. If `server/data` is missing after this step, stop and
restore it from Step 4 before starting the service.

---

## Step 4 — roll back the database

This is the destructive one. It discards every account and every bottle
written after the backup was taken — **including any payment record**. Only do
it when the database itself is corrupt or a migration must be undone.

Pick the newest backup that predates the fault:

```bash
ls -lt /var/backups/secretsail/data-*.tar.gz | head
```

Check it before trusting it:

```bash
T=/var/backups/secretsail/data-<STAMP>.tar.gz
tar -tzf "$T" | head            # should list server/data/...
mkdir -p /tmp/restore-check && tar -xzf "$T" -C /tmp/restore-check
# integrity check on the extracted copy, using the same rollup the app uses:
node -e '
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync("/tmp/restore-check/server/data/secretsail.db");
  console.log(db.prepare("PRAGMA integrity_check").get());
  console.log("users", db.prepare("select count(*) c from users").get().c);
'
```

(The schema keeps each record as a JSON blob in a `data` column; `id` and the
`lname`/`lemail`/`lsub` index columns are the only real columns.)

Only if it prints `ok` and a plausible user count:

```bash
systemctl stop secretsail
cd /opt/secretsail/server
mv data data.broken.$STAMP
tar -xzf "$T" -C /opt/secretsail        # restores server/data
chown -R secretsail:secretsail data
systemctl start secretsail
```

**The database is only half of the data.** Bottle text is encrypted with
AES-256-GCM, and the key lives in `server/data/.msgkey`. If a backup is
restored from a period whose `.msgkey` differs from the current one, every
bottle reads as undecryptable garbage. `.msgkey` and `.secret` are inside the
nightly tarball, so restoring the whole `data/` directory together keeps them
in step. **Never restore `secretsail.db` alone from a different date than
`.msgkey`.** If `.msgkey` is lost, the bottles encrypted with it are gone
permanently — no recovery exists, by design.

### Restoring using a VACUUM INTO copy (the method proven on staging)

A `VACUUM INTO` file is a clean, fully-synced single file with no WAL sidecar.
It is safer to move than the live database, which may have
`secretsail.db-wal` and `-shm` files holding committed data:

```bash
systemctl stop secretsail
cd /opt/secretsail/server
cp -a data data.moved.$STAMP
mkdir data
cp /path/to/backup/secretsail.db     data/secretsail.db
cp /path/to/backup/.msgkey           data/.msgkey     # MUST match the DB date
cp /path/to/backup/.secret           data/.secret
chown -R secretsail:secretsail data
chmod 600 data/.msgkey data/.secret
systemctl start secretsail
```

Note there is **no `-wal` and no `-shm`** in the new `data/` — that is
correct. SQLite creates them on first write. Copying a stale `-wal` next to a
restored `.db` is how you get silent corruption; do not do it.

---

## Step 5 — the UNIQUE-index migration warning

`server/store-sqlite.js:226-228` creates three UNIQUE indexes at startup:

```sql
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lname  ON users(lname)  WHERE lname  IS NOT NULL
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lemail ON users(lemail) WHERE lemail IS NOT NULL
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lsub   ON users(lsub)   WHERE lsub   IS NOT NULL
```

`dedupeUsers()` runs before them to remove duplicates that would make the
index creation fail.

**Back up the database before deploying any change to these lines, and test
the migration on a copy first.** If duplicates survive dedupe, `CREATE UNIQUE
INDEX` throws during startup, the service fails to start, and a restart loop
begins — with no data lost but the site down. Prove it like this:

```bash
cp /opt/secretsail/server/data/secretsail.db /tmp/migtest.db
node -e '
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync("/tmp/migtest.db");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lname ON users(lname) WHERE lname IS NOT NULL");
  console.log("index ok");
'
```

If that throws, dedupe first, then deploy. Never run the migration against
the live file to "see what happens".

---

## Step 6 — verify after any rollback

Do all four. A 200 from `/api/health` alone proves very little — it only means
the process answered.

```bash
# 1. health + accurate counts
curl -fsS http://127.0.0.1:4000/api/health
# expect ok:true and user/message counts matching what you intended to restore

# 2. the public frontend actually serves
curl -fsS -o /dev/null -w "home %{http_code}\n" http://127.0.0.1:4000/

# 3. login works — a real sign-in, not just a page load
#    (use a known test account; this is the check that catches a broken session
#     secret or a schema mismatch that health does not touch)

# 4. one payment-return page renders
#    With payments off, /Sea?book=paid&session_id=x must render a page without a
#    server error. With payments on, run one real Stripe test-mode purchase if
#    Stripe keys allow, otherwise confirm the return page handles a bad session
#    id gracefully rather than 500.
curl -s -o /dev/null -w "booking %{http_code}\n" \
  "http://127.0.0.1:4000/Sea?book=paid&session_id=cs_test_rollback_check"
```

If a bottle was written before the rollback, check it still decrypts. A
`data` restore with the wrong `.msgkey` passes every check above and still has
silently destroyed every message — this is the only test that catches it.

The schema stores each record as a JSON blob in a `data` column, so counts come
from row counts and the readable state must be checked through the app:

```bash
node -e '
  const {DatabaseSync}=require("node:sqlite");
  const db=new DatabaseSync("/opt/secretsail/server/data/secretsail.db");
  console.log("messages:", db.prepare("select count(*) c from messages").get().c);
  console.log("users:",    db.prepare("select count(*) c from users").get().c);
  console.log("outside:",  db.prepare("select count(*) c from \"outside\"").get().c);
'
```
Then open `/Sea` in a browser and read one received bottle. If the text renders
as garbage or the map shows no bottles, the `.msgkey` does not match the
database — restore it from the same archive. Row counts alone cannot catch
this, because the rows are all present and merely unreadable.

---

## Step 7 — who to notify

- **Owner (site operator):** immediately, with what broke, what you rolled
  back, and whether anything was lost. If any payment may have been taken but
  not recorded, say so explicitly — that needs reconciling against the Stripe
  dashboard by hand.
- **Users:** only if data was lost or the site was down long enough to matter.
  A rolling-back deploy that recovered in a few minutes needs no announcement.
- **Nobody else.** There is no support desk and no on-call rotation.

---

## What is NOT recoverable

- Bottles whose `.msgkey` no longer exists. The encryption is honest: no key,
  no plaintext, no backdoor.
- Anything written after the last backup, once a database rollback happens.
- Stripe payments taken during a window where the app failed to record them —
  these must be reconciled manually in the Stripe dashboard.

State these plainly rather than implying a full recovery.

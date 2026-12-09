'use strict';
/**
 * SQLite persistence for SecretSail.
 *
 * Why this file exists
 * --------------------
 * The site used to keep everything in `data/db.json` and rewrite the whole file
 * on every change. That is fine for a few dozen records and quietly dangerous
 * beyond it: one save rewrites every row, a crash mid-write can truncate the
 * store, and there is no way to ask the data a question.
 *
 * This module makes SQLite the source of truth (still one file:
 * `data/secretsail.db`, WAL mode) while the server keeps its in-memory arrays.
 * The arrays are the working copy; every save is a diff written in one
 * transaction, so only changed rows touch the disk.
 *
 * Design notes
 * ------------
 * - One table per collection, `id INTEGER PRIMARY KEY` + `data TEXT` holding the
 *   record exactly as the app already shapes it. That keeps the migration
 *   honest (nothing is reinterpreted) and lets the app keep its current code.
 * - A `meta` table keeps the id counters (`seq`) and the one-time import flag.
 * - Deletes are guarded: a save that would empty a non-empty table is refused
 *   and logged, mirroring the old `looksLikeWipe` protection.
 * - Backups are taken at startup with `VACUUM INTO` (consistent, no WAL tail)
 *   and the newest 5 are kept, same policy as the old .bak-* files.
 * - Requires node:sqlite (Node >= 22.5). No native build, no npm dependency.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

/* How many startup backups to keep. Env-configurable so a bigger server can
 * keep more, and a small disk can keep fewer, without editing code. */
const BACKUPS_KEPT = (() => {
  const n = Number(process.env.SECRETSAIL_BACKUPS_KEPT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 14;
})();

/* Unique-enough backup stamp: milliseconds + pid.
 * Before the fix this was `.slice(0, 19)` on an ISO string, i.e. whole
 * seconds, so two starts in the same second produced the SAME filename.
 * VACUUM INTO refuses to overwrite, the error was swallowed, and the backup
 * was silently not taken (Gate 4, F-G4-2). */
function backupStamp(d = new Date()) {
  const iso = d.toISOString().replace(/[:.]/g, '-');
  // 2026-10-29T19-37-34-123Z -> keep date, time, ms, then the pid
  return iso.slice(0, 23) + '-p' + process.pid;
}


function openStore(opts) {
  const {
    dir,
    dbFileName = 'secretsail.db',
    loadJson,          // () => { users, messages, seq }  (first-run import)
    loadJsonOutside,   // () => { bottles, seq }          (first-run import)
    log = console,
  } = opts;

  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, dbFileName);
  const isNew = !fs.existsSync(file);

  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users    (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS outside  (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS meta     (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_author ON messages(json_extract(data, \'$.authorId\'))');
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(json_extract(data, \'$.createdAt\'))');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_email ON users(json_extract(data, \'$.email\'))');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_username ON users(json_extract(data, \'$.userName\'))');

  /* ---------------------------------------------------- uniqueness (F-G4-1)
   * The app's clash checks were the ONLY thing keeping userName/email/sub
   * unique, and they ran in JavaScript across an await — so two concurrent
   * registers both passed the check and both wrote. Uniqueness belongs in the
   * database, where a second writer cannot slip past it.
   *
   * The data lives in a JSON blob, so the keys are COMPUTED columns:
   *   lname — trimmed + lowercased userName  (matches the app's comparison)
   *   lemail — trimmed + lowercased email, NULL when empty (so many accounts
   *           may have no email; '' would collide with itself)
   *   lsub  — googleSub, NULL when unset
   * UNIQUE over a column with NULLs allows any number of NULLs, which is
   * exactly the "optional email / no Google link" case.
   *
   * Existing rows are backfilled first; duplicate rows are resolved by
   * dedupeUsers() before the index is created, so CREATE UNIQUE INDEX cannot
   * fail on a legacy database. */
  const hasCol = (tbl, col) =>
    db.prepare(`PRAGMA table_info('${tbl}')`).all().some((c) => c.name === col);

  if (!hasCol('users', 'lname')) db.exec('ALTER TABLE users ADD COLUMN lname TEXT');
  if (!hasCol('users', 'lemail')) db.exec('ALTER TABLE users ADD COLUMN lemail TEXT');
  if (!hasCol('users', 'lsub')) db.exec('ALTER TABLE users ADD COLUMN lsub TEXT');

  /* Deleted accounts (F-G4-3) blank their userName and email. An empty string
   * is a VALUE, so UNIQUE would let exactly ONE deleted account occupy '' and
   * then reject every later deletion — the row silently never reached disk and
   * DELETE /api/me still answered 200. '' must normalise to NULL, exactly like
   * a missing email: UNIQUE over NULLs permits any number of tombstones.
   *
   * The triggers are DROPPED and recreated rather than IF NOT EXISTS, so a
   * database created by the earlier version picks up the NULL rule too. */
  db.exec('DROP TRIGGER IF EXISTS users_norm_ai');
  db.exec('DROP TRIGGER IF EXISTS users_norm_au');
  db.exec(`
    CREATE TRIGGER users_norm_ai AFTER INSERT ON users BEGIN
      UPDATE users SET
        lname  = nullif(lower(trim(coalesce(json_extract(NEW.data, '$.userName'), ''))), ''),
        lemail = nullif(lower(trim(coalesce(json_extract(NEW.data, '$.email'), ''))), ''),
        lsub   = nullif(trim(coalesce(json_extract(NEW.data, '$.googleSub'), '')), '')
      WHERE id = NEW.id;
    END;
  `);
  db.exec(`
    CREATE TRIGGER users_norm_au AFTER UPDATE OF data ON users BEGIN
      UPDATE users SET
        lname  = nullif(lower(trim(coalesce(json_extract(NEW.data, '$.userName'), ''))), ''),
        lemail = nullif(lower(trim(coalesce(json_extract(NEW.data, '$.email'), ''))), ''),
        lsub   = nullif(trim(coalesce(json_extract(NEW.data, '$.googleSub'), '')), '')
      WHERE id = NEW.id;
    END;
  `);

  const migrated = { deduped: [], ranAt: null };

  function backfillNorm() {
    db.exec(`
      UPDATE users SET
        lname  = nullif(lower(trim(coalesce(json_extract(data, '$.userName'), ''))), ''),
        lemail = nullif(lower(trim(coalesce(json_extract(data, '$.email'), ''))), ''),
        lsub   = nullif(trim(coalesce(json_extract(data, '$.googleSub'), '')), '')
    `);
  }

  /* Resolve pre-existing duplicates deterministically. The account a person is
   * actually using keeps the name (email first, then recent activity); the
   * abandoned copy is renamed to a name that still passes the username rule,
   * and keeps its email unless another account already holds that address.
   * This only ever touches rows that the buggy code already created — a clean
   * database is untouched.
   *
   * TASK 7 (2026-10-30): the old policy appended `~dup<id>`, which contains a
   * character the username rule rejects (/^[\p{L}\p{N} ._-]{2,32}$/u,
   * server.js:1893). The migration therefore produced accounts that the boot
   * audit immediately flagged as non-conforming — the migration created the
   * very problem the audit reports. The suffix is now a plain space plus the
   * id, which satisfies the rule. It also detached the email unconditionally,
   * silently costing a member their password recovery when no other account
   * held that address; the email is now only cleared on a genuine clash. */
  /* Mirror of the username rule in server.js:1893. Duplicated here rather than
   * imported because store-sqlite.js is required by server.js and importing
   * back would be a cycle. The two MUST stay in step — if the rule in
   * server.js changes, change this too. Used only to guarantee the migration
   * never emits a name the app would then flag as invalid. */
  const STORE_USERNAME_OK = /^[\p{L}\p{N} ._-]{2,32}$/u;

  /** A duplicate name that satisfies the username rule and is still free.
   *  Falls back to appending more of the id if the first choice is taken. */
  function freeUserName(base, id) {
    const trimmed = String(base == null ? '' : base).trim();
    const max = 32;
    const candidates = [];
    candidates.push(`${trimmed} ${id}`);
    // Longer id or a counter if the simple form is too long or already used.
    for (let n = 2; n < 50; n += 1) candidates.push(`${trimmed} ${id}.${n}`);
    for (const c of candidates) {
      const s = c.trim();
      if (!s || s.length > max) continue;
      if (!STORE_USERNAME_OK.test(s)) continue;
      const taken = db.prepare(
        "SELECT 1 FROM users WHERE lname = lower(trim(?)) LIMIT 1"
      ).get(s);
      if (!taken) return s;
    }
    // Last resort: a guaranteed-valid generated name rather than an invalid one.
    return `user ${id}`;
  }

  /* --- which duplicate keeps the name? ------------------------------------
   * TASK 7 (user decision 2026-10-30): id order is a bad proxy for "the
   * account in use". Live data had the ABANDONED row (no email, never seen
   * after the day it was made) at the lower id and the account the real
   * member signs in with at the higher one, so "lowest id wins" renamed the
   * wrong person.
   *
   * The keeper is the row a person is actually using:
   *   1. has an email (only that row can receive password recovery), then
   *   2. most recent lastSeenAt (recent activity beats an old id), then
   *   3. highest id (last resort, keeps the outcome deterministic).
   * Rename candidates are ordered the opposite way: no email first, then the
   * OLDEST lastSeenAt. An account with an email is therefore only ever
   * renamed when EVERY row in the group has one, and the most recently seen
   * row is never a candidate while a quieter alternative exists. When that
   * unavoidable case happens it is logged, and the email is still kept
   * (detaching is reserved for a genuine address clash). */
  function hasEmailOf(u) {
    return String(u.email || '').trim() !== '';
  }
  function lastSeenMs(u) {
    const t = Date.parse(u.lastSeenAt || u.lastSeen || u.createdAt || 0);
    return Number.isFinite(t) ? t : 0;
  }

  function dedupeUsers() {
    const out = [];
    /* The AFTER UPDATE trigger recomputes lname/lemail/lsub on every write, so
     * renaming row #2 while row #1 still holds the old lname would hit the new
     * UNIQUE index mid-loop. Clear the computed columns first (nothing is
     * indexed yet on a fresh migration, but be explicit and safe), then let
     * the trigger repopulate them as we go. */
    db.exec("UPDATE users SET lname = NULL, lemail = NULL, lsub = NULL WHERE lname IS NOT NULL OR lemail IS NOT NULL OR lsub IS NOT NULL");
    const dupNames = db.prepare(
      "SELECT lower(trim(json_extract(data, '$.userName'))) ln, COUNT(*) c FROM users "
      + "WHERE json_extract(data, '$.userName') IS NOT NULL AND trim(json_extract(data, '$.userName')) <> '' "
      + 'GROUP BY ln HAVING c > 1'
    ).all();
    for (const d of dupNames) {
      const rows = db.prepare(
        "SELECT id, data FROM users WHERE lower(trim(json_extract(data, '$.userName'))) = ? ORDER BY id"
      ).all(d.ln);
      const parsed = rows.map((r) => ({ id: r.id, u: JSON.parse(r.data) }));
      /* Which emails in this group are held by more than one member? Only those
       * are a clash worth detaching. A unique address must be left alone. */
      const emailCounts = new Map();
      for (const p of parsed) {
        const e = String(p.u.email || '').trim().toLowerCase();
        if (e) emailCounts.set(e, (emailCounts.get(e) || 0) + 1);
      }
      /* Choose the victim(s). Rule, in order:
       *   1. a row with NO email, and
       *   2. the OLDEST lastSeenAt among those,
       * and never the most recently seen row, and never an email holder,
       * as long as such a row exists in the group.
       * If every row has an email (or the only email-less row is also the
       * most recently seen), no candidate can satisfy both prohibitions; the
       * least recently seen row is renamed instead, its email is KEPT, and
       * the corner case is logged. Leaving the duplicate in place is not an
       * option: the UNIQUE index would then fail to build. */
      let remaining = parsed.slice();
      while (remaining.length > 1) {
        const newestMs = Math.max(...remaining.map((p) => lastSeenMs(p.u)));
        const pool = remaining.filter((p) => !hasEmailOf(p.u) && lastSeenMs(p.u) < newestMs);
        let victim;
        if (pool.length) {
          victim = pool.sort((a, b) => lastSeenMs(a.u) - lastSeenMs(b.u) || a.id - b.id)[0];
        } else {
          victim = remaining.slice().sort((a, b) => lastSeenMs(a.u) - lastSeenMs(b.u) || a.id - b.id)[0];
          console.warn(`[store] dedupe: name group "${d.ln}" has no email-less, non-recent`
            + ` duplicate; renaming the least recently seen account #${victim.id} (email kept)`);
        }
        const u = victim.u;
        const old = u.userName;
        const newName = freeUserName(old, u.id);
        u.userName = newName;
        const e = String(u.email || '').trim().toLowerCase();
        const clashes = e && (emailCounts.get(e) || 0) > 1;
        if (clashes) u.email = '';
        u.dedupeNote = `renamed from "${old}" to "${newName}" at ${new Date().toISOString()} (concurrency duplicate`
          + (clashes ? '; email detached, address also held by another account)' : '; email kept, no clash)');
        db.prepare('UPDATE users SET data = ? WHERE id = ?').run(JSON.stringify(u), victim.id);
        out.push({ id: victim.id, from: old, to: newName, emailDetached: !!clashes });
        remaining = remaining.filter((p) => p.id !== victim.id);
      }
    }
    const dupEmails = db.prepare(
      "SELECT nullif(lower(trim(coalesce(json_extract(data,'$.email'), ''))), '') le, COUNT(*) c FROM users "
      + 'GROUP BY le HAVING c > 1 AND le IS NOT NULL'
    ).all();
    for (const d of dupEmails) {
      const rows = db.prepare(
        "SELECT id, data FROM users WHERE nullif(lower(trim(coalesce(json_extract(data,'$.email'), ''))), '') = ? ORDER BY id"
      ).all(d.le);
      for (const r of rows.slice(1)) {
        const u = JSON.parse(r.data);
        const old = u.email;
        u.email = '';
        u.dedupeNote = (u.dedupeNote ? u.dedupeNote + '; ' : '')
          + `email "${old}" detached at ${new Date().toISOString()} (duplicate)`;
        db.prepare('UPDATE users SET data = ? WHERE id = ?').run(JSON.stringify(u), u.id);
        out.push({ id: u.id, emailDetached: old });
      }
    }
    const dupSubs = db.prepare(
      "SELECT nullif(trim(coalesce(json_extract(data,'$.googleSub'), '')), '') ls, COUNT(*) c FROM users "
      + 'GROUP BY ls HAVING c > 1 AND ls IS NOT NULL'
    ).all();
    for (const d of dupSubs) {
      const rows = db.prepare(
        "SELECT id, data FROM users WHERE nullif(trim(coalesce(json_extract(data,'$.googleSub'), '')), '') = ? ORDER BY id"
      ).all(d.ls);
      for (const r of rows.slice(1)) {
        const u = JSON.parse(r.data);
        delete u.googleSub;
        u.dedupeNote = (u.dedupeNote ? u.dedupeNote + '; ' : '')
          + `googleSub detached at ${new Date().toISOString()} (duplicate)`;
        db.prepare('UPDATE users SET data = ? WHERE id = ?').run(JSON.stringify(u), u.id);
        out.push({ id: u.id, subDetached: true });
      }
    }
    return out;
  }

  /* The whole migration is ONE transaction: either the dedupe and all three
   * unique indexes land, or nothing does and the DB is exactly as it was.
   * meta.schema.unique_v1 makes it idempotent — a second start does no work. */
  function migrateUniqueness() {
    if (metaRaw('schema.unique_v1') === '1') return { skipped: true, deduped: [] };
    if (db.isTransaction) throw new Error('migrateUniqueness called inside a transaction');
    db.exec('BEGIN IMMEDIATE');
    try {
      const t0 = Date.now();
      const deduped = dedupeUsers();
      backfillNorm();
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lname  ON users(lname)  WHERE lname  IS NOT NULL');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lemail ON users(lemail) WHERE lemail IS NOT NULL');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS uq_users_lsub   ON users(lsub)   WHERE lsub   IS NOT NULL');
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('schema.unique_v1', '1');
      db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('schema.unique_v1.at', new Date(t0).toISOString());
      db.exec('COMMIT');
      migrated.deduped = deduped;
      migrated.ranAt = new Date(t0).toISOString();
      if (deduped.length) {
        log.error(`[store] uniqueness migration resolved ${deduped.length} duplicate row(s): `
          + deduped.map((d) => `#${d.id}`).join(', '));
      }
      return { skipped: false, deduped };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  function metaRaw(k) {
    const r = db.prepare('SELECT value FROM meta WHERE key = ?').get(k);
    return r ? r.value : null;
  }

  migrateUniqueness();

  const q = {
    selectAll: {
      users: db.prepare('SELECT id, data FROM users'),
      messages: db.prepare('SELECT id, data FROM messages'),
      outside: db.prepare('SELECT id, data FROM outside'),
    },
    upsert: {
      users: db.prepare('INSERT INTO users (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'),
      messages: db.prepare('INSERT INTO messages (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'),
      outside: db.prepare('INSERT INTO outside (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data'),
    },
    del: {
      users: db.prepare('DELETE FROM users WHERE id = ?'),
      messages: db.prepare('DELETE FROM messages WHERE id = ?'),
      outside: db.prepare('DELETE FROM outside WHERE id = ?'),
    },
    count: {
      users: db.prepare('SELECT COUNT(*) AS n FROM users'),
      messages: db.prepare('SELECT COUNT(*) AS n FROM messages'),
      outside: db.prepare('SELECT COUNT(*) AS n FROM outside'),
    },
    getMeta: db.prepare('SELECT value FROM meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };

  /* ---------------------------------------------------------------- meta */
  const meta = (k, fallback = null) => {
    const r = q.getMeta.get(k);
    return r ? r.value : fallback;
  };
  const setMeta = (k, v) => q.setMeta.run(k, String(v));

  /* -------------------------------------------------------------- backup */
  function backup() {
    const base = backupStamp();
    // Retry with a numeric suffix if the name is somehow taken (same ms AND
    // same pid happens when backup() is called twice in one tick, e.g. a
    // restart loop or a test harness). Never overwrite, never give up quietly.
    let target = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const name = attempt === 0 ? `${file}.bak-${base}` : `${file}.bak-${base}-${attempt}`;
      if (fs.existsSync(name)) continue;
      try {
        db.exec(`VACUUM INTO '${name.replace(/'/g, "''")}'`);
        target = name;
        break;
      } catch (e) {
        // A real failure (disk full, corruption) is NOT a name collision —
        // report it and stop rather than burn 100 attempts on it.
        log.error(`[store] backup FAILED (attempt ${attempt + 1}): ${e.message}`);
        return null;
      }
    }
    if (!target) {
      log.error('[store] backup FAILED: could not find a free filename after 100 attempts');
      return null;
    }
    try {
      const olds = fs.readdirSync(dir)
        .filter((f) => f.startsWith(path.basename(file) + '.bak-'))
        .sort();
      while (olds.length > BACKUPS_KEPT) {
        try { fs.unlinkSync(path.join(dir, olds.shift())); } catch {}
      }
    } catch (e) {
      // Retention failure must not lose the backup we just took.
      log.error('[store] backup retention cleanup failed: ' + e.message);
    }
    return target;
  }

  /* -------------------------------------------------------------- import */
  function importOnce() {
    if (meta('imported') === '1') return false;
    let users = [], messages = [], seq = { user: 0, message: 0 };
    let bottles = [], seqOutside = 0;

    try {
      if (loadJson) {
        const j = loadJson();
        users = j.users || [];
        messages = j.messages || [];
        seq = j.seq || seq;
      }
    } catch (e) {
      // readJson/quarantine already refused to start on a corrupt file; if we
      // somehow get here, do NOT mark the import done — a later start can retry.
      log.error('[store] db.json import skipped: ' + e.message);
      return false;
    }
    try {
      if (loadJsonOutside) {
        const o = loadJsonOutside();
        bottles = o.bottles || [];
        seqOutside = o.seq || bottles.length;
      }
    } catch (e) {
      log.error('[store] outside.json import skipped: ' + e.message);
    }

    db.exec('BEGIN');
    try {
      for (const u of users) q.upsert.users.run(u.id, JSON.stringify(u));
      for (const m of messages) q.upsert.messages.run(m.id, JSON.stringify(m));
      for (const b of bottles) q.upsert.outside.run(b.id, JSON.stringify(b));
      setMeta('seq.user', seq.user || 0);
      setMeta('seq.message', seq.message || 0);
      setMeta('seq.outside', seqOutside || 0);
      setMeta('imported', '1');
      db.exec('COMMIT');
      log.log(`[store] imported db.json: ${users.length} users, ${messages.length} messages, ` +
              `outside.json: ${bottles.length} bottles`);
      if (!meta('imported.at')) setMeta('imported.at', new Date().toISOString());
      return true;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  /* ---------------------------------------------------------------- load */
  const readTable = (tbl) => q.selectAll[tbl].all().map((r) => JSON.parse(r.data));

  function load() {
    importOnce();
    /* Gate 3B/F-G3-1: processed Stripe event ids are persisted here. Without
     * this the webhook's replay protection would reset on every restart and a
     * re-delivered event would be acted on twice (e.g. re-unlocking a refunded
     * book). Parsed defensively — a corrupt value must not stop the app booting. */
    let stripeEvents = {};
    try {
      const raw = meta('stripe.events', '');
      if (raw) stripeEvents = JSON.parse(raw) || {};
    } catch { stripeEvents = {}; }
    return {
      users: readTable('users'),
      messages: readTable('messages'),
      seq: {
        user: Number(meta('seq.user', 0)),
        message: Number(meta('seq.message', 0)),
      },
      stripeEvents,
    };
  }

  function loadOutside() {
    return {
      bottles: readTable('outside'),
      seq: Number(meta('seq.outside', 0)),
    };
  }

  /* ---------------------------------------------------------------- sync */
  // What we last wrote per table: id -> JSON string. Diffing against this means
  // a save writes only the rows that actually changed.
  const written = { users: new Map(), messages: new Map(), outside: new Map() };

  /** Seed the diff map from what is currently on disk (after load). */
  function prime() {
    for (const tbl of ['users', 'messages', 'outside']) {
      written[tbl].clear();
      for (const r of q.selectAll[tbl].all()) written[tbl].set(r.id, r.data);
    }
  }

  function syncTable(tbl, rows) {
    const seen = new Set();
    let upserts = 0;
    for (const row of rows) {
      if (!row || row.id === undefined || row.id === null) {
        log.error(`[store] ${tbl}: row without id skipped`);
        continue;
      }
      const id = Number(row.id);
      seen.add(id);
      const json = JSON.stringify(row);
      if (written[tbl].get(id) !== json) {
        try {
          q.upsert[tbl].run(id, json);
          written[tbl].set(id, json);
          upserts += 1;
        } catch (e) {
          /* A UNIQUE index caught a duplicate the app should already have
           * refused. Two cases:
           *  - users: the in-memory array held a clash (a bug, or a legacy
           *    row). Refuse just this row, keep the rest of the save, and say
           *    so loudly. Dropping the whole batch would be worse.
           *  - anything else: rethrow, it is not a uniqueness case. */
          if (tbl === 'users' && isUniqueViolation(e)) {
            log.error(`[store] users: refused duplicate row #${id} `
              + `(userName="${row.userName}", email="${row.email ? '[set]' : ''}") `
              + '— UNIQUE index rejected it: ' + e.message);
            continue;
          }
          throw e;
        }
      }
    }

    // deletes
    const gone = [];
    for (const id of written[tbl].keys()) if (!seen.has(id)) gone.push(id);
    if (gone.length) {
      const onDisk = q.count[tbl].get().n;
      if (rows.length === 0 && onDisk > 0) {
        log.error(`[store] BLOCKED an empty write over ${tbl} (${onDisk} rows on disk). ` +
                  'This looks like data loss; existing rows were left untouched.');
      } else {
        for (const id of gone) {
          q.del[tbl].run(id);
          written[tbl].delete(id);
        }
      }
    }
    return upserts;
  }

  function syncMain(dbObj) {
    db.exec('BEGIN');
    try {
      const u = syncTable('users', dbObj.users || []);
      const m = syncTable('messages', dbObj.messages || []);
      setMeta('seq.user', dbObj.seq ? dbObj.seq.user || 0 : 0);
      setMeta('seq.message', dbObj.seq ? dbObj.seq.message || 0 : 0);
      // Gate 3B: keep the seen-webhook-event ids across restarts, or replay
      // protection is lost every time the process comes back up.
      setMeta('stripe.events', JSON.stringify(dbObj.stripeEvents || {}));
      db.exec('COMMIT');
      return { users: u, messages: m };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  function syncOutside(outsideObj) {
    db.exec('BEGIN');
    try {
      const n = syncTable('outside', outsideObj.bottles || []);
      setMeta('seq.outside', outsideObj.seq || 0);
      db.exec('COMMIT');
      return { outside: n };
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  function counts() {
    return {
      users: q.count.users.get().n,
      messages: q.count.messages.get().n,
      outside: q.count.outside.get().n,
    };
  }

  function close() {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch {}
    try { db.close(); } catch {}
  }

  if (!isNew) backup();

  /* ------------------------------------------------------------------ tx
   * A synchronous transaction helper for the server's check-then-write paths
   * (register / rename / email change / claim). BEGIN IMMEDIATE takes the
   * write lock up front, so a second writer waits (busy_timeout) rather than
   * reading a stale snapshot. The callback runs with no awaits possible —
   * node:sqlite is synchronous — which is exactly the property the old code
   * lacked. Any throw rolls back. */
  function tx(fn) {
    if (db.isTransaction) return fn();          // already inside: just run
    db.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  /** True when the error came from one of the unique indexes. */
  function isUniqueViolation(e) {
    return !!e && (e.errcode === 2067 || e.errcode === 1555
      || /UNIQUE constraint failed/i.test(String(e.message)));
  }

  return {
    file, load, loadOutside, prime, syncMain, syncOutside, counts, backup, close, importOnce,
    tx, isUniqueViolation,
    /** Exposed for tests + the deploy checklist: what the migration did. */
    migration: migrated,
  };
}

module.exports = { openStore };

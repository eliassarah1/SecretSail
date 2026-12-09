/**
 * SecretSail backend — zero-dependency Node.js API.
 *
 * Run:  node server/server.js          (default port 4000)
 * Env:  PORT=4000  DATA_DIR=server/data
 *
 * Storage is a JSON file (server/data/db.json). Passwords are hashed with
 * scrypt + per-user salt. Sessions are HS256 JWTs signed with a key generated
 * on first run into server/data/.secret (gitignored).
 *
 * Endpoints
 *   POST   /api/auth/register   {userName,email,password,city?,country?}
 *   POST   /api/auth/login      {userName,password}      (userName may be an email)
 *   POST   /api/auth/google     {credential}
 *   GET    /api/me              auth  -> profile (includes city)
 *   PATCH  /api/me              auth  {userName,email,photo,bio,city,country,password}
 *   GET    /api/messages?box=sent|received&type=secret|confession|apology|motivation|diary|gratitude
 *                               received = your inbox, plus a throttled random release
 *   POST   /api/messages        auth  {type,text}        -> a bottle into the sea
 *   POST   /api/bottle          NO AUTH {type,text,city?} -> the outside reserve table
 *   PATCH  /api/messages/:id    auth  {read?:bool,openMessage?:bool}
 *   DELETE /api/messages/:id    auth
 *   GET    /api/health
 *   GET    /api/stats           pool sizes, active users, reserve state
 *
 * THE BOTTLE MODEL (a message you send cannot be aimed)
 * ---------------------------------------------------------------------------
 * Sending never names a recipient. A bottle drops into one open pool and the
 * server alone decides who gets it, one recipient per bottle:
 *   1. user bottles   (db.json      -> `messages`)  written by signed-in users
 *   2. outside bottles(outside.json -> `bottles`)   written with NO login at all
 * On receive the server hands over a bottle at most once per cooldown, picked
 * uniformly at random from the pool, never one you wrote. The outside table is
 * a reserve: it is only tapped when the signed-in pool runs dry, or when the
 * number of active users has fallen below RESERVE_MIN_ACTIVE_USERS.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const zlib = require('zlib');
const ogCard = require('./og-card');
const path = require('path');
const crypto = require('crypto');
const drift = require('./drift');
const searoute = require('./searoute');
const shore = require('./shore');
const { publicVoyage, publicVoyageOutside, publicTrail, assertClean } = require('./public');
const mailer = require('./mailer');
const bookPdf = require('./bookpdf');
const paySandbox = require('./pay-sandbox');
const paySol = require('./pay-sol');

/* The server reads its secrets — the Turnstile pair and the mail provider key —
 * from `.env` at the project root. Nothing loaded that file, so any launch that
 * was not spelled `node --env-file=.env ...` silently ran with the bot check
 * and email switched OFF while looking perfectly healthy. That is exactly the
 * kind of quiet downgrade this app cannot afford, so the file is loaded here,
 * in code, and the `server` npm script passes --env-file-if-exists as well.
 * Values already present in the environment win: a real env var set by an
 * operator must never be overwritten by a dotfile. */
try {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
  }
} catch (err) {
  console.warn('could not read .env:', err.message);
}


const PORT = Number(process.env.PORT || 4000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, '.secret');
// The seven types a bottle can be. `Diary` (capital D) is the legacy spelling and
// is still accepted on the way in; it is normalised to lowercase on save.
const TYPES = ['secret', 'confession', 'apology', 'motivation', 'diary', 'gratitude', 'thoughts'];
const normalType = (t) => {
  const k = String(t || '').trim().toLowerCase();
  return TYPES.includes(k) ? k : 'secret';
};
const TOKEN_DAYS = 30;

/* ------------------------------------------------------- delivery tuning knobs
 * All overridable from the environment so the feel can be changed without a
 * code edit:  DELIVERY_COOLDOWN_MIN=10 RESERVE_MIN_ACTIVE_USERS=10 node server/server.js
 */
/** A user is handed at most one bottle per cooldown (minutes). */
const DELIVERY_COOLDOWN_MIN = Number(process.env.DELIVERY_COOLDOWN_MIN || 10);
/** Random extra delay added to each cooldown, so arrivals are not metronomic. */
const DELIVERY_COOLDOWN_JITTER_MIN = Number(process.env.DELIVERY_COOLDOWN_JITTER_MIN || 6);
/** Window used to decide who counts as an active user (days). */
const ACTIVE_WINDOW_DAYS = Number(process.env.ACTIVE_WINDOW_DAYS || 7);
/** Below this many active users the outside reserve starts feeding inboxes. */
const RESERVE_MIN_ACTIVE_USERS = Number(process.env.RESERVE_MIN_ACTIVE_USERS || 10);
/** How long an outside bottle may sit before it is eligible for the reserve. */
const RESERVE_MIN_AGE_MIN = Number(process.env.RESERVE_MIN_AGE_MIN || 0);
/** Anonymous sends allowed per IP per hour. */
const OUTSIDE_PER_IP_PER_HOUR = Number(process.env.OUTSIDE_PER_IP_PER_HOUR || 10);

/* ------------------------------------------------------- shore claim window
 * A bottle is aimed at a SHORE, and assigned to one person on that shore at a
 * time. If they do not open it inside the claim window it rotates silently to
 * the next person on the same shore — the voyage position never moves, so no
 * one can see the holder change. After ROTATION_MAX holders it becomes
 * unclaimed and any member of that shore may collect it. After SINK_AFTER it
 * is retired for good.
 */
/** How long one named holder has to open a bottle (3 days). */
const CLAIM_WINDOW_MIN = Number(process.env.CLAIM_WINDOW_MIN || 4320);
/** How many named holders before the bottle is opened to the whole shore (10). */
const ROTATION_MAX = Number(process.env.ROTATION_MAX || 10);
/** Hard lifetime — after this an unread bottle sinks (60 days). */
const SINK_AFTER_MIN = Number(process.env.SINK_AFTER_MIN || 86400);

/**
 * How long a SUNK (never read, expired) bottle is kept before it is deleted
 * outright. Sinking only marks it; without this the records accumulate in
 * db.json forever and the file grows without bound on a long-running site.
 * Read bottles are never purged — someone heard that one, and the app's
 * promise is that a message someone read does not evaporate.
 */
const PURGE_SUNK_AFTER_DAYS = Number(process.env.PURGE_SUNK_AFTER_DAYS || 30);

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ------------------------------------------------------------------ storage */

const OUTSIDE_FILE = path.join(DATA_DIR, 'outside.json');

const empty = () => ({ users: [], messages: [], seq: { user: 0, message: 0 } });
const emptyOutside = () => ({ bottles: [], seq: 0 });

/**
 * The moment a bottle entered the world, in ms — used to order every list
 * newest-first. Prefers the voyage's `thrownAt`, falls back to `createdAt`, and
 * finally to the numeric id so a legacy record with no timestamp still sorts
 * sensibly instead of collapsing to 0.
 */
function messageTime(m) {
  if (!m) return 0;
  const t = Date.parse((m.drift && m.drift.thrownAt) || m.createdAt || 0);
  if (Number.isFinite(t) && t > 0) return t;
  return Number(m.id) || 0;
}

/**
 * Read a JSON store, and NEVER silently discard an unreadable one.
 *
 * The old version caught every error and returned the empty fallback. That is
 * catastrophic for a file-backed store: the process comes up holding an empty
 * database, and the very first write rewrites the file from memory — the real
 * data is gone, with no error and nothing to recover from. A single truncated
 * byte in db.json would therefore erase every user and every message.
 *
 * So a parse failure is now a HARD STARTUP FAILURE:
 *   1. the unreadable file is copied to a timestamped .corrupt-<ts> sibling,
 *      so the bytes still exist to be repaired by hand;
 *   2. the process refuses to start (throw), because serving an empty store is
 *      indistinguishable from "your account is gone" to every user;
 *   3. a missing file (first run) is still fine — that is empty, not corrupt.
 */
function readJson(file, fallback, fixup) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback(); // genuinely absent: first run
    throw new Error(`cannot read ${file}: ${e.message}`);
  }
  if (!raw.trim()) {
    // An empty file is corruption, not an empty database: our own writer never
    // produces a zero-byte store. Treat it like unparseable.
    return quarantine(file, raw, new Error('file is empty'));
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return quarantine(file, raw, e);
  }
  return fixup(parsed);
}

/** Preserve an unreadable store and abort startup. Never overwrite real data. */
function quarantine(file, raw, err) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const copy = `${file}.corrupt-${stamp}`;
  try {
    fs.writeFileSync(copy, raw);
    console.error(`[store] ${file} is unreadable (${err.message}).`);
    console.error(`[store] raw bytes preserved at ${copy}`);
    console.error('[store] refusing to start with an empty database. Repair the file, then restart.');
  } catch (e) {
    console.error(`[store] ${file} is unreadable and could not be copied: ${e.message}`);
  }
  throw new Error(
    `refusing to start: ${file} is not valid JSON. ` +
      `The original bytes were saved next to it as .corrupt-<timestamp>. ` +
      `Fix or restore that file, then start again.`
  );
}

/* ------------------------------------------------------------------ SQLite
 * Storage moved from data/db.json to data/secretsail.db (one SQLite file).
 * The arrays below stay in memory as the working copy; every save writes only
 * the rows that changed, inside a single transaction. See store-sqlite.js.
 *
 * The old JSON files are NOT deleted: on the very first start the contents are
 * imported once (flagged in the store's meta table), and after that db.json /
 * outside.json stay on disk as a frozen backup of the pre-migration state.
 */
const store = require('./store-sqlite').openStore({
  dir: DATA_DIR,
  loadJson: () =>
    readJson(DB_FILE, empty, (d) => {
      d.users = d.users || [];
      d.messages = d.messages || [];
      d.seq = d.seq || { user: 0, message: 0 };
      return d;
    }),
  loadJsonOutside: () =>
    readJson(OUTSIDE_FILE, emptyOutside, (o) => {
      o.bottles = o.bottles || [];
      o.seq = o.seq || o.bottles.length;
      return o;
    }),
});

let db = store.load();
let outside = store.loadOutside();
store.prime();

/* Is this account's book currently unlocked?
 *
 * Gate 3B/F-G3-1: a paid book can be REVOKED (refund, chargeback, cancelled
 * subscription) without erasing the sale record. Every access decision must go
 * through this helper rather than testing `book.paidAt` directly — otherwise a
 * revoked book keeps downloading. */
const bookIsActive = (u) => !!(u && u.book && u.book.paidAt && !u.book.revokedAt);

/** Persist the main store (users + messages). Synchronous and transactional:
 *  when this returns, the change is on disk. Small diffs, so the old 50 ms
 *  coalescing window only bought a chance to lose a write. */
const save = () => {
  try {
    store.syncMain(db);
  } catch (e) {
    console.error('[store] save failed: ' + e.message);
  }
};

const saveOutside = () => {
  try {
    store.syncOutside(outside);
  } catch (e) {
    console.error('[store] saveOutside failed: ' + e.message);
  }
};

/** Flush both stores — used on shutdown so nothing is lost. */
function flushStores() {
  save();
  saveOutside();
}

/* --------------------------------------------------------------- uniqueness
 * Gate 4, F-G4-1. The clash checks in the handlers were "read the array, then
 * write" with an `await` in between, so N concurrent requests all passed the
 * check against the same snapshot and all pushed. Uniqueness is now enforced
 * in two places that cannot be raced:
 *   1. UNIQUE indexes on users(lname)/users(lemail)/users(lsub) in SQLite
 *      (store-sqlite.js migrateUniqueness), and
 *   2. these helpers, which run the check and the mutation inside ONE
 *      BEGIN IMMEDIATE transaction with no awaits in the callback.
 * The index is the backstop; the transaction turns the backstop into a clean
 * 409 instead of a refused write.
 */
const normName = (s) => String(s == null ? '' : s).trim().toLowerCase();
const normEmail = (s) => {
  const v = String(s == null ? '' : s).trim().toLowerCase();
  return v || null;
};

/** Find an existing account that would clash with `userName` / `email` / `sub`
 *  on any OTHER row than `exceptId`. Ignores fields passed as null/undefined. */
function findClash({ userName, email, sub, exceptId = null }) {
  const ln = userName == null ? null : normName(userName);
  const le = email == null ? null : normEmail(email);
  const ls = sub == null ? null : (String(sub).trim() || null);
  for (const u of db.users) {
    if (exceptId != null && u.id === exceptId) continue;
    if (ln && normName(u.userName) === ln) return { field: 'userName', user: u };
    if (le && u.email && normEmail(u.email) === le) return { field: 'email', user: u };
    if (ls && u.googleSub && String(u.googleSub).trim() === ls) return { field: 'googleSub', user: u };
  }
  return null;
}

/** Run `fn` inside a write transaction, mapping a UNIQUE blow-up to a 409.
 *  `fn` must be synchronous — that is the whole point. Returns whatever fn
 *  returns, or null when a clash was reported to the caller. */
function withUnique(predicate, res, fn, fieldHint) {
  try {
    return store.tx(fn);
  } catch (e) {
    if (store.isUniqueViolation(e)) {
      // Name the field the index rejected, if the message says so.
      const m = String(e.message || '');
      const which = /uq_users_lname/.test(m) || /lname/.test(m) ? 'userName'
        : /uq_users_lemail/.test(m) || /lemail/.test(m) ? 'email'
          : /uq_users_lsub/.test(m) || /lsub/.test(m) ? 'googleSub'
            : (fieldHint || 'userName');
      if (!res.headersSent) {
        fail(res, 409, which === 'email'
          ? 'that email is already in use'
          : which === 'googleSub'
            ? 'that Google account is already linked to another member'
            : 'that username is already taken');
      }
      console.warn('[auth] uniqueness rejected a write (' + which + '): ' + m);
      return null;
    }
    throw e;
  }
}

function getSecret() {
  try {
    return fs.readFileSync(SECRET_FILE);
  } catch {
    const s = crypto.randomBytes(48);
    fs.writeFileSync(SECRET_FILE, s, { mode: 0o600 });
    return s;
  }
}
const SECRET = getSecret();

/* ------------------------------------------------- message encryption at rest
 * Every message body is sealed with AES-256-GCM before it touches disk, so a
 * copy of db.json / outside.json (a backup, a stolen file, a shoulder-surf over
 * a share) reveals nothing but ciphertext. The key lives in its own 0600 file,
 * separate from the data, and is generated on first run.
 *
 * The sealed value is a self-describing string:  enc:v1:<iv>:<tag>:<ct>
 * Anything without that prefix is legacy plaintext and is passed through
 * untouched, so old records keep working and migrate lazily on next write.
 */
function getMsgKey() {
  const file = path.join(DATA_DIR, '.msgkey');
  try {
    const k = fs.readFileSync(file);
    if (k.length === 32) return k;
  } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(file, k, { mode: 0o600 });
  return k;
}
const MSG_KEY = getMsgKey();
const ENC_PREFIX = 'enc:v1:';

function encryptText(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MSG_KEY, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ENC_PREFIX + iv.toString('base64url') + ':' + tag.toString('base64url') + ':' + ct.toString('base64url');
}

/** Decrypt a stored body. Legacy plaintext (no prefix) is returned as-is; a
 *  record whose tag fails to verify (tampering / wrong key) degrades to a
 *  placeholder rather than throwing and taking the whole inbox down. */
function decryptText(stored) {
  const s = String(stored == null ? '' : stored);
  if (!s.startsWith(ENC_PREFIX)) return s; // legacy plaintext
  try {
    const [ivb, tagb, ctb] = s.slice(ENC_PREFIX.length).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', MSG_KEY, Buffer.from(ivb, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagb, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ctb, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return '[unreadable message]';
  }
}

/** Read-time accessor: a message's plaintext, however it was stored. */
const msgText = (m) => decryptText(m && m.text);

/* -------------------------------------------------------------------- crypto */

const b64u = (buf) => Buffer.from(buf).toString('base64url');

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 64).toString('hex');
  return { salt: s, hash };
}
function checkPassword(password, salt, hash) {
  const h = crypto.scryptSync(String(password), salt, 64);
  const a = Buffer.from(hash, 'hex');
  return a.length === h.length && crypto.timingSafeEqual(a, h);
}

/* ------------------------------------------------------------ password reset
 *
 * A forgotten password used to mean a permanently locked account: there was no
 * recovery path at all. The flow is a 6-digit code, single use, 15 minutes:
 *
 *   POST /api/auth/forgot  { email | userName }  -> always 200, never reveals
 *                                                    whether the account exists
 *   POST /api/auth/reset   { email|userName, code, password }
 *
 * Design points that matter:
 *  - The code is stored ONLY as a scrypt hash, never in plain text, so a stolen
 *    db.json cannot be used to take accounts over.
 *  - The response to /forgot is identical for a real and an unknown account, so
 *    it cannot be used to enumerate members. This app's whole premise is
 *    anonymity; a "no such user" oracle would leak membership.
 *  - Failure counter: 5 wrong codes kill the code. Codes are cheap to guess
 *    (6 digits) so a per-code attempt cap is essential.
 *  - Delivery is pluggable, but a code is NEVER written to the log. If the mail
 *    transport is missing or rejects the message, the console gets one line
 *    saying delivery failed and nothing more (2026-10-28 audit M1a), and the
 *    caller is told to use the operator path. Wire the mail provider to make
 *    the flow actually deliver.
 */
const RESET_CODE_TTL_MIN = 15;
const RESET_MAX_ATTEMPTS = 5;

/* Signup email proofs (2026-10-28 audit, F2). In-memory on purpose: a proof is
 * only useful for the few minutes between requesting and registering, and
 * keeping it off disk means an abandoned registration leaves no address
 * behind. Same code generator, hash and caps as the password reset. */
const PENDING_SIGNUPS = new Map();

function resetStoreFor(user) {
  if (!user.reset) user.reset = {};
  return user.reset;
}

function makeResetCode() {
  // 6 digits, uniform via crypto.randomInt (not Math.random).
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/** Deliver a reset code. Returns 'email' | 'failed'. Never throws, never logs the code. */
async function deliverResetCode(user, code) {
  const to = String(user.email || '').trim();
  const subject = 'SecretSail — your password reset code';
  const text =
    `Someone asked to reset the password for your SecretSail account "${user.userName}".\n\n` +
    `Your code: ${code}\n\n` +
    `It expires in ${RESET_CODE_TTL_MIN} minutes and can be used once.\n` +
    `If this was not you, ignore this message — your password has not changed.`;

  // 1. The site's real mail transport (Brevo/Resend/MailerSend via mailer.js).
  //    This is the SAME provider that already delivers bottle notifications and
  //    the confirmation email, so a working .env needs no extra secrets. The
  //    reset path used to only know about a RESEND_API_KEY of its own, which
  //    nothing had set — so a correctly configured site still told users to
  //    "ask the site operator". That is the bug this fixes.
  if (mailer.mail.ENABLED && to) {
    const html = `<!doctype html><html><body style="margin:0;padding:0;background:#eef3f6;">
  <div style="max-width:520px;margin:0 auto;padding:32px 20px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#243441;">
    <div style="background:#ffffff;border-radius:14px;padding:28px 26px;border:1px solid #dde7ee;">
      <div style="font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#8aa3b4;margin-bottom:14px;">SecretSail</div>
      <h1 style="margin:0 0 14px;font-size:20px;line-height:1.3;color:#1b3a4b;">Reset your password</h1>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.6;">Enter this code on the site to choose a new password:</p>
      <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#1276a8;background:#f2f8fc;border:1px solid #d6e8f4;border-radius:10px;padding:18px;text-align:center;margin-bottom:18px;">${code}</div>
      <p style="margin:0;font-size:13px;line-height:1.6;color:#6b7f8c;">
        The code expires in ${RESET_CODE_TTL_MIN} minutes and can be used once.
        If this was not you, ignore this email — your password has not changed.
      </p>
    </div>
  </div></body></html>`;
    const r = await mailer.sendResetCode({ to, code, subject, text, html });
    if (r && r.ok) return 'email';
    console.error('[reset] mail delivery failed: ' + ((r && (r.status ? 'HTTP ' + r.status + ' ' : '') + r.detail) || 'unknown'));
  }

  // 2. No mail transport, or it failed. 2026-10-28 audit M1a: this branch used
  //    to print the code AND the raw username to the console, which handed a
  //    working reset code to anyone who could read logs. It now records only
  //    that delivery failed — no code, no username. The user still gets the same
  //    neutral "ask the site operator" answer, so nothing is revealed to them.
  //
  //    NOTE (Gate 1A): this branch means password recovery cannot work at all
  //    when no mail provider is configured. That is a deployment requirement,
  //    not a code flaw — production must have a working MAIL_PROVIDER.
  console.error('[reset] delivery failed — mail transport unavailable or rejected. Code NOT logged.');
  return 'failed';
}

/** Find a user by email or username, case-insensitively. Null if none. */
function findUserForReset(ident) {
  const s = String(ident || '').trim().toLowerCase();
  if (!s) return null;
  return (
    db.users.find((u) => String(u.email || '').toLowerCase() === s) ||
    db.users.find((u) => String(u.userName || '').toLowerCase() === s) ||
    null
  );
}

function signToken(payload) {
  const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(
    JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + TOKEN_DAYS * 864e5 })
  );
  const mac = crypto.createHmac('sha256', SECRET).update(`${header}.${body}`).digest();
  return `${header}.${body}.${b64u(mac)}`;
}

/** Tokens carry the account's token version (`tv`). Bumping `tv` on a password
 *  change or reset invalidates every token minted before it, so a stolen token
 *  dies the moment the owner changes their password — without that, a 30-day
 *  token survived resets and the thief kept access (2026-10-25 audit). */
const issueToken = (u) => signToken({ uid: u.id, tv: u.tv || 0 });

function verifyToken(token) {
  if (!token || token.split('.').length !== 3) return null;
  const [h, b, m] = token.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update(`${h}.${b}`).digest();
  const got = Buffer.from(m, 'base64url');
  if (got.length !== expect.length || !crypto.timingSafeEqual(got, expect)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(b, 'base64url').toString());
  } catch {
    return null;
  }
  if (!payload.exp || payload.exp < Date.now()) return null;
  return payload;
}

/* -------------------------------------------------------------------- helpers */

const publicUser = (u) => ({
  id: u.id,
  userName: u.userName,
  email: u.email || '',
  photo: u.photo || '',
  avatar: u.avatar || '',
  notifyEmail: !!u.notifyEmail,
  bio: u.bio || '',
  country: u.country || '',
  city: u.city || '',
  createdAt: u.createdAt,
  // The keepsake book is bought once per account. The browser reads this to
  // decide whether the book panel offers a download or a price.
  bookUnlocked: bookIsActive(u),
  /* TASK 5E-4 (G-2). A Google-only account has no password on this server, so
   * the delete panel must not ask for one: the server would reject it with a
   * 403 every single time. This is an advisory flag about the ACCOUNT SHAPE,
   * not a credential or a security decision — no hash, no salt, no length.
   * The server still demands a real password (or a live Google credential) to
   * actually erase anything; knowing which one applies tells an attacker
   * nothing they could not already infer by pressing the button. */
  hasPassword: !!(u.hash && u.salt),
  google: !!(u.google || u.googleSub),
});

/** Best-effort city/country for an address, so a signup is never left blank
 *  just because the browser refused the location prompt. Never throws, never
 *  blocks a request for more than the timeout. */
async function lookupIp(ip) {
  const clean = String(ip || '').replace(/^::ffff:/, '');
  if (!clean || clean === '::1' || clean.startsWith('127.') || clean.startsWith('10.')
      || clean.startsWith('192.168.') || clean.startsWith('::')) return {};

  // TWO providers, tried in order. ipapi.co was the only one, and it silently
  // began returning a "sign up for a paid plan" text instead of JSON — every
  // lookup then failed, so new bottles were stored with no country and the map
  // drew them from "open sea". A single free provider is a single point of
  // failure for the bottle's whole origin, so fall through to a second one.
  const providers = [
    async () => {
      const r = await fetchJson(`http://ip-api.com/json/${encodeURIComponent(clean)}`
        + '?fields=status,country,city,regionName', 4000);
      if (!r || r.status !== 'success' || !r.country) return null;
      return { city: r.city || '', country: r.country || '', region: r.regionName || '' };
    },
    async () => {
      const r = await fetchJson(`https://ipapi.co/${encodeURIComponent(clean)}/json/`, 3000);
      if (!r || r.error || !r.country_name) return null;
      return { city: r.city || '', country: r.country_name || '', region: r.region || '' };
    },
  ];
  for (const p of providers) {
    try {
      const got = await p();
      if (got) return got;
    } catch { /* try the next provider */ }
  }
  return {};
}

/** Fetch JSON with a timeout; returns null on any failure or non-JSON reply. */
async function fetchJson(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'secretsail/1.0' } });
    if (!r.ok) return null;
    const text = await r.text();
    // A plain-text plan notice is NOT json; JSON.parse threw and the old code
    // swallowed it, which looked exactly like "this IP has no location".
    try { return JSON.parse(text); } catch { return null; }
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/* ------------------------------------------------------- password strength
 *
 * The old rule was "at least 5 characters", which accepted "12345" and even
 * "aaaaa". Five digits is 100,000 combinations — a scripted attacker walks that
 * in seconds against a leaked db.json, and the login lockout does not help
 * because it is per-account and policed in memory (a restart forgets it).
 *
 * Three checks, in this order, because each catches what the previous cannot:
 *
 *   1. LENGTH (>= 8)      stops brute force outright. 8 chars of mixed letters
 *                         and digits is ~2e14 combinations; 5 digits is 1e5.
 *   2. COMPOSITION        stops long-but-single-shape secrets: all-lowercase,
 *                         all-digits, or no letter at all. This is what rejects
 *                         "12345678" and "password" without needing a wordlist.
 *   3. COMMON LIST        stops the handful of passwords that clear the rules
 *                         above but still head every breach list ("password1",
 *                         "qwerty123", "1q2w3e4r").
 *
 * Deliberately NOT enforced: a symbol requirement and a capital requirement.
 * Both push real people toward "Password1!" — predictable, and typed into a
 * sticky note. Composition here means the password must mix at least two
 * CHARACTER CLASSES (lower, upper, digit, other), which permits long passphrases
 * like "correct horse battery" that are genuinely stronger than a short tangle.
 *
 * The check returns a plain sentence, not a code, so the UI can show it as-is.
 * The same rules run in the browser (see src/validatePassword.js) to catch a
 * mistake before a request is made — but the server NEVER trusts that: this is
 * the authoritative copy, and it runs on register, reset, and password change.
 */
const PASSWORD_MIN = 8;
/** Long passphrases need no composition rule — length carries the strength. */
const PASSWORD_PASSPHRASE_MIN = 16;

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234',
  'passw0rd', 'p@ssw0rd', 'p@ssword', 'password!', 'password1!',
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'qwertyui', 'qwerty12', 'qwerty123', 'qwerty1234', 'qwertyuiop',
  '1q2w3e4r', '1qaz2wsx', 'zaq12wsx', 'qazwsxedc', 'asdfghjk', 'asdf1234',
  'letmein1', 'letmein123', 'welcome1', 'welcome123', 'monkey123', 'dragon123',
  'iloveyou', 'iloveyou1', 'sunshine', 'princess', 'football', 'baseball',
  'trustno1', 'superman', 'batman123', 'starwars', 'whatever', 'nothing1',
  'secretsail', 'secretsail1', 'secret123', 'mypassword', 'newpassword',
  'changeme', 'changeme1', 'admin123', 'administrator', 'root1234',
]);

/**
 * Validate a password. Returns null when it is acceptable, or a short sentence
 * explaining the first rule it failed.
 *
 * @param {string} password
 * @param {{userName?: string, email?: string}} [identity] optional — when given,
 *        a password equal to (or trivially derived from) the username or the
 *        email local part is rejected, since that is guessable by anyone who
 *        can see the profile.
 */
/* Profile-image references.
 *
 * Anything rendered into somebody elses browser is an outbound request that
 * leaks the viewer's IP. A user-controlled URL therefore lets one member
 * track everyone who opens their profile — and nobody browsing the Sea or a
 * bottle should be beaconing to a stranger's server. Only three shapes are
 * accepted:
 *
 *   /path                   same-origin, served by us (uploaded files, assets)
 *   data:image/...;base64,  inline raster, no network request at all
 *   <avatar mark id>        one of the built-in marks in src/lib/avatars.js
 *
 * Returns the normalised string, '' for "clear it", or undefined when the
 * value is rejected (caller answers 400). Note `//evil.com` and `/\evil.com`
 * are protocol-relative and are refused by the same-origin check.
 */
// Must stay in step with AVATARS in src/lib/avatars.js (12 marks). An unknown
// id here would silently wipe a user's chosen mark on every profile save.
const AVATAR_MARKS = new Set([
  'bottle', 'lantern', 'wave', 'anchor', 'compass', 'gull',
  'moon', 'shell', 'lighthouse', 'knot', 'key', 'tide',
]);
const SAFE_IMAGE_PATH = /^\/(uploads|img|photo|static|assets|images)\/[A-Za-z0-9._\-\/%]+$/;
const INLINE_IMAGE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const MAX_INLINE_IMAGE = 512 * 1024; // 512 KB of base64 — a profile picture, not a payload

function sanitizeImageRef(value, opts) {
  const allowInline = !!(opts && opts.allowInline);
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return undefined;
  const raw = value.trim();
  if (!raw) return '';

  if (INLINE_IMAGE.test(raw)) {
    if (!allowInline) return undefined;
    if (raw.length > MAX_INLINE_IMAGE) return undefined;
    return raw;
  }
  // Built-in avatar mark.
  if (/^[a-z0-9_-]{1,32}$/i.test(raw)) {
    return AVATAR_MARKS.has(raw.toLowerCase()) ? raw.toLowerCase() : undefined;
  }
  // Same-origin path only. Reject protocol-relative (//host), backslashes and
  // traversal before the allowlist regex gets a say.
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\') && !raw.includes('..')) {
    if (SAFE_IMAGE_PATH.test(raw)) return raw;
  }
  return undefined;
}

function checkPasswordStrength(password, identity) {
  const pw = String(password == null ? '' : password);

  if (pw.length < PASSWORD_MIN) {
    return `password must be at least ${PASSWORD_MIN} characters`;
  }
  // Reject absurd input rather than hashing a megabyte. scrypt cost scales with
  // input, so this is also a cheap way to refuse a memory-amplification probe.
  if (pw.length > 200) {
    return 'password is too long (200 characters maximum)';
  }
  // A password made only of spaces technically has length; it is not a secret.
  if (!pw.trim()) return 'password cannot be only spaces';

  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) {
    return 'that password is one of the most commonly used — pick something else';
  }

  // Composition is only required below passphrase length. Counting classes
  // rather than demanding a specific one is what allows "correct horse battery"
  // to pass while "abcdefgh" and "12345678" do not.
  if (pw.length < PASSWORD_PASSPHRASE_MIN) {
    const classes =
      (/[a-z]/.test(pw) ? 1 : 0) +
      (/[A-Z]/.test(pw) ? 1 : 0) +
      (/[0-9]/.test(pw) ? 1 : 0) +
      (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
    if (classes < 2) {
      return 'password must mix letters with numbers or symbols (or be at least 16 characters long)';
    }
  }

  // Repeats and runs: "aaaaaaaa", "11223344", "abcdefgh". Length is satisfied
  // but the real search space is tiny.
  if (/^(.)\1+$/.test(pw)) return 'password cannot be the same character repeated';

  if (identity) {
    const uname = String(identity.userName || '').toLowerCase().trim();
    const mail = String(identity.email || '').toLowerCase().trim();
    const local = mail.includes('@') ? mail.split('@')[0] : mail;

    /* Compare the password against the identity with separators removed, but
     * WITHOUT stripping digits from the password.
     *
     * The first version stripped [^a-z0-9] from both sides, which turned
     * "elias123" into "elias123" and the username into "elias" — so the two
     * never matched and the check silently did nothing. The right comparison is
     * "does the password START WITH the username", plus the exact-equality case
     * after removing separators. Digits added to a name are the most predictable
     * suffix there is ("name" + "123"), so they must not launder the match. */
    const squash = (s) => s.replace(/[^a-z0-9]/g, '');
    const pwSquashed = squash(lower);
    const unameSquashed = squash(uname);
    const localSquashed = squash(local);

    if (unameSquashed.length >= 3 &&
        (pwSquashed === unameSquashed || pwSquashed.startsWith(unameSquashed))) {
      return 'password cannot be your username';
    }
    if (localSquashed.length >= 3 &&
        (pwSquashed === localSquashed || pwSquashed.startsWith(localSquashed))) {
      return 'password cannot be your email address';
    }
  }

  return null;
}

/* 2026-10-28 audit (run-2 NV1). Every forwarded-IP header is a client-claim
 * until we know who is allowed to write it. The deployed chain is
 * Cloudflare -> Caddy -> this process, and Caddy sets X-Forwarded-For from the
 * real peer. So:
 *
 *   - by default we trust NOTHING in the headers and use the socket peer. A
 *     stranger who reaches the origin directly with `CF-Connecting-IP: 1.2.3.4`
 *     gets their own address back, so rate-limit buckets and the GeoIP shore
 *     decision can no longer be chosen by the caller.
 *   - TRUST_PROXY=1 (set it in .env once Caddy is the only way in) makes us read
 *     X-Forwarded-For, right-most first, stopping at the first hop that is not a
 *     private/loopback address — i.e. the first address a client could not have
 *     written. cf-connecting-ip is only honoured in that mode, because only then
 *     is it guaranteed to have come from our own edge.
 *
 * Set TRUST_PROXY=1 on the live box; leave it unset for a direct-exposed port.
 */
const TRUST_PROXY = process.env.TRUST_PROXY === '1';

const isInternalHop = (ip) => {
  const s = String(ip || '').trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '');
  if (!s) return true;
  if (s === '::1' || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('fe80')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
};

const clientIp = (req) => {
  const peer = String(req.socket.remoteAddress || '').trim();
  if (!TRUST_PROXY) return peer;
  // Only hops our own edge could have appended are trusted: walk right to left
  // and keep the last value that is not an internal address.
  const chain = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  let candidate = '';
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    if (!isInternalHop(chain[i])) { candidate = chain[i]; break; }
  }
  if (candidate) return candidate;
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf) return cf;
  return peer;
};

/* ------------------------------------------------------------ bot protection
 *
 * Signup had no defence beyond a per-IP rate limit (10 per 15 minutes), which a
 * script walks around simply by rotating IPs. Cloudflare Turnstile is the
 * check: the browser solves a challenge, receives a one-shot token, and the
 * server asks Cloudflare whether that token is genuine.
 *
 * Configuration is TWO environment variables:
 *
 *   TURNSTILE_SITE_KEY   public, rendered into the signup page
 *   TURNSTILE_SECRET     private, used only for the server-to-server check
 *
 * FAIL CLOSED (TASK 5E-2 / F-5E-1). The gate is armed whenever TURNSTILE_SECRET
 * is set. If the secret is missing or empty the gate does NOT switch itself off:
 * every protected route answers 503, because a config mistake must never silently
 * turn into an open signup endpoint. The one exception is an explicit, deliberate
 * local-development opt-out, CAPTCHA_DISABLED=1, which is never defaulted on and
 * logs a loud warning at startup. Production must never set it.
 *
 * The token is single use and expires after ~5 minutes. We verify it BEFORE
 * creating the account, so a failed challenge costs nothing and leaves no row
 * behind.
 */
const CAPTCHA_SITE_KEY = String(process.env.TURNSTILE_SITE_KEY || '').trim();
const CAPTCHA_SECRET_KEY = String(process.env.TURNSTILE_SECRET || '').trim();
/* Explicit local-dev escape hatch. Only the literal string "1" counts, so an
 * empty or stray value cannot disable the gate by accident. */
const CAPTCHA_DISABLED = String(process.env.CAPTCHA_DISABLED || '').trim() === '1';
/* 'armed'    - secret present, gate enforces
 * 'disabled' - CAPTCHA_DISABLED=1, gate inert (local dev only)
 * 'unset'    - no secret and no opt-out: FAIL CLOSED, every route answers 503 */
const CAPTCHA_MODE = CAPTCHA_DISABLED ? 'disabled' : (CAPTCHA_SECRET_KEY ? 'armed' : 'unset');
const CAPTCHA_ENABLED = CAPTCHA_MODE === 'armed';
const CAPTCHA_URL = String(process.env.TURNSTILE_VERIFY_URL || '').trim() ||
                    'https://challenges.cloudflare.com/turnstile/v0/siteverify';

if (CAPTCHA_MODE === 'disabled') {
  console.warn('########################################################');
  console.warn('#  WARNING: CAPTCHA_DISABLED=1 - bot protection is OFF  #');
  console.warn('#  This is for LOCAL DEVELOPMENT ONLY.                  #');
  console.warn('#  Never set CAPTCHA_DISABLED in production.            #');
  console.warn('########################################################');
} else if (CAPTCHA_MODE === 'unset') {
  console.warn('[captcha] TURNSTILE_SECRET is not set and CAPTCHA_DISABLED is not 1: ' +
               'captcha-gated routes will FAIL CLOSED with 503 until a secret is configured.');
}

/**
 * Ask Cloudflare whether a Turnstile token is real. Returns { ok, reason, status }.
 *
 * Deliberately fails CLOSED: a network error, a timeout, a non-200 reply, a
 * body that is not JSON, or a reply that does not literally say success:true is
 * treated as "not verified". The alternative — letting signups through whenever
 * the verify service hiccups — would turn an outage into an open door, which is
 * the one thing this gate exists to prevent. The short timeout keeps a hung
 * request from stalling the signup route.
 *
 * `status` tells the caller how to answer: 503 when the gate itself is not
 * usable (config missing), 400 when the token is bad. Both are clean refusals
 * with no detail leaked to the caller.
 *
 * The token must be a non-empty string. Anything else (null, undefined, a
 * number, an array, an object, an empty or blank string) is rejected before any
 * network call, so a crafted body cannot reach Cloudflare at all and a
 * [{...}] array cannot be form-encoded into something that passes.
 */
async function verifyCaptcha(token, ip) {
  if (CAPTCHA_MODE === 'disabled') return { ok: true, reason: 'disabled', status: 200 };
  // FAIL CLOSED: no secret means we cannot verify, so we must not accept.
  if (!CAPTCHA_ENABLED) return { ok: false, reason: 'not-configured', status: 503 };
  if (typeof token !== 'string' || !token.trim()) return { ok: false, reason: 'missing', status: 400 };
  // Turnstile tokens are bounded; a huge string is not a token (and must not be
  // forwarded as one). 2048 is far above any real token length.
  if (token.length > 2048) return { ok: false, reason: 'malformed', status: 400 };
  try {
    const form = new URLSearchParams();
    form.set('secret', CAPTCHA_SECRET_KEY);
    form.set('response', token);
    // remoteip comes only from the trusted clientIp() path, so a forged
    // X-Forwarded-For cannot be used to make a token look like it came from
    // somewhere else. It is an optional signal, never an authorisation.
    if (ip) form.set('remoteip', ip);

    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    let r;
    try {
      r = await fetch(CAPTCHA_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(t);
    }
    if (!r) return { ok: false, reason: 'verify-no-response', status: 503 };
    /* Cloudflare answers 200 with success:false for a bad token, and 400 with
     * {"error-codes":["invalid-input-secret"]} for a wrong secret. BOTH mean the
     * provider answered and did not verify — a rejection, not an outage — so we
     * try to read the body BEFORE deciding. Only an unreadable body or a 5xx is
     * treated as "provider unavailable". */
    const d = await r.json().catch(() => null);
    if (d && d.success === true) return { ok: true, reason: 'ok', status: 200 };
    if (d && Array.isArray(d['error-codes'])) {
      const codes = d['error-codes'];
      // 5xx-class codes from Cloudflare mean their side is degraded.
      const degraded = codes.some((c) => /internal-error|not-reachable/i.test(String(c)));
      return { ok: false, reason: codes.join(',') || 'rejected', status: degraded ? 503 : 400 };
    }
    // No parsable JSON: provider is unhealthy or we hit a proxy/gateway.
    return { ok: false, reason: 'verify-http-' + r.status, status: 503 };
  } catch (e) {
    // Network error, DNS failure, or the 2s timeout aborting the fetch.
    return { ok: false, reason: 'verify-error', status: 503 };
  }
}

/* ------------------------------------------------------------- rate limiting */

const ipHits = new Map(); // ip -> [timestamps]
function underRateLimit(ip, max, windowMs) {
  const now = Date.now();
  const hits = (ipHits.get(ip) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  return true;
}

/* ------------------------------------------------- per-account login throttle
 * The IP limiter above is blunt: a shared NAT (a whole campus, a mobile
 * carrier) shares one bucket, so it can neither tell an attacker from a
 * bystander nor survive an attacker who rotates IPs. This tracks failures
 * against the *account being attacked* as well, and locks it out for a while
 * once the count crosses the threshold. A successful sign-in clears the count,
 * so an honest user who fat-fingers their password is never trapped.
 */
const LOGIN_MAX_FAILS = Number(process.env.LOGIN_MAX_FAILS || 8);
const LOGIN_LOCK_MS = Number(process.env.LOGIN_LOCK_MS || 15 * 60e3);
const loginFails = new Map(); // lowercased identifier -> { count, first, until }

function loginLocked(key) {
  const rec = loginFails.get(key);
  if (!rec) return 0;
  if (rec.until && rec.until > Date.now()) return rec.until - Date.now();
  // The window has rolled over — forget it, but keep it bounded in memory.
  if (Date.now() - rec.first > LOGIN_LOCK_MS * 4) loginFails.delete(key);
  return 0;
}

function noteLoginFail(key) {
  const now = Date.now();
  const rec = loginFails.get(key) || { count: 0, first: now, until: 0 };
  if (now - rec.first > LOGIN_LOCK_MS * 4) {
    rec.count = 0;
    rec.first = now;
  }
  rec.count += 1;
  if (rec.count >= LOGIN_MAX_FAILS) rec.until = now + LOGIN_LOCK_MS;
  loginFails.set(key, rec);
}

function clearLoginFails(key) {
  loginFails.delete(key);
}

/* ------------------------------------------------------ auth endpoint limits
 * Password guessing, account-enumeration scraping and bulk sign-ups all hit
 * these routes, so each gets its own per-IP ceiling. Values are generous
 * enough that real people never notice (a human signs in a few times an hour).
 */
const AUTH_WINDOW_MS = 15 * 60e3;
const LIMIT_LOGIN = Number(process.env.LIMIT_LOGIN || 20); // per IP / 15 min
const LIMIT_REGISTER = Number(process.env.LIMIT_REGISTER || 10); // per IP / 15 min
const LIMIT_GOOGLE = Number(process.env.LIMIT_GOOGLE || 30); // per IP / 15 min
const LIMIT_FORGOT = Number(process.env.LIMIT_FORGOT || 5); // per IP / 15 min
const LIMIT_RESET = Number(process.env.LIMIT_RESET || 10); // per IP / 15 min
const LIMIT_BUCKET = Number(process.env.LIMIT_BUCKET || 600); // per IP / 15 min — covers ordinary authed traffic

/** A single global ceiling so one IP cannot hammer the whole API. Generous on
 *  purpose: the app polls its inbox, so this is a flood guard, not a quota.
 *
 *  Returns true when it has ALREADY answered (429 written) — callers must do
 *  `if (authRateLimited(...)) return;` so they stop, rather than falling
 *  through to the static/404 tail and writing a second response. */
function authRateLimited(res, ip, route) {
  const max =
    route === 'login' ? LIMIT_LOGIN
      : route === 'register' ? LIMIT_REGISTER
        : route === 'forgot' ? LIMIT_FORGOT
          : route === 'reset' ? LIMIT_RESET
            : LIMIT_GOOGLE;
  if (!underRateLimit('auth:' + route + ':' + ip, max, AUTH_WINDOW_MS)) {
    if (!res.headersSent) {
      res.setHeader('Retry-After', String(Math.ceil(AUTH_WINDOW_MS / 1000)));
      fail(res, 429, 'too many attempts from here — try again in a few minutes');
    }
    return true;
  }
  return false;
}

/* ------------------------------------------------------------ the bottle pool */
const isDelivered = (m) => Array.isArray(m.deliveredTo) && m.deliveredTo.length > 0;

/** True while a bottle is still floating — it may not be handed over yet.
 *  Old bottles predate the voyage model and have no `availableAt`, so they are
 *  treated as already ashore (never stranded by the upgrade). */
const isAtSea = (m, now) => drift.stillAtSea(m.drift, now);

/** Users seen inside the active window — the signal that decides whether the
 *  outside reserve has to carry the app. */
function activeUsers() {
  const since = Date.now() - ACTIVE_WINDOW_DAYS * 864e5;
  return db.users.filter((u) => {
    const t = Date.parse(u.lastSeenAt || u.createdAt || 0);
    return Number.isFinite(t) && t >= since;
  });
}

/** True when the reserve may be tapped: signed-in traffic is too thin. */
function reserveAllowed() {
  return activeUsers().length < RESERVE_MIN_ACTIVE_USERS;
}

/** Bottles written by signed-in users that are still drifting. Outside copies
 *  that were already handed over live in this table too, so they must be
 *  filtered out here — otherwise a bottle someone deleted would go back to sea
 *  and reach a second person. */
function openUserBottles(forUserId, type) {
  const now = Date.now();
  const me = db.users.find((u) => u.id === forUserId);
  return db.messages.filter(
    (m) =>
      !isDelivered(m) &&
      !isAtSea(m, now) &&
      m.authorId != null &&
      m.authorId !== forUserId &&
      !(m.dismissedBy || []).includes(forUserId) &&
      (!type || m.type === type) &&
      // A voyage is aimed at a country: it may only wash up on someone who
      // actually lives there. Bottles with no target (legacy) accept anyone.
      (!m.drift || !m.drift.toCountry || sameCountry(m.drift.toCountry, me && me.country))
  );
}

/** True when two country labels name the same place (case/diacritics aside). */
function sameCountry(a, b) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z ]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const x = norm(a);
  const y = norm(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

/**
 * Resolve an explicitly-requested destination COUNTRY to a populated shore on
 * it. Picking the bare country would aim the bottle at "china" while every real
 * user sits on "china/shanghai" — a shore with nobody on it, so the bottle
 * would never be assigned to a soul. Prefer the country's most populated shore.
 */
function destinationShoreIn(users, country) {
  const want = shore.norm(country);
  if (!want) return { country: '', city: '' };
  const onCountry = (users || []).filter((u) => shore.norm(u.country) === want);
  if (!onCountry.length) return { country: country, city: '' };
  // Most common shore wins, so the bottle lands where people actually are.
  const tally = new Map();
  for (const u of onCountry) {
    const key = shore.shoreOf(u);
    if (!tally.has(key)) tally.set(key, { n: 0, u });
    tally.get(key).n++;
  }
  const best = [...tally.values()].sort((a, b) => b.n - a.n)[0];
  return { country: country, city: best.u.city || '' };
}

/**
 * Rotate a bottle to the next person on its SHORE when the current holder has
 * not opened it inside the claim window.
 *
 * Silent by design. The voyage position is not touched, so the pin on the map
 * never moves and nobody — not the sender, not a passer-by, and not the person
 * who let it sit — can tell that the holder changed. Only `assignedTo` moves.
 *
 * After ROTATION_MAX holders the bottle becomes UNCLAIMED: still sitting on
 * the same shore, but now collectable by any member of that shore group.
 *
 * A bottle is never re-floated. It washed up where it washed up.
 */
function rotateStaleAssignments(now) {
  const nowMs = now || Date.now();
  const cutoff = nowMs - CLAIM_WINDOW_MIN * 60000;
  let changed = false;

  for (const m of db.messages) {
    if (m.authorId == null) continue; // reserve copies are not ours to rotate
    if (m.sunkAt) continue;
    if (m.readBy && Object.keys(m.readBy).length) continue; // read: it is done
    if (!m.drift || !m.drift.shore) continue;

    // A bottle can only be handed to someone on its shore once it has actually
    // ARRIVED. While it is still at sea (availableAt in the future) it is not
    // waiting for anyone — rotating it, or opening it as unclaimed, would make
    // the map say "waiting on a shore" about a bottle visibly mid-ocean.
    const arrivesAt = Date.parse(m.drift.availableAt || 0);
    if (Number.isFinite(arrivesAt) && arrivesAt > nowMs) continue;

    // The clock starts when the bottle reached the shore, or when it was first
    // assigned if it has not finished floating yet.
    const since = Date.parse(m.assignedAt || m.washedAt || 0);
    if (!Number.isFinite(since) || since > cutoff) continue;

    // Every named holder has had a turn when the tried list is exhausted or the
    // rotation cap is reached. Counting `rotationCount` alone is off by one:
    // the first assignment is not a rotation, so three people on a shore means
    // rotationCount stops at 2 while all three have held it.
    const tried = Array.isArray(m.triedShoreMembers) ? m.triedShoreMembers : [];
    if ((m.rotationCount || 0) >= ROTATION_MAX) {
      // Every named holder has had a turn. Open it to the whole shore.
      if (!m.unclaimed) {
        m.unclaimed = true;
        m.unclaimedAt = new Date(nowMs).toISOString();
        m.assignedTo = null;
        changed = true;
      }
      continue;
    }

    const onShore = db.users.filter((u) => shore.sameShore(m, u) && u.id !== m.authorId);
    const fresh = onShore.filter((u) => !tried.includes(u.id));
    // Nobody untried on this shore yet. If we have already been through
    // everyone here, open it to the whole shore rather than let it sit forever
    // waiting for a person who may never arrive.
    if (!fresh.length) {
      if (tried.length && !m.unclaimed) {
        m.unclaimed = true;
        m.unclaimedAt = new Date(nowMs).toISOString();
        m.assignedTo = null;
        changed = true;
      }
      continue;
    }

    const next = fresh[crypto.randomInt(fresh.length)];
    m.dismissedBy = Array.from(new Set([...(m.dismissedBy || []), ...(m.deliveredTo || [])]));
    m.deliveredTo = []; // leaves the previous holder's inbox
    m.deliveredAt = null;
    m.assignedTo = next.id;
    m.assignedAt = new Date(nowMs).toISOString();
    m.rotationCount = (m.rotationCount || 0) + 1;
    m.triedShoreMembers = [...tried, next.id];
    changed = true;
  }
  return changed;
}

/**
 * Retire bottles nobody ever opened.
 *
 * This is the honest ending. The sender is told the truth — nobody found it,
 * the sea kept it — because faking a read would fabricate the one moment the
 * whole app exists to provide. An app built on people trusting it with their
 * secrets cannot lie about whether someone heard them.
 */
function sinkOldBottles(now) {
  const nowMs = now || Date.now();
  let changed = false;
  for (const m of db.messages) {
    if (m.sunkAt || m.authorId == null) continue;
    if (m.readBy && Object.keys(m.readBy).length) continue; // it was read; it lives
    const thrown = Date.parse((m.drift && m.drift.thrownAt) || m.createdAt || 0);
    if (!Number.isFinite(thrown) || nowMs - thrown < SINK_AFTER_MIN * 60000) continue;
    m.sunkAt = new Date(nowMs).toISOString();
    m.assignedTo = null;
    m.unclaimed = false;
    m.deliveredTo = [];
    m.deliveredAt = null;
    changed = true;
  }
  return changed;
}

/**
 * Delete bottles that have been SUNK for longer than PURGE_SUNK_AFTER_DAYS.
 * Only sunk records are eligible, and a sunk record is by definition one that
 * was never read by anybody — nobody is holding it, nobody was told about it.
 * Read bottles, delivered bottles and anything with a reader stay forever.
 *
 * Called on the same timer as sinkOldBottles so it costs one pass over a list
 * that is already small, and returns whether the store needs saving.
 */
function purgeSunkBottles(now) {
  const nowMs = now || Date.now();
  const cutoff = nowMs - PURGE_SUNK_AFTER_DAYS * 864e5;
  const before = db.messages.length;
  db.messages = db.messages.filter((m) => {
    if (!m.sunkAt) return true; // not sunk: keep
    if (m.readBy && Object.keys(m.readBy).length) return true; // someone read it: keep
    const sunk = Date.parse(m.sunkAt);
    if (!Number.isFinite(sunk)) return true; // unknown age: keep, never guess
    return sunk >= cutoff; // keep if recent
  });
  const removed = before - db.messages.length;
  if (removed > 0) {
    console.log(`[purge] removed ${removed} sunk bottle(s) older than ${PURGE_SUNK_AFTER_DAYS} days`);
  }
  return removed > 0;
}

/**
 * @deprecated Kept only so the old name still resolves in any straggling test.
 * The shore model replaced pool re-handing with silent rotation.
 */
function rehandStaleBottles(now) {
  return rotateStaleAssignments(now);
}

/** Washed-up bottles that have gone unclaimed on this user's shore. */
function unclaimedOnShore(user, type) {
  const now = Date.now();
  return db.messages.filter(
    (m) =>
      m.unclaimed &&
      !m.sunkAt &&
      !isDelivered(m) &&
      !isAtSea(m, now) &&
      m.authorId != null &&
      m.authorId !== user.id &&
      !(m.dismissedBy || []).includes(user.id) &&
      (!type || m.type === type) &&
      shore.sameShore(m, user)
  );
}

/**
 * A bottle that washed up on a country but nobody opened for SURF_TIMEOUT is
 * handed to another reader in the SAME country. It is already on the beach —
 * there is no second sea journey, so the drift is left exactly as it is and
 * the bottle simply returns to the pool for that country.
 */
function rehandStaleBottlesLegacy(now) {
  const cutoff = (now || Date.now()) - drift.SURF_TIMEOUT_MIN * 60000;
  let changed = false;
  for (const m of db.messages) {
    if (!m.deliveredTo || !m.deliveredTo.length) continue;
    if (m.authorId == null) continue; // reserve copies are spent once handed out
    if (m.readBy && Object.keys(m.readBy).length) continue; // already read
    const d = Date.parse(m.deliveredAt || 0);
    if (!Number.isFinite(d) || d > cutoff) continue;

    const country = (m.drift && m.drift.toCountry) || '';
    const candidates = drift
      .usersInCountry(db.users, country)
      .filter((u) => u.id !== m.authorId);
    // Nobody else in that country yet: keep waiting rather than re-floating.
    if (!candidates.length) continue;

    const past = Array.isArray(m.deliveredTo) ? m.deliveredTo : [];
    const fresh = candidates.filter((u) => !past.includes(u.id));
    if (!fresh.length) continue;

    const next = fresh[crypto.randomInt(fresh.length)];
    // Exclude everyone who has already had it and put it back in the pool.
    m.dismissedBy = Array.from(new Set([...(m.dismissedBy || []), ...past]));
    m.deliveredTo = [];
    m.deliveredAt = null;
    m.washedAt = m.washedAt || new Date(d).toISOString();
    m.handoffCount = (m.handoffCount || 1) + 1;
    m.rehandAt = new Date(now || Date.now()).toISOString();
    changed = true;
  }
  return changed;
}

const dismiss = (m, userId) =>
  Array.from(new Set([...(m.dismissedBy || []), userId]));

/** Bottles from the outside table that have not been handed to anyone yet. */
function openOutsideBottles(forUserId, type) {
  const now = Date.now();
  const ageCut = now - RESERVE_MIN_AGE_MIN * 60000;
  return outside.bottles.filter(
    (b) =>
      !isDelivered(b) &&
      !isAtSea(b, now) &&
      (!b.deliveredTo || !b.deliveredTo.includes(forUserId)) &&
      Date.parse(b.createdAt || 0) <= ageCut &&
      (!type || b.type === type)
  );
}

const pickOne = (arr) =>
  arr.length ? arr[crypto.randomInt(arr.length)] : null;

/**
 * Hand over at most one bottle, at most once per cooldown.
 *
 * Source order under the shore model:
 *   1. something AIMED at this person (rotation assigned it to them)
 *   2. an UNCLAIMED bottle sitting on their own shore
 *   3. the outside reserve, only when the shore has nothing for them
 *
 * Returns the message handed over, or null.
 */
function releaseOne(user, type) {
  const nextAt = Date.parse(user.nextDeliveryAt || 0);
  if (Number.isFinite(nextAt) && Date.now() < nextAt) return null;

  const now = Date.now();

  // 1. Aimed at me personally.
  let picked = pickOne(
    db.messages.filter(
      (m) =>
        m.assignedTo === user.id &&
        !m.unclaimed &&
        !m.sunkAt &&
        !isDelivered(m) &&
        !(m.readBy && Object.keys(m.readBy).length) &&
        !isAtSea(m, now) &&
        (!type || m.type === type)
    )
  );
  let source = 'assigned';

  // 2. Nothing aimed at me — anything unclaimed on my shore.
  if (!picked) {
    picked = pickOne(unclaimedOnShore(user, type));
    source = 'unclaimed';
  }

  // 3. The reserve, as before.
  if (!picked) {
    picked = pickOne(openOutsideBottles(user.id, type));
    source = 'outside';
  }
  if (!picked && reserveAllowed()) {
    picked = pickOne(openOutsideBottles(user.id, type));
    source = 'outside';
  }
  if (!picked) return null;

  if (source === 'assigned' || source === 'unclaimed') {
    // Claimed: it stops rotating and joins this reader's inbox.
    picked.deliveredTo = Array.from(new Set([...(picked.deliveredTo || []), user.id]));
    picked.deliveredAt = new Date().toISOString();
    picked.washedAt =
      picked.washedAt || (picked.drift && picked.drift.availableAt) || new Date().toISOString();
    picked.handoffCount = (picked.handoffCount || 0) + 1;
    picked.assignedTo = null; // no longer waiting on a named holder
    picked.unclaimed = false;
  } else {
    // Outside bottles live in their own table; copy the text into the inbox so
    // the reserve keeps its own record of how often each bottle was used.
    picked.timesDelivered = (picked.timesDelivered || 0) + 1;
    picked.lastDeliveredAt = new Date().toISOString();
    const copy = {
      id: ++db.seq.message,
      type: picked.type,
      text: encryptText(msgText(picked)),
      authorId: null,
      authorName: 'a stranger',
      authorCity: picked.city || '',
      authorCountry: picked.country || '',
      outsideId: picked.id,
      createdAt: picked.createdAt,
      deliveredTo: [user.id],
      deliveredAt: new Date().toISOString(),
      // Reserve bottles carry their own voyage from the moment they were
      // written, so the copy inherits it and the map stays continuous.
      drift: picked.drift,
      washedAt: picked.washedAt || new Date().toISOString(),
      handoffCount: 1,
      readBy: {},
      read: false,
      openMessage: false,
    };
    db.messages.push(copy);
    picked.deliveredTo = (picked.deliveredTo || []).concat([user.id]);
    saveOutside();
    picked = copy;
  }

  const wait =
    DELIVERY_COOLDOWN_MIN + crypto.randomInt(DELIVERY_COOLDOWN_JITTER_MIN * 60 + 1) / 60;
  user.nextDeliveryAt = new Date(Date.now() + wait * 60000).toISOString();
  user.lastDeliveryAt = new Date().toISOString();

  // Tell the reader by email, if they asked for that. Fired and forgotten:
  // the bottle is already saved and the response must not wait on a third
  // party's API. The message text is never included — see server/mailer.js.
  notifyArrival(user, picked);

  return picked;
}

/* Best-effort email on delivery.
 *
 * Deliberately never awaited by the caller: a slow or failing mail provider
 * must not delay or fail the bottle delivery itself. Failures are logged once
 * and swallowed. A per-user in-memory throttle stops a rapid succession of
 * deliveries from becoming a burst of near-identical emails.
 */
const NOTIFY_MIN_GAP_MS = 30 * 60 * 1000;
const lastNotifiedAt = new Map();

function notifyArrival(user, bottle) {
  try {
    if (!user || !user.notifyEmail || !user.email) return;
    if (!mailer.mail.ENABLED) return;
    const nowMs = Date.now();
    const prev = lastNotifiedAt.get(user.id) || 0;
    if (nowMs - prev < NOTIFY_MIN_GAP_MS) return;
    lastNotifiedAt.set(user.id, nowMs);
    mailer
      .sendBottleArrived({
        to: user.email,
        userName: user.userName,
        kind: (bottle && bottle.type) || 'message',
        fromCountry: (bottle && bottle.authorCountry) || '',
      })
      .then((r) => {
        if (!r || !r.ok) {
          console.warn(`[mail] arrival notice failed for user ${user.id}: ${r && r.detail}`);
        }
      })
      .catch((e) => console.warn(`[mail] arrival notice threw for user ${user.id}: ${e.message}`));
  } catch (e) {
    console.warn('[mail] notifyArrival: ' + e.message);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) reject(new Error('payload too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/* Read the body as a Buffer, untouched.
 *
 * readBody() above parses JSON, which destroys the exact bytes a webhook
 * signature covers. Stripe signs `{timestamp}.{raw body}`, so the verification
 * path needs the original octets. Capped at the same 1 MB ceiling. */
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* Verify a Stripe-Signature header against the raw body.
 *
 * Header shape: `t=<unix seconds>,v1=<hmac hex>[,v1=<hmac hex>...]`
 * signed_payload = timestamp + '.' + raw body, HMAC-SHA256, hex encoded.
 *
 * Multiple v1 entries are legitimate (Stripe sends one per active secret during
 * a rotation) so ANY match is accepted. Compared with timingSafeEqual, and the
 * length is checked first because that function throws on a length mismatch.
 *
 * A timestamp older than TOLERANCE (Stripe's own default is 300s) is refused:
 * that is what stops a captured-but-valid event from being replayed days later.
 */
const STRIPE_SIG_TOLERANCE = 300;
function verifyStripeSignature(rawBody, header, secret) {
  if (!header || typeof header !== 'string') return { ok: false, reason: 'missing header' };
  if (!secret) return { ok: false, reason: 'no secret' };

  let ts = null;
  const v1s = [];
  for (const part of header.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === 't') ts = v;
    else if (k === 'v1') v1s.push(v);
  }
  if (!ts || !v1s.length) return { ok: false, reason: 'malformed header' };
  if (!/^\d+$/.test(ts)) return { ok: false, reason: 'malformed timestamp' };

  const age = Math.floor(Date.now() / 1000) - Number(ts);
  if (age > STRIPE_SIG_TOLERANCE) return { ok: false, reason: 'timestamp too old' };
  // A far-future timestamp is equally bogus (and would defeat the window above).
  if (age < -STRIPE_SIG_TOLERANCE) return { ok: false, reason: 'timestamp in the future' };

  const expected = crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(ts + '.', 'utf8'), rawBody]))
    .digest('hex');
  const expBuf = Buffer.from(expected, 'hex');
  for (const got of v1s) {
    // Must be valid hex of the right length before timingSafeEqual will accept it.
    if (!/^[0-9a-f]+$/i.test(got) || got.length !== expected.length) continue;
    if (crypto.timingSafeEqual(expBuf, Buffer.from(got, 'hex'))) return { ok: true };
  }
  return { ok: false, reason: 'signature mismatch' };
}

/* --------------------------------------------------------------- CORS policy
 * Only the site's own origin may call the API cross-origin. Set ALLOWED_ORIGINS
 * (comma-separated) in the environment to add more; same-origin requests (no
 * Origin header) are always allowed. */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/** The request currently being handled, so json()/fail() can emit CORS and
 *  hardening headers without threading `req` through every call site. Single
 *  threaded event loop: set once at the top of handle(), read synchronously in
 *  the same tick. */
let CURRENT_REQ = null;

function corsOrigin() {
  const origin = CURRENT_REQ && CURRENT_REQ.headers && CURRENT_REQ.headers.origin;
  if (!origin) return null; // same-origin / curl — no CORS header needed
  return ALLOWED_ORIGINS.includes(origin) ? origin : null;
}

/** Baseline hardening headers applied to every response. */
function securityHeaders() {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  // HSTS only makes sense over TLS; set it when the request arrived via HTTPS.
  const proto = (CURRENT_REQ && CURRENT_REQ.headers && CURRENT_REQ.headers['x-forwarded-proto']) || '';
  if (proto.split(',')[0].trim() === 'https') {
    h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }
  return h;
}

/* --------------------------------------------------------------- compression
 * Nothing was compressed before: /api/public/map shipped 149 KB every minute,
 * the JS bundle 574 KB and the CSS 306 KB, all as-is. gzip takes the map
 * answer to ~22 KB (85% less) and the text assets to roughly a third. The
 * compressed static files are cached in memory, so the CPU cost is paid once
 * per file, not once per visitor.
 */
const COMPRESSIBLE_EXT = new Set(['.js', '.css', '.html', '.json', '.map', '.svg', '.txt', '.webmanifest']);
const staticGzip = new Map(); // file -> { mtimeMs, size, buf }

function wantsGzip(req) {
  const ae = (req && req.headers && req.headers['accept-encoding']) || '';
  return /\bgzip\b/i.test(ae);
}

/** Compress one response body. Small bodies are sent as they are. */
function compress(req, raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
  if (buf.length < 1024 || !wantsGzip(req)) return { body: buf, gzipped: false };
  try {
    return { body: zlib.gzipSync(buf, { level: 6 }), gzipped: true };
  } catch {
    return { body: buf, gzipped: false };
  }
}

/** gzip a static file once and keep it; invalidated by mtime + size. */
function compressFile(file, stat) {
  const hit = staticGzip.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.buf;
  const buf = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
  if (staticGzip.size > 40) staticGzip.clear(); // tiny, bounded cache
  staticGzip.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, buf });
  return buf;
}

function json(res, status, payload) {
  const raw = JSON.stringify(payload);
  const { body, gzipped } = compress(res.req, raw);
  const origin = corsOrigin();
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...securityHeaders(),
  };
  if (gzipped) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Vary'] = headers['Vary'] ? headers['Vary'] + ', Origin' : 'Origin';
  }
  headers['Access-Control-Allow-Headers'] = 'Content-Type,Authorization';
  headers['Access-Control-Allow-Methods'] = 'GET,POST,PATCH,DELETE,OPTIONS';
  res.writeHead(status, headers);
  res.end(body);
}

const fail = (res, status, message) => json(res, status, { error: message });

/* Which OAuth client an ID token must have been issued to before it is trusted
 * here (2026-10-28 audit, F1). Set this to the client id the site's Google
 * button uses. Unset ⇒ Google sign-in is refused outright, which is the safe
 * default: a token minted for somebody else's app must never sign in here. */
const GOOGLE_CLIENT_ID = String(process.env.GOOGLE_CLIENT_ID || '').trim();

/* 2026-10-28 audit (run-2 NV3). The session used to live only in localStorage,
 * which any script on the origin can read, and nothing rotated it on login so a
 * copied token stayed valid for its full 30 days. The token is now ALSO sent as
 * an HttpOnly cookie, which client code cannot read. The Authorization header is
 * still accepted so an in-flight tab whose bundle predates this change keeps
 * working; the cookie wins when both are present. */
const SESSION_COOKIE = 'ss_session';

function sessionCookieFrom(req) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of String(raw).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === SESSION_COOKIE) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Set or clear the session cookie. Secure is implied by the deployment being
 *  TLS-only, but it is derived from the request so a local http run still works. */
function setSessionCookie(req, res, token) {
  const secure = String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https' ||
    !!req.socket.encrypted;
  const base = [
    SESSION_COOKIE + '=' + encodeURIComponent(token || ''),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) base.push('Secure');
  if (!token) base.push('Max-Age=0');
  else base.push('Max-Age=' + Math.floor(TOKEN_DAYS * 86400));
  const prev = res.getHeader && res.getHeader('Set-Cookie');
  const list = Array.isArray(prev) ? prev.slice() : prev ? [prev] : [];
  list.push(base.join('; '));
  res.setHeader('Set-Cookie', list);
}

function authUser(req) {
  const h = req.headers.authorization || '';
  const token = sessionCookieFrom(req) || (h.startsWith('Bearer ') ? h.slice(7) : null);
  const payload = verifyToken(token);
  if (!payload) return null;
  const user = db.users.find((u) => u.id === payload.uid) || null;
  if (!user) return null;
  // A token minted before the last password change carries an older version and
  // is refused here (see issueToken). Users created before this existed have no
  // `tv`, which reads as 0 — their existing tokens keep working.
  if ((payload.tv || 0) !== (user.tv || 0)) return null;
  {
    // Presence heartbeat — this is what "active users" is counted from, so it
    // must be touched by ordinary requests, not only by signing in.
    user.lastSeenAt = new Date().toISOString();
    user.lastIp = clientIp(req) || user.lastIp || '';
    save();
  }
  return user;
}

/** Real Google ID tokens are verified against Google's tokeninfo endpoint. */
async function googleProfile(credential) {
  const r = await fetch(
    'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential)
  );
  if (!r.ok) throw new Error('google token rejected');
  const p = await r.json();
  /* 2026-10-28 audit (F1). A 200 from tokeninfo only proves the token is a
   * real Google token — not that it was minted for THIS site. Without these
   * checks any other Google-integrated app's token (audience = their client id)
   * could be replayed here for its claimed address. The audience pin is the
   * load-bearing one; the oracles are the identity pin. */
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('google sign-in is not configured on this server');
  }
  if (p.aud !== GOOGLE_CLIENT_ID) throw new Error('google token was issued for another app');
  const iss = String(p.iss || '');
  if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') {
    throw new Error('google token has a bad issuer');
  }
  if (String(p.email_verified) !== 'true') throw new Error('google account email is not verified');
  if (!p.sub) throw new Error('google token has no subject');
  if (!p.exp || Number(p.exp) * 1000 <= Date.now()) throw new Error('google token has expired');
  if (!p.email) throw new Error('google token has no email');
  // Only a plain Google-hosted avatar URL is kept. The picture field is
  // attacker-influencable in principle, and anything else (or any other host)
  // would be a tracking beacon planted on the profile of anyone who views it.
  const pic = typeof p.picture === 'string' ? p.picture : '';
  const safePic = /^https:\/\/(lh[0-9]\.googleusercontent\.com|secure\.gravatar\.com)\/[^\s"'<>]+$/i.test(pic)
    ? pic
    : '';
  return { email: p.email, sub: String(p.sub), name: p.name || p.email.split('@')[0], picture: safePic };
}

/* ----------------------------------------------------------------------- API */

/* ------------------------------------------------------------- the book price
 *
 * The keepsake book is the one thing on SecretSail that is sold. The price
 * lives HERE, on the server, and is served to the browser — never hard-coded
 * into the bundle — so changing it is one line and one restart, and the
 * checkout amount and the number on the button can never drift apart.
 *
 * `amount` is Stripe's smallest unit: 499 = €4.99.
 */
const BOOK_PRICE = {
  amount: 399,
  currency: 'eur',
  label: '€3.99',
  title: 'SecretSail — the bottles I threw',
};

/* The two doors. Both are the same book; the subscription is for a sailor who
 * keeps throwing bottles and wants every future book bound without deciding
 * again. `once` is a single payment, `monthly` recurs until cancelled. */
const BOOK_PLANS = {
  once: {
    id: 'once',
    mode: 'payment',
    amount: 399,
    label: '€3.99',
    title: 'SecretSail — the bottles I threw',
    blurb: 'one payment · this book, yours for good',
  },
  monthly: {
    id: 'monthly',
    mode: 'subscription',
    amount: 399,
    interval: 'month',
    label: '€3.99 / month',
    title: 'SecretSail — keeper of the log',
    blurb: 'every book you bind · cancel anytime',
  },
};
const planFor = (id) => BOOK_PLANS[id] || BOOK_PLANS.once;
/* The sandbox checkout record for this account and session id, or null.
 * Reads the current map and the older single-slot field, so a session minted
 * before this change still resolves. */
const pendingFor = (user, sid) => {
  if (!user || !sid) return null;
  if (user.bookPendings && user.bookPendings[sid]) return user.bookPendings[sid];
  if (user.bookPending && user.bookPending.sid === sid) return user.bookPending;
  return null;
};
const STRIPE_SECRET = process.env.STRIPE_SECRET_KEY || '';
/* The sandbox card desk. Until a Stripe key exists there is no way for anyone
 * to complete a purchase, so the button that sells the book is dead — which is
 * exactly what it looked like. This lane makes the whole flow walkable today:
 * same page shape, same session id, same claim, same unlock. It is switched on
 * only while no key is present (a live key always wins), it is stamped TEST
 * VOYAGE on the page and in the UI, and it charges nothing because it never
 * talks to a payment network. BOOK_SANDBOX=0 turns it off regardless. */
/* Opt-IN, never opt-out. This used to be `=== '0' ? false : !STRIPE_SECRET`,
 * which ARMED the free lane whenever a Stripe key happened to be missing — so a
 * fresh deploy, or any SOL-only deploy, silently sold the book for nothing
 * (2026-10-28 audit, F3). Now the lane exists only when someone writes
 * BOOK_SANDBOX=1 on purpose. A missing payment processor must fail CLOSED. */
const BOOK_SANDBOX = process.env.BOOK_SANDBOX === '1';
/* Paying in SOL needs nothing but a public wallet address, so it is the lane
 * that works today: real money, straight to the seller, checked on chain. */
const BOOK_SOL = !!paySol.ADDRESS;
/* A transaction signature may unlock one account, ever. */
const solSigSpent = (sig) => !!sig && db.users.some((u) => u.book && u.book.solSignature === sig);
/* Strip trailing slashes without a regex. The old .replace(/\/+$/, '') backtracked
 * quadratically on slash-heavy input (2026-10-28 audit L1: 20k slashes = 3.9 s). */
const stripTrailingSlashes = (s) => {
  let i = s.length;
  while (i > 0 && s.charCodeAt(i - 1) === 47 /* '/' */) i--;
  return s.slice(0, i);
};

/* Where Stripe sends the sailor back. PUBLIC_ORIGIN is the ONLY source: a request
 * header must never decide where a payment redirect points (2026-10-28 audit H2).
 * The old code fell back to req.headers.origin, so a client could pay on real
 * stripe.com and land on https://evil-phish.example/Sea?book=paid&session_id=...
 * It now fails closed instead of guessing, and names the missing variable. */
const siteOrigin = (req) => {
  const configured = process.env.PUBLIC_ORIGIN;
  if (!configured) {
    console.error(
      '[config] PUBLIC_ORIGIN is not set — refusing to build a payment redirect target. ' +
        'Set PUBLIC_ORIGIN to the site\'s public base URL (e.g. https://secretsail.duckdns.org:8443) in .env.'
    );
    const err = new Error('PUBLIC_ORIGIN is not configured');
    err.code = 'PUBLIC_ORIGIN_UNSET';
    throw err;
  }
  return stripTrailingSlashes(String(configured).trim());
};

/* 2026-10-28 audit (M1b). A display name reaches the console in at least one
 * template, so a newline in it could fabricate a whole log line.
 * 2026-11-09 rule change (owner): 5–16 characters, must START with a letter,
 * and the only special characters allowed are - _ @ (no spaces, no dots).
 * Applied AFTER trim, so padding whitespace is not a bypass.
 * Existing accounts are NOT rewritten: see flagNonConformingUserNames(). */
const USERNAME_OK = /^\p{L}[\p{L}\p{N}_@-]{4,15}$/u;

/* Ceilings for the free-text profile fields written by PATCH /api/me.
 * Chosen so a generous real value always fits: a bio is a paragraph or two,
 * a place name is short. Anything longer is refused with a 400. */
const PROFILE_TEXT_LIMITS = {
  bio: 500,
  country: 64,
  city: 64,
  region: 64,
};
const USERNAME_RULE = 'usernames must be 5–16 characters, start with a letter, and use only letters, numbers, - _ @';

/** Return the trimmed name if it is acceptable, else null. */
function cleanUserName(v) {
  const s = String(v == null ? '' : v).trim();
  return USERNAME_OK.test(s) ? s : null;
}

/* Names stored before the rule existed. Reported once at boot, never rewritten:
 * locking those members out of their own profile would be a worse bug than the
 * one being fixed. Renaming one is only checked when it is actually changed. */
function flagNonConformingUserNames() {
  const bad = db.users
    .map((u) => ({ id: u.id, name: String(u.userName == null ? '' : u.userName) }))
    .filter((u) => !USERNAME_OK.test(u.name.trim()));
  if (bad.length) {
    console.warn(
      `[audit] ${bad.length} existing account(s) have a username outside the current rule ` +
        `(5–16 characters, first character a letter, only letters, numbers, - _ @). Left untouched: ` +
        `they can still sign in and rename themselves. IDs: ${bad.map((u) => u.id).join(', ')}`
    );
  } else {
    console.log('[audit] all existing usernames conform to the current rule');
  }
  return bad.length;
}

async function handle(req, res) {
  CURRENT_REQ = req;
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  if (method === 'OPTIONS') return json(res, 204, {});

  // A blunt ceiling over the whole API, so one address cannot flood it. Kept
  // high (600 / 15 min) because the inbox legitimately polls; this only stops
  // abuse, and the auth routes below carry their own much tighter buckets.
  if (p.startsWith('/api/') && !underRateLimit('all:' + clientIp(req), LIMIT_BUCKET, AUTH_WINDOW_MS)) {
    res.setHeader('Retry-After', '60');
    return fail(res, 429, 'too many requests — slow down');
  }

  /* Test the mail path on demand, as the signed-in user, to their own stored
   * address only. Exists because "did my email actually send?" should be
   * answerable in one click instead of waiting for a bottle to arrive.
   * It can never be used to mail anyone else. */
  if (p === '/api/me/test-email' && method === 'POST') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    if (!mailer.mail.ENABLED) return fail(res, 503, 'email is not configured on the server yet');
    if (!me.email) return fail(res, 400, 'add an email address to your profile first');
    if (!underRateLimit('testmail:' + me.id, 5, 3600e3)) {
      return fail(res, 429, 'too many test emails — try again later');
    }
    const r = await mailer.sendConfirmation({ to: me.email, userName: me.userName });
    if (!r.ok) return fail(res, 502, 'the test email could not be sent: ' + (r.detail || 'unknown error'));
    return json(res, 200, { sent: true, to: me.email });
  }

  if (p === '/api/health' && method === 'GET') {
    return json(res, 200, {
      ok: true,
      /* 2026-12-09: the internal counts (users, messages, outside, uptime) are
       * gone. A public health check is a yes/no answer — "the server is up" —
       * and handing a stranger the live table sizes is reconnaissance, not
       * health. The fields below stay because the UI genuinely reads them and
       * each is a yes/no or a public key, never a count. */
      captcha: CAPTCHA_ENABLED,
      // Public half of the bot check. The browser needs the site key to render
      // the widget, and needs to know whether the gate is armed at all — a
      // widget on the form while the server is not verifying would be theatre,
      // so the form renders it only when `captcha` is true. TASK 5E-2: `captcha`
      // is true only when the gate is ARMED; an unset secret reports false and
      // the server fails closed with 503, which the UI shows as unavailable
      // rather than as a working form. The SECRET key is never in any response.
      captcha: CAPTCHA_ENABLED,
      captchaSiteKey: CAPTCHA_ENABLED ? CAPTCHA_SITE_KEY : '',
      // Whether outgoing email is actually configured. Safe to expose: it is a
      // yes/no, never the key. The profile page uses it to explain why the
      // notification switch is unavailable instead of silently failing.
      email: mailer.mail.ENABLED,
    });
  }

  /* ------------------------------------------------------------ the book price
   *
   * Public: what the book costs, whether card payments are wired up yet, and
   * where the free example lives. No secret in here — the Stripe key never
   * leaves this process.
   */
  if (p === '/api/book' && method === 'GET') {
    const me = authUser(req);
    // The answer depends on who is asking, so no shared cache may keep it.
    res.setHeader('Cache-Control', 'no-store');
    return json(res, 200, {
      amount: BOOK_PRICE.amount,
      currency: BOOK_PRICE.currency,
      label: BOOK_PRICE.label,
      // True if a purchase can actually be completed right now — by card, by
      // SOL, or by the rehearsal desk while neither is installed.
      payments: !!STRIPE_SECRET || BOOK_SOL || BOOK_SANDBOX,
      // Which doors are open, so the sheet can say it plainly.
      methods: { card: !!STRIPE_SECRET, sol: BOOK_SOL },
      // Tells the sheet to say plainly that this is a rehearsal.
      sandbox: !STRIPE_SECRET && !BOOK_SOL && BOOK_SANDBOX,
      example: '/book-example.pdf',
      unlocked: bookIsActive(me),
      plans: Object.values(BOOK_PLANS).map((pl) => ({
        id: pl.id,
        label: pl.label,
        blurb: pl.blurb,
        mode: pl.mode,
      })),
    });
  }

  /* Open a Stripe Checkout session for this account. The user id rides on the
   * session as client_reference_id AND as metadata, so a payment can only ever
   * unlock the account that started it. */
  if (p === '/api/book/checkout' && method === 'POST') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    if (bookIsActive(me)) return json(res, 200, { already: true });
    if (!STRIPE_SECRET && !BOOK_SOL && !BOOK_SANDBOX) {
      return fail(res, 503, 'no payment method is set up yet');
    }
    if (!underRateLimit('bookco:' + me.id, 6, 3600e3)) {
      return fail(res, 429, 'too many attempts — try again in a little while');
    }

    const body = await readBody(req).catch(() => ({}));
    // An unknown plan name must be refused, not silently downgraded: the old
    // fallback charged the one-off price for anything unrecognised, so a caller
    // who asked for "free" got a real checkout page and a surprise €3.99.
    //
    // Gate 1A, check 6: `(body.plan || 'once')` treats a supplied but falsy
    // value (0, "", false) as "not supplied" and quietly charges the default
    // plan. Only an ABSENT plan may default; anything present must name a real
    // plan or be refused.
    const rawPlan = body && body.plan;
    const planName = rawPlan === undefined || rawPlan === null ? 'once' : String(rawPlan);
    if (!Object.prototype.hasOwnProperty.call(BOOK_PLANS, planName)) {
      return fail(res, 400, 'unknown plan');
    }
    const plan = planFor(planName);
    /* Every redirect target below comes from PUBLIC_ORIGIN and nothing else.
     * Resolve it ONCE, before any money is discussed: if the operator never set
     * it, the honest answer is 500 — never a guess derived from a header
     * (2026-10-28 audit H2). siteOrigin() logs which variable is missing. */
    let origin;
    try {
      origin = siteOrigin(req);
    } catch (e) {
      if (e && e.code === 'PUBLIC_ORIGIN_UNSET') return fail(res, 500, 'checkout is misconfigured — the site operator must set PUBLIC_ORIGIN');
      throw e;
    }
    /* Which door the sailor picked on the sheet. With a live card key the Stripe
     * page would otherwise swallow every click and the SOL door would vanish —
     * the two have to be chosen explicitly once both exist. */
    const wantSol = String((body && body.method) || '') === 'sol' && BOOK_SOL;

    /* The local desk: chosen on purpose when the sailor picks SOL, and the only
     * door when no card key is installed. The session id is minted here and
     * parked on the account, so the claim step can check it later without ever
     * trusting the browser. Prefix `cs_test_` keeps the two lanes apart.
     *
     * Kept as a small map rather than one slot: a second tab, a re-chosen
     * ticket or a back-button retry used to overwrite the only session the
     * account had, and the page the sailor was already looking at then bounced
     * to "cancelled". Old entries are pruned so this cannot grow. */
    if (!STRIPE_SECRET || wantSol) {
      const sid = 'cs_test_' + crypto.randomBytes(12).toString('hex');
      const now = Date.now();
      const kept = {};
      Object.entries(me.bookPendings || {}).forEach(([k, v]) => {
        const at = new Date((v && v.createdAt) || 0).getTime();
        if (now - at < 6 * 3600e3) kept[k] = v;
      });
      const entry = {
        sid,
        plan: plan.id,
        amount: plan.amount,
        currency: BOOK_PRICE.currency,
        createdAt: new Date(now).toISOString(),
        paid: false,
        method: 'rehearsal',
      };
      /* SOL first: it is the lane that takes real money with no processor. The
       * quote is frozen onto the invoice — the rate keeps moving, and a buyer
       * must not be asked for a different amount than the one they were shown. */
      if (BOOK_SOL) {
        try {
          const q = await paySol.quote(plan.amount);
          entry.method = 'sol';
          entry.reference = paySol.newReference();
          entry.lamports = q.lamports;
          entry.sol = q.sol;
          entry.solEur = q.eur;
        } catch (e) {
          console.error('[book] sol quote failed:', e.message);
          return fail(res, 502, 'the SOL price could not be read — try again in a minute');
        }
      }
      kept[sid] = entry;
      // At most five live attempts; the oldest falls off the front.
      const keys = Object.keys(kept);
      while (keys.length > 5) delete kept[keys.shift()];
      me.bookPendings = kept;
      delete me.bookPending;
      save();
      return json(res, 200, {
        url: origin + '/pay?sid=' + encodeURIComponent(sid),
        method: entry.method,
      });
    }

    const form = new URLSearchParams();
    form.set('mode', plan.mode);
    form.set('client_reference_id', String(me.id));
    form.set('metadata[uid]', String(me.id));
    form.set('metadata[plan]', plan.id);
    form.set('line_items[0][quantity]', '1');
    form.set('line_items[0][price_data][currency]', BOOK_PRICE.currency);
    form.set('line_items[0][price_data][unit_amount]', String(plan.amount));
    form.set('line_items[0][price_data][product_data][name]', plan.title);
    if (plan.mode === 'subscription') {
      form.set('line_items[0][price_data][recurring][interval]', plan.interval || 'month');
      form.set('subscription_data[metadata][uid]', String(me.id));
    }
    form.set('success_url', origin + '/Sea?book=paid&session_id={CHECKOUT_SESSION_ID}');
    form.set('cancel_url', origin + '/Sea?book=cancelled');

    let out = {};
    let status = 0;
    try {
      const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + STRIPE_SECRET,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
      });
      status = r.status;
      out = await r.json().catch(() => ({}));
    } catch (e) {
      console.error('[book] stripe unreachable:', e.message);
      return fail(res, 502, 'the payment page could not be reached — try again');
    }
    if (status >= 300 || !out.url) {
      console.error('[book] stripe session refused:', status,
        (out && out.error && out.error.message) || 'no url');
      return fail(res, 502, 'the payment page could not be opened — try again');
    }
    return json(res, 200, { url: out.url });
  }

  /* The sandbox desk's own page. Server-rendered and self-contained: it is a
   * full page load, the way a hosted checkout page is, so the flow the sailor
   * walks here is the flow they will walk on Stripe. The only thing it shows is
   * the plan and the price attached to that session id — no account data. */
  if (p === '/pay' && (method === 'GET' || method === 'HEAD')) {
    if (!BOOK_SOL && !BOOK_SANDBOX) return fail(res, 404, 'no such page');
    const sid = String(url.searchParams.get('sid') || '');
    const holder = /^cs_test_[a-f0-9]{24}$/.test(sid)
      ? db.users.find((u) => pendingFor(u, sid))
      : null;
    if (!holder) {
      res.writeHead(302, { Location: '/Sea?book=cancelled', 'Cache-Control': 'no-store' });
      return res.end();
    }
    const pend = pendingFor(holder, sid);
    const plan = planFor(pend.plan);
    /* PUBLIC_ORIGIN only (2026-10-28 audit H2) — this page embeds the base URL
     * in its own links and its polling target, so a header must not supply it. */
    let payOrigin;
    try {
      payOrigin = siteOrigin(req);
    } catch (e) {
      if (e && e.code === 'PUBLIC_ORIGIN_UNSET') return fail(res, 500, 'checkout is misconfigured — the site operator must set PUBLIC_ORIGIN');
      throw e;
    }
    let sol = null;
    if (pend.method === 'sol' && BOOK_SOL && pend.reference && pend.lamports) {
      const uri = paySol.uri({
        lamports: pend.lamports,
        reference: pend.reference,
        label: 'SecretSail',
        message: plan.id === 'monthly' ? 'One month of the log' : 'The keepsake book',
      });
      sol = {
        address: paySol.ADDRESS,
        display: (pend.lamports / 1e9).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''),
        lamports: pend.lamports,
        eur: pend.solEur || 0,
        uri,
        qr: paySol.qrSvg(uri, 132),
      };
    }
    const html = paySandbox.page({
      sid,
      plan,
      amount: pend.amount || plan.amount,
      currency: pend.currency || BOOK_PRICE.currency,
      origin: payOrigin,
      sol,
      sandbox: pend.method === 'rehearsal' && BOOK_SANDBOX,
    });
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': Buffer.byteLength(html),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    return res.end(method === 'HEAD' ? undefined : html);
  }

  /* Has this SOL invoice been paid? Asked by the desk page on a timer. Reading
   * the chain is the only source of truth here; the browser's word is not
   * consulted, and the same signature can never unlock two accounts. */
  if (p === '/api/book/sol/check' && method === 'POST') {
    if (!BOOK_SOL) return fail(res, 404, 'no such endpoint');
    const me = authUser(req);
    if (!me) return fail(res, 401, 'that page lost your session — sign in and open the book again');
    if (!underRateLimit('booksol:' + me.id, 800, 3600e3)) {
      return fail(res, 429, 'too many checks — give the chain a minute');
    }
    const body = await readBody(req).catch(() => ({}));
    const sid = String((body && body.sid) || '');
    const pend = pendingFor(me, sid);
    if (!pend || pend.method !== 'sol') {
      return fail(res, 400, 'that invoice does not belong to this account');
    }
    const done = () => {
      // Redirect target is PUBLIC_ORIGIN only (2026-10-28 audit H2). If it is
      // unset the payment is already verified on chain, so still report paid —
      // just without inventing a redirect host from a request header.
      let target = '';
      try {
        target = siteOrigin(req) + '/Sea?book=paid&session_id=' + encodeURIComponent(sid);
      } catch (e) {
        if (!(e && e.code === 'PUBLIC_ORIGIN_UNSET')) throw e;
        target = '';
      }
      return json(res, 200, {
        paid: true,
        signature: pend.solSignature || '',
        redirect: target,
      });
    };
    if (bookIsActive(me)) return done();
    if (pend.paid) return done();

    /* A pasted transaction hash is the manual path: the buyer says "this is my
     * payment", and the chain is asked whether that is true. It has to be a
     * real, successful transaction that credited this wallet at least the
     * asking amount, and a hash can only ever unlock one book. */
    const pasted = String((body && body.signature) || '').trim();
    if (pasted) {
      if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(pasted)) {
        return fail(res, 400, 'that does not look like a transaction hash — it is 88 characters');
      }
      let bySig;
      try {
        bySig = await paySol.verifyBySignature({
          signature: pasted,
          lamports: pend.lamports,
          isSpent: solSigSpent,
        });
      } catch (e) {
        console.error('[book] sol hash check failed:', e.message);
        return fail(res, 502, 'the chain could not be read — try again in a moment');
      }
      if (bySig.used) return fail(res, 409, 'that transfer has already unlocked a book');
      if (bySig.degraded) return json(res, 200, { paid: false, degraded: true });
      if (bySig.notFound) {
        return json(res, 200, {
          paid: false,
          message: 'No transaction with that hash yet — a transfer can take a few seconds to confirm.',
        });
      }
      if (bySig.failed) return json(res, 200, { paid: false, message: 'That transaction failed on chain — nothing was transferred.' });
      if (bySig.short) {
        const got = (bySig.lamports || 0) / 1e9;
        const need = (pend.lamports / 1e9).toFixed(6);
        return json(res, 200, {
          paid: false,
          message: got <= 0
            ? 'That transaction did not send SOL to this wallet.'
            : `That transfer credited ${got.toFixed(6)} SOL; the book needs ${need} SOL.`,
        });
      }
      pend.paid = true;
      pend.paidAt = new Date().toISOString();
      pend.solSignature = pasted;
      pend.solReceived = bySig.lamports;
      pend.solManual = true;
      save();
      console.log('[book] SOL payment confirmed by hash for user ' + me.id + ' — ' + pasted);
      return done();
    }

    let found;
    try {
      found = await paySol.verify({
        reference: pend.reference,
        lamports: pend.lamports,
        isSpent: solSigSpent,
      });
    } catch (e) {
      console.error('[book] sol verify failed:', e.message);
      return fail(res, 502, 'the chain could not be read — try again in a moment');
    }
    if (!found || !found.paid) {
      return json(res, 200, { paid: false, seen: false, degraded: !!(found && found.degraded) });
    }

    pend.paid = true;
    pend.paidAt = new Date().toISOString();
    pend.solSignature = found.signature;
    pend.solReceived = found.lamports;
    save();
    console.log('[book] SOL payment seen for user ' + me.id + ' — ' + found.signature);
    return done();
  }

  /* The sandbox desk's "Pay" button. It charges nothing — but it is NOT a
   * client-side flag: it writes `paid` onto the session the server minted for
   * THIS account, and the claim step below reads that record back. */
  if (p === '/api/book/sandbox/pay' && method === 'POST') {
    if (!BOOK_SANDBOX) return fail(res, 404, 'no such endpoint');
    const me = authUser(req);
    if (!me) return fail(res, 401, 'that page lost your session — sign in and open the book again');
    if (!underRateLimit('booksand:' + me.id, 12, 3600e3)) {
      return fail(res, 429, 'too many attempts — try again in a little while');
    }
    const body = await readBody(req).catch(() => ({}));
    const sid = String((body && body.sid) || '');
    const pend = pendingFor(me, sid);
    if (!pend) {
      return fail(res, 400, 'that checkout does not belong to this account');
    }
    const age = Date.now() - new Date(pend.createdAt || 0).getTime();
    if (!(age >= 0 && age < 6 * 3600e3)) {
      return fail(res, 410, 'that checkout has expired — open the book again');
    }
    pend.paid = true;
    pend.paidAt = new Date().toISOString();
    save();
    console.log('[book] sandbox payment taken for user ' + me.id + ' (' + pend.plan + ')');
    // PUBLIC_ORIGIN only (2026-10-28 audit H2). Sandbox lane: no money involved,
    // so an unset variable degrades to "unlocked, no redirect" rather than 500.
    let target = '';
    try {
      target = siteOrigin(req) + '/Sea?book=paid&session_id=' + encodeURIComponent(sid);
    } catch (e) {
      if (!(e && e.code === 'PUBLIC_ORIGIN_UNSET')) throw e;
    }
    return json(res, 200, { ok: true, redirect: target });
  }

  /* Come back from Stripe: ask Stripe itself whether that session was paid, for
   * THIS account, and only then write the unlock. The browser's word is never
   * taken for it — the session id is checked against the API. */
  if (p === '/api/book/claim' && method === 'POST') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    if (bookIsActive(me)) return json(res, 200, { unlocked: true, already: true });

    const body = await readBody(req);
    const sid = String((body && body.sessionId) || '');
    if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) return fail(res, 400, 'that payment reference is not valid');

    /* Sandbox session: the "payment" is the record this server wrote when the
     * desk page posted. Checked here, against this account, before anything is
     * unlocked — the same rule as the Stripe lane, just a different ledger. */
    if (/^cs_test_/.test(sid)) {
      const pend = pendingFor(me, sid);
      if (!pend) return fail(res, 403, 'that payment belongs to another account');
      // A SOL invoice is real money and needs no rehearsal flag; the sandbox
      // one only exists when it was switched on deliberately.
      const rehearsal = pend.method !== 'sol';
      if (rehearsal && !BOOK_SANDBOX) return fail(res, 400, 'that payment reference is not valid');
      if (!pend.paid) return fail(res, 402, 'that payment has not completed');
      if (!rehearsal && pend.solSignature && solSigSpent(pend.solSignature)) {
        return fail(res, 409, 'that transfer has already unlocked a book');
      }
      me.book = {
        paidAt: pend.paidAt || new Date().toISOString(),
        sessionId: sid,
        amount: pend.amount || BOOK_PRICE.amount,
        currency: pend.currency || BOOK_PRICE.currency,
        plan: pend.plan || 'once',
        ...(rehearsal
          ? { sandbox: true }
          : { method: 'sol', sol: pend.sol, solSignature: pend.solSignature || '' }),
      };
      if (me.bookPendings) delete me.bookPendings[sid];
      delete me.bookPending;
      save();
      console.log('[book] sandbox unlock for user ' + me.id + ' (' + me.userName + ')');
      return json(res, 200, { unlocked: true, sandbox: true });
    }

    if (!STRIPE_SECRET) return fail(res, 503, 'card payments are not set up yet');

    let session = {};
    try {
      const r = await fetch('https://api.stripe.com/v1/checkout/sessions/' + encodeURIComponent(sid), {
        headers: { Authorization: 'Bearer ' + STRIPE_SECRET },
      });
      session = await r.json().catch(() => ({}));
      if (!r.ok) return fail(res, 502, 'that payment could not be read');
    } catch (e) {
      console.error('[book] claim lookup failed:', e.message);
      return fail(res, 502, 'that payment could not be read');
    }

    const paid = session.payment_status === 'paid'
      || (session.mode === 'subscription' && session.status === 'complete');
    const owner = String(session.client_reference_id
      || (session.metadata && session.metadata.uid) || '');
    if (!paid) return fail(res, 402, 'that payment has not completed');
    if (owner !== String(me.id)) return fail(res, 403, 'that payment belongs to another account');

    me.book = {
      paidAt: new Date().toISOString(),
      sessionId: sid,
      amount: session.amount_total || BOOK_PRICE.amount,
      currency: session.currency || BOOK_PRICE.currency,
      plan: (session.metadata && session.metadata.plan) || session.mode || 'once',
      // Gate 3B: refund/dispute events carry only the payment_intent. Recording
      // it here lets the webhook map a refund back to this account.
      paymentIntent: String(session.payment_intent || ''),
    };
    save();
    console.log('[book] unlocked for user ' + me.id + ' (' + me.userName + ')');
    return json(res, 200, { unlocked: true });
  }

  /* ------------------------------------------------------- Stripe webhooks
   * Gate 3B, finding F-G3-1. Before this route existed, the ONLY way a payment
   * became an unlock was the buyer's browser returning to success_url and
   * posting /api/book/claim. Consequences: a buyer who paid and closed the tab
   * stayed locked out, and nothing that happened AFTER the sale — refund,
   * chargeback, cancelled subscription — was ever observed, so a refunded book
   * stayed unlocked forever.
   *
   * This endpoint is the server-to-server truth: Stripe signs each event and we
   * verify that signature against the RAW bytes before acting on anything. The
   * body is therefore read here as a Buffer, not via readBody() (which parses
   * JSON and would destroy the bytes the signature covers).
   *
   * Fails CLOSED: with no STRIPE_WEBHOOK_SECRET configured every request is
   * rejected, so a half-configured deploy cannot be tricked into unlocking by
   * posting a hand-made event. */
  if (p === '/api/stripe/webhook' && method === 'POST') {
    const secret = process.env.STRIPE_WEBHOOK_SECRET || '';
    // Read the raw body even when we are going to refuse, so the connection is
    // drained and the client gets a clean answer rather than a reset socket.
    const raw = await readRawBody(req).catch(() => null);
    if (!secret) {
      console.error('[stripe] webhook received but STRIPE_WEBHOOK_SECRET is not set — rejecting');
      return fail(res, 400, 'webhook is not configured');
    }
    if (!raw) return fail(res, 400, 'webhook could not be read');

    const verdict = verifyStripeSignature(raw, req.headers['stripe-signature'], secret);
    if (!verdict.ok) {
      // One generic message: which part failed (missing header, bad HMAC, stale
      // timestamp) is a hint an attacker should not receive here.
      console.warn('[stripe] webhook rejected: ' + verdict.reason);
      return fail(res, 400, 'invalid signature');
    }

    let evt;
    try {
      evt = JSON.parse(raw.toString('utf8'));
    } catch {
      return fail(res, 400, 'invalid signature');
    }
    if (!evt || !evt.id || !evt.type) return fail(res, 400, 'invalid signature');

    /* Idempotency. Stripe retries on any non-2xx and may deliver the same event
     * twice; a replay must do nothing at all. Recorded by event id, persisted,
     * and pruned so the list cannot grow without bound. */
    db.stripeEvents = db.stripeEvents || {};
    if (db.stripeEvents[evt.id]) {
      console.log('[stripe] duplicate event ignored: ' + evt.id);
      return json(res, 200, { received: true, duplicate: true });
    }

    /* Who does this event belong to? Every checkout we open stamps the account
     * onto the session as client_reference_id AND metadata.uid (see the
     * checkout route), and both are echoed back on the events we care about. */
    const obj = (evt.data && evt.data.object) || {};
    const uid = String(obj.client_reference_id
      || (obj.metadata && obj.metadata.uid) || '');
    const owner = uid ? db.users.find((u) => String(u.id) === uid) : null;

    /* Unlock exactly the same way the claim route does — same owner check, same
     * record shape — so the two fulfilment paths cannot disagree. */
    const unlock = (o, session, planName) => {
      if (!o) return false;
      // F-G3-3: ask "is this book ACTIVE now?", not "was it ever paid?".
      // A refunded book keeps paidAt on purpose (the sale and its reversal are
      // both on record), so the old `if (o.book.paidAt) return false` guard
      // treated a reversed sale as an active one and refused to re-unlock when
      // the customer genuinely bought again — they paid and stayed locked out.
      // Rebuilding o.book below drops revokedAt/revokeReason/revokedByEvent and
      // takes the new paymentIntent, so a re-purchase yields a clean record.
      if (bookIsActive(o)) return false;           // still active: no-op
      o.book = {
        paidAt: new Date().toISOString(),
        sessionId: String(session.id || ''),
        amount: session.amount_total || BOOK_PRICE.amount,
        currency: session.currency || BOOK_PRICE.currency,
        plan: planName || 'once',
        via: 'webhook',
        // Kept so a later charge.refunded / charge.dispute.created, which
        // carries only the payment_intent, can still find this account.
        paymentIntent: String(session.payment_intent || ''),
      };
      return true;
    };
    /* Lock it again. Kept as a separate field rather than deleting `book`, so
     * the record still shows the sale AND its reversal — a buyer who was
     * refunded is not indistinguishable from someone who never paid. Download
     * and /api/book treat revoked the same as unpaid. */
    const revoke = (o, reason, evtId) => {
      if (!o || !o.book || !o.book.paidAt) return false;
      if (o.book.revokedAt) return false;          // already revoked: no-op
      o.book.revokedAt = new Date().toISOString();
      o.book.revokeReason = reason;
      o.book.revokedByEvent = evtId;
      return true;
    };

    let changed = false;
    if (evt.type === 'checkout.session.completed') {
      // Guard against a delayed 'completed' for a session that was later
      // refunded: only unlock when Stripe calls it paid.
      const paid = obj.payment_status === 'paid'
        || (obj.mode === 'subscription' && obj.status === 'complete');
      if (paid && unlock(owner, obj, obj.metadata && obj.metadata.plan)) {
        console.log('[stripe] unlocked user ' + owner.id + ' (' + owner.userName + ') via ' + evt.id);
        changed = true;
      }
    } else if (evt.type === 'charge.refunded' || evt.type === 'charge.dispute.created') {
      /* A refund/dispute charge carries the payment_intent, not our metadata,
       * so fall back to matching the account by the session it paid with. */
      let target = owner;
      if (!target) {
        const pi = String(obj.payment_intent || '');
        if (pi) target = db.users.find((u) => u.book && u.book.paymentIntent === pi);
      }
      if (!target && obj.id) {
        // Last resort: the charge metadata, when the operator copies uid onto it.
        const m = obj.metadata || {};
        if (m.uid) target = db.users.find((u) => String(u.id) === String(m.uid));
      }
      if (revoke(target, evt.type, evt.id)) {
        console.log('[stripe] ' + evt.type + ' revoked book for user ' + target.id + ' (' + evt.id + ')');
        changed = true;
      }
    } else if (evt.type === 'customer.subscription.deleted') {
      /* Subscription ended (cancelled, or dunning exhausted). metadata.uid is
       * carried on the subscription itself (see subscription_data). */
      if (revoke(owner, 'subscription deleted', evt.id)) {
        console.log('[stripe] subscription deleted, book revoked for user ' + owner.id + ' (' + evt.id + ')');
        changed = true;
      }
    }

    /* Record the id even when the event was one we ignore, so a replay of an
     * ignored event is also a no-op. Pruned to the newest 500 ids. */
    db.stripeEvents[evt.id] = Date.now();
    const ids = Object.keys(db.stripeEvents);
    if (ids.length > 500) {
      ids.sort((a, b) => db.stripeEvents[a] - db.stripeEvents[b])
        .slice(0, ids.length - 500)
        .forEach((k) => { delete db.stripeEvents[k]; });
    }
    if (changed) save();
    else save();   // persist the seen-id even for no-op events
    return json(res, 200, { received: true });
  }

  /* ------------------------------------------------------------ the book file
   * Server-rendered, paid-only. The browser used to press the PDF itself from
   * bottles it already had, so the price was unenforceable — anyone technical
   * could render the paid book for free. The same renderer now runs here and
   * the bytes only leave the server for an account with a recorded payment. */
/** Normalise a client-supplied id list.
 *
 *  Returns null when the caller said nothing about ids (meaning "all of mine"),
 *  or an array of finite numbers when it did — INCLUDING an empty array, which
 *  must stay empty so the caller can refuse it. Returning [] rather than null
 *  is the whole point: the previous inline version collapsed "none" into "all"
 *  (Gate 1A, F-G1A-3). Duplicates are dropped, order is not significant. */
function parseIdSelection(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const v of raw) {
    const n = Number(v);
    if (Number.isFinite(n)) out.push(n);
  }
  return [...new Set(out)];
}

  /* The FREE preview, pressed by the server (2026-10-28 audit, run-2 NV4).
   * This route exists so the book renderer no longer has to ship to the browser:
   * it prints the same first sheets and closes with the price page, from the
   * caller's own bottles only. Signing in is not required, because the preview is
   * the honest answer to "what am I buying?" — and it prints nothing the caller
   * did not write. */
  if (p === '/api/book/preview' && method === 'POST') {
    if (!underRateLimit('bookprev:' + clientIp(req), 20, 3600e3)) {
      return fail(res, 429, 'too many previews — try again later');
    }
    const me = authUser(req);
    const body = await readBody(req).catch(() => ({}));
    /* Gate 1A, F-G1A-3: `ids: []` must mean "nothing", not "everything".
     * The old guard was `if (wantIds && wantIds.length)`, so an empty selection
     * fell through to the unfiltered set and returned every bottle. Absent ids
     * still means "all of mine"; a present-but-empty list means none. */
    const wantIds = parseIdSelection(body && body.ids);
    if (wantIds && !wantIds.length) return fail(res, 400, 'no bottles selected');
    let rows = me ? db.messages.filter((m) => m.authorId === me.id) : [];
    if (wantIds) rows = rows.filter((m) => wantIds.includes(m.id));
    if (!rows.length) return fail(res, 400, 'no bottles selected');
    rows = rows.slice(0, 2);
    const price = (BOOK_PLANS && (BOOK_PLANS.once || BOOK_PLANS.monthly) && (BOOK_PLANS.once || BOOK_PLANS.monthly).label) || '';
    let pdf;
    try {
      pdf = await bookPdf.buildBookPdf(
        rows.map((m) => ({ ...m, text: msgText(m) })),
        drift.statusOf,
        { preview: true, previewSheets: 2, price }
      );
    } catch (e) {
      console.error('[book] preview press failed:', e.message);
      return fail(res, 500, 'the preview could not be pressed — try again');
    }
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="secretsail-preview.pdf"',
      'Content-Length': pdf.length,
      'Cache-Control': 'no-store',
    });
    return res.end(pdf);
  }

  if (p === '/api/book/download' && method === 'POST') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    if (!bookIsActive(me)) {
      return fail(res, 402, 'this book has not been bought on this account');
    }
    if (!underRateLimit('bookdl:' + me.id, 8, 3600e3)) {
      return fail(res, 429, 'too many presses — give it a minute');
    }
    const body = await readBody(req).catch(() => ({}));
    // Same rule as the preview: an explicitly empty selection is not "all".
    const wantIds = parseIdSelection(body && body.ids);
    if (wantIds && !wantIds.length) return fail(res, 400, 'no bottles selected');
    let rows = db.messages.filter((m) => m.authorId === me.id);
    if (wantIds) rows = rows.filter((m) => wantIds.includes(m.id));
    if (!rows.length) return fail(res, 400, 'no bottles selected');
    rows = rows.slice(0, 200);

    let pdf;
    try {
      pdf = await bookPdf.buildBookPdf(rows.map((m) => ({ ...m, text: msgText(m) })), drift.statusOf);
    } catch (e) {
      console.error('[book] press failed:', e.message);
      return fail(res, 500, 'the book could not be pressed — try again');
    }
    res.writeHead(200, {
      ...securityHeaders(),
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="secretsail-bottles.pdf"',
      'Content-Length': pdf.length,
      'Cache-Control': 'no-store',
    });
    return res.end(pdf);
  }

  /** Everything about the bottle pool, for a dashboard or a sanity check.
   *  Requires a session: the raw counts (how many users exist, how many
   *  bottles are drifting, whether the reserve has been tapped) are internal
   *  operational data and a public readout of them is a free census for anyone
   *  probing the app. Admins are not a separate role here, so any signed-in
   *  user may read it. */
  if (p === '/api/stats' && method === 'GET') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const now = Date.now();
    // Reserve (no-account) bottles still out on the water are counted here too:
    // the Sea page shows them on the map, so the tally above it must agree.
    const outsideAtSea = outside.bottles.filter((b) => !isDelivered(b) && isAtSea(b, now)).length;
    const outsideDrifting = outside.bottles.filter((b) => !isDelivered(b) && b.drift).length;

    const atSea = db.messages.filter((m) => !isDelivered(m) && isAtSea(m, now)).length + outsideAtSea;
    const ashore = db.messages.filter((m) => !isDelivered(m) && !isAtSea(m, now)).length;
    const drifting = db.messages.filter((m) => !isDelivered(m)).length + outsideDrifting;
    const active = activeUsers();
    return json(res, 200, {
      users: db.users.length,
      activeUsers: active.length,
      activeWindowDays: ACTIVE_WINDOW_DAYS,
      bottles: {
        written: db.messages.length + outside.bottles.length,
        drifting,
        atSea,
        ashore,
        delivered: db.messages.length - (db.messages.filter((m) => !isDelivered(m)).length),
      },
      outside: {
        stored: outside.bottles.length,
        unclaimed: outside.bottles.filter((b) => !isDelivered(b)).length,
      },
      // `reserve` and `delivery` used to be here: the reserve floor, whether it
      // was tapped and the cooldown timings. They are operational knobs, not
      // app data, and no signed-in stranger needs them (2026-10-25 audit).
    });
  }

  /* ------------------------------------------------------- the public map
   * No session. This is what a stranger sees: bottles on the water, where
   * they are and how far they have come — and nothing else. The text, the
   * author and the destination never appear here (see server/public.js).
   */
  if (p === '/api/public/map' && method === 'GET') {
    const now = Date.now();
    if (rotateStaleAssignments(now)) save();
    if (sinkOldBottles(now)) save();
    if (purgeSunkBottles(now)) save();
    // One bad voyage must never blank the sea. A bottle whose route cannot be
    // computed (no water connection between its coasts) used to throw inside
    // currentPosition() and 500 the WHOLE endpoint, so every visitor saw
    // "Cannot read properties of undefined" instead of a map. Skip the offender
    // and keep serving the rest.
    const safeVoyage = (fn) => {
      try {
        return fn();
      } catch (err) {
        console.error('[public/map] skipped a bottle:', err && err.message);
        return null;
      }
    };
    // ONE cached snapshot, then cheap views of it.
    //
    // The old endpoint only ever answered "here are 500 bottles". That answer
    // cannot scale: at 100k bottles the client would need a 20 MB payload and
    // 100k map pins, and the page would die long before the database noticed.
    // So the snapshot carries the TRUE total, per-status counts, and a
    // 5-degree grid of counts — the three numbers a map actually needs when
    // there are more bottles than pixels.
    const snap = seaSnapshotFor(now);
    const bbox = parseSeaBbox(url.searchParams.get('bbox'));

    // An unchanged sea costs zero bytes. The tag is the snapshot's own stamp,
    // the bottle total and the window, so it changes exactly when the answer
    // would. A client that polls can send it back and get a 304 instead of
    // another 149 KB (22 KB gzipped).
    const etag = `W/"sea-${snap.at}-${snap.total}-${snap.cells.length}-${bbox ? url.searchParams.get('bbox') : 'world'}-${String(url.searchParams.get('status') || '').trim() || 'all'}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, max-age=30');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ...securityHeaders(), ETag: etag, 'Cache-Control': 'private, max-age=30' });
      return res.end();
    }

    // A zoomed-in visitor asks for a WINDOW, not for the world. Without this
    // the map could only ever draw the newest 500 bottles, which is why a
    // float reading "8 bottles in this patch" could open onto empty water: the
    // 8 were real, they were simply not in that sample.
    const inView = bbox
      ? snap.entries.filter((e) => e.lat >= bbox.minLat && e.lat <= bbox.maxLat && lonWithin(e.lon, bbox))
      : null;
    /* An optional status narrows the window to ONE bucket. This exists because
     * of a real bug (2026-10-28): the list is built from the newest 500 of the
     * whole sea, but unclaimed bottles are by nature the OLD ones, so they never
     * survived that cut — the "unclaimed" tab showed a true count of 1,246 above
     * an empty list. Asking for a status makes the server choose its own newest
     * N of that bucket instead of handing the client a sample that cannot
     * contain it. Unknown values are ignored rather than erroring, so an old
     * client or a hand-typed URL still gets the whole sea. */
    const wantStatus = String(url.searchParams.get('status') || '').trim();
    const statusOk = wantStatus === 'drifting' || wantStatus === 'washed_ashore' || wantStatus === 'waiting_shore';
    // One cap for both views: enough to fill a screen without shipping the sea.
    const cap = bbox ? 600 : 500;
    const picked = (inView || snap.entries)
      .filter((e) => !statusOk || seaStatusOf(e.m, now) === wantStatus)
      .slice()
      .sort((a, b) => b.at - a.at)
      .slice(0, cap);

    const bottles = picked
      .map((e) => {
        const pub = safeVoyage(() => assertClean(e.isOutside
          ? publicVoyageOutside(e.m, e.voyage, drift.statusOf(e.m, now))
          : publicVoyage(e.m, e.voyage, drift.statusOf(e.m, now))));
        if (!pub) return null;
        // The 5-degree cell this bottle was COUNTED in — the same integer cell
        // the float numbers are built from. The published lat/lon are rounded
        // to 4dp and nudged off land, so they can read into a neighbouring
        // cell; a client that recomputes the cell from them would draw one pin
        // fewer (or one more) than the float promised. Trust this instead.
        return Object.assign(pub, {
          cell: Math.floor(e.lat / SEA_CELL) + ':' + Math.floor(e.lon / SEA_CELL),
        });
      })
      .filter(Boolean);

    return json(res, 200, {
      bottles,
      // What the page may say out loud. `total` counts every bottle on the
      // water; `bottles` is only the newest 500 of them (or the ones in view).
      total: snap.total,
      shown: bottles.length,
      capped: (bbox ? inView.length : snap.total) > bottles.length,
      inView: bbox ? inView.length : undefined,
      // false = the cheap straight-line snapshot is still in place while the
      // exact one warms up. The client does not need to care, but it is here
      // so a future client can say "settling…" instead of guessing.
      exact: snap.exact,
      stats: {
        drifting: snap.stats.drifting,
        washed_ashore: snap.stats.washed_ashore,
        waiting_shore: snap.stats.waiting_shore,
        // Bottles thrown in the last 24 hours, counted over the WHOLE sea (the
        // client sample can hold at most 500, so it cannot count this itself).
        // Backs the "fresh today" card on the Sea page (2026-12-09).
        fresh_today: snap.entries.reduce((n, e) => n + (e.at >= now - 86400000 ? 1 : 0), 0),
      },
      cells: snap.cells,
      generatedAt: new Date(now).toISOString(),
    });
  }

  /* ------------------------------------------------------- my own bottles */

  /* "My bottles" — the one sea view that is personal.
   *
   * Every other sea route is anonymous, and the public payload deliberately
   * carries no author: the sea does not tell you who threw what. This route is
   * the mirror image of that rule — it reads the SAME snapshot, but filters it
   * to bottles the signed-in visitor wrote, and returns nothing at all to a
   * stranger. So the privacy promise is unchanged: you can see your own
   * bottles, and only yours.
   *
   * Why it exists at all: the public map only ships the newest 500 of the
   * whole sea, so the client cannot find "mine" by filtering what it already
   * has — an old bottle of yours would be missing and the count would lie.
   * The count therefore comes from the same entries the tally comes from.
   *
   * Read-only and cacheable: no writes, no drift mutation, no `save()`.
   *
   * `status` (optional) narrows to one bucket, using the same vocabulary as
   * the tally cards. No status = every bottle you still have on the water,
   * whatever its stage — which is what the card promises ("include shores").
   */
  if (p === '/api/sea/mine' && method === 'GET') {
    const me = authUser(req);
    const now = Date.now(); // this route block has no shared clock
    // Signed out: an empty answer, not an error. The card is hidden when
    // anonymous anyway, and a 401 here would only paint an error toast on a
    // page that is otherwise fine.
    if (!me) {
      return json(res, 200, {
        bottles: [], total: 0, shown: 0, capped: false,
        stats: { drifting: 0, washed_ashore: 0, waiting_shore: 0 },
      });
    }

    const snap = seaSnapshotFor(now);
    // `authorId` is on the member record (server.js /api/messages/:id already
    // trusts it for exactly this comparison). A reserve (outside) bottle has no
    // author by construction, so it can never match and is never returned.
    const isMine = (e) => !e.isOutside && e.m && e.m.authorId != null && e.m.authorId === me.id;

    const stats = { drifting: 0, washed_ashore: 0, waiting_shore: 0 };
    const mineEntries = [];
    for (const e of snap.entries) {
      if (!isMine(e)) continue;
      stats[e.status] = (stats[e.status] || 0) + 1;
      mineEntries.push(e);
    }

    const wantStatus = String(url.searchParams.get('status') || '').trim();
    const statusOk = wantStatus === 'drifting' || wantStatus === 'washed_ashore' || wantStatus === 'waiting_shore';

    const bottles = mineEntries
      .filter((e) => !statusOk || e.status === wantStatus)
      .sort((a, b) => b.at - a.at)
      .slice(0, 500)
      .map((e) => {
        // Same guard the public map uses, declared here because that one lives
        // inside the /api/public/map route block. One bad voyage must never
        // blank the visitor's whole list.
        let pub = null;
        try {
          pub = assertClean(publicVoyage(e.m, e.voyage, drift.statusOf(e.m, now)));
        } catch (err) {
          console.error('[sea/mine] skipped a bottle:', err && err.message);
          pub = null;
        }
        if (!pub) return null;
        return Object.assign(pub, {
          mine: true,
          cell: Math.floor(e.lat / SEA_CELL) + ':' + Math.floor(e.lon / SEA_CELL),
        });
      })
      .filter(Boolean);

    return json(res, 200, {
      bottles,
      total: mineEntries.length,
      shown: bottles.length,
      capped: mineEntries.length > bottles.length,
      stats,
      generatedAt: new Date(now).toISOString(),
    });
  }

  /* ------------------------------------------------ bottle of the day
   *
   * One anonymous bottle, the SAME one for every visitor all day: a small
   * reason to come back tomorrow. The pick is deterministic — a hash of the
   * UTC date and the bottle id, best score wins — so every visitor and every
   * reload of the day sees the same bottle, with no state stored.
   *
   * The payload is the SAME whitelist as the public map (see server/public.js
   * and assertClean): position, origin, distance, days. The text, the author
   * and the destination can never appear here — this route changes nothing
   * about who may read a secret. Bottles still travelling are preferred; any
   * bottle on the water is a fallback so the card never sits empty while the
   * sea has anything at all.
   */
  if (p === '/api/public/featured' && method === 'GET') {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const snap = seaSnapshotFor(now);
    let best = null;
    let bestScore = -1;
    for (const e of snap.entries) {
      // FNV-1a over "date:source:id" — stable across reloads and restarts.
      let h = 2166136261;
      const key = day + ':' + (e.isOutside ? 'o' : 'm') + (e.m && e.m.id);
      for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      // A drifting bottle always outranks a beached one; within a stage the
      // hash decides. 2^32 is above every possible hash value.
      const score = (h >>> 0) + (e.status === 'drifting' ? 4294967296 : 0);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    if (!best) return fail(res, 404, 'the sea is empty right now');
    try {
      const pub = assertClean(best.isOutside
        ? publicVoyageOutside(best.m, best.voyage, drift.statusOf(best.m, now))
        : publicVoyage(best.m, best.voyage, drift.statusOf(best.m, now)));
      // Same answer all day; let a client cache it briefly rather than poll.
      res.setHeader('Cache-Control', 'private, max-age=300');
      return json(res, 200, { bottle: pub, date: day });
    } catch (err) {
      // Same rule as the map: one bad voyage must not break the card.
      console.error('[public/featured] skipped a bottle:', err && err.message);
      return fail(res, 404, 'no bottle to feature right now');
    }
  }

  /** One bottle, for a shared link. Voyage data only; 404 once it is gone. */
  const pubBottle = p.match(/^\/api\/public\/bottle\/(-?\d+)$/);
  if (pubBottle && method === 'GET') {
    const now = Date.now();
    const bid = Number(pubBottle[1]);
    const m = bid < 0
      ? outside.bottles.find((x) => x.id === -bid && !isDelivered(x))
      : db.messages.find((x) => x.id === bid);
    if (!m || m.sunkAt) return fail(res, 404, 'that bottle is no longer on the water');
    const pos = drift.currentPosition(m.drift, now);
    const pub = bid < 0
      ? publicVoyageOutside(m, pos, drift.statusOf(m, now))
      : publicVoyage(m, pos, drift.statusOf(m, now));
    return json(res, 200, assertClean(pub));
  }

  /* The path a bottle has travelled so far. Deliberately a SEPARATE request
   * from the map list: the map can carry up to 500 bottles, and recomputing a
   * full sea route for each one on every poll would be wasteful. A trail is
   * fetched only when a visitor actually clicks a bottle. Public, like the
   * map — it exposes where the bottle HAS BEEN, never where it is going. */
  const pubTrail = p.match(/^\/api\/public\/bottle\/(-?\d+)\/trail$/);
  if (pubTrail && method === 'GET') {
    const now = Date.now();
    const bid = Number(pubTrail[1]);
    const m = bid < 0
      ? outside.bottles.find((x) => x.id === -bid && !isDelivered(x))
      : db.messages.find((x) => x.id === bid);
    if (!m || m.sunkAt) return fail(res, 404, 'that bottle is no longer on the water');
    const pos = drift.currentPosition(m.drift, now);
    const trail = publicTrail(m, pos);
    if (!trail) return json(res, 200, { points: [], kmDone: 0 });
    // If this bottle's route was not precomputed, the line just served came
    // from the cheaper live path (the full-resolution search was too slow to
    // run inline). Warm the cache in the background so the next visitor gets
    // the precise route, with no wait for this one. Fire-and-forget: it must
    // never delay or fail the response.
    if (m.drift && m.drift.from && m.drift.to) {
      searoute.warmRoute(m.drift.from, m.drift.to).catch(() => {});
    }
    return json(res, 200, assertClean(trail));
  }

  /* ---------------------------------------------------------------- auth */

  /* Proving an email address before it can be attached to an account
   * (2026-10-28 audit, F2). Two steps: request a code here, then post it back
   * as `emailCode` to /api/auth/register or /api/me. Deliberately silent about
   * whether the address is already in use — that answer belongs to the register
   * route, after the address has been proven. */
  if (p === '/api/auth/email-code' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'emailcode')) return;
    const body = await readBody(req).catch(() => ({}));
    const addr = String((body && body.email) || '').trim();
    if (!addr || !addr.includes('@') || addr.length > 200) {
      return fail(res, 400, 'that email address is not valid');
    }
    const key = addr.toLowerCase();
    const prior = PENDING_SIGNUPS.get(key);
    if (prior && Date.now() - Date.parse(prior.requestedAt || 0) < 60e3) {
      return fail(res, 429, 'a code was just sent — wait a minute before asking again');
    }
    const code = makeResetCode();
    const h = hashPassword(code);
    PENDING_SIGNUPS.set(key, {
      salt: h.salt,
      hash: h.hash,
      attempts: 0,
      expiresAt: Date.now() + RESET_CODE_TTL_MIN * 60000,
      requestedAt: new Date().toISOString(),
    });
    // Reuse the reset mailer: same provider, same wording shape. A code is never
    // written to the log, so a failed delivery is reported as the operator path.
    const via = await deliverResetCode({ email: addr, userName: 'your new account' }, code).catch(() => 'failed');
    return json(res, 200, { ok: true, delivery: via === 'email' ? 'email' : 'console' });
  }

  if (p === '/api/auth/register' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'register')) return;
    const body = await readBody(req);
    const { userName, email, password, city, country, turnstileToken } = body;

    // Bot gate. Checked FIRST, before any validation and before the database is
    // touched: a fake or expired token must not be able to learn whether a
    // username is taken, and must not leave a half-made account behind.
    // TASK 5E-2: this gate is ALWAYS consulted. verifyCaptcha decides the
    // outcome: ok when armed (or deliberately disabled for local dev),
    // ok:false/503 when the secret is missing (fail closed), ok:false/400 when
    // the token is bad.
    {
      /* TASK 5E-2: unconditional. The gate is always consulted; verifyCaptcha
       * decides the outcome. 'disabled' (CAPTCHA_DISABLED=1, local dev only)
       * returns ok, a missing secret returns ok:false/503 so the route fails
       * closed instead of silently opening. */
      const check = await verifyCaptcha(turnstileToken, clientIp(req));
      if (!check.ok) {
        // The reason goes to the server log, never to the caller: telling a bot
        // whether it failed for "missing" vs "expired" vs "wrong hostname" is a
        // free hint about how to get through next time.
        console.warn('[captcha] signup rejected from ' + clientIp(req) + ' reason=' + check.reason);
        if (check.status === 503) {
          // Gate unusable (config error). Generic body, no detail, no stack.
          return fail(res, 503, 'signup is temporarily unavailable');
        }
        return fail(res, 400, 'please complete the verification challenge and try again');
      }
    }

    if (!userName || !password) return fail(res, 400, 'userName and password are required');
    /* 2026-10-28 audit M1b: the name must fit the safe shape before it is
     * stored, hashed against, or written to a log line. Trimmed first. */
    const nameClean = cleanUserName(userName);
    if (!nameClean) return fail(res, 400, USERNAME_RULE);
    // Authoritative strength check. The browser runs the same rules for a fast
    // message, but this is the copy that decides — a script posting straight to
    // the API never touches the client-side check.
    {
      const weak = checkPasswordStrength(password, { userName, email });
      if (weak) return fail(res, 400, weak);
    }
    // Email is OPTIONAL. It is only ever needed for notifications, which the
    // user can add later from the profile. An address that IS supplied must
    // still contain '@', so a typo is rejected here rather than becoming a
    // dead address on the account.
    const emailStr = String(email || '').trim();
    if (emailStr && !emailStr.includes('@')) return fail(res, 400, 'that email address is not valid');
    /* 2026-10-28 audit (F2). An address supplied at signup must be PROVEN, or
     * anyone can reserve a stranger's email in the password table — and then
     * own the account that address later tries to sign in to. The proof is the
     * same server-side code machine the password reset already uses (hashed,
     * 15-min TTL, 5 attempts, single use: server.js makeResetCode / verify).
     * Client sends the address, receives a code, posts it back in `emailCode`.
     * Signup without an address still works; the address can be added later
     * from the profile, where it is verified the same way. */
    let verifiedEmail = '';
    if (emailStr) {
      const claim = PENDING_SIGNUPS.get(emailStr.toLowerCase());
      if (!claim) {
        return fail(res, 400, 'verify that email address first — request a code, then include it as emailCode');
      }
      if (!claim.expiresAt || claim.expiresAt < Date.now()) {
        PENDING_SIGNUPS.delete(emailStr.toLowerCase());
        return fail(res, 400, 'that code has expired — request a new one');
      }
      if (claim.attempts >= RESET_MAX_ATTEMPTS) {
        PENDING_SIGNUPS.delete(emailStr.toLowerCase());
        return fail(res, 429, 'too many wrong codes — request a new one');
      }
      const given = String(body.emailCode || '').trim();
      if (!given || !checkPassword(given, claim.salt, claim.hash)) {
        claim.attempts += 1;
        if (claim.attempts >= RESET_MAX_ATTEMPTS) PENDING_SIGNUPS.delete(emailStr.toLowerCase());
        return fail(res, 400, 'that code is not valid or has expired');
      }
      verifiedEmail = emailStr;
      PENDING_SIGNUPS.delete(emailStr.toLowerCase()); // single use
    }
    // (The old "length < 5" check lived here. It is gone: checkPasswordStrength
    // above already enforces >= 8 plus composition. Leaving a weaker second
    // check below the strong one is how a policy quietly regresses — the next
    // person lowers the wrong one.)
    // Gate 4 F-G4-1: the old check sat HERE, above the `await lookupIp` below,
    // so every concurrent request read the same snapshot before any of them
    // wrote. The authoritative check moved below, into the transaction that
    // does the insert. This early one stays only as a cheap pre-filter.
    const earlyClash = findClash({ userName: nameClean, email: verifiedEmail });
    if (earlyClash) {
      return fail(res, 409, earlyClash.field === 'email'
        ? 'that email is already in use' : 'that username is already taken');
    }

    // Location is captured at signup and stored for the delivery logic.
    // The browser usually supplies it; if it refused the prompt we ask the IP.
    const ip = clientIp(req);
    let place = { city: String(city || '').trim(), country: String(country || '').trim() };
    if (!place.city) {
      const looked = await lookupIp(ip);
      place = {
        city: place.city || looked.city || '',
        country: place.country || looked.country || '',
      };
    }

    /* Everything from here is SYNCHRONOUS inside one BEGIN IMMEDIATE
     * transaction: re-check the clash, then create the row. No await can run
     * in between, so a second request either waits for the write lock or sees
     * the committed row. The UNIQUE indexes are the final backstop. */
    const { salt, hash } = hashPassword(password);
    const made = withUnique(null, res, () => {
      const clash = findClash({ userName: nameClean, email: verifiedEmail });
      if (clash) return { clash };
      const user = {
        id: ++db.seq.user,
        userName: nameClean,
        email: verifiedEmail,
        salt,
        hash,
        google: false,
        photo: '',
        bio: '',
        country: place.country,
        city: place.city,
        region: '',
        regIp: ip,
        lastIp: ip,
        // Explicit test marker — the only safe way to identify audit accounts
        // at cleanup time. Never inferred from IP, name or creation date.
        isTest: false,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      };
      db.users.push(user);
      return { user };
    });
    if (!made) return;                       // 409 already written
    if (made.clash) {
      return fail(res, 409, made.clash.field === 'email'
        ? 'that email is already in use' : 'that username is already taken');
    }
    const user = made.user;
    save();
    const token = issueToken(user);
    setSessionCookie(req, res, token);
    return json(res, 201, { token, user: publicUser(user) });
  }

  if (p === '/api/auth/login' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'login')) return;
    const { userName, password } = await readBody(req);
    const typed = String(userName || '').toLowerCase();
    // Resolve the account BEFORE the lock check so the counter follows the
    // ACCOUNT, not the string the attacker chose to type. It was keyed on the
    // raw identifier, which meant locking "alice" left "alice@example.com"
    // wide open: two buckets, twice the guesses, and a victim could be locked
    // out by username while their email still signed in (2026-10-25 audit).
    const user = db.users.find(
      (u) => u.userName.toLowerCase() === typed || (u.email && u.email.toLowerCase() === typed)
    );
    const key = user ? 'uid:' + user.id : 'name:' + typed;
    // Lock the ACCOUNT, not just the IP: an attacker who rotates IPs still
    // meets this wall, and a shared NAT cannot be used to trap bystanders.
    const lockMs = loginLocked(key);
    if (lockMs > 0) {
      res.setHeader('Retry-After', String(Math.ceil(lockMs / 1000)));
      return fail(res, 429, 'too many failed attempts for this account — try again later');
    }
    if (!user || !user.salt || !checkPassword(password || '', user.salt, user.hash)) {
      noteLoginFail(key);
      return fail(res, 401, 'wrong username or password');
    }
    clearLoginFails(key);
    /* 2026-10-28 audit (run-2 NV3). Signing in now RETIRES every token minted
     * before it. Without this, a token lifted from a shared machine kept working
     * for its full 30 days even after the owner signed in again — and there was
     * no way to cancel it, because the token is stateless and `tv` only moved on
     * a password change. Bumping `tv` here makes "sign in" also mean "sign out
     * everywhere else", which is what the login screen implies. */
    user.tv = (user.tv || 0) + 1;
    user.lastSeenAt = new Date().toISOString();
    user.lastIp = clientIp(req) || user.lastIp || '';
    // A user who signed up before location capture existed gets backfilled here.
    if (!user.city) {
      const looked = await lookupIp(clientIp(req));
      if (looked.city) {
        user.city = looked.city;
        user.country = user.country || looked.country || '';
      }
    }
    save();
    const token = issueToken(user);
    setSessionCookie(req, res, token);
    return json(res, 200, { token, user: publicUser(user) });
  }

  /* --------------------------------------------------- password reset routes */

  if (p === '/api/auth/forgot' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'forgot')) return;
    const body = await readBody(req);
    const ident = body.email || body.userName || '';
    const user = findUserForReset(ident);

    // ALWAYS the same answer, whether or not the account exists. A different
    // response for a real account would turn this endpoint into a membership
    // oracle — "is this person on SecretSail?" — which is exactly what this app
    // promises never to reveal. The delivery channel is derived from the SERVER
    // CONFIG, never from whether the account was found: an earlier version only
    // added `delivery` for real accounts, so a single probe told an attacker
    // "this email is a member" (found in the 2026-10-25 audit).
    const reply = { ok: true, message: 'if that account exists, a code has been sent' };
    const channel = mailer.mail.ENABLED ? 'email' : 'operator';
    if (!user) return json(res, 200, { ...reply, delivery: channel });

    const code = makeResetCode();
    const { salt, hash } = hashPassword(code);
    user.reset = {
      salt,
      hash,
      expiresAt: new Date(Date.now() + RESET_CODE_TTL_MIN * 60000).toISOString(),
      attempts: 0,
      requestedAt: new Date().toISOString(),
    };
    save();
    const via = await deliverResetCode(user, code);
    void via;
    // Same channel as the "no such account" branch above — config, not fact.
    return json(res, 200, { ...reply, delivery: channel });
  }

  if (p === '/api/auth/reset' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'reset')) return;
    const body = await readBody(req);
    const ident = body.email || body.userName || '';
    const code = String(body.code || '').trim();
    const password = String(body.password || '');

    if (!code) return fail(res, 400, 'code is required');
    // Same policy as registration: a reset must not become a way to install a
    // 4-digit password on an account that the signup rules would have refused.
    {
      const weak = checkPasswordStrength(password, { userName: ident, email: ident });
      if (weak) return fail(res, 400, weak);
    }

    const user = findUserForReset(ident);
    // Same message for wrong account / no pending code / wrong code: do not
    // help an attacker learn which part they got right.
    const bad = () => fail(res, 400, 'that code is not valid or has expired');
    if (!user || !user.reset || !user.reset.hash) return bad();

    const r = user.reset;
    if (!r.expiresAt || Date.parse(r.expiresAt) < Date.now()) {
      delete user.reset;
      save();
      return bad();
    }
    if (r.attempts >= RESET_MAX_ATTEMPTS) {
      delete user.reset;
      save();
      return fail(res, 429, 'too many wrong codes — request a new one');
    }
    if (!checkPassword(code, r.salt, r.hash)) {
      r.attempts = (r.attempts || 0) + 1;
      if (r.attempts >= RESET_MAX_ATTEMPTS) delete user.reset;
      save();
      return bad();
    }

    // Success: set the new password, burn the code, clear any lockout, and
    // invalidate every token minted before now (a reset is exactly the moment a
    // stolen token must stop working).
    const ph = hashPassword(password);
    /* 2026-10-29 audit (Gate 1A, check 4) — a REAL bug, dormant, not shipped.
     *
     * `user.reset` carries its OWN salt (the s2 branch of this handler verifies
     * the code against it). This block then rolls the password over into the
     * same three fields the code lives in. The moment the two ever share a
     * salt — the code path that sets `user.salt` from `user.reset.salt` — the
     * reset silently replaces the password hash with the hash of the 6-digit
     * code, and the account is then unlocked by six digits instead of the new
     * password. Reached today only through a capture hook inside this audit's
     * scratch copy; keep the invariant explicit so a future refactor cannot
     * reintroduce it. */
    if (user.reset && user.reset.salt && ph.salt === user.reset.salt) {
      return fail(res, 500, 'reset failed: internal salt collision');
    }
    user.salt = ph.salt;
    user.hash = ph.hash;
    user.tv = (user.tv || 0) + 1;
    user.google = false; // they now have a password of their own
    /* 2026-10-28 audit (run-2 NV2). A reset is the break-glass path: the owner
     * is telling us the old credentials may be compromised. Clearing the `google`
     * flag was not enough — the Google route matches on `googleSub` before
     * anything else and mints a token, so a holder of a Google ID token for the
     * previously linked account sailed straight back in and the reset bought
     * nothing. Drop the binding too; re-linking is deliberate, from inside the
     * account (PATCH /api/me with a fresh Google credential). */
    delete user.googleSub;
    delete user.reset;
    clearLoginFails('uid:' + user.id);
    clearLoginFails(String(user.userName || '').toLowerCase());   // legacy name key
    user.lastSeenAt = new Date().toISOString();
    save();
    const token = issueToken(user);
    setSessionCookie(req, res, token);
    return json(res, 200, {
      ok: true,
      message: 'password updated',
      token,
      user: publicUser(user),
    });
  }

  if (p === '/api/auth/google' && method === 'POST') {
    if (authRateLimited(res, clientIp(req), 'google')) return;
    const { credential, city, country } = await readBody(req);
    if (!credential) return fail(res, 400, 'credential is required');
    let profile;
    try {
      profile = await googleProfile(credential);
    } catch (e) {
      return fail(res, 401, 'google sign-in failed: ' + e.message);
    }
    /* 2026-10-28 audit (F1/F2). The old code matched on email alone, so a token
     * asserting any address landed on — and took over — whatever account held
     * that address, including a password account the attacker never owned.
     * Resolution order now:
     *   1. a Google identity we have already bound (by Google `sub`, the only
     *      stable identifier Google gives us);
     *   2. else by email ONLY if that account is already a Google account —
     *      this adopts accounts created before `googleSub` existed;
     *   3. never auto-link into an account that has a password. Those need the
     *      owner to sign in and link deliberately (see /api/auth/google/link).
     * Because F2 (unverified signup email) is fixed too, an email in the
     * password table can no longer be squatted by a stranger. */
    let user = db.users.find((u) => u.googleSub && u.googleSub === profile.sub);
    if (!user) {
      const byEmail = db.users.find(
        (u) => u.email && profile.email && u.email.toLowerCase() === profile.email.toLowerCase()
      );
      if (byEmail && (byEmail.google || !byEmail.hash)) {
        user = byEmail;
        user.googleSub = profile.sub; // adopt an existing Google account
      } else if (byEmail) {
        return fail(
          res,
          409,
          'that email already has a password account — sign in with the password, then link Google from your profile'
        );
      }
    }
    if (!user) {
      const ip = clientIp(req);
      const looked = String(city || '').trim() ? {} : await lookupIp(ip);
      user = {
        id: ++db.seq.user,
        userName: profile.name,
        email: profile.email,
        salt: null,
        hash: null,
        google: true,
        googleSub: profile.sub,
        photo: profile.picture,
        bio: '',
        country: String(country || looked.country || ''),
        city: String(city || looked.city || ''),
        region: '',
        regIp: ip,
        lastIp: ip,
        isTest: false,
        createdAt: new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
      };
      db.users.push(user);
    } else if (profile.picture && !user.photo) {
      user.photo = profile.picture;
    }
    user.lastSeenAt = new Date().toISOString();
    save();
    const token = issueToken(user);
    setSessionCookie(req, res, token);
    return json(res, 200, { token, user: publicUser(user) });
  }

  /* ------------------------------------------------------------- profile */

  /* Real logout. The client used to just delete its localStorage copy, which
   * left the credential valid for the rest of its 30 days for anyone who had
   * captured it. Now the server retires it: `tv` moves, every outstanding token
   * dies, and the cookie is cleared (2026-10-28 audit, run-2 NV3). */
  if (p === '/api/auth/logout' && method === 'POST') {
    const me = authUser(req);
    if (me) {
      me.tv = (me.tv || 0) + 1;
      save();
    }
    setSessionCookie(req, res, null);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/me' && method === 'GET') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    return json(res, 200, publicUser(me));
  }

  if (p === '/api/me' && method === 'PATCH') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const body = await readBody(req);
    let rotated = false;   // true when this call changed the password
    if (body.userName) {
      /* 2026-10-28 audit M1b. Validate only when the name actually CHANGES:
       * a member whose stored name predates the rule must still be able to
       * save a bio or a photo without being forced to rename first. */
      const requested = String(body.userName);
      const unchanged = requested.trim() === String(me.userName == null ? '' : me.userName).trim();
      if (!unchanged) {
        const renamed = cleanUserName(requested);
        if (!renamed) return fail(res, 400, USERNAME_RULE);
        /* Gate 4 F-G4-1: check and assign inside one transaction so two
         * members racing to the same name cannot both win. The UNIQUE index
         * on lname is the backstop; withUnique turns it into a 409. */
        const r = withUnique(null, res, () => {
          const clash = findClash({ userName: renamed, exceptId: me.id });
          if (clash) return { clash: true };
          me.userName = renamed;
          return { ok: true };
        }, 'userName');
        if (!r) return;                      // 409 already written
        if (r.clash) return fail(res, 409, 'that username is taken');
      }
    }
    if (body.email !== undefined) {
      const cleanEmail = String(body.email || '').trim();
      if (cleanEmail && !cleanEmail.includes('@')) return fail(res, 400, 'that email address is not valid');
      // Nobody else may already hold this address.
      if (cleanEmail) {
        const holder = findClash({ email: cleanEmail, exceptId: me.id });
        if (holder && holder.field === 'email') {
          return fail(res, 409, 'that email is already used by another account');
        }
        /* 2026-10-28 audit (F2). A NEW address must be proven before it is
         * attached — otherwise a member could park a stranger's address on
         * their account and break that person's later signup or Google link.
         * Post the code from /api/auth/email-code as `emailCode`. Re-saving the
         * address already on file needs no proof. */
        const changed = cleanEmail.toLowerCase() !== String(me.email || '').toLowerCase();
        if (changed) {
          const claim = PENDING_SIGNUPS.get(cleanEmail.toLowerCase());
          if (!claim || !claim.expiresAt || claim.expiresAt < Date.now()) {
            return fail(res, 400, 'verify that email address first — request a code, then include it as emailCode');
          }
          if (claim.attempts >= RESET_MAX_ATTEMPTS) {
            PENDING_SIGNUPS.delete(cleanEmail.toLowerCase());
            return fail(res, 429, 'too many wrong codes — request a new one');
          }
          const given = String(body.emailCode || '').trim();
          if (!given || !checkPassword(given, claim.salt, claim.hash)) {
            claim.attempts += 1;
            if (claim.attempts >= RESET_MAX_ATTEMPTS) PENDING_SIGNUPS.delete(cleanEmail.toLowerCase());
            return fail(res, 400, 'that code is not valid or has expired');
          }
          PENDING_SIGNUPS.delete(cleanEmail.toLowerCase()); // single use
        }
      }
      // The assignment is already clash-checked above; the UNIQUE index on
      // lemail catches a racing writer here and is mapped to a 409.
      const assigned = withUnique(null, res, () => { me.email = cleanEmail; return { ok: true }; }, 'email');
      if (!assigned) return;
      // Clearing the address switches notifications off with it — there is
      // nowhere to send them.
      if (!cleanEmail) me.notifyEmail = false;
    }
    // Profile images may only ever point at something this server controls.
    // A free-form URL lets a user park a tracking pixel on their profile and
    // collect the IP of everyone who views it (and every bottle they send), so
    // remote origins are refused outright. Same-origin paths, inline data
    // images and our own avatar marks are the only accepted shapes.
    if (body.avatar !== undefined) {
      const cleanAvatar = sanitizeImageRef(body.avatar, { allowInline: false });
      if (cleanAvatar === undefined) return fail(res, 400, 'that avatar is not allowed');
      me.avatar = cleanAvatar;
    }
    if (body.notifyEmail !== undefined && typeof body.notifyEmail !== 'boolean') {
      return fail(res, 400, 'notifyEmail must be true or false');
    }
    // Turning notifications ON is the moment to prove the switch works. Until
    // now the boolean was saved and nothing was ever sent, so "on" was a
    // promise the server did not keep. A confirmation goes out immediately; a
    // failed send is reported to the user rather than silently swallowed.
    let mailResult = null;
    if (typeof body.notifyEmail === 'boolean') {
      const turningOn = body.notifyEmail && !me.notifyEmail;
      me.notifyEmail = body.notifyEmail;
      if (turningOn) {
        if (!me.email) {
          me.notifyEmail = false;
          return fail(res, 400, 'add an email address first, then turn notifications on');
        }
        mailResult = await mailer.sendConfirmation({
          to: me.email,
          userName: me.userName,
        });
        if (!mailResult.ok) {
          // Do not leave a switch on that cannot deliver. The client shows
          // this message, so the person knows why it did not stick.
          me.notifyEmail = false;
          save();
          return fail(res, 502, 'the confirmation email could not be sent — notifications were not turned on');
        }
      }
    }
    if (body.photo !== undefined) {
      // Google photos are fetched server-side at signup and are already
      // same-origin by then; anything set through this route must be too.
      const cleanPhoto = sanitizeImageRef(body.photo, { allowInline: true });
      if (cleanPhoto === undefined) return fail(res, 400, 'that photo URL is not allowed');
      me.photo = cleanPhoto;
    }
    /* Free-text profile fields are stored in a row that is re-serialised into
     * SQLite on every save, so an unbounded string is a storage-exhaustion
     * lever (Gate 1A, F-G1A-2: a 100 kB bio was accepted). Every field now has
     * a ceiling, is trimmed, and a value over the ceiling is a clean 400 —
     * never a silent truncation, because truncation would corrupt a bio
     * mid-sentence. `bio` also drops control characters other than newline and
     * tab, so a pasted binary blob cannot bloat the row invisibly. */
    for (const [field, max] of Object.entries(PROFILE_TEXT_LIMITS)) {
      if (typeof body[field] !== 'string') continue;
      let v = body[field].trim();
      if (field === 'bio') v = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
      if (v.length > max) {
        return fail(res, 400, `${field} is too long — ${max} characters at most`);
      }
      me[field] = v;
    }
    if (body.password) {
      // A password change is the third door into the same account, so it takes
      // the same policy as signup and reset. Identity is passed so a user
      // cannot "change" to their own username or email.
      {
        const weak = checkPasswordStrength(body.password, { userName: me.userName, email: me.email });
        if (weak) return fail(res, 400, weak);
      }
      // Changing a password must prove you know the current one. Google-only
      // accounts have no password yet, so the first one can be set — but only
      // by someone who can prove they are the holder of that Google identity.
      // 2026-10-28 audit (C3): "no password on file" used to mean "no proof
      // required", so a forged Google sign-in could set a password and keep the
      // account. The proof is the fresh Google credential the client re-obtains
      // for exactly this call. Accounts with neither a Google binding nor a
      // password (legacy rows) fall back to the current-password rule, which
      // they cannot satisfy — they must use password reset instead.
      if (me.hash && me.salt) {
        if (!body.currentPassword || !checkPassword(body.currentPassword, me.salt, me.hash)) {
          return fail(res, 403, 'your current password is not correct');
        }
      } else if (me.google || me.googleSub) {
        let proof;
        try {
          proof = await googleProfile(String(body.googleCredential || ''));
        } catch (e) {
          return fail(res, 403, 'confirm it is you with Google first: ' + e.message);
        }
        if (me.googleSub ? proof.sub !== me.googleSub : String(me.email || '').toLowerCase() !== proof.email.toLowerCase()) {
          return fail(res, 403, 'that Google account does not own this account');
        }
        if (!me.googleSub) me.googleSub = proof.sub;
      } else {
        return fail(res, 403, 'use the password reset to set a password on this account');
      }
      const { salt, hash } = hashPassword(body.password);
      me.salt = salt;
      me.hash = hash;
      // Every token minted before this moment stops working; the caller gets a
      // fresh one below so the tab that made the change stays signed in.
      me.tv = (me.tv || 0) + 1;
      rotated = true;
    }
    save();
    if (rotated) {
      const token = issueToken(me);
      setSessionCookie(req, res, token);
      return json(res, 200, { ...publicUser(me), token });
    }
    return json(res, 200, publicUser(me));
  }

  /* ------------------------------------------------- DELETE /api/me (F-G4-3)
   * Right to erasure. Gate 4 found NO way to remove an account at all, so a
   * member's data lived forever with no path out.
   *
   * Re-auth first, exactly like the password change: the current password, or
   * for Google-only accounts a fresh Google credential that owns the account.
   * A session cookie alone is not enough — a stolen tab must not be able to
   * destroy someone's account.
   *
   * What is erased vs kept:
   *  ERASED  email, salt, hash, googleSub, photo, avatar, bio, city, country,
   *          region, regIp, lastIp, reset codes, pending verification codes,
   *          book/plan state, and the row's identity fields.
   *  KEPT    messages already DELIVERED to other members, with the author
   *          anonymised (authorId -> null, authorName -> "Deleted user").
   *          Recipients keep what they were given; the sender's identity goes.
   *          Undelivered drafts never seen by anyone are actually removed.
   *  KEPT    payment LEDGER as a legal record — session id, amount, currency,
   *          date — with the user link removed (userId -> null).
   *
   * The username and email are freed for reuse by blanking them. The row is
   * kept as a tombstone with deletedAt, so message authorId references never
   * dangle and a late race cannot resurrect the identity. */
  if (p === '/api/me' && method === 'DELETE') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const body = await readBody(req).catch(() => ({}));

    /* ---- re-auth ---- */
    if (me.hash && me.salt) {
      if (!body.password || !checkPassword(String(body.password), me.salt, me.hash)) {
        return fail(res, 403, 'your password is not correct');
      }
    } else if (me.google || me.googleSub) {
      let proof;
      try {
        proof = await googleProfile(String(body.googleCredential || ''));
      } catch (e) {
        return fail(res, 403, 'confirm it is you with Google first: ' + e.message);
      }
      if (me.googleSub ? proof.sub !== me.googleSub
        : String(me.email || '').toLowerCase() !== proof.email.toLowerCase()) {
        return fail(res, 403, 'that Google account does not own this account');
      }
    } else {
      return fail(res, 403, 'use the password reset to set a password, then delete the account');
    }

    /* ---- erase ---- */
    const nowIso = new Date().toISOString();
    const myId = me.id;
    const counts = { messagesRemoved: 0, messagesAnonymised: 0, pendingCleared: 0 };

    // Undelivered drafts: nobody has seen them, so they can simply go.
    const keep = [];
    for (const m of db.messages) {
      if (m.authorId !== myId) { keep.push(m); continue; }
      const seenByAnyone = Array.isArray(m.deliveredTo) && m.deliveredTo.length > 0
        || !!(m.readBy && Object.keys(m.readBy).length);
      if (seenByAnyone) {
        /* Someone already has this bottle. Their copy stays readable; the
         * sender is detached. authorId:null is the app's own existing state
         * for an unattributed bottle (see the reserve-copy path), so every
         * downstream reader and the UI already handle it. */
        m.authorId = null;
        m.authorDeleted = true;
        m.authorDeletedAt = nowIso;
        counts.messagesAnonymised += 1;
        keep.push(m);
      } else {
        counts.messagesRemoved += 1;
      }
    }
    db.messages = keep;

    // Pending email/signup proofs keyed by this address.
    for (const key of [...PENDING_SIGNUPS.keys()]) {
      const claim = PENDING_SIGNUPS.get(key);
      if (claim && (claim.userId === myId
        || (me.email && String(key).toLowerCase() === String(me.email).toLowerCase()))) {
        PENDING_SIGNUPS.delete(key);
        counts.pendingCleared += 1;
      }
    }

    // Payment ledger: keep the money trail, drop the person.
    if (Array.isArray(me.bookPendings)) {
      for (const ped of me.bookPendings) {
        if (ped) { ped.userId = null; }
      }
    }
    const keptPayments = me.book ? [{
      sessionId: me.book.sessionId || '',
      amount: me.book.amount || null,
      currency: me.book.currency || '',
      paidAt: me.book.paidAt || '',
      plan: me.book.plan || '',
      userId: null,
    }] : [];

    // The tombstone. Identity fields are removed, not just hidden.
    for (const k of ['email', 'salt', 'hash', 'googleSub', 'photo', 'avatar',
      'bio', 'city', 'country', 'region', 'regIp', 'lastIp',
      'notifyEmail', 'reset', 'google', 'book', 'bookPendings', 'bookPending']) {
      delete me[k];
    }
    me.userName = '';
    me.email = '';
    me.deletedAt = nowIso;
    me.paymentLedger = keptPayments;
    me.tv = (me.tv || 0) + 1;             // every live token dies now
    me.lastSeenAt = nowIso;

    save();

    // Kill the cookie on this device too, so the tab cannot act as a ghost.
    setSessionCookie(req, res, null);
    console.log(`[account] deleted user ${myId}: `
      + `${counts.messagesRemoved} draft(s) removed, ${counts.messagesAnonymised} anonymised, `
      + `${counts.pendingCleared} pending code(s) cleared`);

    return json(res, 200, {
      ok: true,
      erased: true,
      messagesRemoved: counts.messagesRemoved,
      messagesAnonymised: counts.messagesAnonymised,
      paymentsKept: keptPayments.length,
    });
  }

  /* --------------------------------------------------------- shore browse
   * What is waiting on MY shore. Metadata only — the text is deliberately not
   * here. Browsing is "is anything out there", not "let me read strangers'
   * secrets"; opening a bottle still goes through the normal claim path.
   */
  if (p === '/api/shore' && method === 'GET') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const now = Date.now();
    if (rotateStaleAssignments(now)) save();
    const mine = db.messages.filter(
      (m) =>
        m.unclaimed &&
        !m.sunkAt &&
        !isDelivered(m) &&
        !isAtSea(m, now) &&
        m.authorId !== me.id &&
        shore.sameShore(m, me)
    );
    return json(res, 200, {
      shore: shore.shoreOf(me),
      count: mine.length,
      bottles: mine.slice(0, 100).map((m) => ({
        id: m.id,
        type: m.type,
        daysWaiting: Math.max(
          0,
          Math.round((now - Date.parse(m.unclaimedAt || m.createdAt || now)) / 86400000)
        ),
        kmDone: drift.currentPosition(m.drift, now).kmDone,
      })),
    });
  }

  /* ------------------------------------------------------------ messages */

  if (p === '/api/messages' && method === 'GET') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const box = url.searchParams.get('box') === 'received' ? 'received' : 'sent';
    const type = url.searchParams.get('type');

    if (box === 'sent') {
      let list = db.messages.filter((m) => m.authorId === me.id);
      if (type) list = list.filter((m) => m.type === type);
      const now = Date.now();
      // A bottle that has finished its float but nobody has picked up yet is
      // "washed ashore" — stamp it once so the timeline has a real timestamp.
      let stamped = false;
      for (const m of list) {
        if (m.drift && !m.washedAt && !isAtSea(m, now)) {
          m.washedAt = new Date(
            Math.max(now, Date.parse(m.drift.availableAt || now))
          ).toISOString();
          stamped = true;
        }
      }
      if (stamped) save();
      return json(res, 200, {
        messages: list
          .slice()
          .sort((a, b) => messageTime(b) - messageTime(a))
          .map((m) => ({
            // Whitelist, never `...m`: the raw record also carries `readBy`
            // (who read it, by user id) and `deliveredTo` (every reader's id).
            // Handing those to the author is a map of other members; the count
            // is all this page needs.
            id: m.id,
            type: m.type,
            text: msgText(m),
            city: m.city || '',
            country: m.country || '',
            createdAt: m.createdAt,
            drift: m.drift || null,
            sunkAt: m.sunkAt || null,
            washedAt: m.washedAt || null,
            mine: true,
            read: Object.keys(m.readBy || {}).length > 0,
            readers: Object.keys(m.readBy || {}).length,
            deliveredCount: Array.isArray(m.deliveredTo) ? m.deliveredTo.length : 0,
            // Where it is on the (simulated) route, and the honest timeline.
            driftStatus: m.drift ? drift.statusOf(m, now) : null,
          })),
      });
    }

    // received — your inbox. The server decides what arrives: one bottle at a
    // time, picked at random, never one you wrote, and at most once per
    // cooldown (see releaseOne at the top of this file).
    // First, sweep up bottles that have been sitting in the surf too long and
    // hand them to another reader in the same country.
    if (rehandStaleBottles()) save();
    if (sinkOldBottles()) save();
    if (purgeSunkBottles()) save();
    const released = releaseOne(me, type);
    if (released) save();

    let list = db.messages.filter(
      (m) => Array.isArray(m.deliveredTo) && m.deliveredTo.includes(me.id)
    );
    if (type) list = list.filter((m) => m.type === type);
    return json(res, 200, {
      messages: list
        .slice()
        .sort((a, b) => messageTime(b) - messageTime(a))
        .map((m) => ({
        // Whitelist. The record itself also holds `deliveredTo` and `readBy` —
        // arrays of other members' user ids. A reader must never receive those:
        // they answer "who else got this bottle and who opened it", which is
        // exactly the kind of map this app exists to avoid (2026-10-25 audit).
        id: m.id,
        type: m.type,
        text: msgText(m),
        city: m.city || '',
        country: m.country || '',
        createdAt: m.createdAt,
        drift: m.drift || null,
        sunkAt: m.sunkAt || null,
        mine: false,
        read: !!((m.readBy || {})[me.id]),
        openMessage: false,
        })),
      released: released ? 1 : 0,
      nextDeliveryAt: me.nextDeliveryAt || null,
    });
  }

  /* --------------------------------------------------------- send a bottle */

  if (p === '/api/messages' && method === 'POST') {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const { type, text, city, country, toCountry: wantTo, delayHours } = await readBody(req);
    const body = String(text || '').trim();
    if (!body) return fail(res, 400, 'text is required');
    if (body.length > 2000) return fail(res, 400, 'text is too long (2000 characters max)');

    // Where the bottle is thrown FROM is where the sender actually is right
    // now — the IP wins over the profile, because people travel. The client
    // may pass what it detected; the server does its own lookup as a fallback.
    const ipInfo = await lookupIp(clientIp(req));
    const fromCountry = String(country || ipInfo.country || me.country || '').trim();
    const fromCity = String(city || ipInfo.city || me.city || '').trim();
    // Same rule as the anonymous path: a bottle is never stored with no origin.
    // Here the profile is a legitimate last resort, but if all three sources
    // are empty the voyage would be invented, so refuse instead of guessing.
    if (!fromCountry) {
      db.seq.message--;
      return fail(res, 400, 'we could not tell where this bottle was thrown from');
    }

    // Where it is thrown TO is a real SHORE somebody lives on, so the bottle
    // can genuinely wash up there. Aimed at send time, which is what makes the
    // route on the map honest the whole way across.
    // A caller may name a destination country; otherwise the server picks a
    // shore that actually has users on it.
    const requestedTo = String(wantTo || '').trim();
    const dest = requestedTo
      ? destinationShoreIn(db.users, requestedTo)
      : drift.pickDestinationShore(db.users, fromCountry);
    const toCountry = dest.country;
    const hours = Number(delayHours);
    const floatMinutes = Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : undefined;

    // No recipient is chosen here, and none can be named by the caller. The
    // bottle is aimed at a SHORE; the server silently assigns it to one person
    // on that shore, and rotates it to the next if they do not open it.
    const now = Date.now();
    const id = ++db.seq.message;
    const msg = {
      id,
      type: normalType(type),
      text: encryptText(body),
      authorId: me.id,
      authorName: 'anonymous',
      authorCity: fromCity,
      authorCountry: fromCountry,
      createdAt: new Date(now).toISOString(),
      deliveredTo: [], // still drifting
      // Thrown from the sender's real city, aimed at the destination shore.
      drift: drift.makeVoyage({
        fromCity,
        fromCountry,
        toCountry,
        toCity: dest.city,
        seed: 'msg:' + id,
        now,
        floatMinutes,
      }),
      readBy: {},
      read: false,
      openMessage: false,
    };
    // A voyage whose two ends sit in waters the land mask keeps apart — the
    // Panama isthmus closes the Pacific off from the Caribbean, and the 0.1°
    // grid accidentally seals the Danish straits — has NO sea route: every line
    // between them must cross land. The anonymous path already refuses these;
    // the member path did not, and a single such bottle (thrown from Poland
    // towards South Africa) was enough to 500 the whole /api/public/map for
    // everyone. Re-aim at another shore the sea can actually reach, and refuse
    // the bottle outright if none on the list is reachable.
    if (!drift.hasSeaRoute(msg.drift.from, msg.drift.to)) {
      let reaimed = false;
      for (let attempt = 0; attempt < 2 && !reaimed; attempt++) {
        const alt = drift.pickDestinationShore(db.users, fromCountry);
        if (!alt || !alt.country) continue;
        if (String(alt.country).toLowerCase() === String(fromCountry).toLowerCase()) continue;
        const retry = drift.makeVoyage({
          fromCity,
          fromCountry,
          toCountry: alt.country,
          toCity: alt.city,
          seed: `msg:${id}:reaim:${attempt}`,
          now,
          floatMinutes,
        });
        if (drift.hasSeaRoute(retry.from, retry.to)) {
          msg.drift = retry;
          reaimed = true;
        }
      }
      if (!reaimed) {
        db.seq.message--;
        return fail(res, 503, 'the sea has no sailable route to any shore right now — try again later');
      }
    }
    // Assign it to the first person on that shore, silently. If nobody is on
    // that shore yet, it starts unclaimed and waits for the first arrival.
    const firstHolders = db.users.filter(
      (u) => shore.sameShore(msg, u) && u.id !== me.id
    );
    msg.assignedTo = firstHolders.length
      ? firstHolders[crypto.randomInt(firstHolders.length)].id
      : null;
    msg.assignedAt = new Date(now).toISOString();
    msg.rotationCount = 0;
    msg.triedShoreMembers = msg.assignedTo ? [msg.assignedTo] : [];
    msg.unclaimed = !msg.assignedTo; // empty shore: open to whoever arrives
    db.messages.push(msg);
    save();
    return json(res, 201, { ...msg, text: msgText(msg) });
  }

  /* ------------------------------------- send a bottle with NO account at all
   * These never enter the live pool. They land in the OUTSIDE table
   * (server/data/outside.json) and sit there as a reserve for the day the
   * signed-in population thins out. */
  if (p === '/api/bottle' && method === 'POST') {
    const { type, text, city, country } = await readBody(req);
    const body = String(text || '').trim();
    if (!body) return fail(res, 400, 'text is required');
    if (body.length > 2000) return fail(res, 400, 'text is too long (2000 characters max)');

    const ip = clientIp(req);
    if (!underRateLimit(ip, OUTSIDE_PER_IP_PER_HOUR, 3600e3))
      return fail(res, 429, 'too many anonymous messages from here — try again later');

    const bottle = {
      id: ++outside.seq,
      type: normalType(type),
      text: encryptText(body),
      // city/country come from the client; the client detects them by IP with
      // `browser: false`, so they can legitimately be empty (IP lookup failed,
      // VPN, no geo). Resolve the country server-side in that case, exactly as
      // the signed-in path does — never leave the voyage to a hash.
      city: String(city || '').trim(),
      country: String(country || '').trim(),
      createdAt: new Date().toISOString(),
      ip,
      deliveredTo: [],
      timesDelivered: 0,
    };
    // Thrown from the writer's city (best guess from IP when signed out) and
    // floats on the same random clock as a live bottle before it may wash up.
    // Aimed at a real user country so it can actually land somewhere.
    const dest = drift.pickDestinationCountry(
      db.users,
      String(country || '').trim()
    );
    // The anonymous route above carried no city, so `bottle.city` was empty and
    // makeVoyage fell back to a hashed point in the middle of nowhere — a
    // bottle "thrown from the open sea" with no real origin. Resolve the country
    // server-side from the IP when the client sent none (same lookup the
    // signed-in path uses), and refuse to invent a voyage when even that is
    // unknown: a bottle with no origin is better rejected than drawn from nowhere.
    let fromCountry = String(bottle.country || '').trim();
    if (!fromCountry) {
      const ipInfo = await lookupIp(ip);
      fromCountry = String(ipInfo.country || '').trim();
      if (!bottle.city) bottle.city = String(ipInfo.city || '').trim();
    }
    if (!fromCountry) {
      return fail(res, 400, 'we could not tell where this bottle was thrown from');
    }
    bottle.country = fromCountry;
    // NO BOTTLE MAY EVER BE STORED WITHOUT AN ORIGIN.
    //
    // 34 reserve bottles had to be repaired because their country was empty:
    // the IP lookup provider had started returning a plan notice instead of
    // JSON, lookupIp swallowed the parse error, and every bottle from that
    // period was saved with no country. The map then had nothing to draw, so
    // it invented a hash point in open water and labelled the bottle "open
    // sea" — an origin that does not exist. A bottle with no origin is not a
    // bottle that drifted from nowhere; it is a bottle that failed to record
    // where it came from. Refuse it at the door instead.
    if (!String(bottle.country || '').trim()) {
      outside.seq--;
      return fail(res, 400, 'we could not tell where this bottle was thrown from');
    }
    // A destination in the sender's own country would make the bottle drift
    // from its own coast to its own coast (a Poland -> Poland voyage whose two
    // ends resolve to the same stretch of water). Ask for a different shore.
    let toCountry = dest;
    if (String(toCountry || '').trim().toLowerCase() === fromCountry.toLowerCase()) {
      const other = drift.pickDestinationCountry(db.users, fromCountry);
      if (other) toCountry = other;
    }
    bottle.drift = drift.makeVoyage({
      fromCity: bottle.city,
      fromCountry,
      toCountry,
      seed: 'out:' + bottle.id,
    });
    // A voyage whose two ends sit in waters the land mask keeps apart (the
    // Panama isthmus, for instance) has no sea route — any line between them
    // must cross land. Re-aim at another shore rather than store an impossible
    // bottle, and drop it if no shore on the list is reachable.
    if (!drift.hasSeaRoute(bottle.drift.from, bottle.drift.to)) {
      const alternatives = drift.pickDestinationCountry(db.users, fromCountry);
      let fixed = false;
      if (alternatives && alternatives !== toCountry) {
        const retry = drift.makeVoyage({
          fromCity: bottle.city, fromCountry, toCountry: alternatives, seed: 'out:' + bottle.id,
        });
        if (drift.hasSeaRoute(retry.from, retry.to)) { bottle.drift = retry; fixed = true; }
      }
      if (!fixed) {
        // No reachable shore: do not store a bottle that would draw over land.
        outside.seq--;
        return json(res, 201, { stored: false, reason: 'no sea route to any shore' });
      }
    }
    outside.bottles.push(bottle);
    saveOutside();
    return json(res, 201, { stored: true, id: bottle.id, outside: outside.bottles.length });
  }

  const msgMatch = p.match(/^\/api\/messages\/(\d+)$/);
  if (msgMatch) {
    const me = authUser(req);
    if (!me) return fail(res, 401, 'not signed in');
    const id = Number(msgMatch[1]);
    const msg = db.messages.find((m) => m.id === id);
    if (!msg) return fail(res, 404, 'no such message');

    if (method === 'PATCH') {
      const body = await readBody(req);
      // The author must never mark their OWN bottle read. readAt is what the
      // drift timeline reads as "picked up and read", so letting a sender stamp
      // it simply by opening their own sent bottle made it claim a stranger had
      // found it. Opening a bottle you wrote is not a pickup — it is you looking
      // at what you wrote.
      const isAuthor = msg.authorId != null && msg.authorId === me.id;
      // AUTHORIZATION GATE. isAuthor only decides whether *you* may stamp the
      // read flag; it says nothing about whether you are allowed to see the
      // bottle at all. Without this check any signed-in stranger could PATCH
      // /api/messages/<n> with an arbitrary n and be handed the full record —
      // text included — because the reply below returns the whole message.
      // That is the same rule DELETE enforces: you must have written it, or it
      // must actually have been delivered to you.
      const iReceivedPatched =
        (Array.isArray(msg.deliveredTo) && msg.deliveredTo.includes(me.id)) ||
        (msg.readBy != null && msg.readBy[me.id]);
      if (!isAuthor && !iReceivedPatched) return fail(res, 403, 'not your message');
      if (body.read && !isAuthor) {
        msg.readBy[me.id] = true;
        // The first read by a real reader is the "picked up" moment.
        msg.readAt = msg.readAt || new Date().toISOString();
      }
      if (typeof body.openMessage === 'boolean') msg.openMessage = body.openMessage;
      save();
      // Whitelist, not `...msg`: the raw record carries `deliveredTo` and
      // `readBy` — other members' ids. The opener needs the bottle, not a list
      // of everyone who touched it (2026-10-25 audit).
      return json(res, 200, {
        id: msg.id,
        type: msg.type,
        text: msgText(msg),
        city: msg.city || '',
        country: msg.country || '',
        createdAt: msg.createdAt,
        drift: msg.drift || null,
        sunkAt: msg.sunkAt || null,
        mine: isAuthor,
        read: !!((msg.readBy || {})[me.id]),
        openMessage: !!msg.openMessage,
      });
    }
    if (method === 'DELETE') {
      const mine = msg.authorId === me.id;
      const iReceivedIt =
        Array.isArray(msg.deliveredTo) && msg.deliveredTo.includes(me.id);
      if (!mine && !iReceivedIt) return fail(res, 403, 'not your message');
      if (mine || msg.authorId == null) {
        // Your own bottle, or a copy handed to you out of the outside reserve:
        // it is yours to remove. A reserve bottle is spent once delivered, so
        // the copy goes for good rather than drifting off to a second reader.
        db.messages = db.messages.filter((m) => m.id !== id);
      } else {
        // Somebody else's bottle: it goes back to sea for another reader, but
        // never to this one again.
        msg.deliveredTo = msg.deliveredTo.filter((u) => u !== me.id);
        msg.dismissedBy = dismiss(msg, me.id);
      }
      save();
      return json(res, 200, { deleted: id });
    }
  }

  if (method === 'GET' || method === 'HEAD') {
    // The share card itself: 1200x630, drawn from the public payload. Crawlers
    // and WhatsApp fetch this URL directly, so it has to be a real PNG at a
    // stable path — not the SPA, and not a client-side canvas.
    const ogCardMatch = p.match(/^\/og\/bottle\/(-?\d+)\.png$/);
    if (ogCardMatch) {
      const id = Number(ogCardMatch[1]);
      let png = null;
      try {
        const pub = publicBottleForShare(id);
        if (pub) png = await ogCard.ogPng(pub, id);
      } catch (err) {
        console.error('[og]', id, '-', err.message);
      }
      if (png) {
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': png.length,
          'Cache-Control': 'public, max-age=300',
        });
        return res.end(method === 'HEAD' ? undefined : png);
      }
      // Unknown/sunk bottle: fall back to the generic card rather than a 404,
      // so an old link still previews as something.
      if (serveStatic(res, '/og/bottle.png', req)) return;
    }

    // A shared bottle (/b/123) is still the same single-page app, but the
    // crawler that builds the link preview never runs JavaScript. Its meta
    // tags are therefore injected into the HTML *here*, from the same
    // whitelisted payload the public API returns — never from the message.
    const sharedBottle = p.match(/^\/b\/(-?\d+)$/);
    if (sharedBottle) {
      let pub = null;
      try {
        pub = publicBottleForShare(Number(sharedBottle[1]));
      } catch {
        pub = null;
      }
      if (serveStatic(res, p, req, (html) => htmlForSharedBottle(html, pub, Number(sharedBottle[1]), req))) return;
    }
    // An unknown /api/* path is an API miss, not a client-side route. Falling
    // through to the SPA shell answered JSON callers with index.html and 200,
    // which hides real URL bugs and looks like a successful call (2026-10-25).
    if (p.startsWith('/api/')) return fail(res, 404, 'no such endpoint: ' + method + ' ' + p);
    if (serveStatic(res, p, req)) return;
  }

  return fail(res, 404, 'no such endpoint: ' + method + ' ' + p);
}

const LISTEN_HOST = process.env.HOST || '0.0.0.0';
const STATIC_DIR = process.env.STATIC_DIR || path.join(__dirname, '..', 'build');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/* ---------------------------------------------------------- shared bottle */

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

/**
 * The payload behind a shared link — the SAME whitelist the public API serves,
 * passed through assertClean so this path cannot drift into leaking a field
 * the API hides. Returns null when the bottle is gone (sunk or unknown).
 */
function publicBottleForShare(id) {
  const now = Date.now();
  const m = id < 0
    ? outside.bottles.find((x) => x.id === -id && !isDelivered(x))
    : db.messages.find((x) => x.id === id);
  if (!m || m.sunkAt) return null;
  const pos = drift.currentPosition(m.drift, now);
  const pub = id < 0
    ? publicVoyageOutside(m, pos, drift.statusOf(m, now))
    : publicVoyage(m, pos, drift.statusOf(m, now));
  return assertClean(pub);
}

/**
 * Meta tags for /b/:id. Social crawlers do not execute React, so the preview
 * card has to exist in the HTML we send — but it is built from `pub` only:
 * distance, days, origin city. There is no code path here that can reach the
 * message text, its type, the author or the destination.
 */
function htmlForSharedBottle(html, pub, id, req) {
  const proto = (req && req.headers && req.headers['x-forwarded-proto']) || 'https';
  const host = (req && req.headers && req.headers.host) || 'secretsail';
  const origin = `${String(proto).split(',')[0]}://${host}`;
  const url = `${origin}/b/${id}`;
  // Bump OG_CARD_VERSION whenever the card art changes: Telegram/WhatsApp cache
  // previews per URL, so a new design needs a new URL to be re-fetched.
  const OG_CARD_VERSION = '2';
  const image = `${origin}/og/bottle/${id}.png?v=${OG_CARD_VERSION}`;
  const title = 'A bottle at sea · SecretSail';
  // Wording, not data: the preview reads like a sentence, and a one-day-old
  // bottle must not say "1 days". Cities arrive lower-case from signup.
  const cap = (w) => (w ? String(w).charAt(0).toUpperCase() + String(w).slice(1) : 'a coast');
  const place = cap(pub && pub.fromName);
  const distance = Math.round((pub && pub.kmDone) || 0);
  const dayCount = Math.round((pub && pub.daysAtSea) || 0);
  const hourCount = Math.max(1, Math.round(((pub && pub.daysAtSea) || 0) * 24));
  const atSea = dayCount >= 1
    ? `${dayCount} ${dayCount === 1 ? 'day' : 'days'} at sea`
    : `${hourCount} ${hourCount === 1 ? 'hour' : 'hours'} at sea`;
  const desc = pub
    ? `${distance >= 1 ? `${distance.toLocaleString('en-US')} km from ${place}` : `just thrown from ${place}`}, `
      + `${atSea}. No name, no message — only the water.`
    : 'This bottle is no longer on the water. No name, no message — only the water.';

  const tags = [
    `<meta name="description" content="${escHtml(desc)}">`,
    `<meta name="robots" content="noindex,nofollow">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="SecretSail">`,
    `<meta property="og:title" content="${escHtml(title)}">`,
    `<meta property="og:description" content="${escHtml(desc)}">`,
    `<meta property="og:image" content="${escHtml(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:url" content="${escHtml(url)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escHtml(title)}">`,
    `<meta name="twitter:description" content="${escHtml(desc)}">`,
    `<meta name="twitter:image" content="${escHtml(image)}">`,
  ].join('\n    ');

  // One title, one description, one robots: drop whatever the shell shipped so
  // a crawler cannot pick the generic site copy instead of the bottle's.
  let out = html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[^>]*>\s*/gi, '')
    .replace(/<meta\s+name="robots"[^>]*>\s*/gi, '')
    .replace(/<meta\s+property="og:[^"]*"[^>]*>\s*/gi, '')
    .replace(/<meta\s+name="twitter:[^"]*"[^>]*>\s*/gi, '');

  return out.replace('</head>', `  <title>${escHtml(title)}</title>\n    ${tags}\n  </head>`);
}

/**
 * Serve the production build (npm run build) from the same origin as the API,
 * so one port is enough for the whole app — no CORS, no dev-server proxy.
 * Unknown paths fall back to index.html so client-side routes survive a reload.
 * `transformHtml` rewrites the shell before it is sent (used by /b/:id, whose
 * preview tags must be in the markup a crawler receives).
 * Returns true if it answered the request.
 */
function serveStatic(res, pathname, req, transformHtml) {
  let index;
  try {
    if (!fs.existsSync(STATIC_DIR)) return false;
    index = path.join(STATIC_DIR, 'index.html');
  } catch {
    return false;
  }
  const rel = decodeURIComponent(pathname).replace(/^\/+/, '');
  if (rel.split('/').includes('..')) return false;
  // Source maps are the whole frontend in readable form. They are a debugging
  // aid, never a runtime need for a visitor, and serving them hands an attacker
  // the app's logic for free (2026-10-25 audit). Refuse the extension outright.
  if (/\.map$/i.test(rel)) return false;
  let file = rel ? path.join(STATIC_DIR, rel) : index;
  try {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // Client-side routes carry no file extension (/Home, /Profile, ...) and
      // fall back to index.html. A missing *asset* (/static/js/main.<hash>.js)
      // must not: a browser holding a stale index.html would then be handed
      // HTML where it expects JavaScript — a MIME error and a silent blank
      // page. 404 instead, so the failure is visible in the console.
      if (path.extname(rel) !== '') return false;
      file = index;
    }
    if (!fs.existsSync(file)) return false;
    const stat = fs.statSync(file);
    const ext = path.extname(file).toLowerCase();
    const isHtml = ext === '.html' || file === index;
    const type = MIME[ext] || 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Cache-Control': isHtml ? 'no-store' : 'public, max-age=31536000, immutable',
      'Accept-Ranges': 'bytes',
      ...securityHeaders(),
    };
    // A document Content-Security-Policy belongs on the HTML response only.
    // Allows: same-origin scripts/styles, Google OAuth + gstatic, inline styles
    // (React/Bootstrap inject them), data:/blob: media (background video),
    // https images, and XHR/fetch back to this origin plus Google.
    //
    // challenges.cloudflare.com is the Turnstile bot check on the signup form.
    // Turnstile serves the script, the challenge iframe AND the background
    // token exchange from that ONE origin, so it appears in three directives but
    // is a single host. It needs THREE directives, not one: the script tag
    // (script-src), the iframe the challenge renders in (frame-src), and the
    // token exchange the widget performs in the background (connect-src).
    // Missing any one of them leaves an empty box on the form with a console
    // error and no explanation.
    if (isHtml) {
      headers['Content-Security-Policy'] = [
        "default-src 'self'",
        "script-src 'self' https://accounts.google.com https://apis.google.com https://*.gstatic.com https://challenges.cloudflare.com",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com data:",
        "img-src 'self' data: blob: https:",
        "media-src 'self' data: blob:",
        // Task 6C: style-src allowed fonts.googleapis.com but connect-src did
        // not. A CSS @import of a stylesheet is fetched through connect-src in
        // modern Chrome, so every page logged "Connecting to
        // 'https://fonts.googleapis.com/css2?...' violates connect-src" and the
        // webfonts silently never applied. Only the stylesheet host is added;
        // the font BINARIES are already covered by font-src fonts.gstatic.com.
        // Self-hosting these fonts (~945 KB, 41 woff2 files) is deferred.
        // Turnstile also uses data: and blob: for its internal token exchange
        // (the widget fetches "data:," and a worker blob before it can mint a
        // token). Without those two schemes the widget renders but can never
        // complete, leaving "verification could not run" on the signup form.
        "connect-src 'self' data: blob: https://accounts.google.com https://oauth2.googleapis.com https://challenges.cloudflare.com https://fonts.googleapis.com",
        "frame-src 'self' https://accounts.google.com https://challenges.cloudflare.com",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join('; ');
    }

    // A rewritten shell is sent as one buffer: it is a few KB, and the bytes
    // must match the Content-Length we declare (no streaming a changed size).
    if (isHtml && typeof transformHtml === 'function') {
      const html = transformHtml(fs.readFileSync(file, 'utf8')) || '';
      const { body: buf, gzipped } = compress(req, html);
      const h = { ...headers, 'Content-Length': buf.length };
      if (gzipped) { h['Content-Encoding'] = 'gzip'; h['Vary'] = 'Accept-Encoding'; }
      res.writeHead(200, h);
      if (req && req.method === 'HEAD') return res.end();
      res.end(buf);
      return true;
    }

    // Range support — required for video seeking and for mobile Safari, which
    // will not play a <video> that cannot be ranged.
    const range = req && req.headers && req.headers.range;
    const m = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      let start = m[1] === '' ? null : Number(m[1]);
      let end = m[2] === '' ? null : Number(m[2]);
      if (start === null && end !== null) {
        start = Math.max(0, stat.size - end); // suffix form: last N bytes
        end = stat.size - 1;
      } else {
        start = start === null ? 0 : start;
        end = end === null ? stat.size - 1 : end;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      end = Math.min(end, stat.size - 1);
      res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Content-Length': end - start + 1,
      });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(file, { start, end }).pipe(res) && true;
    }

    // Text assets go out gzipped. The compressed copy is cached per file, so
    // the 574 KB bundle is compressed once and then served from memory.
    // Images, fonts and video are already compressed — never touch them.
    if (!range && COMPRESSIBLE_EXT.has(ext) && stat.size > 1024 && wantsGzip(req)) {
      const gz = compressFile(file, stat);
      res.writeHead(200, {
        ...headers,
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
        'Vary': 'Accept-Encoding',
      });
      if (req.method === 'HEAD') return res.end();
      return res.end(gz) && true;
    }

    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    if (req && req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    return false;
  }
  return true;
}

/**
 * Pre-compute sea routes for every bottle currently on the water, one per event
 * -loop tick. seaRoute() is memoized, so doing this at boot means the first
 * /api/public/map (and every lookup behind it) is a cache hit instead of paying
 * ~0.7 s per bottle inside one request and stalling the whole server.
 *
 * Spread over ticks with setImmediate so startup is not blocked and in-flight
 * requests interleave with the warming.
 */
function warmRouteCache() {
  const now = Date.now();
  const pending = db.messages
    .filter((m) => !m.sunkAt && !isDelivered(m) && m.drift)
    .slice(0, 500);
  let i = 0;
  const step = () => {
    if (i >= pending.length) return;
    const m = pending[i++];
    try {
      // Touching currentPosition() fills the shared route cache as a side
      // effect; the value itself is discarded here.
      drift.currentPosition(m.drift, now);
    } catch {
      /* a single bad voyage must not abort the warm-up */
    }
    setImmediate(step);
  };
  setImmediate(step);
}

/* ---------------------------------------------------------------- sea view
 * The public map is answered from ONE cached snapshot of the sea.
 *
 * Two things forced this shape:
 *
 * 1. A bubble has to sit where its bottles actually are. The cheap straight
 *    line between the two coasts puts roughly a third of bottles in a
 *    different 5-degree cell — a bubble reading "8" could open onto empty
 *    water a thousand kilometres away. So positions come from
 *    currentPosition(), the same function the individual pins use.
 *
 * 2. That function is expensive the first time it sees a route pair (~15 ms,
 *    cold) and trivial after (~0.04 ms). Waiting for it per request is not an
 *    option: the first pass over the whole sea is ~40 s. So the first request
 *    after a restart is answered from the cheap straight-line snapshot and the
 *    exact one is rebuilt in time-sliced chunks in the background, then
 *    refreshed every minute.
 */
const SEA_CELL = 5;                 // degrees
const SEA_SNAP_TTL_MS = 60 * 1000;  // rebuild cadence once warm
const SEA_SNAP_SLICE_MS = 25;       // CPU slice per tick while warming

let seaSnap = null;      // { at, exact, total, stats, cells, entries }
let seaSnapBusy = false;

function parseSeaBbox(raw) {
  if (!raw) return null;
  const parts = String(raw).split(',').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [minLat, minLon, maxLat, maxLon] = parts;
  if (minLat >= maxLat) return null;
  return { minLat, maxLat, minLon, maxLon };
}

/** Longitude test that survives a viewport crossing the antimeridian. */
function lonWithin(lon, b) {
  if (b.minLon <= b.maxLon) return lon >= b.minLon && lon <= b.maxLon;
  return lon >= b.minLon || lon <= b.maxLon;
}

/** Same three buckets the tally cards use. */
function seaStatusOf(m, now) {
  if (m.unclaimed) return 'waiting_shore';
  return now < (Date.parse(m.drift.availableAt) || 0) ? 'drifting' : 'washed_ashore';
}

/** Cheap position: straight between the coasts. Only for the first minute. */
function seaStraightPos(d, now) {
  const t0 = Date.parse(d.thrownAt) || now;
  const t1 = Date.parse(d.availableAt) || now;
  const span = t1 - t0;
  const frac = span > 0 ? Math.min(1, Math.max(0, (now - t0) / span)) : 1;
  const lat = d.from.lat + (d.to.lat - d.from.lat) * frac;
  let dLon = d.to.lon - d.from.lon;
  while (dLon > 180) dLon -= 360;
  while (dLon < -180) dLon += 360;
  const lon = d.from.lon + dLon * frac;
  return { lat, lon };
}

function seaEntry(m, voyage, now, isOutside) {
  const p = voyage && voyage.position;
  if (!p) return null;
  return {
    m,
    voyage,
    lat: p.lat,
    lon: p.lon,
    at: messageTime(m),
    status: seaStatusOf(m, now),
    // When this bottle stops being "at sea". Read by seaFinalise to schedule an
    // exact rebuild the moment it lands, instead of waiting for the TTL.
    availableAt: m.unclaimed ? 0 : (Date.parse(m.drift && m.drift.availableAt) || 0),
    isOutside: !!isOutside,
  };
}

/** Cells + tally from a finished entry list. */
function seaFinalise(entries, now, exact) {
  const stats = { drifting: 0, washed_ashore: 0, waiting_shore: 0 };
  const cellMap = new Map();
  /* The moment the sea's answer genuinely changes without anyone throwing or
   * picking up a bottle: the earliest `availableAt` still in the future. Until
   * then nothing can move between "at sea" and "ashore", so rebuilding on a
   * blind 60 s timer makes the tally lie for up to a minute (a bottle lands at
   * :05 but the card keeps saying "at sea" until :60). We record that instant
   * here and `seaSnapshotFor` wakes exactly on it. */
  let nextArrival = Infinity;
  for (const e of entries) {
    const avail = e.availableAt;
    if (avail && avail > now && avail < nextArrival) nextArrival = avail;
  }
  for (const e of entries) {
    stats[e.status] += 1;
    const key = Math.floor(e.lat / SEA_CELL) + ':' + Math.floor(e.lon / SEA_CELL);
    const c = cellMap.get(key);
    if (c) { c.count += 1; c.slat += e.lat; c.slon += e.lon; c[e.status] += 1; } else {
      cellMap.set(key, {
        count: 1, slat: e.lat, slon: e.lon,
        ci: Math.floor(e.lat / SEA_CELL), cj: Math.floor(e.lon / SEA_CELL),
        drifting: 0, washed_ashore: 0, waiting_shore: 0, [e.status]: 1,
      });
    }
  }
  const cells = Array.from(cellMap.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 800)
    .map((c) => ({
      lat: +(c.slat / c.count).toFixed(2),
      lon: +(c.slon / c.count).toFixed(2),
      // The integer cell indices, so the client can merge and frame cells
      // exactly instead of guessing from rounded centroids.
      ci: c.ci,
      cj: c.cj,
      count: c.count,
      drifting: c.drifting,
      washed_ashore: c.washed_ashore,
      waiting_shore: c.waiting_shore,
    }));
  seaSnap = { at: Date.now(), exact, total: entries.length, stats, cells, entries, nextArrival };
}

function seaMembers() {
  return db.messages.filter((m) => !m.sunkAt && !isDelivered(m) && m.drift);
}

function seaOutside() {
  return outside.bottles.filter((b) => !isDelivered(b) && b.drift && drift.stillAtSea(b.drift, Date.now()));
}

/** Straight-line snapshot: 2 ms, used only until the exact one is ready. */
function seaSnapQuick(now) {
  const entries = [];
  for (const m of seaMembers()) {
    entries.push(seaEntry(m, { position: seaStraightPos(m.drift, now) }, now, false));
  }
  for (const b of seaOutside()) {
    entries.push(seaEntry(b, { position: seaStraightPos(b.drift, now) }, now, true));
  }
  seaFinalise(entries.filter(Boolean), now, false);
  return seaSnap;
}

/** Exact snapshot, rebuilt in 25 ms slices so requests never wait on it. */
function seaSnapWarm() {
  if (seaSnapBusy) return;
  seaSnapBusy = true;
  const now = Date.now();
  const members = seaMembers();
  const entries = [];
  let i = 0;
  const slice = () => {
    const until = Date.now() + SEA_SNAP_SLICE_MS;
    while (i < members.length && Date.now() < until) {
      const m = members[i];
      i += 1;
      let voyage = null;
      try { voyage = drift.currentPosition(m.drift, now); } catch (e) { voyage = null; }
      const e = seaEntry(m, voyage, now, false);
      if (e) entries.push(e);
    }
    if (i < members.length) {
      setTimeout(slice, 60);
      return;
    }
    for (const b of seaOutside()) {
      let voyage = null;
      try { voyage = drift.currentPosition(b.drift, now); } catch (e) { voyage = null; }
      const e = seaEntry(b, voyage, now, true);
      if (e) entries.push(e);
    }
    seaFinalise(entries, now, true);
    seaSnapBusy = false;
    scheduleSeaRebuild();   // re-arm for the NEXT arrival, now that we know it
  };
  setTimeout(slice, 0);
}

/** Arm a one-shot rebuild for the moment the sea's answer next changes.
 *
 *  Without this the snapshot only refreshes when someone happens to request the
 *  map, so a bottle could land while the sea is idle and the first visitor of
 *  the next minute still reads the pre-landing tally. The delay is clamped to
 *  [0, TTL]: a missing/garbage `nextArrival` falls back to the TTL, and one
 *  already in the past fires immediately.
 */
let seaRebuildTimer = null;
function scheduleSeaRebuild() {
  if (seaRebuildTimer) { clearTimeout(seaRebuildTimer); seaRebuildTimer = null; }
  const now = Date.now();
  const at = seaSnap && seaSnap.nextArrival;
  let delay = SEA_SNAP_TTL_MS;
  if (Number.isFinite(at)) delay = Math.min(SEA_SNAP_TTL_MS, Math.max(0, at - now));
  seaRebuildTimer = setTimeout(() => {
    seaRebuildTimer = null;
    if (seaSnap) seaSnapWarm();          // seaSnapWarm re-finalises ⇒ re-arms
    scheduleSeaRebuild();
  }, delay);
  // Never hold the process open just for this.
  if (seaRebuildTimer.unref) seaRebuildTimer.unref();
}

/** The snapshot this request should read, plus any rebuild it should trigger.
 *
 *  Two things can make the answer wrong:
 *    1. the TTL expired (bottles drift, so positions go stale), or
 *    2. a bottle's `availableAt` passed — it is now ashore, not at sea.
 *
 *  (2) is the one the user sees: the tally card kept saying "at sea" for up to
 *  a minute after a bottle had visibly landed. `nextArrival` is the earliest
 *  such instant recorded by the last build, so we rebuild exactly then rather
 *  than trusting a blind timer. The TTL stays as a floor so positions still
 *  refresh, and as a ceiling so a missed wake-up self-heals.
 */
function seaSnapshotFor(now) {
  if (!seaSnap) {
    seaSnapQuick(now);
    seaSnapWarm();
  } else {
    const landed = seaSnap.nextArrival && now >= seaSnap.nextArrival;
    const stale = now - seaSnap.at > SEA_SNAP_TTL_MS;
    if (stale || landed) {
      if (seaSnap.exact) seaSnapWarm();
      else if (!seaSnapBusy) seaSnapWarm();
    }
  }
  return seaSnap;
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error('[api]', req.method, req.url, '-', err.message);
    // A late rejection can arrive after the route already answered (e.g. a
    // response helper ran, then something downstream threw). Writing again
    // crashes the process with ERR_HTTP_HEADERS_SENT, so check first: a
    // destroyed/sent socket means the client already has its answer.
    if (res.headersSent || res.writableEnded) return;
    fail(res, 400, err.message);
  });
});

server.listen(PORT, LISTEN_HOST, () => {
  console.log(`SecretSail on http://${LISTEN_HOST}:${PORT}`);
  // 2026-10-28 audit M1b: report pre-existing non-conforming names. Never
  // rewrites them — a member must not be locked out of their own account.
  flagNonConformingUserNames();
  console.log(`  data:    ${store.file}  (${db.users.length} users, ${db.messages.length} messages, ${outside.bottles.length} outside bottles)`);
  console.log(`  static:  ${fs.existsSync(STATIC_DIR) ? STATIC_DIR : '(no build yet — run: npm run build)'}`);
  console.log(`  email:   ${mailer.mail.statusLine()}`);
  console.log(
    `  delivery: one bottle per ${DELIVERY_COOLDOWN_MIN}-${DELIVERY_COOLDOWN_MIN + DELIVERY_COOLDOWN_JITTER_MIN} min; ` +
      `reserve opens below ${RESERVE_MIN_ACTIVE_USERS} active users`
  );

  // Warm the sea-route cache for the bottles already on the water, one per tick
  // so the event loop stays free to answer requests while it runs. Without
  // this the first /api/public/map after a restart pays the full cold cost
  // (~0.7 s per bottle) inside a single request and freezes the site.
  warmRouteCache();
  // Keep the snapshot honest even when nobody is polling: wake when the
  // earliest bottle lands so the tally is already correct for the next visitor
  // instead of being rebuilt on their request. Bounded re-arm (never more than
  // the TTL) so a bad timestamp cannot spin the loop.
  scheduleSeaRebuild();
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    flushStores(); // writes both tables synchronously
    store.close(); // checkpoint the WAL and close the SQLite handle
    server.close(() => process.exit(0));
  });
}

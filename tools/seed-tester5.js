/**
 * Seed 10 bottles for the `tester` account (id 3):
 *   - 5 SENT  (one per delivery state, thrown to different real shores)
 *   - 5 RECEIVED (already delivered to tester, one per state)
 *
 * Run:  node tools/seed-tester5.js
 *
 * Uses the app's OWN drift model + encryption so every field is real:
 * a bottle built here is indistinguishable from one the server created.
 * Writes db.json atomically via a temp file + rename.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "..", "server", "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

const drift = require("../server/drift.js");

// ---- mirror server.js encryption EXACTLY -----------------------------------
// Server format:  enc:v1:<iv_b64url>:<tag_b64url>:<ct_b64url>
const MSG_KEY_FILE = path.join(DATA_DIR, ".msgkey");
function msgKey() {
  if (!fs.existsSync(MSG_KEY_FILE)) {
    fs.writeFileSync(MSG_KEY_FILE, crypto.randomBytes(32), { mode: 0o600 });
  }
  const k = fs.readFileSync(MSG_KEY_FILE);
  return Buffer.from(k).subarray(0, 32);
}
const MSG_KEY = msgKey();
const ENC_PREFIX = "enc:v1:";
function encryptText(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MSG_KEY, iv);
  const ct = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return (
    ENC_PREFIX +
    iv.toString("base64url") + ":" +
    tag.toString("base64url") + ":" +
    ct.toString("base64url")
  );
}

const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
db.messages = db.messages || [];
db.seq = db.seq || { user: 0, message: 0 };

const TESTER = db.users.find((u) => u.userName === "tester");
if (!TESTER) throw new Error("tester account not found");
const ME = TESTER.id;

const nextId = () => ++db.seq.message;
const iso = (ms) => new Date(ms).toISOString();
const now = Date.now();

// Real shores that actually have users (so the map + "from" read true).
function shoreCities() {
  // distinct (city,country) across users, excluding tester
  const seen = new Map();
  for (const u of db.users) {
    if (u.id === ME) continue;
    const key = (u.country || "") + "|" + (u.city || "");
    if (!seen.has(key) && u.city) seen.set(key, { city: u.city, country: u.country || "" });
  }
  return Array.from(seen.values());
}
const shores = shoreCities();

// ---- SENT bottles ----------------------------------------------------------
// Each is authored by tester and parked in a distinct, honest delivery state.
// The states a sender can see: drifting / washed_ashore / in_the_surf /
// picked_up / sank.
const sentPlan = [
  { type: "secret",     stage: "drifting",       text: "I wrote this at night and let it go. I hope it finds someone who needed it more than I did." },
  { type: "confession", stage: "washed_ashore",  text: "I have never told anyone this, but I am afraid of being ordinary. There. It is in the water now." },
  { type: "motivation", stage: "in_the_surf",    text: "If you are reading this, keep going. The hard part is not the end of you." },
  { type: "Diary",      stage: "picked_up",      text: "Today I did something small and brave and nobody saw it. That is enough. That is enough." },
  { type: "secret",     stage: "sank",           text: "Some things are only ever meant for the sea. This was one of them." },
];

const sentIds = [];
sentPlan.forEach((plan, i) => {
  const id = nextId();
  const dest = shores[(i * 3 + 1) % shores.length]; // different shore each time
  const voyage = drift.makeVoyage({
    fromCity: TESTER.city || "Gdansk",
    fromCountry: TESTER.country || "Poland",
    toCountry: dest.country,
    toCity: dest.city,
    seed: "msg:" + id,
    now,
  });

  const m = {
    id,
    type: plan.type,
    text: encryptText(plan.text),
    authorId: ME,
    authorName: "anonymous",
    authorCity: TESTER.city || "Gdansk",
    authorCountry: TESTER.country || "Poland",
    createdAt: iso(now - (5 - i) * 3600 * 1000),
    deliveredTo: [],
    drift: voyage,
    readBy: {},
    read: false,
    openMessage: false,
    assignedTo: null,
    assignedAt: iso(now - (5 - i) * 3600 * 1000),
    rotationCount: 0,
    triedShoreMembers: [],
    unclaimed: false,
  };

  const afterThrow = now - 2 * 3600 * 1000; // pretend thrown 2h ago
  const otherId = (db.users.find((x) => x.id !== ME) || { id: 1 }).id;

  if (plan.stage === "sank") {
    // The honest ending: nobody opened it, the sea kept it.
    m.sunkAt = iso(now - 1800 * 1000);
    m.drift = { ...voyage, thrownAt: iso(afterThrow) };
  } else if (plan.stage === "drifting") {
    // Still at sea: push availability into the future.
    m.drift = { ...voyage, thrownAt: iso(afterThrow), availableAt: iso(now + 36 * 3600 * 1000) };
  } else {
    // Ashore (or beyond): availability in the past so it is not "at sea".
    m.drift = { ...voyage, thrownAt: iso(afterThrow), availableAt: iso(now - 3600 * 1000) };
    m.washedAt = iso(now - 900 * 1000);
    if (plan.stage === "in_the_surf" || plan.stage === "picked_up") {
      // In the surf: handed to a reader but not yet read.
      m.deliveredTo = [otherId];
      m.deliveredAt = iso(now - 600 * 1000);
      m.handoffCount = 1;
    }
    if (plan.stage === "picked_up") {
      // Picked up: a reader marked it read.
      m.readBy = { [otherId]: iso(now - 300 * 1000) };
      m.readAt = iso(now - 300 * 1000);
      m.read = true;
    }
  }

  db.messages.push(m);
  sentIds.push(id);
});

// ---- RECEIVED bottles ------------------------------------------------------
// Authored by OTHER users, delivered to tester, one per state tester can see
// on the Received side.
function findOtherUserId() {
  const u = db.users.find((x) => x.id !== ME);
  return u ? u.id : 1;
}

const recvPlan = [
  { type: "secret",     state: "unread_surf",   text: "Hello from across the water. I threw this months ago and forgot about it.", from: "marek" },
  { type: "confession", state: "unread_surf",   text: "I pretend to be fine all day and then sit in the car for ten minutes before going inside.", from: "kasia" },
  { type: "motivation", state: "read",          text: "You are allowed to start over. Nobody is keeping score but you.", from: "yuki" },
  { type: "Diary",      state: "read",          text: "Day 4: I still think about the thing I did not say. Maybe next year.", from: "luca" },
  { type: "secret",     state: "sank",          text: "I hope whoever this was for never needed it. I hope they were already okay.", from: "noah" },
];

recvPlan.forEach((plan, i) => {
  const author = db.users.find((u) => u.userName === plan.from) || db.users[1];
  const id = nextId();
  const dest = { city: TESTER.city || "Gdansk", country: TESTER.country || "Poland" };
  const voyage = drift.makeVoyage({
    fromCity: author.city || "somewhere",
    fromCountry: author.country || "",
    toCountry: dest.country,
    toCity: dest.city,
    seed: "msg:" + id,
    now: now - 5 * 86400 * 1000,
  });
  const thrown = now - 6 * 86400 * 1000;

  const m = {
    id,
    type: plan.type,
    text: encryptText(plan.text),
    authorId: author.id,
    authorName: "anonymous",
    authorCity: author.city || "",
    authorCountry: author.country || "",
    createdAt: iso(thrown),
    deliveredTo: [ME],
    drift: { ...voyage, thrownAt: iso(thrown), availableAt: iso(now - 2 * 86400 * 1000) },
    washedAt: iso(now - 2 * 86400 * 1000),
    deliveredAt: iso(now - 1 * 86400 * 1000),
    handoffCount: 1,
    readBy: {},
    read: false,
    openMessage: false,
    assignedTo: null,
    unclaimed: false,
  };

  if (plan.state === "read") {
    m.readBy = { [ME]: iso(now - 3600 * 1000) };
    m.readAt = iso(now - 3600 * 1000);
    m.read = true;
  } else if (plan.state === "sank") {
    m.sunkAt = iso(now - 3 * 86400 * 1000);
    m.deliveredTo = [];
    m.deliveredAt = null;
  }

  db.messages.push(m);
});

// tester must not be rate-limited when they open the app.
TESTER.nextDeliveryAt = 0;

// ---- atomic write ----------------------------------------------------------
const tmp = DB_FILE + ".tmp-" + process.pid;
fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
fs.renameSync(tmp, DB_FILE);

console.log("Added 5 sent + 5 received bottles for tester (id " + ME + ").");
console.log("Shore pool used:", shores.length, "shores");
console.log("New message ids:", db.messages.slice(-10).map((m) => m.id).join(","));

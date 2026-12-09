'use strict';
/**
 * World test — two accounts in every country, six bottles each.
 *
 * WHAT IT DOES
 *   plan    — build the country->country destination pairs (no writes)
 *   routes  — precompute the sea routes for those pairs, in parallel, and
 *             merge them into server/data/sea-routes.json (the cache the live
 *             server reads at start-up). This is the slow part; it is done in
 *             worker processes so the seeding itself is instant.
 *   seed    — STOP THE SERVER FIRST. Clears every message (account bottles and
 *             the no-account reserve), creates the accounts, writes the
 *             bottles. One SQLite transaction.
 *   verify  — read-only checks on what is now in the database.
 *
 * Everything the app can see is built with the app's OWN modules: drift.js
 * builds the voyage (so the route, speed and timings are the real model) and
 * the same AES-256-GCM format the server uses encrypts the text.
 *
 * Usage:
 *   node tools/world-test.js plan
 *   node tools/world-test.js routes --workers 6 [--fresh]
 *   node tools/world-test.js seed --yes
 *   node tools/world-test.js verify
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'server', 'data');
const DB_FILE = path.join(DATA, 'secretsail.db');
const ROUTES_FILE = path.join(DATA, 'sea-routes.json');
const COUNTRIES = require('./world-countries.json');
const SHARD_DIR = path.join(__dirname, '.world-shards');
const FAILED_FILE = path.join(__dirname, '.world-failed.json');

const drift = require(path.join(ROOT, 'server', 'drift.js'));
const searoute = require(path.join(ROOT, 'server', 'searoute.js'));
const shore = require(path.join(ROOT, 'server', 'shore.js'));
const geo = require(path.join(ROOT, 'server', 'geo.js'));

const TYPES = ['secret', 'confession', 'apology', 'motivation', 'diary', 'gratitude'];
const PASSWORD = 'SeaLane#2026Test';
const PARTNER_OFFSETS = [1, 67, 133];

/* ------------------------------------------------------------------ pairs */
function pairList() {
  const n = COUNTRIES.length;
  const seen = new Set();
  const pairs = [];
  for (let i = 0; i < n; i++) {
    for (const off of PARTNER_OFFSETS) {
      const j = (i + off) % n;
      if (j === i) continue;
      const a = COUNTRIES[i];
      const b = COUNTRIES[j];
      const key = a.country + '->' + b.country;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ from: a, to: b, key });
    }
  }
  return pairs;
}

const seedFor = (p) => 'world:' + p.key;

/* ----------------------------------------------------------------- pairs */
function fallbackPairs(k = 4) {
  const dead = fs.existsSync(FAILED_FILE) ? new Set(JSON.parse(fs.readFileSync(FAILED_FILE, 'utf8'))) : new Set();
  const seen = new Set(pairList().map((p) => p.key));
  const out = [];
  for (const c of COUNTRIES) {
    const near = COUNTRIES
      .filter((x) => x.country !== c.country)
      .map((x) => ({ x, d: geo.haversine(c, x) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, k);
    for (const { x } of near) {
      const key = c.country + '->' + x.country;
      if (seen.has(key) || dead.has(key)) continue;
      seen.add(key);
      out.push({ from: c, to: x, key });
    }
  }
  return out;
}

function activePairs(argv) {
  const only = (argv.find((a) => a.startsWith('--only=')) || '').split('=')[1];
  if (only) {
    // Repair pass: a country that found no reachable shore gets a wider net —
    // every other country by distance, in order — and stops at the first few
    // that the water actually connects to.
    const dead = fs.existsSync(FAILED_FILE) ? new Set(JSON.parse(fs.readFileSync(FAILED_FILE, 'utf8'))) : new Set();
    const want = Number((argv.find((a) => a.startsWith('--near=')) || '--near=12').split('=')[1]);
    const out = [];
    for (const name of only.split(',')) {
      const c = COUNTRIES.find((x) => x.country === name);
      if (!c) { console.log('  unknown country ' + name); continue; }
      const near = COUNTRIES
        .filter((x) => x.country !== c.country)
        .map((x) => ({ x, d: geo.haversine(c, x) }))
        .sort((a, b) => a.d - b.d);
      let picked = 0;
      for (const { x } of near) {
        if (picked >= want) break;
        const key = c.country + '->' + x.country;
        if (dead.has(key)) continue;
        out.push({ from: c, to: x, key });
        picked++;
      }
    }
    return out;
  }
  return argv.includes('--fallback') ? fallbackPairs(Number((argv.find((a) => a.startsWith('--near=')) || '--near=4').split('=')[1])) : pairList();
}

/* --------------------------------------------------------------- helpers */
function encryptText(plain) {
  const raw = fs.readFileSync(path.join(DATA, '.msgkey'));
  const key = Buffer.from(raw).subarray(0, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'enc:v1:' + iv.toString('base64url') + ':' + tag.toString('base64url') + ':' + ct.toString('base64url');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

const slug = (s) =>
  String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '').slice(0, 18) || 'shore';

const iso = (ms) => new Date(ms).toISOString();
const rand = (seedStr) => {
  // Deterministic per string, so a re-run writes the same data.
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) { h ^= seedStr.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h << 13; h >>>= 0; h ^= h >> 17; h ^= h << 5; h >>>= 0;
  return h / 4294967296;
};

/* ---------------------------------------------------------------- routes */
function routeForPair(p) {
  const t = Date.now();
  const v = drift.makeVoyage({
    fromCity: p.from.city, fromCountry: p.from.country,
    toCity: p.to.city, toCountry: p.to.country,
    seed: seedFor(p), now: Date.now(),
  });
  const ok = drift.hasSeaRoute(v.from, v.to);
  const route = ok ? searoute.seaRoute(v.from, v.to) : null;
  return {
    ok,
    ms: Date.now() - t,
    key: searoute.routeKey(v.from, v.to),
    pts: route ? route.map((q) => [+q.lat.toFixed(4), +q.lon.toFixed(4)]) : null,
    from: v.from, to: v.to,
  };
}

function cmdRoutes(argv) {
  const workers = Number((argv.find((a) => a.startsWith('--workers=')) || '--workers=1').split('=')[1]) || 1;
  const pairs = activePairs(argv);
  fs.mkdirSync(SHARD_DIR, { recursive: true });
  console.log(`[routes] ${pairs.length} pairs, ${workers} workers`);

  if (workers === 1) {
    const out = {};
    let ok = 0, fail = 0, slow = 0;
    pairs.forEach((p, i) => {
      const r = routeForPair(p);
      if (r.ok) { out[r.key] = r.pts; ok++; } else { fail++; console.log(`  NO ROUTE ${p.key}`); }
      if (r.ms > slow) slow = r.ms;
      if ((i + 1) % 25 === 0) console.log(`  ${i + 1}/${pairs.length} ok=${ok} fail=${fail}`);
    });
    console.log(`[routes] single-process done ok=${ok} fail=${fail} slowest=${slow}ms`);
    return mergeShards();
  }

  // Parallel: fork the file itself once per worker; each writes one shard.
  const { fork } = require('child_process');
  let done = 0;
  const children = [];
  for (let w = 0; w < workers; w++) {
    const forward = argv.filter((a) => a === '--fallback' || a.startsWith('--near=') || a.startsWith('--only='));
    const child = fork(__filename, ['routes-shard', '--shard=' + w, '--of=' + workers, ...forward], { stdio: 'inherit' });
    children.push(child);
    child.on('exit', (code) => {
      done++;
      console.log(`[routes] worker ${w} exit=${code} (${done}/${workers})`);
      if (done === workers) mergeShards();
    });
  }
}

function cmdRoutesShard(argv) {
  const shard = Number((argv.find((a) => a.startsWith('--shard=')) || '--shard=0').split('=')[1]);
  const of = Number((argv.find((a) => a.startsWith('--of=')) || '--of=1').split('=')[1]);
  const pairs = activePairs(argv).filter((_, i) => i % of === shard);
  const out = {};
  let ok = 0, fail = 0, slow = 0;
  for (const p of pairs) {
    const r = routeForPair(p);
    if (r.ok) { out[r.key] = r.pts; ok++; } else { fail++; console.log(`  [${shard}] NO ROUTE ${p.key}`); }
    if (r.ms > slow) slow = r.ms;
  }
  fs.writeFileSync(path.join(SHARD_DIR, `shard-${shard}.json`), JSON.stringify(out));
  console.log(`[routes] shard ${shard}: ${pairs.length} pairs ok=${ok} fail=${fail} slowest=${slow}ms`);
}

function mergeShards() {
  const files = fs.readdirSync(SHARD_DIR).filter((f) => /^shard-\d+\.json$/.test(f));
  if (!files.length) { console.log('[merge] no shards'); return; }
  let base = {};
  if (fs.existsSync(ROUTES_FILE)) {
    try { base = JSON.parse(fs.readFileSync(ROUTES_FILE, 'utf8')); } catch { base = {}; }
  }
  const before = Object.keys(base).length;
  let added = 0;
  for (const f of files) {
    const shard = JSON.parse(fs.readFileSync(path.join(SHARD_DIR, f), 'utf8'));
    for (const [k, v] of Object.entries(shard)) { if (!base[k]) added++; base[k] = v; }
  }
  const bak = ROUTES_FILE + '.pre-world-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (fs.existsSync(ROUTES_FILE)) fs.copyFileSync(ROUTES_FILE, bak);
  const tmp = ROUTES_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(base));
  fs.renameSync(tmp, ROUTES_FILE);
  const kb = (fs.statSync(ROUTES_FILE).size / 1024).toFixed(0);
  console.log(`[merge] cache ${before} -> ${Object.keys(base).length} routes (+${added}), ${kb} KB; backup ${path.basename(bak)}`);
}

/* ------------------------------------------------------------------ seed */
const TEXTS = {
  secret: [
    'I never told anyone this: I keep a list of the things I was too afraid to say, and I read it at night.',
    'Somewhere in {city} there is a person who thinks nobody notices them. I notice. I have never said it out loud.',
    'I pretend the tide takes my worries away. It does not, but the walk home is easier.',
    'I am writing this from {city} so that at least one true thing about me exists somewhere outside my head.',
  ],
  confession: [
    'I left {country} without saying goodbye to the one person who would have noticed, and I have regretted it for years.',
    'I have been pretending to be fine since spring. This bottle is the first honest sentence I have written.',
    'I told my family I had found what I wanted to do with my life. I have not. I am learning to be okay with that.',
    'Every morning I walk past the harbour in {city} and think about getting on a boat and never coming back.',
  ],
  apology: [
    'To whoever I hurt in {city}: I was younger and I thought silence was kinder than the truth. It was not.',
    'I am sorry I did not answer when you needed me. I was drowning in something small and I could not see yours.',
    'You asked me to stay and I left. I have practised the apology a thousand times and it still sounds like an excuse.',
    'Sorry for the words I said at the table that night in {city}. You did not deserve them and I knew it as I said them.',
  ],
  motivation: [
    'If you are reading this in {country}, keep going. The hard part is not the end of you.',
    'You are allowed to start again from a harbour you have never seen. People do it every day.',
    'The sea does not hurry and it always arrives. Be like the sea.',
    'Whatever you are carrying today, put it down for one hour. The world will still be there when you pick it up.',
  ],
  diary: [
    'Day 12 in {city}: I finally slept without the light on. Small, but mine.',
    'Today I did one brave thing and nobody saw it. That is enough. That is enough.',
    'The wind came off the water this evening and for a moment {country} felt like somewhere I chose.',
    'I am learning the names of the streets here. It is the first time a city has felt like it wanted me back.',
  ],
  gratitude: [
    'To the stranger in {city} who helped me when I was lost: I still think about it. Thank you.',
    'Thank you to whoever taught me that being kind is not the same as being weak.',
    'I am grateful for the person who answered the phone at 3 a.m. and did not ask why.',
    'Somebody in {country} once told me I was good at something. I have built a life on that sentence.',
  ],
};

function cmdSeed(argv) {
  if (!argv.includes('--yes')) {
    console.error('refusing to run without --yes (this clears every message)');
    process.exit(1);
  }
  const now = Date.now();

  // A handful of capitals launch into an enclosed bay — Washington D.C.,
  // Manila, Porto-Novo, Buenos Aires — and the land mask cannot find open water
  // from inside them, so a bottle thrown there could never sail at all. Each of
  // those countries is given its real maritime port instead, which is where a
  // bottle would honestly be thrown from.
  const CITY_OVERRIDE = {
    'United States': 'Boston',
    Philippines: 'Cebu',
    Benin: 'Cotonou',
    Argentina: 'Mar del Plata',
  };
  const countries = COUNTRIES.map((c) => ({ ...c, city: CITY_OVERRIDE[c.country] || c.city }));

  // --- open the database the same way the app does -----------------------
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');

  const readAll = (tbl) => db.prepare(`SELECT id, data FROM ${tbl}`).all().map((r) => JSON.parse(r.data));
  // Real members only: test accounts from an earlier run are about to be
  // replaced, so they must not reserve usernames or count as recipients.
  const users = readAll('users').filter((u) => !u.isTest);
  const before = {
    users: users.length,
    messages: db.prepare('SELECT COUNT(*) n FROM messages').get().n,
    outside: db.prepare('SELECT COUNT(*) n FROM outside').get().n,
  };
  console.log('[seed] before:', JSON.stringify(before));

  const seqUser = Number((db.prepare("SELECT value FROM meta WHERE key='seq.user'").get() || {}).value || 0);
  const seqMsg = Number((db.prepare("SELECT value FROM meta WHERE key='seq.message'").get() || {}).value || 0);
  let nextUser = Math.max(seqUser, ...users.map((u) => u.id || 0));
  let nextMsg = seqMsg;

  const taken = new Set(users.map((u) => String(u.userName).toLowerCase()));

  // --- accounts: two per country ----------------------------------------
  const newUsers = [];
  const byCountry = new Map();
  countries.forEach((c, idx) => {
    const list = [];
    for (let n = 1; n <= 2; n++) {
      let name = `${slug(c.city)}_${n}`;
      let tag = 1;
      while (taken.has(name)) name = `${slug(c.city)}_${n}_${tag++}`;
      taken.add(name);
      const { salt, hash } = hashPassword(PASSWORD);
      const u = {
        id: ++nextUser,
        userName: name,
        email: `${name}.${c.cca2.toLowerCase()}@example.com`,
        salt,
        hash,
        google: false,
        photo: '',
        bio: '',
        country: c.country,
        city: c.city,
        region: '',
        regIp: '127.0.0.1',
        lastIp: '127.0.0.1',
        isTest: true,
        createdAt: iso(now - (2 + (idx % 5)) * 86400000),
        lastSeenAt: iso(now - (idx % 4) * 3600000),
      };
      newUsers.push(u);
      list.push(u);
    }
    byCountry.set(c.country, list);
  });

  // --- bottles: six per account, one per type ---------------------------
  const messages = [];
  const allRecipients = users.concat(newUsers);
  const elias = users.find((u) => u.userName === 'elias');
  // Pairs the route precompute already found NO water route for. Re-testing
  // them here would pay the full search cost again (seconds each) to learn the
  // same answer, so they are skipped outright and the re-aim moves on.
  const knownDead = fs.existsSync(FAILED_FILE)
    ? new Set(JSON.parse(fs.readFileSync(FAILED_FILE, 'utf8')))
    : new Set();
  // A pair recorded as dead was tested from the OLD launch point. Where the
  // launch city has changed, that verdict no longer applies, so those entries
  // are dropped and the pair is allowed to be tried from the new port.
  for (const cn of Object.keys(CITY_OVERRIDE)) {
    for (const k of [...knownDead]) if (k.startsWith(cn + '->')) knownDead.delete(k);
  }
  let noRoute = 0;
  let reaimed = 0;

  function voyageBetween(fromC, toC, seed, when) {
    return drift.makeVoyage({
      fromCity: fromC.city, fromCountry: fromC.country,
      toCity: toC.city, toCountry: toC.country,
      seed, now: when,
    });
  }

  countries.forEach((c, idx) => {
    const partners = PARTNER_OFFSETS.map((off) => countries[(idx + off) % countries.length])
      .filter((p) => p.country !== c.country);
    // Not every pair of countries has a sea route the land mask can resolve —
    // the Panama isthmus splits two oceans, Suez is not in the mask, and a very
    // long haul can exhaust the search budget. Those pairs are real dead ends,
    // so a bottle aimed at one has to be re-aimed somewhere the water reaches.
    // The global partners come first (real long-haul drift); if none of them is
    // reachable, the nearest shores are tried, which is both believable (a
    // bottle usually lands nearby) and quick to route.
    const fallbacks = countries
      .filter((x) => x.country !== c.country && !partners.some((p) => p.country === x.country))
      .map((x) => ({ x, d: geo.haversine(c, x) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 25)
      .map((o) => o.x);
    const candidates = partners.concat(fallbacks);
    const accounts = byCountry.get(c.country);

    accounts.forEach((me, accIdx) => {
      TYPES.forEach((type, tIdx) => {
        // Destination: rotate through the partners, one per type.
        let toC = candidates[tIdx % candidates.length];
        let voyage = null;
        let variant = 0;
        for (let attempt = 0; attempt < candidates.length && !voyage; attempt++) {
          const cand = candidates[(tIdx + attempt) % candidates.length];
          if (knownDead.has(c.country + '->' + cand.country)) { if (attempt === 0) noRoute++; continue; }
          const v = voyageBetween(c, cand, 'world:' + c.country + '->' + cand.country, now);
          if (drift.hasSeaRoute(v.from, v.to)) { voyage = v; toC = cand; variant = attempt; }
          else if (attempt === 0) noRoute++;
        }
        if (!voyage) { console.log(`  SKIP ${c.country} (no sea route to any partner)`); return; }
        if (variant) reaimed++;

        const id = ++nextMsg;
        const destUsers = allRecipients.filter((u) => shore.sameShore({ drift: voyage }, u) && u.id !== me.id);
        const assignedTo = destUsers.length ? destUsers[Math.floor(rand('a' + id) * destUsers.length)].id : null;

        // Half still at sea, half already washed ashore: both states are on the
        // map. The position on the route is what makes a trail worth looking at,
        // so the clock is derived FROM the route length: a bottle is picked a
        // fraction of the way along its own voyage, and `thrownAt` is set so the
        // numbers agree (distance ÷ speed = time at sea). Setting the dates first
        // and hoping the route agreed is how a "3-day" voyage ended up drawn two
        // hours out of port.
        const drifting = tIdx % 2 === 0;
        const floatMs = (voyage.floatMinutes || 4320) * 60000;
        let thrownAt, availableAt, washedAt;
        if (drifting) {
          const frac = 0.12 + rand('d' + id) * 0.7;      // 12%..82% of the way
          thrownAt = now - Math.round(floatMs * frac);
          availableAt = thrownAt + floatMs;               // still ahead: at sea
          washedAt = null;
        } else {
          const frac = 1.1 + rand('w' + id) * 1.6;        // arrived 10%..170% ago
          thrownAt = now - Math.round(floatMs * frac);
          availableAt = thrownAt + floatMs;               // in the past: ashore
          washedAt = Math.min(now - 600000, availableAt + Math.round(600000 + rand('v' + id) * 5400000));
        }

        const text = TEXTS[type][Math.floor(rand('t' + id) * TEXTS[type].length)]
          .replace('{city}', c.city).replace('{country}', c.country);

        messages.push({
          id,
          type,
          text: encryptText(text),
          authorId: me.id,
          authorName: 'anonymous',
          authorCity: c.city,
          authorCountry: c.country,
          createdAt: iso(thrownAt),
          deliveredTo: [],
          drift: {
            ...voyage,
            thrownAt: iso(thrownAt),
            availableAt: iso(availableAt),
            shore: shore.shoreKey(toC.country, toC.city),
          },
          washedAt: washedAt ? iso(washedAt) : null,
          readBy: {},
          read: false,
          openMessage: false,
          assignedTo,
          assignedAt: iso(thrownAt),
          rotationCount: 0,
          triedShoreMembers: assignedTo ? [assignedTo] : [],
          unclaimed: !assignedTo,
          isTest: true,
        });
      });
    });
  });

  // --- six bottles for elias' inbox, one per type ------------------------
  if (elias) {
    const senders = ['Japan', 'Brazil', 'Kenya', 'Iceland', 'India', 'Portugal']
      .map((cn) => newUsers.find((u) => u.country === cn && u.userName.endsWith('_1')))
      .filter(Boolean);
    senders.forEach((author, i) => {
      const fromC = countries.find((c) => c.country === author.country);
      const toC = { country: elias.country || 'Poland', city: elias.city || 'Wroclaw' };
      const v = voyageBetween(fromC, toC, 'world:inbox:' + author.country, now);
      if (!drift.hasSeaRoute(v.from, v.to)) return;
      const id = ++nextMsg;
      const type = TYPES[i % TYPES.length];
      const availableAt = now - (40 + i * 6) * 3600000;
      const deliveredAt = availableAt + 3600000;
      messages.push({
        id,
        type,
        text: encryptText(TEXTS[type][i % TEXTS[type].length].replace('{city}', fromC.city).replace('{country}', fromC.country)),
        authorId: author.id,
        authorName: 'anonymous',
        authorCity: fromC.city,
        authorCountry: fromC.country,
        createdAt: iso(availableAt - (v.floatMinutes || 4320) * 60000),
        deliveredTo: [elias.id],
        drift: { ...v, thrownAt: iso(availableAt - (v.floatMinutes || 4320) * 60000), availableAt: iso(availableAt) },
        washedAt: iso(availableAt),
        deliveredAt: iso(deliveredAt),
        handoffCount: 1,
        readBy: {},
        read: false,
        openMessage: false,
        assignedTo: elias.id,
        assignedAt: iso(deliveredAt),
        rotationCount: 0,
        triedShoreMembers: [elias.id],
        unclaimed: false,
        isTest: true,
      });
    });
  }

  // --- one transaction: clear, write -----------------------------------
  db.exec('BEGIN');
  try {
    // Previous test accounts are removed by their explicit flag, so re-running
    // the seed replaces them instead of piling up "_1_1" duplicates.
    db.prepare("DELETE FROM users WHERE json_extract(data, '$.isTest') = 1").run();
    db.prepare('DELETE FROM messages').run();
    db.prepare('DELETE FROM outside').run();
    const insUser = db.prepare('INSERT INTO users (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
    const insMsg = db.prepare('INSERT INTO messages (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
    for (const u of newUsers) insUser.run(u.id, JSON.stringify(u));
    for (const m of messages) insMsg.run(m.id, JSON.stringify(m));
    const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setMeta.run('seq.user', String(nextUser));
    setMeta.run('seq.message', String(nextMsg));
    setMeta.run('seq.outside', '0');
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  const after = {
    users: db.prepare('SELECT COUNT(*) n FROM users').get().n,
    messages: db.prepare('SELECT COUNT(*) n FROM messages').get().n,
    outside: db.prepare('SELECT COUNT(*) n FROM outside').get().n,
  };
  console.log('[seed] after: ', JSON.stringify(after));
  // Persist every route this run actually used, so neither a re-run nor the
  // live server ever has to compute one again. Same key format the runtime
  // cache and precompute-routes.js use, so it merges cleanly.
  try {
    fs.mkdirSync(SHARD_DIR, { recursive: true });
    const used = {};
    for (const m of messages) {
      try {
        const r = searoute.seaRoute(m.drift.from, m.drift.to);
        if (r && r.length > 1) used[searoute.routeKey(m.drift.from, m.drift.to)] = r.map((q) => [+q.lat.toFixed(4), +q.lon.toFixed(4)]);
      } catch { /* a route that cannot be built is simply not cached */ }
    }
    fs.writeFileSync(path.join(SHARD_DIR, 'shard-9.json'), JSON.stringify(used));
    mergeShards();
  } catch (e) {
    console.log('[seed] route persist skipped: ' + e.message);
  }
  console.log(`[seed] new accounts=${newUsers.length} new bottles=${messages.length} no-route=${noRoute} re-aimed=${reaimed}`);
  console.log(`[seed] password for every test account: ${PASSWORD}`);
  db.close();
}

/* ----------------------------------------------------------------- topup */
/**
 * Give six bottles (one per type) to every account that has none — the members
 * who existed before the world test and whose messages were cleared. Same
 * model as the main seed: the app builds the voyage, the app's AES format
 * encrypts the text, and the bottle is aimed at a shore the sea can reach.
 */
function cmdTopup(argv) {
  if (!argv.includes('--yes')) {
    console.error('refusing to run without --yes');
    process.exit(1);
  }
  const now = Date.now();
  const CITY_OVERRIDE = { 'United States': 'Boston', Philippines: 'Cebu', Benin: 'Cotonou', Argentina: 'Mar del Plata', Portugal: 'Lisbon' };
  const countries = COUNTRIES.map((c) => ({ ...c, city: CITY_OVERRIDE[c.country] || c.city }));
  const knownDead = fs.existsSync(FAILED_FILE) ? new Set(JSON.parse(fs.readFileSync(FAILED_FILE, 'utf8'))) : new Set();
  for (const cn of Object.keys(CITY_OVERRIDE)) for (const k of [...knownDead]) if (k.startsWith(cn + '->')) knownDead.delete(k);

  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 5000');
  const users = db.prepare('SELECT data FROM users').all().map((r) => JSON.parse(r.data));
  const msgs = db.prepare('SELECT data FROM messages').all().map((r) => JSON.parse(r.data));
  const seqMsg = Number((db.prepare("SELECT value FROM meta WHERE key='seq.message'").get() || {}).value || 0);
  let nextMsg = Math.max(seqMsg, ...msgs.map((m) => m.id || 0));

  const count = new Map();
  for (const m of msgs) count.set(m.authorId, (count.get(m.authorId) || 0) + 1);
  const empty = users.filter((u) => !count.get(u.id));
  console.log(`[topup] ${empty.length} accounts with no sent bottles`);

  const GENERIC = ['Poland', 'Portugal', 'Brazil', 'United States', 'Japan', 'South Africa', 'India', 'Australia', 'Norway', 'Kenya', 'Canada', 'Chile'];
  const made = [];
  const cityFixes = new Map();
  let skipped = 0;

  for (const me of empty) {
    const idx = countries.findIndex((c) => c.country === (me.country || ''));
    const fromCountry = me.country || '';
    const fromCity = me.city || '';
    let candidates;
    if (idx >= 0) {
      const partners = PARTNER_OFFSETS.map((off) => countries[(idx + off) % countries.length]).filter((p) => p.country !== fromCountry);
      const near = countries.filter((x) => x.country !== fromCountry && !partners.some((p) => p.country === x.country))
        .map((x) => ({ x, d: geo.haversine(countries[idx], x) })).sort((a, b) => a.d - b.d).slice(0, 25).map((o) => o.x);
      candidates = partners.concat(near);
    } else {
      candidates = GENERIC.map((cn) => countries.find((c) => c.country === cn)).filter(Boolean);
    }

    // A member whose own city sits in an enclosed estuary (Porto, Buenos Aires,
    // New York) has no open water to launch from. Their country's real maritime
    // port is tried next, and the account's city is set to it so the profile and
    // the voyage agree.
    const cityTries = [fromCity, CITY_OVERRIDE[fromCountry]].filter(Boolean);
    if (!cityTries.length) cityTries.push('');

    TYPES.forEach((type, tIdx) => {
      let voyage = null, toC = null;
      let usedCity = fromCity;
      for (const tryCity of cityTries) {
        for (let attempt = 0; attempt < candidates.length && !voyage; attempt++) {
          const cand = candidates[(tIdx + attempt) % candidates.length];
          if (knownDead.has((fromCountry || '?') + '->' + cand.country)) continue;
          const v = drift.makeVoyage({
            fromCity: tryCity, fromCountry, toCity: cand.city, toCountry: cand.country,
            seed: 'world:topup:' + me.id + ':' + type, now,
          });
          if (drift.hasSeaRoute(v.from, v.to)) { voyage = v; toC = cand; usedCity = tryCity; }
        }
        if (voyage) break;
      }
      if (!voyage) { skipped++; return; }
      if (usedCity && usedCity !== fromCity) cityFixes.set(me.id, usedCity);

      const id = ++nextMsg;
      const floatMs = (voyage.floatMinutes || 4320) * 60000;
      const drifting = tIdx % 2 === 0;
      let thrownAt, availableAt, washedAt;
      if (drifting) {
        thrownAt = now - Math.round(floatMs * (0.12 + rand('td' + id) * 0.7));
        availableAt = thrownAt + floatMs;
        washedAt = null;
      } else {
        thrownAt = now - Math.round(floatMs * (1.1 + rand('tw' + id) * 1.6));
        availableAt = thrownAt + floatMs;
        washedAt = Math.min(now - 600000, availableAt + Math.round(600000 + rand('tv' + id) * 5400000));
      }
      const destUsers = users.filter((u) => u.id !== me.id && shore.sameShore({ drift: voyage }, u));
      const assignedTo = destUsers.length ? destUsers[Math.floor(rand('ta' + id) * destUsers.length)].id : null;
      const text = TEXTS[type][Math.floor(rand('tt' + id) * TEXTS[type].length)]
        .replace('{city}', usedCity || fromCountry || 'somewhere').replace('{country}', fromCountry || 'somewhere');

      made.push({
        id, type,
        text: encryptText(text),
        authorId: me.id,
        authorName: 'anonymous',
        authorCity: usedCity,
        authorCountry: fromCountry,
        createdAt: iso(thrownAt),
        deliveredTo: [],
        drift: { ...voyage, thrownAt: iso(thrownAt), availableAt: iso(availableAt), shore: shore.shoreKey(toC.country, toC.city) },
        washedAt: washedAt ? iso(washedAt) : null,
        readBy: {}, read: false, openMessage: false,
        assignedTo,
        assignedAt: iso(thrownAt),
        rotationCount: 0,
        triedShoreMembers: assignedTo ? [assignedTo] : [],
        unclaimed: !assignedTo,
        isTest: true,
      });
    });
  }

  db.exec('BEGIN');
  try {
    const ins = db.prepare('INSERT INTO messages (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data');
    for (const m of made) ins.run(m.id, JSON.stringify(m));
    const updUser = db.prepare('UPDATE users SET data = ? WHERE id = ?');
    for (const [uid, city] of cityFixes) {
      const u = users.find((x) => x.id === uid);
      if (!u) continue;
      u.city = city;
      updUser.run(JSON.stringify(u), uid);
    }
    const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    setMeta.run('seq.message', String(nextMsg));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  console.log(`[topup] wrote ${made.length} bottles for ${new Set(made.map((m) => m.authorId)).size} accounts, skipped ${skipped}`);
  db.close();
}

/* ---------------------------------------------------------------- verify */
function cmdVerify() {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const users = db.prepare('SELECT data FROM users').all().map((r) => JSON.parse(r.data));
  const msgs = db.prepare('SELECT data FROM messages').all().map((r) => JSON.parse(r.data));
  const outside = db.prepare('SELECT COUNT(*) n FROM outside').get().n;
  const testUsers = users.filter((u) => u.isTest);
  const byCountry = new Map();
  for (const u of testUsers) byCountry.set(u.country, (byCountry.get(u.country) || 0) + 1);
  const bad = [...byCountry.entries()].filter(([, n]) => n !== 2);
  const types = {};
  for (const m of msgs) types[m.type] = (types[m.type] || 0) + 1;
  const authors = new Set(msgs.map((m) => m.authorId));
  const minPerAuthor = Math.min(...[...authors].map((a) => msgs.filter((m) => m.authorId === a).length));
  const maxPerAuthor = Math.max(...[...authors].map((a) => msgs.filter((m) => m.authorId === a).length));
  console.log('users total          ', users.length, '(test ' + testUsers.length + ', countries ' + byCountry.size + ')');
  console.log('countries not 2      ', bad.length, bad.slice(0, 5));
  console.log('messages             ', msgs.length, 'outside', outside);
  console.log('types                ', JSON.stringify(types));
  console.log('bottles per author   ', minPerAuthor + '..' + maxPerAuthor, 'authors', authors.size);
  console.log('encrypted            ', msgs.filter((m) => String(m.text).startsWith('enc:v1:')).length + '/' + msgs.length);
  console.log('with a sea route     ', msgs.filter((m) => m.drift && m.drift.from && m.drift.to).length);
  const stages = {};
  for (const m of msgs) {
    const s = drift.statusOf(m, Date.now()).stage;
    stages[s] = (stages[s] || 0) + 1;
  }
  console.log('stages               ', JSON.stringify(stages));
  db.close();
}

/* ------------------------------------------------------- failure manifest */
function cmdFailures(argv) {
  const logPath = (argv.find((a) => a.startsWith('--log=')) || '').split('=')[1] || '/tmp/world-routes.log';
  const text = fs.readFileSync(logPath, 'utf8');
  const set = new Set();
  for (const line of text.split('\n')) {
    const m = line.match(/NO ROUTE (.+?)->(.+?)\s*$/);
    if (m) set.add(m[1] + '->' + m[2]);
  }
  fs.writeFileSync(FAILED_FILE, JSON.stringify([...set].sort(), null, 0));
  console.log(`[failures] ${set.size} dead pairs recorded to ${path.basename(FAILED_FILE)}`);
}

/* ------------------------------------------------------------------ main */
const [mode, ...rest] = process.argv.slice(2);
if (mode === 'plan') {
  const pairs = pairList();
  console.log(`${COUNTRIES.length} countries, ${pairs.length} destination pairs, ${COUNTRIES.length * 2} accounts, ${COUNTRIES.length * 2 * TYPES.length} bottles`);
  console.log(pairs.slice(0, 6).map((p) => p.key).join('\n'));
} else if (mode === 'routes') cmdRoutes(rest);
else if (mode === 'routes-shard') cmdRoutesShard(rest);
else if (mode === 'merge') mergeShards();
else if (mode === 'failures') cmdFailures(rest);
else if (mode === 'seed') cmdSeed(rest);
else if (mode === 'topup') cmdTopup(rest);
else if (mode === 'verify') cmdVerify();
else console.log('mode: plan | routes | seed --yes | verify');

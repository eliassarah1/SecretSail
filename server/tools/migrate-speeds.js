'use strict';
/**
 * One-shot migration: put every stored voyage back on honest footing.
 *
 * The old model picked a random 2h–3d duration and stretched whatever distance
 * it had across it, while the UI printed a fixed 900 km/day. So a 20,000 km
 * voyage "at 900 km/day" was really moving ~10,000 km/day. Two columns lied:
 * the duration (too short) and the advertised speed (too small), and they did
 * not agree with each other or with the dot's movement.
 *
 * This rewrites each stored voyage so all three agree:
 *   duration  = route-km / (base speed × per-bottle factor)   [honest time]
 *   kmPerDay  = route-km / duration                            [honest speed]
 *
 * `thrownAt` is preserved (the bottle really was thrown when it was thrown).
 * `availableAt` moves to thrownAt + the honest duration. A bottle whose honest
 * arrival is still in the future is genuinely still AT SEA — so its stage is
 * recomputed by the live code and it will show as drifting, which is correct,
 * not a regression. Delivered bottles (already read) keep their read stamps.
 *
 * Usage: node tools/migrate-speeds.js [--dry]
 */

const fs = require('fs');
const path = require('path');
const { seaRoute } = require('../searoute');
const { haversine } = require('../geo');

const DRY = process.argv.includes('--dry');
const BASE_SPEED = Number(process.env.DRIFT_SPEED_KM_DAY || 600);  // km/day
const MIN_MIN = 720;        // 12 h floor
const MAX_MIN = 129600;     // 90 d ceiling

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const msgs = db.messages || [];

function routeKm(from, to) {
  const route = seaRoute(from, to);
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) total += haversine(route[i], route[i + 1]);
  return total;
}

// A stable per-bottle factor (0.6..1.4) from the message id, so the same
// bottle always gets the same speed and a re-run is idempotent.
function factorFor(id) {
  const u = ((id * 2654435761) >>> 0) % 1000 / 1000;
  return 0.6 + u * 0.8;
}

let changed = 0, skipped = 0;
const rows = [];

for (const m of msgs) {
  const v = m.drift;
  if (!v || !v.from || !v.to) { skipped++; continue; }
  const thrown = Date.parse(v.thrownAt);
  if (!Number.isFinite(thrown)) { skipped++; continue; }

  const km = routeKm(v.from, v.to);
  const speed = BASE_SPEED * factorFor(m.id);
  let minutes = Math.round((km / Math.max(1, speed)) * 1440);
  minutes = Math.max(MIN_MIN, Math.min(minutes, MAX_MIN));

  const oldDays = (Date.parse(v.availableAt) - thrown) / 86400000;
  const newDays = minutes / 1440;
  const honestSpeed = Math.round(km / (minutes / 1440));

  rows.push({ id: m.id, route: `${v.fromCountry || '?'}->${v.toCountry || '?'}`,
              km: Math.round(km), oldDays: +oldDays.toFixed(1), newDays: +newDays.toFixed(1),
              speed: honestSpeed });

  if (!DRY) {
    v.availableAt = new Date(thrown + minutes * 60000).toISOString();
    v.floatMinutes = minutes;
    v.kmPerDay = honestSpeed;
  }
  changed++;
}

console.log(`messages: ${msgs.length} | rewritten: ${changed} | skipped(no drift): ${skipped}`);
for (const r of rows) {
  console.log(`  id${String(r.id).padEnd(3)} ${r.route.padEnd(22)} ${String(r.km).padStart(6)}km  ${String(r.oldDays).padStart(5)}d -> ${String(r.newDays).padStart(5)}d  @${r.speed} km/day`);
}

if (DRY) {
  console.log('\nDRY RUN — db.json not written.');
} else if (changed) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '').replace(/-/g, '').slice(0, 15);
  const bak = `${DB_FILE}.pre-speed-${stamp}`;
  fs.copyFileSync(DB_FILE, bak);
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  console.log(`\nBacked up -> ${path.basename(bak)}`);
  console.log(`Wrote ${DB_FILE}`);
}

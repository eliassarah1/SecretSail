'use strict';
/**
 * One-shot migration: snap the endpoints of every stored voyage to a coast.
 *
 * Before the coast fix, makeVoyage stored the raw INLAND endpoints — a city
 * lookup or a country centroid. Those are what the "your bottles" tab reads,
 * so older bottles still drew over land even after the sea-tab fix. This walks
 * every stored voyage and resolves from/to to real coastal points, using the
 * same deterministic functions the live code now uses. Nothing else changes:
 * timestamps, distances are recomputed downstream, the route is untouched.
 *
 * Usage:
 *   node tools/migrate-coasts.js [--dry]
 *
 * It edits server/data/db.json in place, after writing a timestamped backup
 * beside it. Safe to re-run: already-coastal endpoints resolve to themselves.
 */

const fs = require('fs');
const path = require('path');
const { launchPoint, shorePoint, isLand } = require('../coast');

const DRY = process.argv.includes('--dry');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const msgs = db.messages || [];

let changed = 0, skipped = 0, alreadyOk = 0;
const changes = [];

for (const m of msgs) {
  const v = m.drift;
  if (!v || !v.from || !v.to) { skipped++; continue; }

  const seed = (v.from && v.from.name) || m.id;
  const fromSea = launchPoint(v.from.lat, v.from.lon, seed + ':from');
  const toSea = shorePoint(v.to.lat, v.to.lon, seed + ':to');

  const fromMoved = fromSea.lat !== v.from.lat || fromSea.lon !== v.from.lon;
  const toMoved = toSea.lat !== v.to.lat || toSea.lon !== v.to.lon;

  if (!fromMoved && !toMoved) { alreadyOk++; continue; }

  changes.push({
    id: m.id,
    from: `${v.from.lat},${v.from.lon} -> ${fromSea.lat},${fromSea.lon}`,
    to: `${v.to.lat},${v.to.lon} -> ${toSea.lat},${toSea.lon}`,
    fromLand: isLand(v.from.lat, v.from.lon),
    toLand: isLand(v.to.lat, v.to.lon),
  });

  if (!DRY) {
    v.from = { ...v.from, lat: fromSea.lat, lon: fromSea.lon };
    v.to = { ...v.to, lat: toSea.lat, lon: toSea.lon };
  }
  changed++;
}

console.log(`messages: ${msgs.length} | changed: ${changed} | already coastal: ${alreadyOk} | no drift: ${skipped}`);
for (const c of changes) {
  console.log(`  id${c.id}  from ${c.from}${c.fromLand ? ' [was LAND]' : ''}  to ${c.to}${c.toLand ? ' [was LAND]' : ''}`);
}

if (DRY) {
  console.log('\\nDRY RUN — db.json not written.');
} else if (changed) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '').replace(/-/g, '').slice(0, 15);
  const bak = `${DB_FILE}.pre-coast-${stamp}`;
  fs.copyFileSync(DB_FILE, bak);
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  console.log(`\nBacked up -> ${path.basename(bak)}`);
  console.log(`Wrote ${DB_FILE}`);
} else {
  console.log('\\nNothing to do — all voyages already coastal.');
}

'use strict';
/**
 * One-shot reconciliation: make each voyage's STORED STATE agree with its
 * honest timeline.
 *
 * The speed migration lengthened every voyage's duration to match the real
 * distance (a 19,000 km route now takes weeks, not two days). But bottles that
 * had already been flagged "washed ashore" / "unclaimed" under the old short
 * timers were left with an arrival stamp from BEFORE their new honest arrival
 * time — so a bottle reads "waiting on a shore" while it is visibly still
 * mid-ocean. That is the same class of lie as the speed bug, one layer up.
 *
 * Rule, applied per bottle:
 *   - If the honest availableAt is still in the FUTURE, the bottle is genuinely
 *     still AT SEA. Any premature washedAt / unclaimed / delivered / read flag
 *     is cleared, so the timeline is self-consistent.
 *   - If it was genuinely READ (readAt set — a human opened it), that is a real
 *     event and is kept; only the geographic claim is corrected downstream.
 *
 * Usage: node tools/migrate-reconcile.js [--dry]
 */

const fs = require('fs');
const path = require('path');

const DRY = process.argv.includes('--dry');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const msgs = db.messages || [];
const now = Date.now();

let fixed = 0, keptRead = 0, ok = 0;
const rows = [];

for (const m of msgs) {
  const v = m.drift;
  if (!v || !v.from || !v.to) continue;
  const avail = Date.parse(v.availableAt);
  if (!Number.isFinite(avail)) continue;

  const atSea = avail > now;                 // honest timeline: still sailing?
  if (!atSea) { ok++; continue; }

  const wasRead = !!(m.readBy && Object.keys(m.readBy).length) || !!m.readAt;
  const hadFlags = m.washedAt || m.deliveredAt || m.unclaimed ||
                   (Array.isArray(m.deliveredTo) && m.deliveredTo.length);

  if (!hadFlags) { ok++; continue; }

  if (wasRead) {
    // A real read happened. Keep the read, but the bottle has not geographically
    // arrived; leave its state to the live stage code rather than forcing it.
    keptRead++;
    continue;
  }

  rows.push({ id: m.id, route: `${v.fromCountry || '?'}->${v.toCountry || '?'}`,
              availIn: Math.round((avail - now) / 86400000) + 'd' });
  if (!DRY) {
    m.washedAt = null;
    m.deliveredAt = null;
    m.deliveredTo = [];
    m.unclaimed = false;
    m.assignedTo = null;
    m.rehandAt = null;
  }
  fixed++;
}

console.log(`messages: ${msgs.length} | reconciled (cleared premature arrival): ${fixed} | kept real reads: ${keptRead} | untouched: ${ok}`);
for (const r of rows) console.log(`  id${r.id} ${r.route.padEnd(22)} honestly arrives in ${r.availIn} -> now drifting`);

if (DRY) {
  console.log('\nDRY RUN — db.json not written.');
} else if (fixed) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '').replace(/-/g, '').slice(0, 15);
  const bak = `${DB_FILE}.pre-reconcile-${stamp}`;
  fs.copyFileSync(DB_FILE, bak);
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  console.log(`\nBacked up -> ${path.basename(bak)}`);
  console.log(`Wrote ${DB_FILE}`);
}

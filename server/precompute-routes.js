'use strict';
/**
 * Offline route precompute.
 *
 * Runs the FINE (0.05 degree) water-only path search for every route the app
 * actually has, and writes the results to a cache file the server loads at
 * start-up. This is the "B" half of the trail fix: the fine search gives
 * pixel-accurate water-only routes, but it is far too slow to run on a live
 * request (a trans-Pacific route can take tens of seconds and would block the
 * single-threaded server for everyone). Running it once, offline, gives the
 * same routes for zero live cost.
 *
 * The live server then:
 *   1. serves the precomputed route for any pair in the cache;
 *   2. falls back to a coarse search for a pair that is not cached (a bottle
 *      thrown after the last precompute), accepting an angular line rather than
 *      a stall;
 *   3. optionally warms the cache for new pairs in the background.
 *
 * Usage:
 *   node server/precompute-routes.js            # all pairs in the DB
 *   node server/precompute-routes.js --merge    # keep existing cache entries
 *
 * The output is { "<key>": [[lat,lon], ...], ... } keyed the same way the
 * run-time cache keys a route, so a lookup is an exact string match.
 */
const fs = require('fs');
const path = require('path');
const { maskSeaPath, routeKey } = require('./searoute');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const OUT_FILE = path.join(DATA_DIR, 'sea-routes.json');

function main() {
  const args = new Set(process.argv.slice(2));
  const merge = args.has('--merge');

  if (!fs.existsSync(DB_FILE)) {
    console.error('no db at', DB_FILE);
    process.exit(1);
  }
  const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));

  // Collect the unique from/to pairs, preserving the first name we see so the
  // log is readable.
  const pairs = new Map();
  for (const m of db.messages || []) {
    const d = m.drift;
    if (!d || !d.from || !d.to) continue;
    const key = routeKey(d.from, d.to);
    if (!pairs.has(key)) pairs.set(key, { from: d.from, to: d.to });
  }

  let cache = {};
  if (merge && fs.existsSync(OUT_FILE)) {
    try { cache = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')); } catch (e) { cache = {}; }
  }

  const list = [...pairs.entries()];
  console.log(`precomputing ${list.length} unique routes (${Object.keys(cache).length} already cached)`);

  const t0 = Date.now();
  let done = 0, ok = 0, fail = 0, slowest = 0;
  for (const [key, { from, to }] of list) {
    if (merge && cache[key]) { done++; continue; }
    const t = Date.now();
    const route = maskSeaPath(from, to, 0.05);
    const ms = Date.now() - t;
    if (ms > slowest) slowest = ms;
    done++;
    if (route && route.length >= 2) {
      ok++;
      cache[key] = route.map((p) => [p.lat, p.lon]);
    } else {
      fail++;
      console.log(`  NO PATH  ${from.name || '?'} -> ${to.name || '?'}  (${ms}ms)`);
    }
    if (done % 5 === 0 || ms > 3000) {
      console.log(`  ${done}/${list.length}  ${from.name || '?'} -> ${to.name || '?'}  ${route ? route.length + ' pts' : 'NONE'}  ${ms}ms`);
    }
  }

  // Write atomically so a crash mid-write cannot leave a truncated cache.
  const tmp = OUT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cache));
  fs.renameSync(tmp, OUT_FILE);

  const kb = (fs.statSync(OUT_FILE).size / 1024).toFixed(0);
  console.log(`done: ${ok} routes cached, ${fail} with no water path`);
  console.log(`slowest single route: ${slowest}ms; total ${Date.now() - t0}ms`);
  console.log(`wrote ${OUT_FILE} (${kb} KB)`);
}

if (require.main === module) main();

module.exports = { main };

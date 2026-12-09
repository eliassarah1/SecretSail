'use strict';
/**
 * Coast geometry helpers.
 *
 * The voyage model aims a bottle at real places. Those places — cities and
 * country centroids — sit INLAND (Warsaw, Erfurt, Osaka). A bottle thrown
 * "from Poland" must not be drawn in the middle of Poland, and one headed for
 * Germany must not wash up in Erfurt. Both ends of a voyage have to become
 * genuine COASTAL points: a harbour it is thrown from, a shore it arrives on.
 *
 * This module resolves an inland point to the nearest point at sea, using the
 * real Natural Earth land mask. Everything here is offline and deterministic:
 * the same inland point always resolves to the same coastal point, so a stored
 * voyage never jitters between requests.
 */

const { isLand } = require('./landmass');

const rad = (d) => (d * Math.PI) / 180;

/**
 * Walk out from an inland point and return the first WATER cell found.
 *
 * Searches in rings of increasing radius (in degrees, corrected for longitude
 * compression at high latitude). Among all water points in the first ring that
 * contains any, it picks the one closest to the start so the coast it lands on
 * is the genuinely nearest coast — not just whichever direction happens first.
 *
 * `inset` pushes the result a little further out to sea once water is found, so
 * the point sits clearly in water rather than on a shoreline cell. Use inset 0
 * to sit right ON the coast (for a bottle washing ashore).
 *
 * Returns { lat, lon } — or null if no water within `maxDeg`.
 */
function nearestSea(lat, lon, { inset = 0, maxDeg = 30, latMax = 66, latMin = -60 } = {}) {
  if (!isLand(lat, lon)) return { lat: +lat.toFixed(4), lon: +lon.toFixed(4) };

  const STEP = 0.25;                 // one mask cell
  const maxSteps = Math.ceil(maxDeg / STEP);
  const lonScale = Math.max(0.15, Math.cos(rad(lat)));

  // 24 compass directions — fine enough that the nearest coast is found in
  // roughly the right bearing, not just one of eight.
  const dirs = [];
  const NDIR = 24;
  for (let i = 0; i < NDIR; i++) {
    const a = (i * 2 * Math.PI) / NDIR;
    dirs.push([Math.sin(a), Math.cos(a)]);
  }

  for (let ring = 1; ring <= maxSteps; ring++) {
    const d = ring * STEP;
    let best = null;
    for (const [uLat, uLon] of dirs) {
      const nLat = lat + uLat * d;
      const nLon = lon + (uLon * d) / lonScale;
      if (nLat > latMax || nLat < latMin) continue;   // stay clear of polar seas
      if (nLon < -180 || nLon > 180) continue;
      if (isLand(nLat, nLon)) continue;
      const move = Math.hypot(nLat - lat, (nLon - lon) * lonScale);
      if (!best || move < best.move) best = { nLat, nLon, uLat, uLon, move };
    }
    if (best) {
      if (!inset) return { lat: +best.nLat.toFixed(4), lon: +best.nLon.toFixed(4) };
      // Walk further along the same bearing until we have been in CONTINUOUS
      // water for at least `inset` degrees. A single water cell next to another
      // island (Japan's Inland Sea, the Aegean) is not enough — we need real
      // open water, or the pin snaps back onto a neighbouring shore.
      const needSteps = Math.max(1, Math.round(inset / STEP));
      const extra = Math.ceil(inset / STEP) + 12;   // room to clear island chains
      let run = 0;
      let oLat = best.nLat, oLon = best.nLon;
      for (let k = 1; k <= extra; k++) {
        const tLat = best.nLat + best.uLat * STEP * k;
        const tLon = best.nLon + (best.uLon * STEP * k) / lonScale;
        if (tLat > latMax || tLat < latMin) break;
        if (isLand(tLat, tLon)) { run = 0; continue; }
        run++;
        oLat = tLat; oLon = tLon;
        if (run >= needSteps) break;
      }
      // Round to 4dp (the API's published precision), then VERIFY the rounded
      // value is still water. The mask is a grid, so a raw point can be water
      // while its 4dp rounding lands in the next cell as land. Keep nudging
      // along the bearing until the rounded value is genuinely at sea.
      let rLat = +oLat.toFixed(4);
      let rLon = +oLon.toFixed(4);
      for (let guard = 0; guard < 24 && isLand(rLat, rLon); guard++) {
        oLat += best.uLat * STEP;
        oLon += (best.uLon * STEP) / lonScale;
        if (oLat > latMax || oLat < latMin) break;
        rLat = +oLat.toFixed(4);
        rLon = +oLon.toFixed(4);
      }
      return { lat: rLat, lon: rLon };
    }
  }
  return null;
}

/**
 * The harbour a bottle is thrown FROM. It must sit in open water just off the
 * thrower's coast — a bottle is launched into the sea, not from a city square.
 * Falls back to a deterministic mid-ocean point if no coast is reachable.
 */
const { oceanFallback } = require('./cities');

function launchPoint(lat, lon, seed) {
  const sea = nearestSea(lat, lon, { inset: 0.6, maxDeg: 25 });
  if (sea) return sea;
  const f = oceanFallback('launch:' + (seed || lat + ',' + lon));
  return { lat: +f.lat.toFixed(4), lon: +f.lon.toFixed(4) };
}

/**
 * The shore a bottle ARRIVES on. It should sit right at the coastline — the
 * edge of the destination's land, touching the sea it came in on — because a
 * bottle "waiting on a shore" is beached, not floating miles offshore.
 * Use a tiny inset so it is unambiguously in water at world zoom.
 */
function shorePoint(lat, lon, seed) {
  const sea = nearestSea(lat, lon, { inset: 0.35, maxDeg: 25 });
  if (sea) return sea;
  const f = oceanFallback('shore:' + (seed || lat + ',' + lon));
  return { lat: +f.lat.toFixed(4), lon: +f.lon.toFixed(4) };
}

module.exports = { isLand, nearestSea, launchPoint, shorePoint };

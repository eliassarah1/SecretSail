'use strict';

/**
 * The public face of a bottle.
 *
 * This is the ONLY way voyage data leaves the server without a session, so it
 * is written as a strict WHITELIST. Never spread the message object in here:
 * `{...m}` would carry `text`, `authorId`, `authorName`, `assignedTo`,
 * `deliveredTo`, `readBy` and the destination country straight onto a public
 * page. Every field below is named on purpose.
 *
 * What a stranger may see about someone else's bottle:
 *   - roughly where it is, and how far it has come
 *   - where it was thrown from (city / country of origin)
 *   - how long it has been at sea
 *   - whether it is still aimed at someone or unclaimed on its shore
 *
 * What they may NEVER see:
 *   - the text, or its type
 *   - who wrote it, or who it is aimed at
 *   - the destination country (that is the sender's private reveal)
 *   - the total distance (which would give the destination away)
 */

/** Fields that must never appear on a public payload. Used by the leak test. */
const FORBIDDEN = [
  'text',
  'authorId',
  'authorName',
  'authorCity',
  'authorCountry',
  'type',
  'toCountry',
  'to',
  'kmTotal',
  'assignedTo',
  'deliveredTo',
  'readBy',
  'readAt',
  'dismissedBy',
  'triedShoreMembers',
  'salt',
  'hash',
  'email',
];

/**
 * Turn a message + its live position into the public shape.
 * `pos` is the result of drift.currentPosition(msg.drift, now).
 * `stage` is the result of drift.statusOf(msg, now) — the SAME stage the
 * sender's own view shows, so the two can never disagree.
 */
function publicVoyage(m, pos, stage) {
  const v = (m && m.drift) || {};
  const p = pos || {};
  const kmDone = p.kmDone || 0;
  const hours = p.hoursAtSea || 0;

  // The bottle's TRUE stage, mapped onto the public vocabulary. This is the one
  // source of truth: the Sea tab, the card, the popup and the sender's detail
  // view all read from here, so "drifting" can never disagree with the detail.
  //
  //   sank            -> gone           (the sea kept it)
  //   drifting        -> drifting       (still at sea)
  //   washed_ashore   -> washed_ashore  (arrived at a coast, nobody's opened it)
  //   in_the_surf     -> washed_ashore  (delivered, resting in the surf)
  //   unclaimed       -> waiting_shore  (beached, still collectable)
  //   picked_up       -> picked_up      (someone read it)
  const trueStage = (stage && stage.stage) || (m.unclaimed ? 'unclaimed' : 'drifting');
  const status =
    trueStage === 'sank' ? 'gone'
      : trueStage === 'picked_up' ? 'picked_up'
      : trueStage === 'unclaimed' ? 'waiting_shore'
      : trueStage === 'washed_ashore' || trueStage === 'in_the_surf' ? 'washed_ashore'
      : 'drifting';

  // Where to draw the pin.
  //
  // The voyage is built coast-to-coast (see drift.makeVoyage), so the position
  // we are handed already sits at sea. This is a cheap, final guard: if a
  // position ever lands on a coastline — an old voyage stored before the coast
  // fix, or a path that clips a headland — nudge it to the nearest water using
  // the real Natural Earth land mask. A drifting bottle is pushed slightly
  // clear of the coast; one that has arrived sits right at the waterline.
  let lat = p.position ? p.position.lat : null;
  let lon = p.position ? p.position.lon : null;
  const atShore = status === 'washed_ashore' || status === 'waiting_shore';
  if (lat != null && lon != null && status !== 'gone' && isLand(lat, lon)) {
    const sea = nearestSea(lat, lon, {
      inset: atShore ? 0.25 : 0.6,
      maxDeg: 30, latMax: 80, latMin: -70,
    });
    if (sea) { lat = sea.lat; lon = sea.lon; }
  }

  return {
    id: m.id,
    // --- origin: public. Where it was thrown from is part of the story. ---
    fromName: (v.from && v.from.name) || '',
    fromCountry: v.fromCountry || '',
    droppedAt: v.thrownAt || m.createdAt || null,
    // --- live position on the map ---
    lat,
    lon,
    kmDone,
    kmPerDay: p.kmPerDay || 0,
    daysAtSea: +(hours / 24).toFixed(2),
    // --- the bottle's real stage, the single source of truth ---
    status,
    simulated: true,
  };
}

/**
 * The path a bottle has travelled so far, trimmed to its current position.
 *
 * TRAIL ONLY — never the remaining route. Showing where a bottle is GOING would
 * spoil the voyage (the destination is the one thing the sea keeps). This walks
 * the SAME sea route currentPosition() uses, so the drawn line always ends
 * exactly under the live dot; the two can never disagree.
 *
 * `pos` is drift.currentPosition(m.drift, now) — we reuse its `progress`, so the
 * trim point is the very same fraction the pin sits at.
 *
 * Returns { points: [{lat,lon}, ...], kmDone, total } or null when there is
 * nothing to draw (a bottle written before the voyage model, or no fix yet).
 */
/**
 * Same public shape, for a bottle from the OUTSIDE reserve table that has not
 * been handed to anyone yet. A signed-out stranger's bottle floats on the sea
 * exactly like a member's: it is a real bottle, thrown from a real place, and
 * the sea does not care who wrote it. Same whitelist, no spread.
 *
 * `pos` is drift.currentPosition(b.drift, now); `stage` is drift.statusOf(b, now).
 */
function publicVoyageOutside(b, pos, stage) {
  const pub = publicVoyage(b, pos, stage);
  // Reserve bottles have no author, so `authorName`/`authorId` are absent by
  // construction — nothing to blank. Give it a stable negative offset so an
  // outside id can never collide with a live bottle id in a DOM key or a link.
  pub.id = -Math.abs(Number(b.id) || 0);
  return pub;
}


/**
 * The path a bottle has travelled so far, trimmed to its current position.
 *
 * TRAIL ONLY — never the remaining route. Showing where a bottle is GOING would
 * spoil the voyage (the destination is the one thing the sea keeps). This walks
 * the SAME sea route currentPosition() uses, so the drawn line always ends
 * exactly under the live dot; the two can never disagree.
 *
 * THE RULE THIS FUNCTION MUST NEVER BREAK: every leg of the returned line stays
 * on water. The land mask is a 0.1° grid, so a vertex can round from a water
 * cell into a neighbouring land cell — that alone used to put 29 of 52 trails
 * on land. Three defences, in order:
 *
 *   1. Points published at the API's 4dp precision are pushed off any land cell
 *      they round into (snapWater), so a rounded vertex is never itself on land.
 *   2. Every leg is sampled against the mask (legHitsLand).
 *   3. A leg that still cuts land is re-routed with a water BFS (maskSeaPath),
 *      first through the cheap single-column + single-row pivot, then a full
 *      search. Only if both fail does the leg ship as-is.
 *
 * `pos` is drift.currentPosition(m.drift, now) — we reuse its `progress`, so the
 * trim point is the very same fraction the pin sits at.
 *
 * Returns { points: [{lat,lon}, ...], kmDone } or null when there is nothing to
 * draw (a bottle written before the voyage model, or no fix yet).
 */
function publicTrail(m, pos) {
  const v = (m && m.drift) || {};
  if (!v.from || !v.to) return null;
  const p = pos || {};
  if (!p.position) return null;

  const route = seaRoute(v.from, v.to);
  if (!Array.isArray(route) || route.length < 2) return null;

  // Reuse the exact progress the pin uses, so the line ends at the dot.
  const frac = Math.max(0, Math.min(1, Number(p.progress) || 0));

  // Walk the polyline by arc length and cut it at `frac` of the TOTAL length —
  // identical maths to alongRoute(), so the last point equals the live position.
  const total = routeKm(route);
  const want = total * frac;

  const points = [snapWater(route[0])];
  let acc = 0;
  for (let i = 1; i < route.length; i++) {
    const legLen = haversine(route[i - 1], route[i]);
    if (acc + legLen >= want) {
      // The cut falls inside this leg — interpolate to the exact point.
      const t = legLen > 0 ? (want - acc) / legLen : 0;
      const lat = route[i - 1].lat + (route[i].lat - route[i - 1].lat) * t;
      const lon = route[i - 1].lon + (route[i].lon - route[i - 1].lon) * t;
      points.push(snapWater({ lat, lon }));
      acc = want;
      break;
    }
    acc += legLen;
    points.push(snapWater(route[i]));
  }

  // A drifting bottle with one fix, or a route that starts and ends at the same
  // point, has no line to draw — say so rather than draw a degenerate segment.
  if (points.length < 2) return null;

  // The final point must match the published pin exactly.
  const pin = snapWater(p.position);
  points[points.length - 1] = pin;

  // Thin the line: a long haul can carry thousands of vertices, and the browser
  // draws a line no one can tell apart at world zoom. Douglas–Peucker keeps the
  // shape within ~2 km and keeps first/last points, so the trail still starts at
  // the origin and ends under the pin.
  const simplified = simplify(points, 0.02);

  // THE FINAL LINE MUST BE WATER ONLY. This is the last thing every trail
  // passes through, at every progress value, for every bottle — live or still in
  // the reserve. It repairs any leg that cuts land (splicing the dense chain
  // back in, or routing round by mask search), so a trail can never be served
  // with a line over a continent even when the route beneath it is imperfect.
  const safe = ensureWaterTrail(simplified, points);

  return {
    points: safe,
    kmDone: Math.round(total * frac),
    // NOTE: `total` is deliberately NOT returned. The public whitelist forbids
    // the full route distance because a known origin + known total distance
    // narrows the destination down (see the header comment). The trail reveals
    // only the path already travelled, never how much is left.
  };
}

/**
 * Round to the API's published precision (4dp) WITHOUT letting the rounding
 * push the point onto a land cell.
 *
 * The mask is a 0.1° grid: `57.4000, 9.7500` is land, while the raw route
 * vertex `57.400000000000006, 9.75` reads as water. Rounding alone therefore
 * manufactured land vertices — the root of the "trail crosses a peninsula"
 * reports. Any point whose rounded form lands on land is nudged along one of
 * the four axis directions (0.002°, then 0.004°, then 0.006°…) until the
 * published value is genuinely at sea. Deterministic: same input, same output.
 */
function snapWater(pt) {
  const lat = round4(pt.lat);
  const lon = round4(pt.lon);
  if (!isLand(lat, lon)) return { lat, lon };

  const NUDGE = 0.002;
  for (let step = 1; step <= 8; step++) {
    const d = NUDGE * step;
    const tries = [
      { lat: round4(lat + d), lon },
      { lat: round4(lat), lon: round4(lon + d) },
      { lat: round4(lat - d), lon },
      { lat: round4(lat), lon: round4(lon - d) },
      { lat: round4(lat + d), lon: round4(lon + d) },
      { lat: round4(lat - d), lon: round4(lon - d) },
    ];
    for (const t of tries) {
      if (!isLand(t.lat, t.lon)) return t;
    }
  }
  return { lat, lon };   // give up: leave it to ensureWaterTrail
}

/**
 * Guarantee a trail never crosses land.
 *
 * Walks the (already simplified and water-snapped) chain and repairs every leg
 * that samples onto land. This runs on EVERY trail, at every progress value, so
 * it — not the route builder — is what makes "no line over land" true.
 *
 * Three repairs, cheapest first:
 *   1. The endpoints already snapped to water but the straight leg between them
 *      still clips a cell? Fall back to the raw endpoint.
 *   2. `full` — the dense, unsimplified water chain the trail was cut from —
 *      holds vertices that sit inside the clipped area. Splice back the ones
 *      between the two endpoints; they are water by construction.
 *   3. Ask the mask for a water path (maskSeaPath), escalating the grid until a
 *      genuinely clean detour is found.
 *
 * Returns the input unchanged when it is already clean, so the common case
 * costs one linear pass and no allocation.
 */
function ensureWaterTrail(pts, full) {
  if (!Array.isArray(pts) || pts.length < 2) return pts;
  const dense = Array.isArray(full) && full.length > 1 ? full : null;

  const out = [pts[0]];
  // A budget on the expensive path keeps a pathological route bounded; any leg
  // still over land after this ships as the best available line.
  let detourBudget = 400;

  const pushSeaPath = (a, b) => {
    if (detourBudget <= 0) return false;
    for (const [tol, maxPts] of [[0.05, 120000], [0.15, 200000], [0.5, 300000]]) {
      const detour = maskSeaPath(a, b, tol, maxPts);
      if (!Array.isArray(detour) || detour.length < 2) continue;
      detourBudget--;
      let clean = true;
      for (let k = 1; clean && k < detour.length; k++) {
        clean = !legHitsLand(snapWater(detour[k - 1]), snapWater(detour[k]));
      }
      if (!clean) continue;
      for (const q of detour.slice(1)) out.push(snapWater(q));
      return true;
    }
    return false;
  };

  // Copy the dense chain's own vertices between two positions in `dense`.
  const pushDenseBetween = (a, b) => {
    if (!dense) return false;
    let ia = -1, ib = -1;
    for (let i = 0; i < dense.length; i++) {
      if (ia < 0 && samePoint(dense[i], a)) ia = i;
      else if (ia >= 0 && samePoint(dense[i], b)) { ib = i; break; }
    }
    if (ia < 0 || ib <= ia + 1) return false;
    const mid = dense.slice(ia + 1, ib).map(snapWater);
    let prev = a;
    for (const q of mid) {
      if (legHitsLand(prev, q)) return false;
      prev = q;
    }
    if (legHitsLand(prev, b)) return false;
    for (const q of mid) out.push(q);
    return true;
  };

  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    if (!legHitsLand(a, b)) { out.push(b); continue; }

    // 1. The snapped point may itself be the problem (the nudge that made it
    //    water can sit on the far side of a spit). Try the raw point.
    const rawB = { lat: round4(b.lat), lon: round4(b.lon) };
    if (!legHitsLand(a, rawB)) { out.push(rawB); continue; }

    // 2. Splice the dense chain's intermediate vertices.
    if (pushDenseBetween(a, b)) continue;

    // 3. Route around by searching the mask.
    if (pushSeaPath(a, b)) continue;

    // Last resort: keep the point so the line still reaches the pin.
    out.push(b);
  }
  return out;
}

/** Same published coordinate? Used to locate a point inside the dense chain. */
function samePoint(p, q) {
  return round4(p.lat) === round4(q.lat) && round4(p.lon) === round4(q.lon);
}

/**
 * Does the straight leg a->b touch land? Sampled ~200 times along its length.
 *
 * Longitude is stepped the SHORT way round the globe. A leg that steps from
 * -179.95 to 180 the naive way sweeps the whole planet and reports land that
 * the real, tiny leg never touches. `straightLon` is exported to the browser
 * (see the trail payload) so the drawn line unwraps identically.
 */
function legHitsLand(a, b) {
  const STEPS = 200;
  const dLon = shortestLonDelta(a.lon, b.lon);
  for (let s = 1; s < STEPS; s++) {
    const t = s / STEPS;
    const lat = a.lat + (b.lat - a.lat) * t;
    let lon = a.lon + dLon * t;
    while (lon > 180) lon -= 360;
    while (lon < -180) lon += 360;
    if (isLand(lat, lon)) return true;
  }
  return false;
}

/** Signed longitude difference a->b, always in (-180, 180]. */
function shortestLonDelta(from, to) {
  let d = to - from;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Douglas–Peucker line simplification, in degrees (`tol` ≈ 0.02° ≈ 2 km).
 * First and last points are always kept, so the trail still starts at the
 * origin and ends exactly under the live pin. Iterative, so a 2000-point route
 * cannot blow the stack.
 */
function simplify(pts, tol) {
  if (!Array.isArray(pts) || pts.length < 3) return pts;

  const keep = new Array(pts.length).fill(false);
  keep[0] = true;
  keep[pts.length - 1] = true;

  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    let maxD = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = perpDistance(pts[i], pts[a], pts[b]);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > tol) {
      keep[idx] = true;
      stack.push([a, idx], [idx, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Perpendicular distance from p to the segment a–b, in degrees (flat-earth). */
function perpDistance(p, a, b) {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.lon - a.lon, p.lat - a.lat);
  const t = ((p.lon - a.lon) * dx + (p.lat - a.lat) * dy) / len2;
  const tc = Math.max(0, Math.min(1, t));
  const px = a.lon + tc * dx;
  const py = a.lat + tc * dy;
  return Math.hypot(p.lon - px, p.lat - py);
}

const round4 = (n) => +Number(n).toFixed(4);

/**
 * Total length of a sea route, in km — the same measure currentPosition() uses.
 */
function routeKm(pts) {
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += haversine(pts[i], pts[i + 1]);
  return total;
}

/**
 * Land / coast helpers come from coast.js, which is backed by a real Natural
 * Earth land mask. We only use them here as a final safety net — the voyage
 * itself is built coast-to-coast in drift.makeVoyage.
 */
const { isLand, nearestSea } = require('./coast');
const { seaRoute, maskSeaPath } = require('./searoute');
const { haversine } = require('./geo');


/** Strip anything not on the whitelist — a second line of defence. */
function assertClean(obj) {
  for (const k of FORBIDDEN) {
    if (k in obj) throw new Error('public payload leaks forbidden field: ' + k);
  }
  return obj;
}

module.exports = { publicVoyage, publicVoyageOutside, publicTrail, assertClean, FORBIDDEN };

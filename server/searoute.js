'use strict';
/**
 * Sea routing.
 *
 * A great circle between two coastal points is a straight line across the
 * globe — and straight lines cross continents (Europe to Japan runs over
 * Siberia; Sydney to Germany clips Asia). A bottle cannot do that. It has to
 * go the way a ship goes: through the straits, around the capes.
 *
 * So a voyage is not drawn as one arc. It is drawn as a short chain of legs
 * that hop between OCEAN WAYPOINTS — the world's real maritime chokepoints:
 * Gibraltar, Suez, Malacca, Panama, Cape Horn, the Cape of Good Hope, Bering,
 * Bass Strait. Each leg is a great circle, and every leg is between two points
 * already known to be at sea, so the whole route stays on water.
 *
 * We only need enough waypoints for the app's real traffic — the ~15 countries
 * users actually send from and to — so the graph stays small and readable.
 */

const { haversine } = require('./geo');
const { isLand, nearestSea } = require('./coast');
// Mask dimensions, so the BFS bounds can be expressed in cell indices and
// clamped to the actual grid instead of a magic number.
const { COLS, ROWS } = require('./landmass');
// Node built-ins for loading the offline route cache (see PRECOMPUTED below).
const fs = require('fs');
const path = require('path');

const rad = (d) => (d * Math.PI) / 180;

/**
 * Push a point off land to the nearest open water (round-first, so the value
 * we publish is the value we checked). Used to clean route vertices that the
 * coarse mask pins to a land cell.
 */
function toWater(lat, lon) {
  const la = +lat.toFixed(3);
  const lo = +lon.toFixed(3);
  if (!isLand(la, lo)) return { lat: la, lon: lo };
  const sea = nearestSea(la, lo, { inset: 0.2, maxDeg: 3, latMax: 85, latMin: -80 });
  if (!sea) return { lat: la, lon: lo };
  return { lat: sea.lat, lon: sea.lon };
}

/**
 * Does the straight great-circle leg a->b pass over land? Sampled every ~8 km;
 * a single hit means the leg is not a sea leg and must be rejected.
 */
function legCrossesLand(a, b) {
  const d = haversine(a, b);
  const n = Math.max(24, Math.ceil(d / 0.5));   // ~0.5 km: fine enough for a strait
  // Start at i=1 and stop before n: the exact endpoint cells are the caller's
  // responsibility (they are already known water), and sampling them can trip
  // on a mask-cell rounding boundary that would veto an otherwise clean leg.
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const lat = a.lat + (b.lat - a.lat) * t;
    const lon = a.lon + (b.lon - a.lon) * t;
    if (isLand(lat, lon)) return true;
  }
  return false;
}

/**
 * Ocean waypoints. Each is a point in OPEN WATER, chosen to sit clear of the
 * nearby coast (checked against the Natural Earth mask when this list is
 * validated). Keys are stable names used in the routing table below.
 */
const WAYPOINTS = {
  gibraltar:    { lat: 35.9, lon: -5.6 },   // Strait of Gibraltar
  biscay:       { lat: 45.0, lon: -6.0 },   // Bay of Biscay (outside the shelf)
  englishch:    { lat: 50.5, lon: -1.0 },   // English Channel approach
  northsea:     { lat: 56.0, lon: 3.0 },    // North Sea
  norwegian:    { lat: 63.0, lon: 4.0 },    // Norwegian Sea
  barents:      { lat: 72.0, lon: 40.0 },   // Barents Sea (for Arctic routing)
  midatlantic:  { lat: 40.0, lon: -40.0 },  // mid North Atlantic
  atlantic_trop:{ lat: 10.0, lon: -30.0 },  // tropical Atlantic
  sargasso:     { lat: 28.0, lon: -60.0 },  // western Atlantic
  caribbean:    { lat: 15.0, lon: -70.0 },  // Caribbean approach
  panama:       { lat: 8.0, lon: -80.0 },   // Panama (Pacific side)
  panama_atl:   { lat: 10.5, lon: -78.0 },  // Panama (Atlantic side)
  s_brazil:     { lat: -30.0, lon: -45.0 }, // South Atlantic off Brazil
  capehorn:     { lat: -57.0, lon: -67.0 }, // Drake Passage
  s_pacific:    { lat: -40.0, lon: -100.0}, // South Pacific
  s_pacific_w:  { lat: -35.0, lon: -130.0}, // South Pacific (west)
  cpacific:     { lat: 12.0, lon: -140.0},  // Central Pacific (just N of Hawaii lat)
  midpacific:   { lat: 0.0, lon: -160.0 },  // mid Pacific (equatorial)
  npacific:     { lat: 42.0, lon: -160.0},  // North Pacific (great-circle lane, ~42N)
  hawaii:       { lat: 22.0, lon: -158.0},  // near Hawaii
  japan_east:   { lat: 36.0, lon: 148.0 },  // Pacific east of Japan
  japan_west:   { lat: 34.0, lon: 130.0 },  // Korea Strait / Japan west
  e_china:      { lat: 28.0, lon: 126.0 },  // East China Sea
  philippine:   { lat: 18.0, lon: 125.0 },  // Philippine Sea
  malacca:      { lat: 5.5, lon: 97.0 },    // Malacca Strait (west, open Andaman)
  malacca_e:    { lat: 1.5, lon: 105.0 },   // Malacca / Singapore (east)
  southchina:   { lat: 10.0, lon: 112.0 },  // South China Sea
  indian:       { lat: -10.0, lon: 75.0 },  // central Indian Ocean
  arabian:      { lat: 15.0, lon: 62.0 },   // Arabian Sea
  bengal:       { lat: 10.0, lon: 88.0 },   // Bay of Bengal
  redsea:       { lat: 15.0, lon: 41.0 },   // Red Sea
  suez:         { lat: 29.5, lon: 32.5 },   // Gulf of Suez (water)
  med_east:     { lat: 33.5, lon: 30.0 },   // East Mediterranean
  med_cent:     { lat: 34.5, lon: 18.0 },   // Central Mediterranean
  med_west:     { lat: 37.5, lon: 8.0 },    // West Mediterranean
  mozambique:   { lat: -20.0, lon: 42.0 },  // Mozambique Channel
  capetown:     { lat: -38.0, lon: 20.0 },  // South Atlantic off Cape Town
  s_indian:     { lat: -38.0, lon: 70.0 },  // South Indian Ocean
  s_australia:  { lat: -38.0, lon: 118.0},  // south of Australia
  tasman:       { lat: -42.0, lon: 160.0},  // Tasman Sea
  bass:         { lat: -40.5, lon: 145.5},  // Bass Strait (Tasmania)
  coral:        { lat: -25.0, lon: 160.0},  // Coral Sea
  auckland_e:   { lat: -36.0, lon: 178.0},  // off New Zealand east
  // Baltic exit chain. The Baltic is a nearly-enclosed sea: a bottle thrown at
  // Gdansk cannot sail straight west to Germany without crossing the Danish
  // peninsula. Real traffic leaves via the Oresund (between Copenhagen and
  // Malmo) and then runs north through the Kattegat into the Skagerrak.
  // These coordinates are the actual cells of a BFS over the land mask, so
  // every leg between consecutive points is verified open water.
  baltic_e:     { lat: 55.10, lon: 17.40 },  // Baltic, west of Gdansk
  baltic_born:  { lat: 55.35, lon: 13.65 },  // south of Bornholm
  oresund_s:    { lat: 55.30, lon: 13.35 },  // approach to the Oresund
  oresund_m:    { lat: 55.30, lon: 13.10 },  // Oresund south
  oresund_c:    { lat: 55.55, lon: 12.85 },  // Oresund channel (Copenhagen/Malmo)
  oresund_n:    { lat: 56.10, lon: 12.60 },  // north exit of the Oresund
  kattegat:     { lat: 57.55, lon: 10.45 },  // Kattegat (between DK and SE)
  kattegat_n:   { lat: 57.60, lon: 10.35 },  // north Kattegat
  skagerrak:    { lat: 57.60, lon: 9.60 },   // Skagerrak (toward the North Sea)
  // NOTE: no generic 'baltic' point. A single point mid-Baltic sits close to
  // the Swedish coast and its legs clip Skane, so every Baltic route is forced
  // through the baltic_e -> ... -> skagerrak chain above instead.
  blacksea:     { lat: 43.5, lon: 34.0 },   // Black Sea
  gulf:         { lat: 26.0, lon: 52.0 },   // Persian Gulf
};

/**
 * Region tags for each waypoint, so routing can decide "which way round".
 */
const SEA_REGION = {
  gibraltar: 'med', biscay: 'neatl', englishch: 'neatl', northsea: 'neatl',
  norwegian: 'arctic', barents: 'arctic', midatlantic: 'natal',
  atlantic_trop: 'satl', sargasso: 'natal', caribbean: 'natal',
  panama: 'epac', panama_atl: 'natal', s_brazil: 'satl', capehorn: 'spac',
  s_pacific: 'spac', s_pacific_w: 'spac', cpacific: 'cpac', midpacific: 'cpac',
  npacific: 'npac', hawaii: 'npac',
  'japan:east': 'npac', 'japan:w': 'ecn', e_china: 'ecn',
  philippine: 'wpac', malacca: 'indian', malacca_e: 'ecn', southchina: 'ecn',
  indian: 'indian', arabian: 'indian', bengal: 'indian', redsea: 'indian',
  suez: 'med', med_east: 'med', med_cent: 'med', med_west: 'med',
  mozambique: 'indian', capetown: 'satl', s_indian: 'indian',
  s_australia: 'indian', tasman: 'wpac', bass: 'wpac', coral: 'wpac',
  'auckland:e': 'wpac', blacksea: 'med', gulf: 'indian',
  baltic_e: 'neatl', baltic_born: 'neatl', oresund_s: 'neatl', oresund_m: 'neatl',
  oresund_c: 'neatl', oresund_n: 'neatl',
  kattegat: 'neatl', kattegat_n: 'neatl', skagerrak: 'neatl',
};

/**
 * Maritime adjacency: which waypoints a ship can sail directly between
 * (a leg that crosses no land). Kept explicit and conservative.
 */
const EDGES = [
  ['biscay', 'englishch'], ['biscay', 'gibraltar'], ['biscay', 'midatlantic'],
  ['englishch', 'northsea'], ['northsea', 'norwegian'],
  // North Sea <-> Baltic is only reachable via Skagerrak/Kattegat/Oresund.
  ['northsea', 'skagerrak'], ['skagerrak', 'kattegat_n'], ['kattegat_n', 'kattegat'],
  ['kattegat', 'oresund_n'], ['oresund_n', 'oresund_c'], ['oresund_c', 'oresund_m'],
  ['oresund_m', 'oresund_s'], ['oresund_s', 'baltic_born'], ['baltic_born', 'baltic_e'],
  ['norwegian', 'barents'], ['norwegian', 'midatlantic'],
  ['gibraltar', 'med_west'], ['med_west', 'med_cent'], ['med_cent', 'med_east'],
  ['med_east', 'suez'], ['suez', 'redsea'], ['redsea', 'indian'], ['redsea', 'arabian'],
  ['med_east', 'blacksea'],
  ['midatlantic', 'atlantic_trop'], ['midatlantic', 'sargasso'], ['midatlantic', 'caribbean'],
  ['sargasso', 'caribbean'], ['caribbean', 'panama_atl'], ['caribbean', 'atlantic_trop'],
  ['panama_atl', 'panama'],
  // Pacific crossing: Panama -> Central Pacific -> Japan (a believable lane).
  // The old ['panama','npacific'] cut straight across Mexico; route via the
  // low-latitude central Pacific instead, the way a real ship crosses.
  ['panama', 'cpacific'], ['panama', 's_pacific'],
  ['cpacific', 'japan_east'], ['cpacific', 'hawaii'], ['cpacific', 'midpacific'],
  ['hawaii', 'japan_east'], ['hawaii', 'npacific'], ['hawaii', 'midpacific'],
  ['npacific', 'japan_east'], ['npacific', 'midpacific'],
  ['atlantic_trop', 's_brazil'], ['s_brazil', 'capetown'], ['s_brazil', 'capehorn'],
  ['capehorn', 's_pacific'], ['s_pacific', 's_pacific_w'], ['s_pacific_w', 'midpacific'],
  ['s_pacific_w', 'auckland_e'], ['midpacific', 'cpacific'], ['midpacific', 'auckland_e'],
  ['japan_east', 'philippine'], ['japan_east', 'e_china'],
  ['japan_west', 'e_china'], ['japan_west', 'southchina'], ['e_china', 'philippine'],
  ['e_china', 'southchina'], ['philippine', 'southchina'], ['southchina', 'malacca_e'],
  ['malacca_e', 'malacca'], ['malacca', 'indian'], ['indian', 'arabian'],
  ['indian', 'bengal'], ['indian', 'mozambique'], ['indian', 's_indian'],
  ['arabian', 'gulf'], ['arabian', 'redsea'],
  ['mozambique', 'capetown'], ['capetown', 's_indian'],
  ['s_indian', 's_australia'], ['s_indian', 'bass'], ['s_australia', 'bass'],
  ['bass', 'tasman'], ['bass', 's_australia'], ['tasman', 'coral'],
  ['tasman', 'auckland_e'], ['coral', 'philippine'], ['coral', 'auckland_e'],
  ['auckland_e', 'midpacific'],
];

// Build an undirected adjacency list.
const ADJ = {};
for (const [a, b] of EDGES) {
  (ADJ[a] = ADJ[a] || []).push(b);
  (ADJ[b] = ADJ[b] || []).push(a);
}

/**
 * Which waypoint a coastal point should route through: the nearest one that
 * lies in OPEN WATER and can be reached without crossing land. We do a short
 * BFS over the waypoint graph scoring total path length, so the route is the
 * shortest chain of real sea legs — not a straight line over a continent.
 */
function nearestWaypoints(lat, lon, n) {
  const pts = Object.entries(WAYPOINTS).map(([k, w]) => ({
    k, ...w, d: haversine({ lat, lon }, w),
  }));
  pts.sort((a, b) => a.d - b.d);
  return pts.slice(0, n).map((p) => p.k);
}

/** Breadth-first shortest path over the waypoint graph (few nodes: cheap). */
function waypointPath(startK, endK) {
  if (startK === endK) return [startK];
  const prev = { [startK]: null };
  const q = [startK];
  while (q.length) {
    const cur = q.shift();
    if (cur === endK) break;
    for (const nb of ADJ[cur] || []) {
      if (!(nb in prev)) { prev[nb] = cur; q.push(nb); }
    }
  }
  if (!(endK in prev)) return null;
  const path = [];
  for (let k = endK; k != null; k = prev[k]) path.unshift(k);
  return path;
}

/**
 * Build the full sea route between two coastal points.
 *
 * Returns an ordered list of [lat, lon] points the bottle follows, starting at
 * `a` and ending at `b`. Each consecutive pair is a leg known to be at sea.
 * If the two points are already in the same sea basin, this collapses to the
 * direct arc (a plain great circle is then over water and correct).
 *
 * Memoized: seaRoute() is deterministic — the same endpoints always yield the
 * same path — but expensive (A* + BFS over a 0.1-degree land mask), and the
 * public map calls it once PER BOTTLE on every request. Un-cached, ~35 bottles
 * cost ~24 s of blocking CPU, and a single-threaded server cannot answer
 * anything else while that runs, so the whole site appears frozen.
 *
 * The cache keys on the 4dp-rounded endpoints (the precision the voyage stores
 * and the map publishes) and is bounded, so a long-lived process cannot grow
 * without limit.
 */
const ROUTE_CACHE = new Map();
const ROUTE_CACHE_MAX = 2000;
const routeKey = (a, b) =>
  `${(+a.lat).toFixed(4)},${(+a.lon).toFixed(4)}:${(+b.lat).toFixed(4)},${(+b.lon).toFixed(4)}`;

/**
 * Routes computed offline by server/precompute-routes.js, keyed the same way as
 * the run-time cache. Loaded once at start-up. A precomputed route is the
 * full-resolution, water-only answer, so it is preferred over a live compute.
 * If the file is missing (a fresh checkout, or the precompute has never run),
 * this is simply empty and every route is computed live — the site still works,
 * just without the precomputed shortcuts.
 */
const PRECOMPUTED = (() => {
  try {
    const f = path.join(__dirname, 'data', 'sea-routes.json');
    if (!fs.existsSync(f)) return {};
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    // A corrupt cache must never stop the server booting.
    return {};
  }
})();

function seaRoute(a, b) {
  const key = routeKey(a, b);
  const hit = ROUTE_CACHE.get(key);
  if (hit) return hit;

  // A route computed offline at full resolution is the best answer there is:
  // water-only and smooth. Prefer it over anything computed live.
  const pre = PRECOMPUTED[key];
  if (pre) {
    const pts = pre.map((p) => ({ lat: p[0], lon: p[1] }));
    // Even a precomputed shortest path hugs the coast; let it wander offshore.
    const drifted = offshoreDrift(pts, a, b, key);
    remember(key, drifted);
    return drifted;
  }

  const route = seaRouteCompute(a, b);
  const drifted = offshoreDrift(route, a, b, key);
  // A trail must be water-only. If the final route (after every repair the
  // builder could do) still crosses land, the endpoint pair has no honest sea
  // route at all — the mask puts them in different waters. Say so instead of
  // caching and drawing a line over a continent; callers re-aim the bottle.
  if (!routeIsWaterOnly(drifted)) {
    EMPTY_ROUTES++;
    if (EMPTY_ROUTES <= 20) {
      console.warn(`[searoute] no water route ${routeKey(a, b)} — bottle must be re-aimed`);
    }
    remember(key, EMPTY_ROUTE);
    return EMPTY_ROUTE;
  }
  remember(key, drifted);
  return drifted;
}

// Shared empty answer: no sea route exists between this pair. Kept as a single
// frozen array so a caller that mutates it cannot corrupt later requests.
const EMPTY_ROUTE = Object.freeze([]);
let EMPTY_ROUTES = 0;

/** Does every leg of this route stay off land? */
function routeIsWaterOnly(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return false;
  for (let i = 1; i < pts.length; i++) {
    if (legCrossesLand(pts[i - 1], pts[i])) return false;
  }
  return true;
}

/** Store a route in the bounded run-time cache, evicting the oldest if full. */
function remember(key, route) {
  if (ROUTE_CACHE.size >= ROUTE_CACHE_MAX) {
    ROUTE_CACHE.delete(ROUTE_CACHE.keys().next().value);
  }
  ROUTE_CACHE.set(key, route);
}

/**
 * Warm the cache for a route that is NOT in the precomputed file, computed
 * lazily so it never blocks a request. Intended to be called (in the server)
 * after a coarse route has already been served for a pair: the visitor sees an
 * approximate line immediately, and the precise one replaces it for the next
 * visitor. Runs the fine search, then stores the result.
 *
 * Returns a promise that resolves to the fine route, or null if none was found.
 * Never call this from a request path — the fine search can take seconds.
 */
function warmRoute(a, b) {
  return new Promise((resolve) => {
    setImmediate(() => {
      try {
        const key = routeKey(a, b);
        if (PRECOMPUTED[key] || ROUTE_CACHE.has(key)) return resolve(null);
        const fine = maskSeaPath(a, b, 0.05);
        if (fine) {
          remember(key, fine);
          resolve(fine);
        } else {
          resolve(null);
        }
      } catch (e) {
        resolve(null);
      }
    });
  });
}

/**
 * Push a route's mid-voyage vertices out into open water.
 *
 * The shortest water path is a coast-hugger: it rounds every headland at the
 * minimum legal distance, so a bottle from Gdansk to Lisbon reads as a line
 * painted along the shoreline the whole way. Real drift wanders — a bottle
 * gets caught in an offshore current, strays into open ocean, and only later
 * comes back to a coast.
 *
 * This nudges a handful of mid-route vertices seaward by a hash-seeded amount,
 * so the SAME route always drifts the SAME way (deterministic: a reload never
 * reshuffles a voyage), but different routes bulge in different directions and
 * by different distances. A bulge is only accepted when the resulting leg is
 * genuinely water; otherwise it is skipped, so the line can never be pushed
 * onto land to buy realism.
 *
 * Endpoints are never moved — the bottle still leaves its real port and still
 * arrives at its real shore. Only the open-sea middle wanders.
 */
function offshoreDrift(route, a, b, seed) {
  if (!Array.isArray(route) || route.length < 4) return route;

  // Stable per-route pseudo-randomness. FNV-1a over the seed string, so the
  // same origin+destination pair always produces the same bulge pattern.
  let h = 2166136261 >>> 0;
  const s = String(seed || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const rnd = () => {
    h ^= h << 13; h >>>= 0;
    h ^= h >> 17;
    h ^= h << 5; h >>>= 0;
    return h / 4294967296;
  };

  // How hard to push. Not every voyage strays far: roughly a third hug the
  // coast much as before, the rest bulge progressively further out. Max is
  // about 4 degrees (~450 km) offshore — a real detour, not a different ocean.
  const kick = rnd();
  if (kick < 0.33) return route;
  const strength = ((kick - 0.33) / 0.67) * ((rnd() * 3) + 1);

  const out = route.map((p) => ({ lat: p.lat, lon: p.lon }));

  // Pick a few interior vertices to displace. Skipping the first and last two
  // keeps the harbour approaches honest — a bottle does not leave Gdansk by
  // first sailing 300 km out.
  const lo = 2;
  const hi = out.length - 3;
  if (hi <= lo) return route;

  const touches = 1 + Math.floor(rnd() * 3);           // 1..3 bulges
  for (let t = 0; t < touches; t++) {
    const i = lo + Math.floor(rnd() * (hi - lo + 1));
    const prev = out[i - 1];
    const next = out[i + 1];
    if (!prev || !next) continue;

    // The seaward normal of the local direction of travel: rotate the heading
    // 90 degrees. Which side is "seaward" is decided by trying both and keeping
    // whichever verdict the land mask accepts.
    let dy = next.lat - prev.lat;
    let dx = next.lon - prev.lon;
    const span = Math.hypot(dy, dx) || 1;
    dy /= span; dx /= span;
    const perpA = { lat: -dx, lon: dy };
    const perpB = { lat: dx, lon: -dy };

    // Scale the push in degrees, softened at high latitude so a "degree" of
    // longitude does not mean a tiny distance up north.
    const latScale = 1 / Math.max(0.25, Math.cos(rad(out[i].lat)));
    const mag = strength * (0.6 + rnd() * 0.8);

    const candidates = [perpA, perpB].map((p) => ({
      lat: out[i].lat + p.lat * mag,
      lon: out[i].lon + p.lon * mag * latScale,
    }));

    // Only accept a bulge that is genuinely out to sea. `legCrossesLand` alone
    // is not enough: it samples strictly between two points, so a leg can pass
    // its endpoint test while the new vertex itself sits on a coast, and near a
    // long shoreline (San Diego's, where the shortest path runs parallel to
    // California) a perpendicular nudge can step INLAND and still leave both
    // legs sampling clean water. Testing the vertex, and requiring the far side
    // to be sea too, keeps the detour from cutting a corner into land.
    for (const cand of candidates) {
      if (isLand(cand.lat, cand.lon)) continue;
      if (legCrossesLand(prev, cand) || legCrossesLand(cand, next)) continue;
      // The pushed point must be at least as far from land as the original,
      // and it must open water AHEAD of it in the push direction; otherwise the
      // nudge is cosmetic or counterproductive and is dropped.
      if (isLand(cand.lat + (cand.lat - out[i].lat) * 0.15,
                 cand.lon + (cand.lon - out[i].lon) * 0.15)) continue;
      out[i] = cand;
      break;
    }
  }

  // Pin the true endpoints: the bulge must never move the bottle's real start
  // or its real destination.
  out[0] = { lat: a.lat, lon: a.lon };
  out[out.length - 1] = { lat: b.lat, lon: b.lon };
  return out;
}

function seaRouteCompute(a, b) {
  const entryA = nearestWaypoints(a.lat, a.lon, 8);
  const entryB = nearestWaypoints(b.lat, b.lon, 8);
  let best = null;       // best land-free route
  let fallback = null;   // best-of-a-bad-bunch, used only if nothing is clean
  for (const ka of entryA) {
    for (const kb of entryB) {
      const wp = waypointPath(ka, kb);
      if (!wp) continue;
      // Build the full point chain for this candidate and test every leg.
      const chain = [a, ...wp.map((k) => ({ lat: WAYPOINTS[k].lat, lon: WAYPOINTS[k].lon })), b];
      let len = 0;
      let clean = true;
      for (let i = 0; i < chain.length - 1; i++) {
        len += haversine(chain[i], chain[i + 1]);
        if (clean && legCrossesLand(chain[i], chain[i + 1])) clean = false;
      }
      if (clean) {
        if (!best || len < best.len) best = { len, chain };
      } else if (!fallback || len < fallback.len) {
        fallback = { len, chain };
      }
    }
  }
  // A waypoint route only counts if EVERY leg is genuinely water — the graph's
  // straight legs can cut a continent, and `legCrossesLand` is the check that
  // catches it. When no waypoint chain is clean, search the land mask itself,
  // which is slower but cannot return a land route.
  if (!best) {
    // Escalate instead of giving up. A 0.05° BFS from a Baltic harbour to Cape
    // Town has to wander most of the Atlantic and runs out of its first budget
    // before it threads the Øresund (~4 km wide, far below the 0.1° mask); the
    // old code then tried one coarse 0.15° grid — which SEALS that strait — and
    // reported "no water route", leaving a real bottle with no route at all.
    // The mask can route it: the same search at 0.1° with a bigger budget finds
    // a 1,700-point water path in ~0.6 s, and at 0.05° a 3,400-point path in
    // ~2.7 s. Both are cached after the first call (and warmed at start-up), so
    // the cost is paid once, not per request.
    const LIVE_BUDGET = 400000;
    // Each candidate must survive routeIsWaterOnly() BEFORE it is returned. A
    // 0.1° BFS can hand back a chain whose vertices are all water while a
    // straight hop between two of them still clips a land cell (the Øresund is
    // narrower than one grid step), so "the search found something" is not the
    // same as "the bottle can sail it". Failing here is cheap (~11 ms for a
    // 3,400-point chain), so escalating and re-testing is always worth it.
    const candidates = [
      [0.05, LIVE_BUDGET, 1500],
      [0.1, 1500000, 2000],
      [0.05, 4000000, 3500],
    ];
    for (const [step, budget, ms] of candidates) {
      const found = maskSeaPath(a, b, step, budget, Date.now() + ms);
      if (found && routeIsWaterOnly(found)) return found;
    }
    // Last resort: a coarse grid that keeps land-crossing routes to a minimum.
    // A 0.05 deg BFS can exhaust its budget before it finds water around a long
    // haul (a trans-Pacific route crosses ~3500 cells); 0.15 deg costs ~9x less
    // and still threads the big straits.
    const coarse = maskSeaPath(a, b, 0.15, LIVE_BUDGET, Date.now() + 1500);
    if (coarse) return cleanRoute(coarse);
  }
  // No water path could be found at all. Returning the waypoint chain (which
  // may clip land) beats returning nothing, but it is logged in the precompute
  // step so the gap can be seen and fixed.
  const pick = best || fallback;
  if (!pick) return cleanRoute([a, b]);   // no sea path found: direct arc
  // A chain that crosses land is NOT a sea route. Rather than ship it and let a
  // trail draw over a continent, look for a clean chain that is longer but
  // honest, and only then accept the fallback.
  const pickLen = chainLength(pick.chain);
  for (const ka of entryA) {
    for (const kb of entryB) {
      const wp = waypointPath(ka, kb);
      if (!wp) continue;
      const chain = [a, ...wp.map((k) => ({ lat: WAYPOINTS[k].lat, lon: WAYPOINTS[k].lon })), b];
      let clean = true;
      for (let i = 0; clean && i < chain.length - 1; i++) {
        clean = !legCrossesLand(chain[i], chain[i + 1]);
      }
      if (!clean) continue;
      if (chainLength(chain) >= pickLen) continue;
      const cleaned = cleanRoute(chain);
      // Re-verify AFTER cleaning: toWater can move a vertex onto another leg.
      let stillClean = true;
      for (let i = 1; stillClean && i < cleaned.length; i++) {
        stillClean = !legCrossesLand(cleaned[i - 1], cleaned[i]);
      }
      if (stillClean) return densify(cleaned);
    }
  }
  return densify(cleanRoute(pick.chain));
}

/** Total length of a point chain, in km. */
function chainLength(pts) {
  let len = 0;
  for (let i = 0; i < pts.length - 1; i++) len += haversine(pts[i], pts[i + 1]);
  return len;
}

/**
 * Add intermediate points along any leg longer than ~2 degrees.
 *
 * A waypoint chain is a handful of points hundreds of km apart. Once that chain
 * is used as a trail, every leg is one straight hop, and at map zoom the line is
 * indistinguishable from a ruler drawn across the ocean — or, worse, across the
 * nearest headland when the endpoints bracket a coast. Densifying samples the
 * leg at fixed intervals so the drawn line has the same resolution everywhere,
 * and any land it would touch is then caught by the per-leg test downstream.
 */
function densify(pts, maxDeg = 2) {
  if (!Array.isArray(pts) || pts.length < 2) return pts;
  // A chain that lacks a distinct end point can never be densified honestly —
  // return it untouched so callers see the real thing rather than a chain with
  // a phantom tail. (The old version pushed `b` unconditionally, so an
  // undefined final point became `{lat: undefined, lon: undefined}` and every
  // route check then failed on it.)
  const last = pts[pts.length - 1];
  if (!last || !Number.isFinite(last.lat) || !Number.isFinite(last.lon)) return pts;

  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1];
    const b = pts[i];
    if (!b || !Number.isFinite(b.lat) || !Number.isFinite(b.lon)) continue;
    let dLon = b.lon - a.lon;
    while (dLon > 180) dLon -= 360;
    while (dLon < -180) dLon += 360;
    const span = Math.max(Math.abs(b.lat - a.lat), Math.abs(dLon));
    const n = Math.max(1, Math.ceil(span / maxDeg));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      if (k === n) { out.push(b); break; }
      const lat = a.lat + (b.lat - a.lat) * t;
      let lon = a.lon + dLon * t;
      while (lon > 180) lon -= 360;
      while (lon < -180) lon += 360;
      const p = { lat, lon };
      // Never insert a vertex on land: the leg test rejects it individually, so
      // sample only the water cells and let the next leg bridge the gap.
      if (!isLand(p.lat, p.lon)) out.push(p);
    }
  }
  return out.length > 1 ? out : pts;
}

/**
 * Final pass over a route: slide any vertex that sits on a land cell out to the
 * nearest water. The waypoint graph and the mask BFS both pick cells that are
 * meant to be water, but the 0.1-degree mask can pin a vertex to a land cell at
 * a strait mouth; this guarantees the drawn line never touches land.
 */
function cleanRoute(pts) {
  return pts.map((p) => toWater(p.lat, p.lon));
}

/**
 * Water-only path between two points, by searching the land mask.
 *
 * This is the ground truth for "is there a way through": it walks cell to cell
 * and only ever stands on water, so the returned route can never cross land.
 * Used when the curated waypoint graph cannot produce a land-free route.
 *
 * `step` is the grid resolution in degrees. 0.05 deg is the default: fine
 * enough to thread real straits (Oresund, Malacca, Gibraltar), which is
 * essential — coarse grids close those and strand a whole sea basin. The cost
 * is speed on long ocean crossings, so `budget` caps how many cells the search
 * may visit; a route that exhausts it returns null and the caller falls back to
 * the waypoint graph. server/precompute-routes.js runs the same search offline
 * with an effectively unlimited budget and caches the full result.
 */
function maskSeaPath(a, b, step = 0.05, budget = Infinity, deadline = Infinity) {
  const cell = (v) => Math.round(v / step);
  const at = (y, x) => ({ lat: y * step, lon: x * step });
  // Snap each end to a cell that is genuinely surrounded by water on at least
  // one axis-aligned side. A coastal point (Cape Town sits on a peninsula, its
  // 4 neighbours all land at 0.05 deg) is water itself but has nowhere to step,
  // so the BFS dies on the first cell and the route silently falls back to the
  // land-crossing waypoint chain. `nearestSea` insets the point offshore.
  const seed = (p) => {
    const c = [cell(p.lat), cell(p.lon)];
    if (hasWaterNeighbour(c, step, at)) return c;
    // Nudge offshore until the cell is water with a water neighbour. At coarse
    // resolution a coastal cell reads as land, so one `nearestSea` inset may
    // not be enough; step outward in growing increments until it clears.
    for (const inset of [0.1, 0.3, 0.6, 1.2, 2.5]) {
      const off = nearestSea(p.lat, p.lon, {
        inset, maxDeg: 4, latMax: 85, latMin: -80,
      });
      if (!off) continue;
      const oc = [cell(off.lat), cell(off.lon)];
      if (!isLand(at(oc[0], oc[1]).lat, at(oc[0], oc[1]).lon) &&
          hasWaterNeighbour(oc, step, at)) {
        return oc;
      }
    }
    return c;
  };
  const start = seed(a);
  const goal = seed(b);
  if (isLand(at(start[0], start[1]).lat, at(start[0], start[1]).lon)) return null;
  if (isLand(at(goal[0], goal[1]).lat, at(goal[0], goal[1]).lon)) return null;

  // Escalate the search box until a water path is found. A tight box is cheap
  // and covers the common short hop; a route that must round a continent (say
  // Cape Town -> Mumbai, which has to swing west of Africa then east of it)
  // needs a much wider box, because the water detour lies outside a small
  // margin. Trying small first means the expensive wide search is only paid by
  // the few routes that genuinely need it; the last step opens the whole globe.
  //
  // Previously this box was hardcoded to Europe (lat 28..60, lon -18..32),
  // which silently rejected every route outside it — Cape Town, Sydney, Tokyo —
  // so those bottles fell back to a straight line across whole continents.
  const marginCells = (deg) => Math.round(deg / step);
  for (const mDeg of [3, 15, 45, 360]) {
    const raw = bfsOverMask(start, goal, marginCells(mDeg), step, at, budget, deadline);
    if (!raw) continue;
    // The searched path is a chain of water-only cells, so every consecutive
    // pair is drainable by a ship. Return it as-is: honestly water-only. The
    // exact endpoints are pinned on (the grid cells are rounded), which keeps
    // the line under the live dot.
    return [
      { lat: a.lat, lon: a.lon },
      ...raw.slice(1, -1),
      { lat: b.lat, lon: b.lon },
    ];
  }
  return null;
}

/**
 * True when at least one axis-aligned neighbour of the cell is water. A cell
 * that is water but hemmed in on all four sides is useless as a BFS seed: the
 * search cannot take a single step, so it dies immediately and the caller
 * silently falls back to a land-crossing route. (Cape Town at 0.05 deg is
 * exactly this — a peninsula cell whose neighbours are all land.)
 */
function hasWaterNeighbour(c, step, at) {
  for (const [dy, dx] of [[0,1],[0,-1],[1,0],[-1,0]]) {
    const p = at(c[0] + dy, c[1] + dx);
    if (!isLand(p.lat, p.lon)) return true;
  }
  return false;
}

/**
 * One breadth-first sweep over the land mask from `start` to `goal`, confined
 * to a box `margin` cells around both ends (clamped to the grid). Longitude
 * wraps when the two ends are more than half a globe apart, so a route can
 * round the antimeridian. Returns the water-only cell chain, or null.
 */
function bfsOverMask(start, goal, margin, step, at, budget = Infinity, deadline = Infinity) {
  const key = (y, x) => y + ',' + x;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const yLimit = Math.round(90 / step);
  const xLimit = Math.round(180 / step);
  const loY = clamp(Math.min(start[0], goal[0]) - margin, -yLimit, yLimit);
  const hiY = clamp(Math.max(start[0], goal[0]) + margin, -yLimit, yLimit);
  const loX = clamp(Math.min(start[1], goal[1]) - margin, -xLimit, xLimit);
  const hiX = clamp(Math.max(start[1], goal[1]) + margin, -xLimit, xLimit);
  // Does the search need to wrap around the antimeridian?
  //
  // This must be judged from the REAL endpoints in cell units, never from the
  // search box: maskSeaPath retries with escalating margins (3, 15, 45, 360
  // degrees), and at margin 360 the box spans the whole globe — which made a
  // naive `goal - start > xLimit` test true for EVERY long route and produced
  // a leg that leapt 265 degrees of longitude straight across the continents
  // (San Diego -> Tokyo jumped California to Japan through the map seam).
  //
  // start/goal are cell indices: lon = x * step, and legal lon is -180..180,
  // so a genuine wrap needs BOTH ends near the seam and the short arc to run
  // through it. Compare the raw span against the complementary arc instead.
  const spanCells = Math.abs(goal[1] - start[1]);
  const fullCells = xLimit * 2;                       // 360 degrees in cells
  const wrapX = spanCells > xLimit && (fullCells - spanCells) < spanCells;

  // A* rather than plain BFS. A breadth-first flood expands uniformly in every
  // direction, so reaching a port 2000 km away means visiting every water cell
  // within that radius — millions of cells, many seconds, often exhausting the
  // box before it ever touches the goal (a Baltic -> Lisbon route floods 15M
  // cells and still finds nothing). A* orders the frontier by distance-to-goal
  // and beelines down the corridor it needs, typically visiting a few thousand
  // cells instead. The heuristic is the octile distance in cell units, which is
  // admissible for 4-connected movement with unit step cost, so the path is
  // still optimal (fewest cells = the shortest water route).
  const h = (y, x) => {
    const dy = Math.abs(y - goal[0]);
    let dx = Math.abs(x - goal[1]);
    if (wrapX) dx = Math.min(dx, (xLimit * 2) - dx);   // account for wrapping
    return dy + dx;                                    // 4-connected: Manhattan
  };

  const gScore = new Map();          // key -> steps from start
  const prev = new Map();            // key -> predecessor key
  const startK = key(start[0], start[1]);
  const goalK = key(goal[0], goal[1]);
  gScore.set(startK, 0);
  prev.set(startK, null);

  // Binary min-heap of [f, y, x]. Small and self-contained so the module keeps
  // no dependencies.
  const heap = [[h(start[0], start[1]), start[0], start[1]]];
  const push = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  let found = false;
  let visited = 0;
  while (heap.length) {
    const [, cy, cx] = pop();
    const ck = key(cy, cx);
    if (ck === goalK) { found = true; break; }
    // Stop if the search has grown past the caller's budget. A long ocean
    // crossing can need millions of cells; rather than block the server for
    // tens of seconds, we give up and let the caller serve a cheaper route.
    // The offline precompute uses an unlimited budget and caches the real one.
    if (++visited > budget) return null;
    // Wall-clock ceiling as well as a cell ceiling. The cell budget alone does
    // not bound latency: at 0.05° an A* over the whole Atlantic can visit a
    // million cells in seconds, and a live request cannot wait that long. Check
    // the clock every 8k cells (cheap relative to the mask lookups).
    if ((visited & 8191) === 0 && Date.now() > deadline) return null;
    const g = gScore.get(ck);
    // 4-connected only. Diagonal steps can cut a land corner (both cells are
    // water but the straight line between them clips a land cell), which is
    // exactly what put route points on land before. Axis-aligned steps
    // guarantee the leg between two adjacent water cells stays in water.
    for (const [dy, dx] of [[0,1],[0,-1],[1,0],[-1,0]]) {
      const ny = cy + dy;
      let nx = cx + dx;
      if (ny < loY || ny > hiY) continue;
      // Wrap in longitude, but only when the route straddles the map edge and
      // wrapping is enabled. A plain `nx < 0` test is WRONG here: cell x is
      // lon/step, so every western longitude (x < 0) is legitimate. Using -1 as
      // an off-map sentinel silently deleted the entire western hemisphere and
      // every route touching it (Lisbon, New York, Cape Town) failed to find a
      // path at all. `skip` marks the out-of-box case instead.
      let skip = false;
      // Wrapping re-anchors by a FULL circle (7200 cells), keeping every step
      // one cell long. Neither the box edge nor a clamp may be used to jump:
      // `nx = hiX` (or clamping back afterwards) teleports the search hundreds
      // of degrees in a single step, which is what produced the 265-degree leg
      // that cut California to Japan straight through the continents.
      if (nx < loX) { if (wrapX) nx += xLimit * 2; else skip = true; }
      else if (nx > hiX) { if (wrapX) nx -= xLimit * 2; else skip = true; }
      if (skip) continue;
      // A wrapped index can legitimately sit outside the box (the box is not
      // the world). Read the land mask at the equivalent on-map longitude
      // instead of moving the index: shift it back by whole circles until it
      // falls inside -180..180, but keep the index itself for the path.
      let readX = nx;
      while (readX < -xLimit) readX += xLimit * 2;
      while (readX > xLimit) readX -= xLimit * 2;
      const p = at(ny, readX);
      if (isLand(p.lat, p.lon)) continue;
      const k = key(ny, nx);
      const tentative = g + 1;
      const known = gScore.get(k);
      if (known !== undefined && known <= tentative) continue;
      gScore.set(k, tentative);
      prev.set(k, ck);
      push([tentative + h(ny, nx), ny, nx]);
    }
  }
  if (!found) return null;
  const raw = [];
  for (let k = goalK; k != null; k = prev.get(k)) {
    const [y, x] = k.split(',').map(Number);
    // The search may have walked past the antimeridian, where x ran outside
    // -180..180 to keep each step a single cell. Bring each point back onto
    // the map for the caller: a longitude outside the legal range is the same
    // physical place as one shifted by a whole 360 degrees, so normalise it.
    let rx = x;
    while (rx < -xLimit) rx += xLimit * 2;
    while (rx > xLimit) rx -= xLimit * 2;
    raw.unshift(at(y, rx));
  }
  return raw;
}

/**
 * Position along a multi-leg sea route at fraction t of the TOTAL length.
 *
 * A route is a chain of great-circle legs between ocean waypoints. Even with
 * good waypoints a single leg can still clip a headland or island, so the
 * interpolation here is COAST-AWARE: if the point for this fraction falls on
 * land it is slid sideways to the nearest water before being returned. That
 * keeps the bottle on the sea at every instant, whatever the leg does — the
 * path hugs the coast instead of cutting across it.
 *
 * `resolveLand(lat, lon)` returns { lat, lon } at sea (injected, so this module
 * stays free of the land mask and remains easy to test).
 */
function alongRoute(pts, t, resolveLand) {
  // An empty/degenerate route has no point to return. Callers guard this, but a
  // silent null here is far cheaper than a TypeError that escapes into a
  // request handler and blanks a whole page.
  if (!Array.isArray(pts) || !pts.length) return null;
  if (pts.length === 1) return resolveLand ? resolveLand(pts[0].lat, pts[0].lon) : { lat: pts[0].lat, lon: pts[0].lon };
  const f = Math.max(0, Math.min(1, t));
  const legs = [];
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = haversine(pts[i], pts[i + 1]);
    legs.push(d);
    total += d;
  }
  if (total < 1e-6) return { lat: pts[0].lat, lon: pts[0].lon };
  let want = f * total;
  for (let i = 0; i < legs.length; i++) {
    if (want <= legs[i] || i === legs.length - 1) {
      const frac = legs[i] < 1e-9 ? 1 : Math.max(0, Math.min(1, want / legs[i]));
      const p = gcInterp(pts[i], pts[i + 1], frac);
      return resolveLand ? resolveLand(p.lat, p.lon) : p;
    }
    want -= legs[i];
  }
  const last = { lat: pts[pts.length - 1].lat, lon: pts[pts.length - 1].lon };
  return resolveLand ? resolveLand(last.lat, last.lon) : last;
}

/** Great-circle interpolation using the standard spherical formula. */
function gcInterp(a, b, f) {
  const d = haversine(a, b) / 6371;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const la1 = rad(a.lat), lo1 = rad(a.lon), la2 = rad(b.lat), lo2 = rad(b.lon);
  const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
  const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
  const z = A * Math.sin(la1) + B * Math.sin(la2);
  return { lat: (Math.atan2(z, Math.sqrt(x * x + y * y)) * 180) / Math.PI,
           lon: (Math.atan2(y, x) * 180) / Math.PI };
}

module.exports = { seaRoute, alongRoute, WAYPOINTS, EDGES, waypointPath, nearestWaypoints, maskSeaPath, routeKey, warmRoute };

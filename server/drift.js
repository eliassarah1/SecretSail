/**
 * The voyage model — a bottle is thrown at a known country and drifts there.
 *
 * What is REAL here:
 *   - the origin city/country, taken from the sender's IP at send time
 *   - the destination COUNTRY, picked from the countries real users live in
 *   - every timestamp (thrown, washed ashore, picked up)
 *   - the distance between the two points on the globe
 *
 * What is SIMULATED (and labelled as such in the UI):
 *   - the route across the water between them
 *   - the position along that route at any given moment
 *
 * There is no GPS at sea. The bottle's track is a smooth, believable curve
 * from one real coast to another, advanced proportionally to the voyage clock
 * so it arrives exactly when the delay expires.
 *
 * Timeline:
 *   thrown           the send moment
 *   drifting         until `availableAt`, crawling along the route
 *   washed ashore    `availableAt` — it has reached the destination country
 *   in the surf      waiting for a reader in that country to open the inbox
 *   picked up        a reader opened it
 *   re-handed        after SURF_TIMEOUT the same bottle goes to another reader
 *                    in the SAME country — no second sea journey
 */

const { lookupCity, oceanFallback, countryCentroid } = require('./cities');
const { norm } = require('./shore');
const { launchPoint, shorePoint, isLand, nearestSea } = require('./coast');
const { seaRoute, alongRoute } = require('./searoute');
const { haversine } = require('./geo');

/** Shore key for a destination: prefer the city, fall back to the country. */
function shoreKey(country, city) {
  const c = norm(country);
  const k = norm(city);
  if (!c && !k) return '';
  return k ? c + '/' + k : c;
}

/** Float time bounds. A voyage's real duration is distance ÷ speed; these
 *  clamp it so a very short hop is not over in minutes and an inter-ocean
 *  route is not absurdly long. */
const DRIFT_MIN_MIN = Number(process.env.DRIFT_MIN_MIN || 720);         // 12 h floor
const DRIFT_MAX_MIN = Number(process.env.DRIFT_MAX_MIN || 129600);      // 90 d ceiling
/** How long a washed-up bottle waits in the surf before it is re-handed to
 *  another reader in the same country. */
const SURF_TIMEOUT_MIN = Number(process.env.SURF_TIMEOUT_MIN || 4320); // 3 d
/** Base drift speed, in km/day — a bottle carried by a surface current. Real
 *  ocean drift is ~10–40 km/day, but surface currents (Gulf Stream, Kuroshio,
 *  Agulhas) can carry a floating object several hundred km/day. We run the
 *  simulation at ~600 km/day: fast enough that a trans-ocean voyage reads in
 *  weeks rather than months (so the sea stays lively), slow enough to be
 *  believable, and — crucially — it is the SAME number the UI prints and the
 *  movement honours, so no one can catch the app claiming a speed it does not
 *  travel. Per-voyage variation is applied in makeVoyage. */
const DRIFT_SPEED_KM_DAY = Number(process.env.DRIFT_SPEED_KM_DAY || 600);

const EARTH_R_KM = 6371;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Interpolate along the great circle a->b at fraction t (0..1). */
function alongPath(a, b, t) {
  const f = Math.max(0, Math.min(1, t));
  const d = haversine(a, b) / EARTH_R_KM;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const la1 = rad(a.lat), lo1 = rad(a.lon);
  const la2 = rad(b.lat), lo2 = rad(b.lon);
  const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
  const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
  const z = A * Math.sin(la1) + B * Math.sin(la2);
  return { lat: deg(Math.atan2(z, Math.sqrt(x * x + y * y))), lon: deg(Math.atan2(y, x)) };
}

/**
 * The pacing curve. Linear progress would make the bottle appear to stop dead
 * on the final update; this eases out so the last hours are a slow approach
 * into the harbour, which is what a real drift into a coast looks like. It
 * still hits exactly 0.0 at throw time and exactly 1.0 when the delay expires.
 *
 * The curve is smooth and strictly increasing: a short slow start as it is
 * thrown, steady progress across the open sea, then a gentle deceleration as
 * it nears the destination coast.
 */
function paceLinear(t) {
  const f = Math.max(0, Math.min(1, t));
  const EASE = 0.12; // how much of the voyage is spent in the approach
  const START = 0.06; // how much of the voyage is spent getting under way
  if (f <= 0) return 0;
  if (f >= 1) return 1;

  // Normalise the three legs of the journey.
  const startEnd = START;
  const approachStart = 1 - EASE;

  if (f < startEnd) {
    // Getting under way: a quarter-sine ramp, slow but never stalled.
    const x = f / startEnd;
    return (1 - Math.cos((x * Math.PI) / 2)) * START;
  }
  if (f > approachStart) {
    // Approaching the coast: decelerate into the harbour.
    const x = (f - approachStart) / EASE;
    return approachStart + EASE * Math.sin((x * Math.PI) / 2);
  }
  // Open sea: steady, slightly faster than wall-clock to make up the ends.
  const x = (f - startEnd) / (approachStart - startEnd);
  return START + (approachStart - START) * x;
}

/** A random float time, in minutes. */
function randomDriftMinutes(rng) {
  const r = (rng || Math.random)();
  const lo = Math.min(DRIFT_MIN_MIN, DRIFT_MAX_MIN);
  const hi = Math.max(DRIFT_MIN_MIN, DRIFT_MAX_MIN);
  return Math.round(lo + r * (hi - lo));
}

/**
 * Pick the destination country for a new bottle.
 * Only countries that actually contain a real user are eligible, so the
 * bottle can genuinely wash up somewhere. Falls back to any country at all
 * (including the sender's own) when that list is empty.
 */
function pickDestinationCountry(users, senderCountry, rng) {
  const seen = new Map();
  for (const u of users || []) {
    const c = (u.country || '').trim();
    if (c) seen.set(c.toLowerCase(), c);
  }
  // Prefer a different country from the sender's, but never fail for it.
  const others = [...seen.entries()].filter(([k]) => k !== (senderCountry || '').trim().toLowerCase());
  const pool = others.length ? others : [...seen.entries()];
  if (!pool.length) return null;
  const r = (rng || Math.random)();
  return pool[Math.floor(r * pool.length)][1];
}

/** Real users currently reachable in a given country. */
function usersInCountry(users, country) {
  const want = (country || '').trim().toLowerCase();
  if (!want) return [];
  return (users || []).filter((u) => (u.country || '').trim().toLowerCase() === want);
}

/**
 * Pick a destination SHORE that actually has users on it.
 *
 * Prefers a country different from the sender's (a bottle you wrote should not
 * wash straight back up beside you), but never fails for it — a one-country
 * user base still needs somewhere for bottles to land.
 *
 * Returns { country, city }. `city` is '' when the chosen user has none, which
 * makes the bottle aimed at the country-shore rather than a city-shore.
 */
function pickDestinationShore(users, senderCountry, rng) {
  const r = (rng || Math.random)();
  const withCountry = (users || []).filter((u) => (u.country || '').trim());
  if (!withCountry.length) return { country: '', city: '' };
  const mine = norm(senderCountry);
  const others = withCountry.filter((u) => norm(u.country) !== mine);
  const pool = others.length ? others : withCountry;
  const u = pool[Math.floor(r * pool.length)];
  return { country: u.country || '', city: u.city || '' };
}

/**
 * Build the voyage for a fresh bottle.
 * `toCountry` is known from the start — this is the whole point of the model:
 * the route is aimed at a real place, so the map never lies mid-ocean.
 */
function makeVoyage({ fromCity, fromCountry, toCountry, toCity, seed, rng, now, floatMinutes }) {
  const nowMs = now || Date.now();
  const fromRaw =
    lookupCity(fromCity) ||
    (countryCentroid(fromCountry) ? { ...countryCentroid(fromCountry), fallback: true } : null) ||
    oceanFallback('from:' + (seed || ''));
  const toRaw =
    countryCentroid(toCountry) ||
    (fromCity && lookupCity(fromCity) ? { ...lookupCity(fromCity) } : null) ||
    oceanFallback('to:' + (seed || ''));

  // --- THE CORE OF THE MODEL: both ends of a voyage are COASTS. ------------
  //
  // A city lookup and a country centroid are INLAND points. Interpolating a
  // great circle between two inland points draws the bottle straight over
  // countries — "thrown from Poland" would start in the middle of Poland and
  // a bottle bound for Germany would wash up in Erfurt. So we resolve each end
  // to the nearest real coastline, using the Natural Earth land mask:
  //
  //   from -> a harbour just off the thrower's coast (a bottle is launched
  //           into open water, never from a town square)
  //   to   -> a shore right at the destination's coast (where it beaches)
  //
  // The snap is deterministic (the same point always resolves the same way),
  // so a stored voyage renders identically on every request. Because both ends
  // are now on the coast, the great-circle between them runs over the sea, and
  // every position along it — stored and displayed — is genuinely at sea.
  const fromSea = launchPoint(fromRaw.lat, fromRaw.lon, seed || fromCity || fromCountry);
  const toSea = shorePoint(toRaw.lat, toRaw.lon, seed || toCity || toCountry);
  const from = { ...fromRaw, lat: fromSea.lat, lon: fromSea.lon };
  const to = { ...toRaw, lat: toSea.lat, lon: toSea.lon };

  // ENDPOINTS MUST ACTUALLY BE ON WATER. launchPoint/shorePoint already resolve
  // an inland point to the coast, but a fallback point (unknown city, missing
  // country) or a mask cell straddling a shoreline could still slip through —
  // and a voyage that starts inland has no honest line to draw, so the trail
  // had to cross a continent. This is the last gate before the route is built,
  // and every bottle — live or reserve — passes through it.
  if (isLand(from.lat, from.lon)) {
    const off = nearestSea(from.lat, from.lon, { inset: 0.6, maxDeg: 30, latMax: 80, latMin: -70 });
    if (off) { from.lat = off.lat; from.lon = off.lon; }
  }
  if (isLand(to.lat, to.lon)) {
    const off = nearestSea(to.lat, to.lon, { inset: 0.35, maxDeg: 30, latMax: 80, latMin: -70 });
    if (off) { to.lat = off.lat; to.lon = off.lon; }
  }
  // A voyage that begins and ends at the same water point has no route at all
  // (its trail would be a single dot, or a line to nowhere). Push the shore a
  // little further along so the bottle always has somewhere to have come from.
  if (Math.abs(from.lat - to.lat) < 1e-4 && Math.abs(from.lon - to.lon) < 1e-4) {
    const away = nearestSea(from.lat + 2.5, from.lon + 2.5, { inset: 0.6, maxDeg: 30, latMax: 80, latMin: -70 });
    if (away) { to.lat = away.lat; to.lon = away.lon; }
  }

  // A bottle is assigned to a shore, never to a person, which is what lets
  // it rotate between people without the voyage appearing to move.
  const shore = shoreKey(toCountry, toCity);

  // --- HOW LONG THE VOYAGE TAKES: distance ÷ a believable drift speed. -----
  //
  // The duration must come from the ROUTE LENGTH, not the other way round. The
  // old model picked a random 2h–3d window and stretched whatever distance it
  // had across it — so a 20,000 km New York→China voyage "drifting at 900
  // km/day" actually covered 10,000 km/day, and anyone checking the numbers saw
  // a fake. Now a voyage takes as long as its distance genuinely needs at a
  // realistic current-borne speed, with a modest per-bottle variation (some
  // bottles catch a good current, some stall) so two bottles on the same route
  // do not arrive in lock-step.
  //
  // A pure drifting bottle moves ~10–40 km/day; a bottle in a strong surface
  // current can make 300–600 km/day. We use a base of ~250 km/day ± 40%, which
  // reads as "carried by the sea" and keeps multi-ocean voyages to weeks, not
  // days — and it makes the advertised km/day match the movement.
  const routeKm = routeLength(from, to);
  const r = (rng || Math.random)();
  const speed = DRIFT_SPEED_KM_DAY * (0.6 + r * 0.8);      // 0.6x .. 1.4x base
  const genuineMinutes = Math.round((routeKm / Math.max(1, speed)) * 1440);

  // An explicit delay may still be supplied (a fixed voyage time) — that is how
  // a test or a scripted voyage pins an exact duration. Otherwise the voyage
  // takes its own honest time, clamped so a very short hop is not over in
  // minutes and a pole-to-pole route is not decades.
  const fixed = Number(floatMinutes);
  const minutes =
    Number.isFinite(fixed) && fixed > 0
      ? Math.round(Math.min(fixed, DRIFT_MAX_MIN * 4))
      : Math.max(DRIFT_MIN_MIN, Math.min(genuineMinutes, DRIFT_MAX_MIN));

  return {
    from: { name: from.name || fromCountry || 'somewhere', lat: from.lat, lon: from.lon },
    to: { name: to.name || toCountry || 'somewhere', lat: to.lat, lon: to.lon, country: toCountry || '' },
    fromCountry: fromCountry || '',
    toCountry: toCountry || '',
    shore,
    thrownAt: new Date(nowMs).toISOString(),
    availableAt: new Date(nowMs + minutes * 60000).toISOString(),
    floatMinutes: minutes,
    // The speed this voyage is actually running at, so the UI prints a truth
    // (route km ÷ days) rather than a fixed constant the movement contradicts.
    kmPerDay: Math.round((routeKm / (minutes / 1440)) || DRIFT_SPEED_KM_DAY),
    destKnown: !!toCountry,
    simulated: true,
  };
}

/** Length of a voyage route, in km — the sum of its sea legs. */
function routeLength(from, to) {
  const route = seaRoute(from, to);
  let total = 0;
  for (let i = 0; i < route.length - 1; i++) total += haversine(route[i], route[i + 1]);
  return total;
}

/**
 * Can a bottle actually GET from `from` to `to` on water alone?
 *
 * A trail is only honest if every leg of it is on the sea, and some endpoint
 * pairs have no sea route at all — the land mask closes the Panama isthmus, so
 * a Pacific point and a Caribbean point are in two separate waters. Any route
 * drawn between them must cross a continent, and no amount of path repair can
 * fix that: the problem is the pair, not the drawing.
 *
 * Checks each leg of the route the same way the trail does. A pair that fails
 * must never be stored as a voyage — the caller re-aims the bottle instead.
 */
function hasSeaRoute(from, to) {
  const route = seaRoute(from, to);
  if (!Array.isArray(route) || route.length < 2) return false;
  for (let i = 1; i < route.length; i++) {
    if (legCrossesLand(route[i - 1], route[i])) return false;
  }
  return true;
}

/** Does the straight leg a->b sample any land? (longitude takes the short way) */
function legCrossesLand(a, b) {
  let dLon = b.lon - a.lon;
  while (dLon > 180) dLon -= 360;
  while (dLon < -180) dLon += 360;
  // Sample strictly BETWEEN the endpoints. The endpoints themselves are the
  // caller's responsibility — they are the bottle's start and shore, already
  // resolved to water by launchPoint/shorePoint. Sampling them re-tests a
  // point the mask rounds differently at arrival (a shore cell that reads as
  // water to nearestSea can read as land at the exact stored value), and that
  // false positive rejected perfectly good routes.
  for (let s = 1; s < 200; s++) {
    const t = s / 200;
    const lat = a.lat + (b.lat - a.lat) * t;
    let lon = a.lon + dLon * t;
    while (lon > 180) lon -= 360;
    while (lon < -180) lon += 360;
    if (isLand(lat, lon)) return true;
  }
  return false;
}

/**
 * Where the bottle is right now.
 * Returns endpoints, live position, and the progress figures the map prints.
 */
function currentPosition(v, now) {
  // Messages written before the voyage model exist have no drift. They have no
  // position to show, so report none rather than throwing on the whole map.
  if (!v || !v.from || !v.to) return { position: null, kmDone: 0, hoursAtSea: 0, kmPerDay: 0, simulated: true };
  const t0 = Date.parse(v.thrownAt || 0) || now;
  const t1 = Date.parse(v.availableAt || 0) || t0 + 60000;
  const span = Math.max(1, t1 - t0);
  const raw = Math.max(0, Math.min(1, (now - t0) / span));
  const p = raw >= 1 ? 1 : paceLinear(raw);

  // The route is a chain of sea legs around the continents, not a straight arc
  // (a straight arc from Europe to Japan runs over Siberia). alongRoute walks
  // it by arc length and is coast-aware, so the returned point is always at sea.
  //
  // HARD GUARD: seaRoute() returns an EMPTY array when the two endpoints have no
  // water connection (e.g. a Baltic start whose only exit is the Øresund, which
  // is narrower than the 0.1° land mask can resolve). alongRoute([]) throws on
  // `pts[0].lat`, and because currentPosition() is called for EVERY bottle while
  // building the public map, a single unroutable voyage used to take down the
  // entire sea page with "Cannot read properties of undefined (reading 'lat')".
  // Fall back to the direct origin→destination arc: resolveLand() below already
  // slides any landfall out to the nearest water, so the bottle still shows a
  // believable position instead of blanking the map.
  const route = seaRoute(v.from, v.to);
  const safeRoute = Array.isArray(route) && route.length >= 2 ? route : [v.from, v.to];
  const pos = alongRoute(safeRoute, p, (lat, lon) => {
    // ROUND FIRST, then resolve. The land mask is a grid, so a raw point at
    // 16.3000016 can be water while its 4dp rounding 16.3000 is land — the
    // boundary runs between them. Resolving the rounded value is what the API
    // will actually publish, so that is the point that must be checked.
    let la = +lat.toFixed(4);
    let lo = +lon.toFixed(4);
    if (!isLand(la, lo)) return { lat: la, lon: lo };
    const sea = nearestSea(la, lo, { inset: 0.4, maxDeg: 15, latMax: 80, latMin: -70 });
    if (!sea) return { lat: la, lon: lo };
    // The snap rounds again internally; re-check and nudge once more if the
    // rounded snap landed back on land.
    la = sea.lat; lo = sea.lon;
    if (isLand(la, lo)) {
      const again = nearestSea(la, lo, { inset: 0.8, maxDeg: 15, latMax: 80, latMin: -70 });
      if (again) { la = again.lat; lo = again.lon; }
    }
    return { lat: la, lon: lo };
  });

  const kmTotal = routeKm(route);
  const hoursAtSea = Math.max(0, (now - t0) / 3600000);
  // The advertised speed must be the voyage's OWN speed (route km ÷ its own
  // duration), not a global constant — otherwise the map claims 900 km/day
  // while the dot visibly moves thousands. Fall back to the live rate if the
  // stored voyage predates this field.
  const spanDays = span / 86400000;
  const kmPerDay = v.kmPerDay || Math.round(kmTotal / Math.max(spanDays, 1 / 24));
  return {
    from: v.from,
    to: v.to,
    position: { lat: +pos.lat.toFixed(4), lon: +pos.lon.toFixed(4) },
    progress: +p.toFixed(4),
    kmTotal: Math.round(kmTotal),
    kmDone: Math.round(kmTotal * p),
    hoursAtSea: +hoursAtSea.toFixed(1),
    kmPerDay,
    simulated: true,
  };
}

/** Total length of a sea route, in km. */
function routeKm(pts) {
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += haversine(pts[i], pts[i + 1]);
  return total;
}

/**
 * The voyage timeline, with real timestamps and honest stage names.
 * `msg` is the stored message; `now` is ms.
 */
function statusOf(msg, now) {
  const v = msg.drift;
  if (!v) return { stage: 'unknown', stages: [] };
  const nowMs = now || Date.now();
  const thrown = Date.parse(v.thrownAt || 0) || nowMs;
  const avail = Date.parse(v.availableAt || 0) || nowMs;
  const washed = msg.washedAt ? Date.parse(msg.washedAt) : null;
  const delivered = msg.deliveredAt ? Date.parse(msg.deliveredAt) : null;
  const readMarked = !!(msg.readBy && Object.keys(msg.readBy).length);
  const readAt = readMarked ? Date.parse(msg.readAt || 0) || delivered || nowMs : null;

  const atSea = nowMs < avail;
  const stage = msg.sunkAt
    ? 'sank'
    : readAt
    ? 'picked_up'
    : delivered
    ? 'in_the_surf'
    : msg.unclaimed
    ? 'unclaimed'
    : washed || !atSea
    ? 'washed_ashore'
    : 'drifting';

  const stages = [
    { key: 'thrown', at: new Date(thrown).toISOString(), done: true },
    { key: 'drifting', at: new Date(thrown).toISOString(), done: !!atSea, until: atSea ? null : new Date(avail).toISOString() },
    { key: 'washed_ashore', at: washed ? new Date(washed).toISOString() : null, done: !!washed },
    { key: 'in_the_surf', at: delivered ? new Date(delivered).toISOString() : null, done: !!delivered },
    { key: 'picked_up', at: readAt ? new Date(readAt).toISOString() : null, done: !!readAt },
  ];

  const pos = currentPosition(v, nowMs);
  const surfMs = delivered ? nowMs - delivered : 0;
  const rehandMs = msg.rehandAt ? Date.parse(msg.rehandAt) : null;

  // The destination is a secret until the bottle is picked up. While it is at
  // sea — or sitting in the surf unread — the sender only sees that it is
  // moving: how far it has come, how fast, and where it is right now. The
  // country and the total distance (which would give the destination away)
  // are withheld until someone actually reads it.
  const arrived = !!readAt;

  // A sunk bottle is the honest ending: nobody ever opened it. We do NOT fake
  // a read here — no readAt, no readBy, no "someone heard you". An app built
  // on people trusting it with their secrets cannot lie about whether they
  // were heard. The sea kept it, and that is what the sender is told.
  if (msg.sunkAt) {
    return {
      stage: 'sank',
      stages,
      atSea: false,
      simulated: true,
      position: pos.position,
      progress: 1,
      from: v.from,
      fromCountry: v.fromCountry || '',
      to: null,
      toCountry: '',
      destKnown: false,
      kmTotal: null,
      kmDone: pos.kmDone,
      kmPerDay: pos.kmPerDay,
      daysAtSea: +((Date.parse(msg.sunkAt) - thrown) / 86400000).toFixed(2),
      hoursAtSea: +((Date.parse(msg.sunkAt) - thrown) / 3600000).toFixed(1),
      minutesToShore: null,
      etaLabel: null,
      daysInSurf: 0,
      hoursInSurf: 0,
      handedTo: msg.handoffCount || 1,
      rehanded: false,
      surfTimeoutDays: Math.round(SURF_TIMEOUT_MIN / 1440),
      minutesToRehand: 0,
      sankAt: msg.sunkAt,
      // The truthful outcome line. This is the theme, not a failure.
      outcomeLabel: 'nobody found it — the sea kept your secret',
    };
  }

  return {
    stage,
    stages,
    atSea,
    simulated: true,
    position: pos.position,
    progress: pos.progress,
    from: v.from,
    fromCountry: v.fromCountry || '',
    // --- destination: hidden until pickup ---
    to: arrived ? v.to : null,
    toCountry: arrived ? (v.toCountry || '') : '',
    destKnown: arrived && !!v.destKnown,
    kmTotal: arrived ? pos.kmTotal : null,
    // --- always visible: the honest "where is it now" numbers ---
    kmDone: pos.kmDone,
    kmPerDay: pos.kmPerDay,
    daysAtSea: +((nowMs - thrown) / 86400000).toFixed(2),
    hoursAtSea: +((nowMs - thrown) / 3600000).toFixed(1),
    // While the destination is secret, the arrival time is secret too: an exact
    // "lands in 1 h 11 m" countdown would both spoil that a fixed landing point
    // exists and let the sender watch it to zero. At sea it is open-ended — a
    // bottle on the ocean has no known arrival. The real timer only appears once
    // the bottle has been picked up (when that outcome is already known).
    minutesToShore: arrived ? Math.max(0, Math.round((avail - nowMs) / 60000)) : null,
    etaLabel: arrived ? null : 'adrift on the open sea',
    daysInSurf: delivered ? +(surfMs / 86400000).toFixed(2) : 0,
    hoursInSurf: delivered ? +(surfMs / 3600000).toFixed(1) : 0,
    handedTo: msg.handoffCount || 1,
    rehanded: !!rehandMs,
    surfTimeoutDays: Math.round(SURF_TIMEOUT_MIN / 1440),
    minutesToRehand: delivered && !readAt
      ? Math.max(0, Math.round((delivered + SURF_TIMEOUT_MIN * 60000 - nowMs) / 60000))
      : 0,
  };
}

/** True while the bottle is still at sea and may not be handed over. */
function stillAtSea(d, now) {
  const t = d && Date.parse(d.availableAt || 0);
  return Number.isFinite(t) && t > (now || Date.now());
}

module.exports = {
  haversine,
  alongPath,
  paceLinear,
  makeVoyage,
  currentPosition,
  statusOf,
  stillAtSea,
  hasSeaRoute,
  pickDestinationCountry,
  pickDestinationShore,
  usersInCountry,
  randomDriftMinutes,
  DRIFT_MIN_MIN,
  DRIFT_MAX_MIN,
  DRIFT_SPEED_KM_DAY,
  SURF_TIMEOUT_MIN,
};

/**
 * A small, offline gazetteer for the drift simulation.
 *
 * The map is a SIMULATION. We only know two real things: the sender's city
 * (`authorCity`, captured at signup) and, once a bottle is released, the
 * receiving user's city. The drift path between them is generated, not
 * measured — there is no GPS in the sea. Everything drawn from these
 * coordinates is labelled as simulated in the UI.
 *
 * Kept dependency-free and offline so the server never blocks on a network
 * lookup and the deploy needs nothing new.
 */

// The land mask. oceanFallback must never hand back a point on a continent,
// so it tests its candidates against the same Natural Earth grid the rest of
// the voyage model uses.
const { isLand } = require('./landmass');

// Major cities, approximate lat/lon. Keys are lowercase; lookup is by
// substring so "Kraków" matches "krakow" once diacritics are stripped.
const CITIES = [
  ['warsaw', 52.23, 21.01], ['krakow', 50.06, 19.94], ['lodz', 51.76, 19.46],
  ['wroclaw', 51.11, 17.03], ['poznan', 52.41, 16.93], ['gdansk', 54.35, 18.65],
  ['szczecin', 53.43, 14.55], ['bydgoszcz', 53.12, 18.01], ['lublin', 51.25, 22.57],
  ['katowice', 50.26, 19.02], ['bialystok', 53.13, 23.16], ['gdynia', 54.52, 18.53],
  ['london', 51.51, -0.13], ['manchester', 53.48, -2.24], ['edinburgh', 55.95, -3.19],
  ['dublin', 53.35, -6.26], ['paris', 48.86, 2.35], ['lyon', 45.76, 4.84],
  ['marseille', 43.30, 5.37], ['berlin', 52.52, 13.40], ['munich', 48.14, 11.58],
  ['hamburg', 53.55, 9.99], ['frankfurt', 50.11, 8.68], ['cologne', 50.94, 6.96],
  ['vienna', 48.21, 16.37], ['zurich', 47.38, 8.54], ['geneva', 46.20, 6.14],
  ['amsterdam', 52.37, 4.90], ['rotterdam', 51.92, 4.48], ['brussels', 50.85, 4.35],
  ['copenhagen', 55.68, 12.57], ['oslo', 59.91, 10.75], ['stockholm', 59.33, 18.07],
  ['helsinki', 60.17, 24.94], ['reykjavik', 64.15, -21.94], ['tallinn', 59.44, 24.75],
  ['riga', 56.95, 24.11], ['vilnius', 54.69, 25.28], ['kyiv', 50.45, 30.52],
  ['lviv', 49.84, 24.03], ['odesa', 46.48, 30.73], ['moscow', 55.76, 37.62],
  ['prague', 50.08, 14.44], ['bratislava', 48.15, 17.11], ['budapest', 47.50, 19.04],
  ['bucharest', 44.43, 26.10], ['sofia', 42.70, 23.32], ['belgrade', 44.79, 20.45],
  ['zagreb', 45.81, 15.98], ['ljubljana', 46.06, 14.51], ['sarajevo', 43.86, 18.41],
  ['athens', 37.98, 23.73], ['thessaloniki', 40.64, 22.94], ['istanbul', 41.01, 28.98],
  ['ankara', 39.93, 32.86], ['rome', 41.90, 12.50], ['milan', 45.46, 9.19],
  ['naples', 40.85, 14.27], ['madrid', 40.42, -3.70], ['barcelona', 41.39, 2.17],
  ['lisbon', 38.72, -9.14], ['porto', 41.15, -8.61], ['seville', 37.39, -5.99],
  ['valencia', 39.47, -0.38], ['cairo', 30.04, 31.24], ['alexandria', 31.20, 29.92],
  ['casablanca', 33.57, -7.59], ['marrakesh', 31.63, -7.99], ['tunis', 36.81, 10.18],
  ['algiers', 36.75, 3.06], ['lagos', 6.52, 3.38], ['accra', 5.60, -0.19],
  ['nairobi', -1.29, 36.82], ['addis ababa', 9.03, 38.74], ['johannesburg', -26.20, 28.05],
  ['cape town', -33.92, 18.42], ['durban', -29.86, 31.02], ['dakar', 14.72, -17.47],
  ['tel aviv', 32.09, 34.78], ['jerusalem', 31.77, 35.21], ['beirut', 33.89, 35.50],
  ['amman', 31.95, 35.93], ['dubai', 25.20, 55.27], ['abu dhabi', 24.45, 54.38],
  ['doha', 25.29, 51.53], ['riyadh', 24.71, 46.68], ['kuwait', 29.38, 47.99],
  ['tehran', 35.69, 51.39], ['baghdad', 33.32, 44.36], ['karachi', 24.86, 67.01],
  ['mumbai', 19.08, 72.88], ['delhi', 28.61, 77.21], ['new delhi', 28.61, 77.21],
  ['chennai', 13.08, 80.27], ['kolkata', 22.57, 88.36], ['bangalore', 12.97, 77.59],
  ['colombo', 6.93, 79.86], ['dhaka', 23.81, 90.41], ['bangkok', 13.76, 100.50],
  ['singapore', 1.35, 103.82], ['kuala lumpur', 3.14, 101.69], ['jakarta', -6.21, 106.85],
  ['manila', 14.60, 120.98], ['hong kong', 22.32, 114.17], ['shanghai', 31.23, 121.47],
  ['beijing', 39.90, 116.41], ['shenzhen', 22.54, 114.06], ['taipei', 25.03, 121.57],
  ['seoul', 37.57, 126.98], ['busan', 35.18, 129.08], ['tokyo', 35.68, 139.69],
  ['osaka', 34.69, 135.50], ['sapporo', 43.06, 141.35], ['new york', 40.71, -74.01],
  ['boston', 42.36, -71.06], ['washington', 38.91, -77.04], ['miami', 25.76, -80.19],
  ['atlanta', 33.75, -84.39], ['chicago', 41.88, -87.63], ['houston', 29.76, -95.37],
  ['dallas', 32.78, -96.80], ['denver', 39.74, -104.99], ['seattle', 47.61, -122.33],
  ['san francisco', 37.77, -122.42], ['los angeles', 34.05, -118.24],
  ['san diego', 32.72, -117.16], ['las vegas', 36.17, -115.14], ['phoenix', 33.45, -112.07],
  ['honolulu', 21.31, -157.86], ['toronto', 43.65, -79.38], ['vancouver', 49.28, -123.12],
  ['montreal', 45.50, -73.57], ['mexico city', 19.43, -99.13], ['guadalajara', 20.67, -103.35],
  ['havana', 23.11, -82.37], ['kingston', 17.98, -76.79], ['panama', 8.98, -79.52],
  ['bogota', 4.71, -74.07], ['caracas', 10.48, -66.90], ['lima', -12.05, -77.04],
  ['santiago', -33.45, -70.67], ['buenos aires', -34.60, -58.38], ['sao paulo', -23.55, -46.63],
  ['rio de janeiro', -22.91, -43.17], ['salvador', -12.97, -38.50], ['recife', -8.05, -34.88],
  ['sydney', -33.87, 151.21], ['melbourne', -37.81, 144.96], ['brisbane', -27.47, 153.03],
  ['perth', -31.95, 115.86], ['auckland', -36.85, 174.76], ['wellington', -41.29, 174.78],
  ['fiji', -17.71, 178.07], ['tahiti', -17.65, -149.43], ['male', 4.18, 73.51],
];

const strip = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Look a city up. Returns { lat, lon, name } or null.
 * Longest-name-first so "san francisco" is not beaten by a shorter prefix.
 */
function lookupCity(name) {
  const q = strip(name);
  if (!q) return null;
  let best = null;
  for (const [city, lat, lon] of CITIES) {
    if (q.includes(city) || city.includes(q)) {
      if (!best || city.length > best.name.length) best = { name: city, lat, lon };
    }
  }
  if (best) return best;
  // Try the first word as a fallback (e.g. "Krakow, Poland" -> "krakow").
  const first = q.split(' ')[0];
  for (const [city, lat, lon] of CITIES) {
    if (city === first) return { name: city, lat, lon };
  }
  return null;
}

/**
 * A deterministic pseudo-point derived from a string, used when a city is
 * unknown — lands somewhere in the open ocean so the drift still reads.
 *
 * The point is CHECKED against the land mask before it is returned. The old
 * version picked a latitude/longitude from a hash and never asked whether that
 * spot was water — one seed in the reserve pool produced a bottle "thrown from
 * the open sea" at -32.2, 134.4, which is inland South Australia, and its trail
 * then had to be drawn straight across the outback. Now a land hit walks the
 * same hash to the next candidate until it finds genuine open water, so a
 * fallback can never place a bottle on a continent. Deterministic: the same
 * seed always yields the same water point.
 */
function oceanFallback(seed) {
  const hash = (s, salt) => {
    let h = 2166136261 ^ salt;
    for (let i = 0; i < String(s).length; i++) {
      h ^= String(s).charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  for (let attempt = 0; attempt < 64; attempt++) {
    const h = hash(seed, attempt * 2654435761);
    const u = (h % 100000) / 100000;
    const v = ((h >>> 8) % 100000) / 100000;
    // Mid-ocean band, avoiding the polar caps.
    const lat = -55 + u * 110;
    const lon = -170 + v * 340;
    if (!isLand(+lat.toFixed(4), +lon.toFixed(4))) {
      // NEVER LABEL A BOTTLE "open sea". That name asserted an origin nobody
      // chose, and it reached the map as if the bottle had been thrown from
      // nowhere. The caller must supply a real country; a fallback point is a
      // last-resort coordinate, not an address, so it carries no name at all.
      return { name: '', lat, lon, fallback: true };
    }
  }
  // Practically unreachable: 64 tries all landed on land.
  return { name: '', lat: -30, lon: -140, fallback: true };
}

/**
 * Country -> a representative coastal point, so a bottle can be aimed at a
 * COUNTRY rather than a city. The value is the centre of the country's
 * settled area, near enough for a sea route to read correctly at world zoom.
 * Keys are lowercase, diacritics stripped.
 */
const COUNTRIES = [
  ['poland', 52.10, 19.40], ['germany', 51.10, 10.40], ['france', 46.60, 2.40],
  ['spain', 40.20, -3.60], ['portugal', 39.60, -8.10], ['italy', 42.80, 12.50],
  ['united kingdom', 53.40, -1.80], ['uk', 53.40, -1.80], ['ireland', 53.20, -8.00],
  ['netherlands', 52.20, 5.50], ['belgium', 50.60, 4.60], ['switzerland', 46.80, 8.20],
  ['austria', 47.60, 14.10], ['czechia', 49.80, 15.30], ['czech republic', 49.80, 15.30],
  ['slovakia', 48.70, 19.50], ['hungary', 47.20, 19.40], ['romania', 45.90, 25.00],
  ['bulgaria', 42.70, 25.20], ['greece', 39.10, 21.80], ['croatia', 45.10, 15.50],
  ['serbia', 44.20, 20.90], ['sweden', 62.00, 15.00], ['norway', 61.20, 9.00],
  ['denmark', 56.00, 9.50], ['finland', 64.50, 26.00], ['estonia', 58.60, 25.00],
  ['latvia', 56.90, 24.60], ['lithuania', 55.20, 23.90], ['ukraine', 49.00, 31.20],
  ['russia', 55.80, 37.60], ['turkey', 39.00, 35.00], ['iceland', 64.90, -18.60],
  ['usa', 39.80, -98.60], ['united states', 39.80, -98.60], ['canada', 56.10, -106.30],
  ['mexico', 23.60, -102.50], ['brazil', -12.00, -52.00], ['argentina', -35.00, -64.00],
  ['chile', -33.00, -71.00], ['colombia', 4.50, -74.00], ['peru', -9.20, -75.00],
  ['venezuela', 7.10, -66.20], ['uruguay', -32.80, -56.00], ['cuba', 21.60, -79.00],
  ['egypt', 26.80, 30.80], ['morocco', 31.80, -6.50], ['algeria', 28.00, 2.60],
  ['tunisia', 34.10, 9.60], ['libya', 27.00, 17.20], ['nigeria', 9.60, 8.10],
  ['ghana', 7.90, -1.00], ['kenya', 0.50, 37.90], ['ethiopia', 9.10, 40.50],
  ['south africa', -30.60, 24.60], ['senegal', 14.50, -14.50], ['tanzania', -6.40, 34.90],
  ['sudan', 15.50, 30.20], ['israel', 31.40, 34.90], ['saudi arabia', 23.90, 45.00],
  ['united arab emirates', 24.00, 54.00], ['uae', 24.00, 54.00], ['qatar', 25.30, 51.20],
  ['iran', 32.40, 53.70], ['iraq', 33.20, 43.70], ['pakistan', 29.00, 68.50],
  ['india', 21.00, 78.00], ['bangladesh', 23.70, 90.40], ['sri lanka', 7.60, 80.70],
  ['china', 32.00, 110.00], ['japan', 36.20, 138.30], ['south korea', 36.50, 127.80],
  ['korea', 36.50, 127.80], ['thailand', 15.10, 101.00], ['vietnam', 16.00, 107.80],
  ['philippines', 12.90, 121.80], ['indonesia', -2.50, 118.00], ['malaysia', 3.80, 109.00],
  ['singapore', 1.35, 103.82], ['australia', -25.00, 134.00], ['new zealand', -41.80, 172.80],
  ['fiji', -17.80, 178.00], ['taiwan', 23.70, 120.90], ['hong kong', 22.35, 114.15],
];

// The rest of the world. COUNTRIES above was grown by hand as bottles arrived;
// every other sovereign country had no point at all, so a voyage aimed there
// fell back to a nameless mid-ocean coordinate. country-points.js supplies the
// remaining 195, appended (never overriding) so existing entries keep the exact
// values their stored voyages were built from.
for (const row of require('./country-points')) {
  if (!COUNTRIES.some((c) => c[0] === row[0])) COUNTRIES.push(row);
}

const stripCountry = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Look up a country's representative point. Returns {name, lat, lon} or null. */
function countryCentroid(country) {
  const q = stripCountry(country);
  if (!q) return null;
  for (const [name, lat, lon] of COUNTRIES) {
    if (q === name) return { name: country, lat, lon };
  }
  for (const [name, lat, lon] of COUNTRIES) {
    if (q.includes(name) || name.includes(q)) return { name: country, lat, lon };
  }
  return null;
}

module.exports = { lookupCity, oceanFallback, countryCentroid, CITIES, COUNTRIES };

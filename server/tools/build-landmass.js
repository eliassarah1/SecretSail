'use strict';
/**
 * Build server/landmass.js from a Natural Earth land GeoJSON.
 *
 * Fast scanline rasteriser: for every ring we walk ONLY the rows its latitude
 * span covers, compute the x-crossings of that scanline with the ring edges,
 * sort them, and fill the inside spans. That is O(rows_in_ring x edges) rather
 * than testing every cell against every ring — the difference between minutes
 * and seconds on the 10m dataset (~4,000 rings).
 *
 * Usage: node tools/build-landmass.js <geojson> <out.js> [res]
 */
const fs = require('fs');
const path = require('path');

const SRC = process.argv[2] || '/tmp/ne10.json';
const OUT = process.argv[3] || path.join(__dirname, '..', 'landmass.js');
const RES = Number(process.argv[4] || 0.1);   // degrees per cell

const LAT_N = 90, LON_W = -180;
const COLS = Math.round(360 / RES);
const ROWS = Math.round(180 / RES);

const t0 = Date.now();
const gj = JSON.parse(fs.readFileSync(SRC, 'utf8'));

function ringsOf(geom, acc) {
  if (!geom) return;
  if (geom.type === 'Polygon') {
    for (const ring of geom.coordinates) acc.push(ring);
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates) for (const ring of poly) acc.push(ring);
  } else if (geom.type === 'GeometryCollection') {
    for (const g of geom.geometries || []) ringsOf(g, acc);
  }
}
const rings = [];
for (const f of gj.features || []) ringsOf(f.geometry, rings);

const bits = new Uint8Array(COLS * ROWS);

/** Fill a single ring using scanline even-odd. */
function fillRing(ring) {
  let mny = 90, mxy = -90;
  for (const [, y] of ring) { if (y < mny) mny = y; if (y > mxy) mxy = y; }
  const r0 = Math.max(0, Math.floor((LAT_N - mxy) / RES));
  const r1 = Math.min(ROWS - 1, Math.ceil((LAT_N - mny) / RES));
  const n = ring.length;
  for (let r = r0; r <= r1; r++) {
    const lat = LAT_N - (r + 0.5) * RES;
    const xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      if ((yi > lat) !== (yj > lat)) {
        xs.push(((xj - xi) * (lat - yi)) / (yj - yi) + xi);
      }
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      let c0 = Math.ceil((xs[k] - LON_W) / RES - 0.5);
      let c1 = Math.floor((xs[k + 1] - LON_W) / RES - 0.5);
      if (c0 < 0) c0 = 0; if (c1 >= COLS) c1 = COLS - 1;
      const base = r * COLS;
      for (let c = c0; c <= c1; c++) bits[base + c] = 1;
    }
  }
}

for (let i = 0; i < rings.length; i++) {
  fillRing(rings[i]);
  if (i % 500 === 0) process.stderr.write(`  ring ${i}/${rings.length}\r`);
}

// Erosion: drop one-cell land specks so a coast snap never lands on a rock.
const eroded = bits.slice();
function at(r, c) {
  if (r < 0 || r >= ROWS) return 0;
  c = ((c % COLS) + COLS) % COLS;
  return bits[r * COLS + c];
}
for (let r = 1; r < ROWS - 1; r++) {
  for (let c = 0; c < COLS; c++) {
    if (!bits[r * COLS + c]) continue;
    let water = 0;
    for (const [dr, dc] of [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]) {
      if (!at(r + dr, c + dc)) water++;
    }
    if (water >= 7) eroded[r * COLS + c] = 0;
  }
}

let landCells = 0;
for (let i = 0; i < eroded.length; i++) if (eroded[i]) landCells++;

const packed = Buffer.alloc(Math.ceil(eroded.length / 8));
for (let i = 0; i < eroded.length; i++) if (eroded[i]) packed[i >> 3] |= 1 << (i & 7);
const b64 = packed.toString('base64');

const out = `'use strict';
/**
 * Real world land mask, generated from Natural Earth coastlines.
 *
 * DO NOT EDIT BY HAND — regenerate with tools/build-landmass.js.
 *
 * Grid: ${COLS} x ${ROWS} cells at ${RES} deg, packed 1 bit/cell and base64'd.
 * Row 0 is the north pole (+90), column 0 is 180W. isLand() maps a lat/lon to
 * its cell and reads the bit \u2014 an offline, dependency-free land/sea test.
 *
 * Source: Natural Earth ne_10m_land (public domain). ${RES}deg keeps island
 * chains (Japan, Indonesia, the Aegean) intact, which a coarser grid blurred
 * into the sea.
 */
const COLS = ${COLS};
const ROWS = ${ROWS};
const RES = ${RES};
const LAT_N = ${LAT_N};
const LON_W = ${LON_W};
const DATA = Buffer.from(
  '${b64}',
  'base64'
);
function isLand(lat, lon) {
  if (lat > 90 || lat < -90) return false;
  let x = lon;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  let c = Math.floor((x - LON_W) / RES);
  let r = Math.floor((LAT_N - lat) / RES);
  if (c < 0) c = 0; if (c >= COLS) c = COLS - 1;
  if (r < 0) r = 0; if (r >= ROWS) r = ROWS - 1;
  const i = r * COLS + c;
  return (DATA[i >> 3] & (1 << (i & 7))) !== 0;
}
module.exports = { isLand, COLS, ROWS, RES };
`;

fs.writeFileSync(OUT, out);
console.log(`rings: ${rings.length} | landCells: ${landCells} | size: ${Math.round(out.length/1024)} KB | ${((Date.now()-t0)/1000).toFixed(1)}s -> ${OUT}`);

/**
 * The voyage chart, rendered on the SERVER.
 *
 * This is the Node twin of src/pdf/trackMap.js. That file composes the chart on
 * a <canvas>, which the server does not have, so the paid book pressed on the
 * server came out with `map: 'none'` — the PDF a paying user downloaded had no
 * track strip at all, while the old browser-pressed one did (reported by Elias,
 * 2026-10-25).
 *
 * Same rules as the browser version:
 *   1. The chart shows where the bottle HAS BEEN, never where it is going.
 *   2. A tile that fails is skipped; it can never fail the whole book.
 *   3. No words burned into the raster — the PDF printer draws those.
 *   4. The whole track always fits: the crop grows until every point is inside.
 *
 * Pixels are composed by hand (tiles -> raw RGBA buffer -> palette -> resize)
 * and the furniture (wind lines, frame, rose, course, ends) is an SVG overlay
 * flattened with sharp. No canvas, no headless browser.
 */
const TILE = 256;
const OCEAN =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile';

/* Tea-stained palette: the sea is old paper, the land is olive, ink is brown. */
const SEA = [222, 205, 168];
const SEA_DEEP = [204, 184, 143];
const LAND = [232, 214, 174];
const LAND_HIGH = [243, 230, 199];
const INK = '#5a3a1c';
const TRAIL = '#8e2b1f';
const BG = [198, 219, 230]; // the old '#c6dbe6' fill under the tiles

let sharp = null;
function lib() {
  if (!sharp) sharp = require('sharp');
  return sharp;
}

const clampLat = (lat) => Math.max(-85.0511, Math.min(85.0511, Number(lat) || 0));

function project(lat, lon, z) {
  const world = TILE * Math.pow(2, z);
  const x = ((lon + 180) / 360) * world;
  const s = Math.sin((clampLat(lat) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
  return { x, y };
}

/** Take the short way round the date line, so a Pacific track is one line. */
function unwrap(points) {
  if (!points.length) return [];
  const out = [{ lat: points[0].lat, lon: points[0].lon }];
  for (let i = 1; i < points.length; i++) {
    let lon = points[i].lon;
    const prev = out[i - 1].lon;
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    out.push({ lat: points[i].lat, lon });
  }
  return out;
}

function boundsOf(points) {
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
    minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
  }
  return { minLat, maxLat, minLon, maxLon };
}

function pickZoom(bb, w, h, pad, maxZoom) {
  const zMin = Math.max(1, Math.ceil(Math.log2(Math.max(w, h) / TILE)));
  for (let z = maxZoom; z >= zMin; z--) {
    const a = project(bb.maxLat, bb.minLon, z);
    const b = project(bb.minLat, bb.maxLon, z);
    if (Math.abs(b.x - a.x) <= w * pad && Math.abs(b.y - a.y) <= h * pad) return z;
  }
  return zMin;
}

function cropFor(bb, w, h, z, pad) {
  const a = project(bb.maxLat, bb.minLon, z);
  const b = project(bb.minLat, bb.maxLon, z);
  let bw = Math.abs(b.x - a.x) / pad;
  let bh = Math.abs(b.y - a.y) / pad;
  const aspect = w / h;
  if (bw / bh > aspect) bh = bw / aspect;
  else bw = bh * aspect;
  bw += 4; bh += 4;
  return { left: (a.x + b.x) / 2 - bw / 2, top: (a.y + b.y) / 2 - bh / 2, width: bw, height: bh };
}

/* One process-wide tile cache: a book of thirty bottles over the same ocean
 * would otherwise refetch the same tiles thirty times. */
const tileCache = new Map();
const TILE_TTL = 6 * 3600e3;

async function getTile(z, x, y) {
  const n = Math.pow(2, z);
  const tx = ((x % n) + n) % n;
  const key = `${z}/${tx}/${y}`;
  const hit = tileCache.get(key);
  if (hit && Date.now() - hit.at < TILE_TTL) return hit.pixels;
  try {
    const res = await fetch(`${OCEAN}/${z}/${y}/${tx}`, {
      signal: AbortSignal.timeout(9000),
      headers: { 'User-Agent': 'SecretSail book press (server-side chart)' },
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const { data, info } = await lib()(buf)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const px = { data, width: info.width, height: info.height, channels: info.channels };
    tileCache.set(key, { at: Date.now(), pixels: px });
    if (tileCache.size > 900) tileCache.delete(tileCache.keys().next().value);
    return px;
  } catch {
    return null; // a failed tile must never fail the book
  }
}

/** Two inks: sea where the tile is blue, land where it is not. */
function tone(d, len) {
  for (let i = 0; i < len; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let c;
    if (b - r > 7) {
      const t = Math.max(0, Math.min(1, (lum - 150) / 70));
      c = [SEA_DEEP[0] + (SEA[0] - SEA_DEEP[0]) * t,
           SEA_DEEP[1] + (SEA[1] - SEA_DEEP[1]) * t,
           SEA_DEEP[2] + (SEA[2] - SEA_DEEP[2]) * t];
    } else {
      const t = Math.max(0, Math.min(1, (lum - 155) / 75));
      c = [LAND[0] + (LAND_HIGH[0] - LAND[0]) * t,
           LAND[1] + (LAND_HIGH[1] - LAND[1]) * t,
           LAND[2] + (LAND_HIGH[2] - LAND[2]) * t];
    }
    d[i] = Math.round(c[0]); d[i + 1] = Math.round(c[1]); d[i + 2] = Math.round(c[2]);
    d[i + 3] = 255;
  }
}

/** An eight-point rose, as on the charts of the old pilots. */
function roseSvg(cx, cy, r) {
  const parts = [];
  for (let k = 0; k < 8; k++) {
    const a = (Math.PI / 4) * k;
    const len = k % 2 === 0 ? r : r * 0.55;
    const wdt = k % 2 === 0 ? r * 0.11 : r * 0.08;
    const tip = [cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    const b1 = [cx + Math.cos(a + Math.PI / 2) * wdt, cy + Math.sin(a + Math.PI / 2) * wdt];
    const b2 = [cx + Math.cos(a - Math.PI / 2) * wdt, cy + Math.sin(a - Math.PI / 2) * wdt];
    const f = (pts, fill, op) =>
      `<polygon points="${pts.map((p) => p.map((v) => v.toFixed(2)).join(',')).join(' ')}" fill="${fill}" fill-opacity="${op}"/>`;
    parts.push(f([[cx, cy], b1, tip], k % 2 ? '#f0e2c4' : INK, k % 2 ? 0.85 : 0.85));
    parts.push(f([[cx, cy], b2, tip], INK, 0.55));
  }
  parts.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${(r * 0.16).toFixed(2)}" fill="#f0e2c4" stroke="${INK}" stroke-opacity="0.7" stroke-width="${Math.max(1, r * 0.05).toFixed(2)}"/>`);
  parts.push(`<circle cx="${cx.toFixed(2)}" cy="${cy.toFixed(2)}" r="${r.toFixed(2)}" fill="none" stroke="${INK}" stroke-opacity="0.7" stroke-width="${Math.max(1, r * 0.05).toFixed(2)}"/>`);
  return parts.join('');
}

function overlaySvg(w, h, pxy) {
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`];

  // wind lines, from the middle of the chart
  const wind = Math.max(1, w / 1100);
  for (let k = 0; k < 8; k++) {
    const a = (Math.PI * 2 * k) / 8;
    out.push(`<line x1="${w / 2}" y1="${h / 2}" x2="${(w / 2 + Math.cos(a) * w).toFixed(2)}" y2="${(h / 2 + Math.sin(a) * w).toFixed(2)}" stroke="${INK}" stroke-opacity="0.16" stroke-width="${wind.toFixed(2)}"/>`);
  }

  // double frame, like a chart plate
  const fw = Math.max(2, w / 380);
  out.push(`<rect x="${(fw * 2.5).toFixed(2)}" y="${(fw * 2.5).toFixed(2)}" width="${(w - fw * 5).toFixed(2)}" height="${(h - fw * 5).toFixed(2)}" fill="none" stroke="${INK}" stroke-opacity="0.8" stroke-width="${(fw * 2.4).toFixed(2)}"/>`);
  out.push(`<rect x="${(fw * 5.5).toFixed(2)}" y="${(fw * 5.5).toFixed(2)}" width="${(w - fw * 11).toFixed(2)}" height="${(h - fw * 11).toFixed(2)}" fill="none" stroke="${INK}" stroke-opacity="0.5" stroke-width="${(fw * 0.9).toFixed(2)}"/>`);

  out.push(roseSvg(w * 0.9, h * 0.24, Math.min(w, h) * 0.12));

  const d = pxy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
  const dash = `${Math.max(1.5, w / 600).toFixed(2)} ${Math.max(6, w / 130).toFixed(2)}`;

  // the trail: a pale halo, then a dotted red course
  out.push(`<path d="${d}" fill="none" stroke="rgba(255,250,240,0.55)" stroke-width="${Math.max(4, w / 150).toFixed(2)}" stroke-linejoin="round" stroke-linecap="round"/>`);
  out.push(`<path d="${d}" fill="none" stroke="${TRAIL}" stroke-width="${Math.max(2, w / 350).toFixed(2)}" stroke-dasharray="${dash}" stroke-linejoin="round" stroke-linecap="round"/>`);

  const [stx, sty] = pxy[0];
  const [ex, ey] = pxy[pxy.length - 1];

  // where it was thrown: a small ring
  out.push(`<circle cx="${stx.toFixed(2)}" cy="${sty.toFixed(2)}" r="${Math.max(4, w / 150).toFixed(2)}" fill="none" stroke="${INK}" stroke-opacity="0.85" stroke-width="${Math.max(1.5, w / 500).toFixed(2)}"/>`);
  out.push(`<circle cx="${stx.toFixed(2)}" cy="${sty.toFixed(2)}" r="${Math.max(1.6, w / 450).toFixed(2)}" fill="${INK}"/>`);

  // where it is now: the X
  const k = Math.max(7, w / 85);
  out.push(`<path d="M${(ex - k).toFixed(2)},${(ey - k).toFixed(2)} L${(ex + k).toFixed(2)},${(ey + k).toFixed(2)} M${(ex + k).toFixed(2)},${(ey - k).toFixed(2)} L${(ex - k).toFixed(2)},${(ey + k).toFixed(2)}" stroke="${TRAIL}" stroke-width="${(k * 0.28).toFixed(2)}" stroke-linecap="round"/>`);

  out.push('</svg>');
  return out.join('');
}

/**
 * Compose the chart.
 *
 * @param {Array}  points  [{lat, lon}] the trail, oldest first
 * @param {Object} opts    { w, h, maxZoom }
 * @returns {Promise<null|{img, mime, w, h, start:[x,y], end:[x,y], zoom}>}
 *          positions are fractions of the image, ready for the PDF printer.
 */
async function makeTrack(points, opts = {}) {
  const pts = unwrap((points || []).filter((p) => p && p.lat != null && p.lon != null));
  if (pts.length < 2) return null;

  const w = opts.w || 900;
  const h = opts.h || 400;
  const pad = 0.9;
  const bb = boundsOf(pts);
  const z = pickZoom(bb, w, h, pad, opts.maxZoom || 8);
  const crop = cropFor(bb, w, h, z, pad);
  const cw = Math.max(1, Math.round(crop.width));
  const chh = Math.max(1, Math.round(crop.height));

  // stitch the tiles at their natural scale first, then fit the frame
  const canvas = Buffer.alloc(cw * chh * 4);
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = BG[0]; canvas[i + 1] = BG[1]; canvas[i + 2] = BG[2]; canvas[i + 3] = 255;
  }

  const x0 = Math.floor(crop.left / TILE), x1 = Math.floor((crop.left + crop.width) / TILE);
  const y0 = Math.floor(crop.top / TILE), y1 = Math.floor((crop.top + crop.height) / TILE);
  const maxTile = Math.pow(2, z) - 1;
  const jobs = [];
  for (let tx = x0; tx <= x1; tx++) {
    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty > maxTile) continue;
      jobs.push(
        getTile(z, tx, ty).then((px) => {
          if (!px) return;
          const dx = Math.round(tx * TILE - crop.left);
          const dy = Math.round(ty * TILE - crop.top);
          const ch = px.channels;
          for (let sy = 0; sy < px.height; sy++) {
            const ty2 = dy + sy;
            if (ty2 < 0 || ty2 >= chh) continue;
            const sx0 = Math.max(0, -dx);
            const sx1 = Math.min(px.width, cw - dx);
            if (sx1 <= sx0) continue;
            const srcOff = (sy * px.width + sx0) * ch;
            const dstOff = (ty2 * cw + dx + sx0) * 4;
            const run = (sx1 - sx0) * 4;
            if (ch === 4) {
              px.data.copy(canvas, dstOff, srcOff, srcOff + run);
            } else {
              for (let k = 0; k < sx1 - sx0; k++) {
                const s = srcOff + k * ch, t = dstOff + k * 4;
                canvas[t] = px.data[s]; canvas[t + 1] = px.data[s + 1];
                canvas[t + 2] = px.data[s + 2]; canvas[t + 3] = 255;
              }
            }
          }
        })
      );
    }
  }
  // Four at a time, like the browser: a book must not open thirty sockets.
  for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4));

  tone(canvas, canvas.length);

  const basePng = await lib()(canvas, { raw: { width: cw, height: chh, channels: 4 } })
    .resize(w, h, { fit: 'fill', kernel: 'lanczos3' })
    .png()
    .toBuffer();

  const sx = w / crop.width;
  const sy = h / crop.height;
  const pxy = pts.map((p) => {
    const q = project(p.lat, p.lon, z);
    return [(q.x - crop.left) * sx, (q.y - crop.top) * sy];
  });

  const jpeg = await lib()(basePng)
    .composite([{ input: Buffer.from(overlaySvg(w, h, pxy)), top: 0, left: 0 }])
    .jpeg({ quality: 88, chromaSubsampling: '4:4:4' })
    .toBuffer();

  const [stx, sty] = pxy[0];
  const [ex, ey] = pxy[pxy.length - 1];

  return {
    img: 'data:image/jpeg;base64,' + jpeg.toString('base64'),
    mime: 'JPEG',
    w,
    h,
    zoom: z,
    start: [stx / w, sty / h],
    end: [ex / w, ey / h],
  };
}

module.exports = { makeTrack };

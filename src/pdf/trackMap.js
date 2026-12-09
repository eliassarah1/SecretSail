/**
 * The track of one bottle, drawn as a small tea-stained chart for the book.
 *
 * jsPDF can place an image but cannot draw a map, so the chart is composed here
 * from the same keyless Esri ocean tiles the Sea page uses, toned down to two
 * inks (parchment sea, olive land) and dressed with the furniture of an old
 * chart: wind lines, a rose, a dotted trail, an X where the bottle is now.
 *
 * Rules:
 *   1. The chart shows where the bottle HAS BEEN, never where it is going.
 *   2. A tile that fails is skipped; it can never fail the whole book.
 *   3. No words are burned into the raster — jsPDF prints those, so they stay
 *      sharp at any zoom of the PDF.
 *   4. The whole track always fits: the crop is shaped to the frame and grown
 *      until every point is inside it, so no dot is ever clipped.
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

/** Largest zoom at which the track fits, never past the point where one world
 *  is narrower than the frame (below that the continents would repeat). */
function pickZoom(bb, w, h, pad, maxZoom) {
  const zMin = Math.max(1, Math.ceil(Math.log2(Math.max(w, h) / TILE)));
  for (let z = maxZoom; z >= zMin; z--) {
    const a = project(bb.maxLat, bb.minLon, z);
    const b = project(bb.minLat, bb.maxLon, z);
    if (Math.abs(b.x - a.x) <= w * pad && Math.abs(b.y - a.y) <= h * pad) return z;
  }
  return zMin;
}

/** The piece of the world that fills a w:h frame and still holds the track. */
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

const tileCache = new Map();

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('tile failed'));
    img.src = url;
  });
}

function getTile(z, x, y) {
  const n = Math.pow(2, z);
  const tx = ((x % n) + n) % n;
  const key = `${z}/${tx}/${y}`;
  if (tileCache.has(key)) return tileCache.get(key);
  const p = loadImage(`${OCEAN}/${z}/${y}/${tx}`).catch(() => null);
  tileCache.set(key, p);
  return p;
}

/** Two inks: sea where the tile is blue, land where it is not. */
function tone(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let c;
    if (b - r > 7) {
      const t = Math.max(0, Math.min(1, (lum - 150) / 70));
      c = SEA_DEEP.map((v, k) => Math.round(v + (SEA[k] - v) * t));
    } else {
      const t = Math.max(0, Math.min(1, (lum - 155) / 75));
      c = LAND.map((v, k) => Math.round(v + (LAND_HIGH[k] - v) * t));
    }
    d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2];
  }
  ctx.putImageData(img, 0, 0);
}

/** An eight-point rose, as on the charts of the old pilots. */
function rose(ctx, cx, cy, r) {
  ctx.save();
  for (let k = 0; k < 8; k++) {
    const a = (Math.PI / 4) * k;
    const len = k % 2 === 0 ? r : r * 0.55;
    const wdt = k % 2 === 0 ? r * 0.11 : r * 0.08;
    const tip = [cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    const b1 = [cx + Math.cos(a + Math.PI / 2) * wdt, cy + Math.sin(a + Math.PI / 2) * wdt];
    const b2 = [cx + Math.cos(a - Math.PI / 2) * wdt, cy + Math.sin(a - Math.PI / 2) * wdt];
    ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.lineTo(b1[0], b1[1]); ctx.lineTo(tip[0], tip[1]); ctx.closePath();
    ctx.fillStyle = k % 2 ? 'rgba(240,226,196,0.85)' : 'rgba(90,58,28,0.85)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.lineTo(b2[0], b2[1]); ctx.lineTo(tip[0], tip[1]); ctx.closePath();
    ctx.fillStyle = 'rgba(90,58,28,0.55)';
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(90,58,28,0.7)';
  ctx.lineWidth = Math.max(1, r * 0.05);
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#f0e2c4';
  ctx.beginPath(); ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2); ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Compose the chart.
 *
 * @param {Array}  points  [{lat, lon}] the trail, oldest first
 * @param {Object} opts    { w, h, maxZoom }
 * @returns {Promise<null|{img, mime, w, h, start:[x,y], end:[x,y], zoom}>}
 *          positions are fractions of the image, ready for jsPDF labels.
 */
export async function makeTrack(points, opts = {}) {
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
  const raw = document.createElement('canvas');
  raw.width = cw;
  raw.height = chh;
  const rg = raw.getContext('2d');
  rg.fillStyle = '#c6dbe6';
  rg.fillRect(0, 0, cw, chh);

  const x0 = Math.floor(crop.left / TILE), x1 = Math.floor((crop.left + crop.width) / TILE);
  const y0 = Math.floor(crop.top / TILE), y1 = Math.floor((crop.top + crop.height) / TILE);
  const maxTile = Math.pow(2, z) - 1;
  const jobs = [];
  for (let tx = x0; tx <= x1; tx++) {
    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty > maxTile) continue;
      jobs.push(
        getTile(z, tx, ty).then((img) => {
          if (!img) return;
          rg.drawImage(img, Math.round(tx * TILE - crop.left), Math.round(ty * TILE - crop.top));
        })
      );
    }
  }
  await Promise.all(jobs);

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const g = out.getContext('2d');
  g.drawImage(raw, 0, 0, cw, chh, 0, 0, w, h);
  tone(g, w, h);

  const sx = w / crop.width;
  const sy = h / crop.height;
  const pxy = pts.map((p) => {
    const q = project(p.lat, p.lon, z);
    return [(q.x - crop.left) * sx, (q.y - crop.top) * sy];
  });

  // wind lines, from the middle of the chart
  g.save();
  g.strokeStyle = 'rgba(90,58,28,0.16)';
  g.lineWidth = Math.max(1, w / 1100);
  for (let k = 0; k < 8; k++) {
    const a = (Math.PI * 2 * k) / 8;
    g.beginPath();
    g.moveTo(w / 2, h / 2);
    g.lineTo(w / 2 + Math.cos(a) * w, h / 2 + Math.sin(a) * w);
    g.stroke();
  }
  g.restore();

  // double frame, like a chart plate
  const fw = Math.max(2, w / 380);
  g.strokeStyle = 'rgba(90,58,28,0.8)';
  g.lineWidth = fw * 2.4;
  g.strokeRect(fw * 2.5, fw * 2.5, w - fw * 5, h - fw * 5);
  g.strokeStyle = 'rgba(90,58,28,0.5)';
  g.lineWidth = fw * 0.9;
  g.strokeRect(fw * 5.5, fw * 5.5, w - fw * 11, h - fw * 11);

  rose(g, w * 0.9, h * 0.24, Math.min(w, h) * 0.12);

  // the trail: a dotted red course
  g.save();
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = 'rgba(255,250,240,0.55)';
  g.lineWidth = Math.max(4, w / 150);
  g.beginPath();
  pxy.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  g.setLineDash([Math.max(1.5, w / 600), Math.max(6, w / 130)]);
  g.strokeStyle = TRAIL;
  g.lineWidth = Math.max(2, w / 350);
  g.beginPath();
  pxy.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.stroke();
  g.restore();

  const [stx, sty] = pxy[0];
  const [ex, ey] = pxy[pxy.length - 1];

  // where it was thrown: a small ring
  g.strokeStyle = 'rgba(90,58,28,0.85)';
  g.lineWidth = Math.max(1.5, w / 500);
  g.beginPath(); g.arc(stx, sty, Math.max(4, w / 150), 0, Math.PI * 2); g.stroke();
  g.fillStyle = INK;
  g.beginPath(); g.arc(stx, sty, Math.max(1.6, w / 450), 0, Math.PI * 2); g.fill();

  // where it is now: the X
  const k = Math.max(7, w / 85);
  g.strokeStyle = TRAIL;
  g.lineWidth = k * 0.28;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(ex - k, ey - k); g.lineTo(ex + k, ey + k);
  g.moveTo(ex + k, ey - k); g.lineTo(ex - k, ey + k);
  g.stroke();

  return {
    img: out.toDataURL('image/jpeg', 0.88),
    mime: 'JPEG',
    w, h, zoom: z,
    start: [stx / w, sty / h],
    end: [ex / w, ey / h],
  };
}

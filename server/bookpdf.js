/**
 * The paid book, rendered on the SERVER.
 *
 * It used to be rendered in the browser from bottles the client already held,
 * which made the paywall decorative: downloadBook() could be called from the
 * console and the €3.99 book appeared for free (2026-10-25 audit). The same
 * pure renderer now runs here, behind the `me.book.paidAt` check, so the file
 * does not exist for an unpaid account.
 *
 * The renderer is copied into ./book by tools/sync-book.sh and marked as ESM
 * there; this file is CommonJS and loads it with `import()`.
 */
const fs = require('fs');
const path = require('path');

const drift = require('./drift');
const { publicTrail } = require('./public');
const { makeTrack } = require('./trackmap-node');

/* The book's chart shape. Kept in step with BOOK_CHART in
 * src/pdf/bookDownload.js ('foot-tall') so the strip on the page has the same
 * proportions as the raster — a different aspect would stretch the coastline. */
const CHART = { w: 1100, h: 476 };

const STATIC_DIR = process.env.STATIC_DIR || path.join(__dirname, '..', 'build.live');

const FONTS = {
  garamond: { file: 'EBGaramond-Regular.ttf' },
  caveat: { file: 'Caveat-Regular.ttf' },
  poppins: { file: 'Poppins.ttf' },
  mono: { file: 'PlexMono.ttf' },
};

let cache = null;
let buildBookFn = null;

/** Fonts + parchment as base64, read once from the served build. */
function loadAssets() {
  if (cache) return cache;
  const fonts = {};
  for (const [key, meta] of Object.entries(FONTS)) {
    const p = path.join(STATIC_DIR, 'pdf-fonts', meta.file);
    fonts[key] = { name: meta.file, b64: fs.readFileSync(p).toString('base64') };
  }
  let paper = null;
  const paperPath = path.join(STATIC_DIR, 'paper.jpg');
  if (fs.existsSync(paperPath)) paper = fs.readFileSync(paperPath).toString('base64');
  cache = { fonts, paper };
  return cache;
}

async function renderer() {
  if (!buildBookFn) {
    const mod = await import('./book/buildBook.js');
    buildBookFn = mod.buildBook;
  }
  return buildBookFn;
}

/**
 * Build the book for one account.
 *
 * @param {Array} messages  server message records, already scoped to the owner
 * @param {(m: any, now: number) => object|null} statusOf  drift status helper
 * @returns {Promise<Buffer>} the PDF bytes
 */
async function buildBookPdf(messages, statusOf, opts = {}) {
  const buildBook = await renderer();
  const assets = loadAssets();
  const now = Date.now();
  const items = (messages || []).map((m) => {
    let driftStatus = null;
    try {
      driftStatus = m.drift ? statusOf(m, now) : null;
    } catch {
      driftStatus = null;
    }
    return {
      id: m.id,
      type: m.type,
      text: m.text,               // already decrypted by the caller
      createdAt: m.createdAt,
      fromName: m.city || m.country || '',
      driftStatus,
      _raw: m,                    // kept only long enough to chart the voyage
    };
  });

  /* The chart strip on each sheet. The browser used to compose it from tiles
   * on a canvas; the server has no canvas, so for a while the paid PDF came out
   * with `map: 'none'` — no track at all (reported 2026-10-25). trackmap-node
   * is the Node twin of that renderer. A bottle with no voyage simply gets no
   * chart, exactly like the browser: it must never fail the press. */
  const chartOne = async (item) => {
    const m = item._raw;
    try {
      if (!m || !m.drift || !m.drift.from || !m.drift.to) return;
      const pos = drift.currentPosition(m.drift, now);
      if (!pos || !pos.position) return;
      const trail = publicTrail(m, pos);
      const points = (trail && trail.points) || [];
      if (points.length < 2) return;
      const track = await makeTrack(points, CHART);
      if (!track) return;
      item.track = { img: track.img, mime: track.mime, start: track.start, end: track.end };
    } catch {
      /* a bottle the sea took has no trail: no chart, no error */
    }
  };
  // Three at a time: each chart is a dozen tile fetches.
  for (let i = 0; i < items.length; i += 3) {
    await Promise.all(items.slice(i, i + 3).map(chartOne));
  }
  for (const item of items) delete item._raw;

  /* 2026-10-28 audit (run-2 NV4). The preview is now pressed HERE, not in the
   * browser. The full renderer used to ship in the public bundle with the cut
   * as an optional argument, so the paid book could be produced client-side by
   * leaving the argument off. Moving the preview server-side is what lets the
   * renderer leave the client bundle entirely. */
  const options = {
    style: 'chart',
    title: 'The bottles I threw',
    map: 'foot-tall',             // same strip the browser book printed
  };
  if (opts.preview) options.preview = { sheets: Number(opts.previewSheets) || 2, price: String(opts.price || '') };

  const doc = buildBook(items, assets, options);
  const ab = doc.output('arraybuffer');
  return Buffer.from(ab);
}

module.exports = { buildBookPdf, loadAssets };

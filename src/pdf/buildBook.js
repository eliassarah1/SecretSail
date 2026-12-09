/**
 * The book you can take off the sea.
 *
 * A bottle is written to be read once, by one stranger. This module turns the
 * bottles you kept into a PDF you own: a cover, then one sheet per bottle —
 * the SAME parchment, the SAME hand and ink the reader saw, with the voyage
 * printed underneath it (where it was thrown from, how long it drifted, how
 * far). The idea is that the PDF should look like something the sea handed
 * back to you, not like an export from a database.
 *
 * Design rules, in order:
 *   1. The sheet is the original parchment photograph — never a colour fill.
 *   2. The message keeps its own type's hand, size and ink (typeThemes.js is
 *      the single source of truth for that; nothing is re-styled here).
 *   3. The voyage line is small and quiet: it is a caption, not the message.
 *   4. Every style lives in STYLES below, so a new look is one entry — the
 *      layout code never knows which style it is drawing.
 *
 * This module is pure: give it messages + assets and it returns a jsPDF doc.
 * It does not fetch, does not touch the DOM, and runs in Node for tests.
 */

import { jsPDF } from 'jspdf';
import { themeFor } from '../typeThemes.js';
import {
  hexToRgb, mix, muted, tracked, measureTracked, wrap, alpha,
  fmtDate, drawRose, drawVellum, handFor,
} from './draw.js';
import { drawEndPage } from './lastPages.js';

/* ------------------------------------------------------------------ styles */

/**
 * One entry per look. `cover`, `sheet` and `type_tag` are the only knobs the
 * layout reads; colours are hex, fonts are keys into `assets.fonts`.
 */
export const STYLES = {
  /**
   * SHIP'S LOG — the captain's logbook. Dark navy cover with a wax seal, then
   * one parchment sheet per bottle. Quiet, nautical, no ornament fighting the
   * handwriting.
   */
  log: {
    key: 'log',
    label: "Ship's Log",
    page: 'a5',
    cover: {
      bg: '#0f1e2b',
      bg2: '#060d14',
      ink: '#eef2f4',
      soft: '#a9bccb',
      rule: '#c9a86a',
      seal: '#8d2f3c',
      titleFont: 'garamond',
      subtitle: 'a log kept by the sea',
    },
    sheet: {
      inset: 9,          // mm of parchment margin left around the page edge
      inkFallback: '#2b3a67',
      caption: '#44505a',
      captionFont: 'poppins',
      captionSize: 7.0,
    },
    tag: { font: 'poppins', size: 5.6, tracking: 0.9 },
  },

  /**
   * SEA CHART — the book as an atlas of what the sea returned. A vellum cover
   * with rhumb lines and a compass rose, then one parchment plate per bottle:
   * the writing sits on paper that shows a waterline rising from its foot, and
   * the voyage is printed on a torn ticket at the bottom edge.
   *
   * `kind` is what the layout switches on. Everything else is data.
   */
  chart: {
    key: 'chart',
    label: 'Sea Chart',
    page: 'a5',
    cover: {
      kind: 'chart',
      board: '#efe4c8',       // vellum board under the parchment photograph
      paperOpacity: 0.5,
      ink: '#2f2716',
      soft: '#5a4a2a',
      rule: '#5b4a29',
      seal: '#8d2f3c',
      titleFont: 'garamond',
      subtitle: 'being a chart of what the sea returned',
    },
    sheet: {
      kind: 'stub',
      inset: 0,               // the plate is full-bleed: paper to the edge
      inkFallback: '#2b3a67',
      caption: '#3d525c',
      captionFont: 'mono',
      captionSize: 6.8,
      water: '#4d7f8f',       // the sea rising at the foot of the page
      ticket: '#efe2c4',      // the vellum band the record is printed on
      stubInk: '#152c35',     // the ticket: the number, the port, the date
      stubSoft: '#3d5a66',    // labels sit one step back, still readable
      rule: '#4a5f6b',
    },
    tag: { font: 'mono', size: 5.4, tracking: 0.8 },
  },
};

/* ----------------------------------------------------------------- helpers */

const mm = (v) => v;
const PAGE_SIZES = { a5: [148, 210], a4: [210, 297] };

/* The shapes a voyage chart can take, and how much of the foot of the sheet
 * each one claims (mm). `aspect` is what the drawing step asks the raster for,
 * so the image is composed at the same proportion it is printed at. */
const MAP_SHAPES = {
  none: { kind: 'none', reserve: 0 },
  ribbon: { kind: 'rect', h: 30, aspect: 117 / 30, reserve: 40 },
  'ribbon-lg': { kind: 'rect', h: 52, aspect: 117 / 52, reserve: 62 },
  foot: { kind: 'band', h: 44, aspect: 148 / 44, reserve: 52 },
  'foot-tall': { kind: 'band', h: 64, aspect: 148 / 64, reserve: 84 },
  medallion: { kind: 'disc', d: 38, reserve: 44 },
  'medallion-lg': { kind: 'disc', d: 56, reserve: 62 },
  atlas: { kind: 'plate', reserve: 0 },
};

const fmtDays = (n) => {
  const v = Number(n) || 0;
  if (v < 1) return 'less than a day';
  if (v < 2) return '1 day';
  return Math.round(v) + ' days';
};

/* -------------------------------------------------------------- the builder */

/**
 * @param {Array} messages  [{ id, type, text, createdAt, fromName, driftStatus }]
 * @param {Object} assets   { fonts: { garamond, caveat, poppins, mono }, paper }
 *                          fonts are { b64, name }, paper is a base64 JPEG.
 * @param {Object} options  { style: 'log', ownerName, title, subtitle }
 * @returns {jsPDF} a document ready for .save() / .output()
 */
export function buildBook(messages = [], assets, options = {}) {
  const style = STYLES[options.style] || STYLES.log;
  const [pw, ph] = PAGE_SIZES[style.page] || PAGE_SIZES.a5;
  const doc = new jsPDF({ unit: 'mm', format: style.page, orientation: 'portrait' });

  /* fonts — embedded once, then referenced by key */
  const FONT = {
    garamond: 'Garamond',
    caveat: 'Caveat',
    poppins: 'Poppins',
    mono: 'PlexMono',
  };
  for (const [key, meta] of Object.entries(assets.fonts || {})) {
    const internal = FONT[key];
    if (!internal || !meta) continue;
    doc.addFileToVFS(meta.name, meta.b64);
    doc.addFont(meta.name, internal, 'normal');
  }
  const setFace = (key, size) => {
    const internal = FONT[key] || FONT.garamond;
    doc.setFont(internal, 'normal');
    doc.setFontSize(size);
    return internal;
  };

  /* ---------------------------------------------------------------- cover */
  const c = style.cover;
  if (c.kind === 'chart') {
    drawChartCover(doc, c, options, messages, pw, ph, assets, setFace);
  } else {
    doc.setFillColor(c.bg);
    doc.rect(0, 0, pw, ph, 'F');
    // a slow vertical wash so the cover is not a flat block
    const steps = 40;
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      doc.setFillColor(...mix(c.bg2, c.bg, t));
      doc.rect(0, (ph / steps) * i, pw, ph / steps + 0.2, 'F');
    }

    // rope frame
    doc.setDrawColor(...hexToRgb(c.rule));
    doc.setLineWidth(0.35);
    doc.rect(8, 8, pw - 16, ph - 16);
    doc.setLineWidth(0.15);
    doc.rect(10, 10, pw - 20, ph - 20);

    // seal
    const sealX = pw / 2, sealY = ph * 0.30, sealR = 11;
    doc.setFillColor(...hexToRgb(c.seal));
    doc.circle(sealX, sealY, sealR, 'F');
    doc.setFillColor(...mix(c.seal, '#000000', 0.18));
    doc.circle(sealX, sealY, sealR - 2.2, 'F');
    setFace('garamond', 8);
    doc.setTextColor(...hexToRgb(c.ink));
    doc.text('SS', sealX, sealY + 2.6, { align: 'center' });

    doc.setTextColor(...hexToRgb(c.ink));
    setFace(c.titleFont, 25);
    const title = options.title || 'The bottles I threw';
    doc.text(title, pw / 2, ph * 0.52, { align: 'center', maxWidth: pw - 34 });

    setFace('garamond', 10);
    doc.setTextColor(...hexToRgb(c.soft));
    doc.text(options.subtitle || c.subtitle, pw / 2, ph * 0.585, { align: 'center' });

    // who / when / how many
    const count = messages.length;
    setFace('poppins', 6.2);
    doc.setTextColor(...hexToRgb(c.rule));
    const meta = `${count} ${count === 1 ? 'bottle' : 'bottles'}  ·  ${
      options.ownerName ? options.ownerName + '  ·  ' : ''
    }${fmtDate(new Date().toISOString())}`;
    tracked(doc, meta.toUpperCase(), (pw - measureTracked(doc, meta.toUpperCase(), 0.9)) / 2, ph * 0.70, 0.9);
  }

  /* ------------------------------------------------------------- the sheets */
  const s = style.sheet;
  const inset = s.inset;
  const textLeft = inset + 12;
  const textRight = pw - inset - (s.kind === 'stub' ? 19 : 12);
  const textWidth = textRight - textLeft;
  /* Which shape the voyage chart takes on a sheet. `none` keeps the old book. */
  const mapVariant = options.map === undefined ? 'none' : options.map;
  const mapShape = MAP_SHAPES[mapVariant] || MAP_SHAPES.none;
  const mapReserve = mapShape.reserve || 0;
  /* A preview is the REAL book, cut short and stamped: the cover, the first
   * `sheets` bottles, then one page that says what is still bound. It uses the
   * same paper, fonts and ink — a preview that looked different would answer
   * the wrong question. */
  const preview = options.preview || null;
  const previewSheets = preview ? Math.max(1, preview.sheets || 2) : Infinity;
  let pageNumber = 1;
  let entryNo = 0;

  for (const m of messages) {
    if (entryNo >= previewSheets) break;
    entryNo += 1;
    const theme = themeFor(m.type);
    const ink = m.ink || theme.ink || s.inkFallback;
    const fontKey = handFor(theme);
    const fontSize = options.textSize || 12.5;
    const lh = options.lineHeight || 6.6;

    // Wrap once, at the real size, so the line breaks are the ones printed.
    setFace(fontKey, fontSize);
    let pending = wrap(doc, m.text, textWidth);

    // ATLAS: some books put the chart on its own plate, before the writing.
    if (mapShape.kind === 'plate' && m.track) {
      doc.addPage();
      pageNumber += 1;
      if (assets.paper) {
        doc.addImage(assets.paper, 'JPEG', inset, inset, pw - inset * 2, ph - inset * 2, undefined, 'FAST');
      } else {
        doc.setFillColor(240, 230, 207);
        doc.rect(inset, inset, pw - inset * 2, ph - inset * 2, 'F');
      }
      drawPlate(doc, m, s, pw, ph, inset, textLeft, textRight, entryNo, setFace);
    }

    // A bottle is one sheet — unless the writing genuinely does not fit. Then
    // the message continues on the next sheet rather than being clipped, and
    // only the LAST sheet of that message carries the voyage caption.
    let first = true;
    while (pending.length || first) {
      doc.addPage();
      pageNumber += 1;

      // parchment, full sheet
      if (assets.paper) {
        doc.addImage(assets.paper, 'JPEG', inset, inset, pw - inset * 2, ph - inset * 2, undefined, 'FAST');
      } else {
        doc.setFillColor(240, 230, 207);
        doc.rect(inset, inset, pw - inset * 2, ph - inset * 2, 'F');
      }

      // A stub plate carries the sea it crossed: a soft waterline rising from
      // the foot, drawn as thin bands so it sits ON the parchment photograph
      // rather than replacing it (jsPDF has no gradient fill).
      if (s.kind === 'stub') drawWaterline(doc, s, pw, ph, inset);

      let y = inset + (s.kind === 'stub' ? 24 : 15);

      if (first && s.kind !== 'stub') {
        // type tag + seal dot
        doc.setFillColor(...hexToRgb(theme.accent || ink));
        doc.circle(textLeft + 1.4, y - 1.1, 1.2, 'F');
        setFace(style.tag.font, style.tag.size);
        doc.setTextColor(...hexToRgb(muted(ink, 0.55)));
        tracked(doc, String(theme.label || m.type || '').toUpperCase(), textLeft + 4.6, y, style.tag.tracking);

        // hairline under the tag
        doc.setDrawColor(...hexToRgb(muted(ink, 0.18)));
        doc.setLineWidth(0.15);
        doc.line(textLeft, y + 4, textRight, y + 4);
      } else if (s.kind !== 'stub') {
        // "continued" — quiet, so the hand stays the loudest thing on the page
        setFace(style.tag.font, style.tag.size);
        doc.setTextColor(...hexToRgb(muted(ink, 0.5)));
        tracked(doc, (String(theme.label || m.type || '') + ' — CONTINUED').toUpperCase(), textLeft, y, style.tag.tracking);
        doc.setDrawColor(...hexToRgb(muted(ink, 0.14)));
        doc.setLineWidth(0.15);
        doc.line(textLeft, y + 4, textRight, y + 4);
      }

      // the message, in its own hand
      setFace(fontKey, fontSize);
      doc.setTextColor(...hexToRgb(ink));

      // The LAST batch must leave room for the voyage chart, the caption and
      // the page number.
      const linesHere = [];
      let ty = y + 13;
      const hasMap = !!(m.track && mapVariant !== 'none');
      const lastBatch = pending.length <= Math.floor((ph - inset - 36 - ty) / lh) + 1;
      const bottom = ph - inset - (lastBatch ? (s.kind === 'stub' ? 38 : 30) + (hasMap ? mapReserve : 0) : 14);
      while (pending.length && ty <= bottom) {
        linesHere.push(pending.shift());
        doc.text(linesHere[linesHere.length - 1], textLeft, ty);
        ty += lh;
      }

      // the voyage: a torn ticket on a stub plate, a quiet caption otherwise
      if (!pending.length && s.kind === 'stub') {
        drawStub(doc, m, s, pw, ph, inset, textLeft, textRight, entryNo, setFace);
      } else if (!pending.length) {
        const ds = m.driftStatus || {};
        const bits = [];
        if (m.fromName) bits.push('thrown from ' + m.fromName);
        if (ds.daysAtSea != null) bits.push(fmtDays(ds.daysAtSea) + ' adrift');
        if (ds.kmDone != null) bits.push(Math.round(ds.kmDone).toLocaleString('en-GB') + ' km');
        const date = fmtDate(m.createdAt);
        if (date) bits.push(date);

        setFace(s.captionFont, s.captionSize);
        doc.setTextColor(...hexToRgb(s.caption));
        const captionLines = wrap(doc, bits.join('  ·  '), textWidth);
        let cy = ph - inset - 12 - (captionLines.length - 1) * 3.2;
        for (const line of captionLines) {
          doc.text(line, textLeft, cy);
          cy += 3.2;
        }
      }

      // the voyage chart: the water it actually crossed, printed on the sheet
      if (!pending.length && hasMap && mapShape.kind !== 'plate') {
        drawTrack(doc, m, s, pw, ph, inset, textLeft, textRight, mapVariant, setFace);
      }

      // page number, bottom right of the sheet (the stub carries its own)
      if (s.kind !== 'stub') {
      setFace(s.captionFont, 6);
      doc.setTextColor(...hexToRgb(muted(ink, 0.5)));
      doc.text(String(pageNumber), textRight, ph - inset - 6, { align: 'right' });
      }

      first = false;
    }

    if (preview) drawPreviewStamp(doc, s, pw, ph);
  }

  /* The preview stops short: say so plainly, on the same paper, and name what
   * is still bound. No blurred squares and no fake pages. */
  if (preview && messages.length > entryNo) {
    drawPreviewLock(doc, s, pw, ph, inset, assets, entryNo, messages.length, preview, setFace);
    return doc;
  }
  if (preview) return doc;

  /* -------------------------------------------------------------- colophon */
  doc.addPage();
  if (c.kind === 'chart') {
    // One closing page, six candidates — lastPages owns the drawing so the
    // book and the menu can never disagree about what option 1 looks like.
    drawEndPage(doc, 'colophon', { c, pw, ph, assets, options, messages, setFace });
    return doc;
  }
  doc.setFillColor(...hexToRgb(c.bg));
  doc.rect(0, 0, pw, ph, 'F');
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.15);
  doc.rect(10, 10, pw - 20, ph - 20);
  setFace('garamond', 11);
  doc.setTextColor(...hexToRgb(c.soft));
  doc.text('What the sea keeps, it keeps for you.', pw / 2, ph / 2 - 3, { align: 'center' });
  setFace('poppins', 5.8);
  doc.setTextColor(...hexToRgb(c.rule));
  tracked(doc, 'SECRETSAIL — A SECRET TOLD TO THE SEA', (pw - measureTracked(doc, 'SECRETSAIL — A SECRET TOLD TO THE SEA', 0.9)) / 2, ph / 2 + 8, 0.9);

  return doc;
}


/* ------------------------------------------------------------ the preview */

/**
 * A soft diagonal stamp across a preview sheet.
 *
 * Deliberately pale: the preview exists to show the hand, the paper and the
 * record band honestly, so the mark must be visible at a glance and still let
 * every word be read. A black bar would hide the thing being sold.
 */
function drawPreviewStamp(doc, s, pw, ph) {
  const ink = hexToRgb(s.stubInk || s.caption || '#2f2716');
  alpha(doc, 0.12);
  doc.setTextColor(...ink);
  doc.setFont('PlexMono', 'normal');
  doc.setFontSize(54);
  doc.text('PREVIEW', pw / 2, ph / 2, { align: 'center', angle: 32 });
  alpha(doc, 1);
}

/**
 * The page the preview ends on.
 *
 * It sits on the same parchment as the sheets, in the same two voices (the
 * serif of the book, the mono of the record band), and it says three true
 * things: how many bottles were shown, how many are still bound, and what the
 * rest costs. Nothing is greyed out and nothing pretends to be a locked page.
 */
function drawPreviewLock(doc, s, pw, ph, inset, assets, shown, total, preview, setFace) {
  doc.addPage();
  if (assets && assets.paper) {
    doc.addImage(assets.paper, 'JPEG', inset, inset, pw - inset * 2, ph - inset * 2, undefined, 'FAST');
  } else {
    doc.setFillColor(240, 230, 207);
    doc.rect(inset, inset, pw - inset * 2, ph - inset * 2, 'F');
  }

  const ink = s.stubInk || '#152c35';
  const soft = s.stubSoft || '#3d5a66';
  const cx = pw / 2;
  const price = (preview && preview.price) || '';

  setFace('mono', 5.6);
  doc.setTextColor(...hexToRgb(soft));
  const mark = 'THE PREVIEW ENDS HERE';
  tracked(doc, mark, cx - measureTracked(doc, mark, 1.1) / 2, ph * 0.34, 1.1);

  setFace('garamond', 19);
  doc.setTextColor(...hexToRgb(ink));
  doc.text('The rest of your book', cx, ph * 0.42, { align: 'center' });
  doc.text('is already bound.', cx, ph * 0.475, { align: 'center' });

  doc.setDrawColor(...hexToRgb(s.rule));
  doc.setLineWidth(0.16);
  alpha(doc, 0.5);
  doc.line(cx - 26, ph * 0.515, cx + 26, ph * 0.515);
  alpha(doc, 1);

  setFace('mono', 6.6);
  doc.setTextColor(...hexToRgb(soft));
  doc.text(`This preview holds ${shown} of ${total} bottles.`, cx, ph * 0.56, { align: 'center' });

  if (price) {
    setFace('mono', 5.6);
    doc.setTextColor(...hexToRgb(soft));
    const head = 'THE FULL BOOK UNLOCKS FOR';
    tracked(doc, head, cx - measureTracked(doc, head, 1.0) / 2, ph * 0.625, 1.0);

    setFace('garamond', 24);
    doc.setTextColor(...hexToRgb(ink));
    doc.text(price, cx, ph * 0.675, { align: 'center' });
  }

  setFace('garamond', 8.6);
  doc.setTextColor(...hexToRgb(soft));
  doc.text('Every sheet, every voyage chart, kept in your account.', cx, ph * 0.735, { align: 'center' });
  doc.text('Your words are never sold — only the binding is.', cx, ph * 0.755, { align: 'center' });
}

/* ------------------------------------------------------- the chart furniture */

/** Where a ray from (cx,cy) at `ang` leaves the rectangle. */
function rayToRect(cx, cy, ang, x0, y0, x1, y1) {
  const dx = Math.cos(ang), dy = Math.sin(ang);
  let t = Infinity;
  if (dx > 1e-6) t = Math.min(t, (x1 - cx) / dx);
  if (dx < -1e-6) t = Math.min(t, (x0 - cx) / dx);
  if (dy > 1e-6) t = Math.min(t, (y1 - cy) / dy);
  if (dy < -1e-6) t = Math.min(t, (y0 - cy) / dy);
  return [cx + dx * t, cy + dy * t];
}

/** The chart cover: rhumb lines, a rose, a ruled frame, the title. */
function drawChartCover(doc, c, options, messages, pw, ph, assets, setFace) {
  drawVellum(doc, c, pw, ph, assets);

  const M = 8, I = 11;
  const cx = pw / 2, cy = ph * 0.335;

  // rhumb lines, then the frame laid over their ends
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.15);
  alpha(doc, 0.14);
  const raysHere = 32;
  const titleLine = ph * 0.5;      // rays stop here: the title is not a chart
  for (let k = 0; k < raysHere; k++) {
    const ang = (Math.PI * 2 * k) / raysHere;
    let [ex, ey] = rayToRect(cx, cy, ang, M, M, pw - M, ph - M);
    if (ey > titleLine) {
      const t = (titleLine - cy) / (ey - cy || 1);
      ex = cx + (ex - cx) * t;
      ey = titleLine;
    }
    doc.line(cx, cy, ex, ey);
  }
  alpha(doc, 1);

  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.5);
  doc.rect(M, M, pw - M * 2, ph - M * 2);
  doc.setLineWidth(0.2);
  doc.rect(I, I, pw - I * 2, ph - I * 2);

  drawRose(doc, cx, cy, 13, c.rule, c.board);

  // north mark, inside the frame at the head
  setFace('mono', 5.4);
  doc.setTextColor(...hexToRgb(c.soft));
  tracked(doc, 'N', pw - I - 9, M + 8, 0);
  doc.setDrawColor(...hexToRgb(c.soft));
  doc.setLineWidth(0.25);
  doc.line(pw - I - 8, M + 9.5, pw - I - 8, M + 15);
  doc.line(pw - I - 8, M + 9.5, pw - I - 10, M + 12);
  doc.line(pw - I - 8, M + 9.5, pw - I - 6, M + 12);

  // title, two lines, tracked small caps
  const title = String(options.title || 'The bottles I threw').toUpperCase();
  setFace(c.titleFont, 16);
  const lines = wrap(doc, title, pw - 34);
  let ty = ph * 0.555;
  doc.setTextColor(...hexToRgb(c.ink));
  for (const line of lines) {
    const w = measureTracked(doc, line, 1.5);
    tracked(doc, line, (pw - w) / 2, ty, 1.5);
    ty += 8.4;
  }

  setFace('garamond', 9.4);
  doc.setTextColor(...hexToRgb(c.soft));
  const sub = options.subtitle || c.subtitle;
  doc.text(sub, pw / 2, ty + 4, { align: 'center' });

  // the number of entries, who kept them, when the book was made
  const count = messages.length;
  setFace('mono', 5.8);
  doc.setTextColor(...hexToRgb('#3f3320'));
  const bits = [
    `${count} ${count === 1 ? 'entry' : 'entries'}`,
    options.ownerName || null,
    fmtDate(new Date().toISOString()).toUpperCase(),
  ].filter(Boolean);
  const meta = bits.join('   ·   ');
  const mw = measureTracked(doc, meta, 0.6);
  tracked(doc, meta, (pw - mw) / 2, ph * 0.885, 0.6);

  // a short rule between the title block and the foot
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.25);
  alpha(doc, 0.45);
  doc.line(pw / 2 - 9, ph * 0.735, pw / 2 + 9, ph * 0.735);
  alpha(doc, 1);

  // a hairline between the sea and the colophon of the cover
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.2);
  alpha(doc, 0.5);
  doc.line(pw / 2 - 13, ph * 0.9, pw / 2 + 13, ph * 0.9);
  alpha(doc, 1);
}

/** ATLAS: the chart on a plate of its own, with the voyage written under it. */
function drawPlate(doc, m, s, pw, ph, inset, textLeft, textRight, entryNo, setFace) {
  const t = m.track;
  if (!t || !t.img) return;
  const soft = s.stubSoft || muted(s.stubInk || s.caption, 0.3);
  const w = textRight - textLeft;
  const h = 150;
  const x = textLeft;
  const y = inset + 14;

  alpha(doc, 0.96);
  doc.addImage(t.img, t.mime || 'JPEG', x, y, w, h, undefined, 'FAST');
  alpha(doc, 1);

  // a plate edge: one firm rule, one hairline inside it
  doc.setDrawColor(...hexToRgb(s.rule));
  doc.setLineWidth(0.3);
  doc.rect(x, y, w, h);
  doc.setLineWidth(0.12);
  doc.rect(x + 1.6, y + 1.6, w - 3.2, h - 3.2);

  // the two ends
  const dot = (d, colour, ring) => {
    if (!d) return;
    const px = x + d[0] * w;
    const py = y + d[1] * h;
    doc.setFillColor(...hexToRgb(colour));
    doc.circle(px, py, 0.9, 'F');
    if (ring) {
      doc.setDrawColor(...hexToRgb(colour));
      doc.setLineWidth(0.14);
      doc.circle(px, py, 1.8, 'S');
    }
  };
  dot(t.start, s.stubInk || '#1f3b47', false);
  dot(t.end, '#8d2f3c', true);

  const ds = m.driftStatus || {};
  const bits = ['THE TRACK SO FAR'];
  if (ds.kmDone != null) bits.push(Math.round(ds.kmDone).toLocaleString('en-GB') + ' KM');
  if (m.fromName) bits.push('FROM ' + String(m.fromName).toUpperCase());
  setFace('mono', 6.4);
  doc.setTextColor(...hexToRgb(s.stubInk || s.caption));
  doc.text(bits.join('   ·   '), x, y + h + 9);

  setFace('mono', 5.4);
  doc.setTextColor(...hexToRgb(soft));
  doc.text(`PLATE ${String(entryNo).padStart(2, '0')}`, x, y + h + 16);
  doc.text('THROWN ◇   ● NOW', textRight, y + h + 16, { align: 'right' });
}

/**
 * The voyage chart — the water this bottle actually crossed, printed on the
 * plate. Three shapes:
 *   ribbon    a framed band across the writing column
 *   foot      the same band, full-bleed, standing in for the foot of the sea
 *   medallion a round portolan inset, the way an old chart pastes one in
 * No label is baked into the raster: the dots and the caption are printed by
 * jsPDF, so they stay sharp at any size the reader zooms to.
 */
function drawTrack(doc, m, s, pw, ph, inset, textLeft, textRight, variant, setFace) {
  const t = m.track;
  if (!t || !t.img) return;
  const ink = s.stubInk || s.caption || '#1f3b47';
  const soft = s.stubSoft || muted(ink, 0.3);
  const ds = m.driftStatus || {};
  const km = ds.kmDone != null ? Math.round(ds.kmDone).toLocaleString('en-GB') + ' KM' : '';
  const from = m.fromName ? String(m.fromName).toUpperCase() : '';
  const head = ['THE TRACK SO FAR', km, from ? 'FROM ' + from : ''].filter(Boolean).join('  ·  ');

  /** The two ends, marked the way the caption names them. */
  const dots = (x, y, w, h) => {
    const r = 0.55;
    // thrown
    if (t.start) {
      doc.setFillColor(...hexToRgb(ink));
      doc.circle(x + t.start[0] * w, y + t.start[1] * h, r, 'F');
    }
    // the present position is the X printed in the chart itself
  };

  const legend = (x, y, align) => {
    setFace('mono', 5.6);
    doc.setTextColor(...hexToRgb(soft));
    doc.text(head, x, y, { align: align || 'left' });
  };

  /**
   * The two ends named where they actually are. A short voyage puts the dots on
   * top of each other, so when they are close the words are pushed apart: the
   * start to the left, the present to the right. A dot near the edge flips its
   * word inwards rather than letting it run off the plate.
   */
  const at = (x, y, w, h) => {
    if (!t.start && !t.end) return;
    const sx = t.start ? x + t.start[0] * w : null;
    const sy = t.start ? y + t.start[1] * h : null;
    const ex = t.end ? x + t.end[0] * w : null;
    const ey = t.end ? y + t.end[1] * h : null;
    const close = sx != null && ex != null && Math.abs(ex - sx) < 16 && Math.abs(ey - sy) < 9;
    const put = (px, py, word, prefer) => {
      if (px == null) return;
      let right = prefer === 'right';
      if (px > x + w - 22) right = true;
      if (px < x + 22) right = false;
      setFace('mono', 5.2);
      doc.setTextColor(...hexToRgb(soft));
      doc.text(word, px + (right ? -2.2 : 2.2), py + 1.5, { align: right ? 'right' : 'left' });
    };
    put(sx, sy, 'THROWN', close ? 'right' : 'left');
    put(ex, ey, 'NOW', close ? 'right' : 'left');
  };

  /** Caption above the chart, and the two ends named where they actually are. */
  const caption = (x, y, w, h, alignRight) => {
    legend(alignRight ? x + w : x, y - 2.4, alignRight ? 'right' : 'left');
    at(x, y, w, h);
  };

  const shape = MAP_SHAPES[variant] || MAP_SHAPES.none;
  const bottomY = ph - inset - 42;    // every chart's foot sits on this line

  if (shape.kind === 'band') {
    // Edge to edge: the chart is printed as a chart plate, not a picture pinned
    // onto the paper, so it runs the full page width and past the parchment
    // margin on both sides.
    const w = pw;
    const h = shape.h;
    const y = bottomY - h;
    alpha(doc, 0.94);
    doc.addImage(t.img, t.mime || 'JPEG', 0, y, w, h, undefined, 'FAST');
    alpha(doc, 1);
    doc.setDrawColor(...hexToRgb(s.rule));
    doc.setLineWidth(0.2);
    alpha(doc, 0.5);
    doc.line(0, y, pw, y);
    doc.line(0, y + h, pw, y + h);
    alpha(doc, 1);
    dots(0, y, w, h);
    caption(inset + 2, y, w - inset * 2 - 4, h, false);
    return;
  }

  if (shape.kind === 'disc') {
    const d = shape.d;
    const x = textRight - d;
    const y = bottomY - d;
    const cx = x + d / 2;
    const cy = y + d / 2;
    alpha(doc, 0.94);
    doc.addImage(t.img, t.mime || 'PNG', x, y, d, d, undefined, 'FAST');
    alpha(doc, 1);
    doc.setDrawColor(...hexToRgb(s.rule));
    doc.setLineWidth(0.3);
    doc.circle(cx, cy, d / 2, 'S');
    doc.setLineWidth(0.12);
    doc.circle(cx, cy, d / 2 + 1.4, 'S');
    dots(x, y, d, d);
    legend(x - 3, y + 2, 'right');
    at(x, y, d, d);
    return;
  }

  // rect — the default
  const w = textRight - textLeft;
  const h = shape.h || w * 0.26;
  const x = textLeft;
  const y = bottomY - h;
  alpha(doc, 0.94);
  doc.addImage(t.img, t.mime || 'JPEG', x, y, w, h, undefined, 'FAST');
  alpha(doc, 1);
  doc.setDrawColor(...hexToRgb(s.rule));
  doc.setLineWidth(0.2);
  alpha(doc, 0.55);
  doc.rect(x, y, w, h);
  alpha(doc, 1);
  dots(x, y, w, h);
  caption(x, y, w, h, false);
}

/** Sea rising from the foot of a plate: thin bands of ink, not a fill. */
function drawWaterline(doc, s, pw, ph, inset) {
  const top = ph - inset - 78;
  const steps = 40;
  const h = (ph - inset - top) / steps;
  for (let i = 0; i < steps; i++) {
    const t = (i + 1) / steps;
    alpha(doc, 0.22 * Math.pow(t, 2.6));
    doc.setFillColor(...hexToRgb(s.water));
    doc.rect(inset, top + h * i, pw - inset * 2, h + 0.25, 'F');
  }
  alpha(doc, 1);
}

/**
 * The ticket at the foot: number, where it was thrown, how long, how far.
 *
 * It used to be two rows of 6pt mono printed straight onto the waterline —
 * blue-grey on rising teal bands, with no labels, so "0 DAYS" and "55 KM" read
 * as loose numbers rather than a record. It is now a vellum band with labelled
 * fields: the labels say what each figure is, the figures are set larger and
 * darker, and the cream wash pins the whole row down so the paper texture and
 * the sea behind it cannot eat the type.
 */
function drawStub(doc, m, s, pw, ph, inset, textLeft, textRight, entryNo, setFace) {
  const y = ph - inset - 20;
  const left = textLeft - 4;
  const right = textRight + 6;

  // The vellum wash. Feathered at its top edge on purpose: a hard rectangle
  // read as a strip pasted over the plate, while a wash that fades into the
  // paper reads as part of the page. It still sits flat enough to hold the
  // record steady against the waterline behind it.
  const FEATHER = 6;
  const steps = 14;
  for (let i = 0; i < steps; i++) {
    const t = (i + 1) / steps;
    alpha(doc, 0.8 * Math.pow(t, 2));
    doc.setFillColor(...hexToRgb(s.ticket || '#efe2c4'));
    doc.rect(0, y - FEATHER + (FEATHER / steps) * i, pw, FEATHER / steps + 0.25, 'F');
  }
  alpha(doc, 0.8);
  doc.rect(0, y, pw, ph - y, 'F');
  alpha(doc, 1);

  // the tear line, on top of the wash so it stays a crisp perforation
  doc.setDrawColor(...hexToRgb(s.rule));
  doc.setLineWidth(0.22);
  doc.setLineDashPattern([1.1, 1.4], 0);
  alpha(doc, 0.55);
  doc.line(left, y, right, y);
  doc.setLineDashPattern([], 0);
  alpha(doc, 1);

  const ds = m.driftStatus || {};
  const days = ds.daysAtSea == null
    ? '—'
    : ds.daysAtSea < 1 ? 'UNDER A DAY' : `${Math.round(ds.daysAtSea)} DAYS`;
  const km = ds.kmDone == null ? '—' : `${Math.round(ds.kmDone).toLocaleString('en-GB')} KM`;
  const from = m.fromName ? String(m.fromName).toUpperCase() : 'UNKNOWN';
  // A fixed three-letter month: toLocaleDateString hands back "Sept" for
  // September in some locales, which makes the date column jump width from
  // sheet to sheet. A log printed by hand would keep one shape.
  const MONTH = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const when = new Date(m.createdAt);
  const date = Number.isNaN(when.getTime())
    ? '—'
    : `${String(when.getDate()).padStart(2, '0')} ${MONTH[when.getMonth()]} ${when.getFullYear()}`;
  const type = String(themeFor(m.type).label || m.type || '').toUpperCase();

  // the stub's own heading: which bottle, and what kind of message it was
  setFace('mono', 5.4);
  doc.setTextColor(...hexToRgb(s.stubSoft || s.caption));
  tracked(doc, `No. ${String(entryNo).padStart(2, '0')}   ·   ${type}`, left, y + 5.4, 0.45);

  const cols = [
    ['THROWN FROM', from],
    ['TIME ADRIFT', days],
    ['DISTANCE', km],
    ['DATE', date],
  ];
  // four equal columns: one rhythm across the band, no column crowding the next
  const col = (right - left) / 4;
  const xs = cols.map((_, i) => left + col * i);

  setFace('mono', 4.2);
  doc.setTextColor(...hexToRgb(s.stubSoft || s.caption));
  cols.forEach(([label], i) => tracked(doc, label, xs[i], y + 9.8, 0.34));

  setFace('mono', 7.4);
  doc.setTextColor(...hexToRgb(s.stubInk || s.caption));
  cols.forEach(([, value], i) => doc.text(value, xs[i], y + 15.8));
}

/* ------------------------------------------------------------------ colour */



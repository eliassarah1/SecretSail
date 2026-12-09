/**
 * The last page of the book — six candidates.
 *
 * A book has to end somewhere, and the ending does a different job depending on
 * which one you print: the colophon records the object, the back cover leaves a
 * feeling, the legend and the tide table carry data the sheets cannot hold.
 *
 * Every variant is drawn in the same vellum, at the same size, so they can be
 * compared honestly. `drawEndPage(doc, key, ctx)` draws onto whatever page is
 * current — the caller decides where it goes, which is what lets the same code
 * fill a real A5 page and sit in a contact sheet.
 */

import { themeFor } from '../typeThemes.js';
import {
  hexToRgb, tracked, measureTracked, alpha,
  fmtDate, drawRose, drawVellum,
} from './draw.js';

const LINE = 'What the sea keeps,';
const LINE2 = 'it keeps for you.';

/** Metadata the caller supplies once. */
const frame = (doc, c, pw, ph) => {
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.5);
  doc.rect(8, 8, pw - 16, ph - 16);
  doc.setLineWidth(0.2);
  doc.rect(11, 11, pw - 22, ph - 22);
};

const foot = (doc, c, pw, ph, setFace, size = 6.4) => {
  setFace('mono', size);
  doc.setTextColor(...hexToRgb('#4a3d24'));
  const w = measureTracked(doc, 'SECRETSAIL', 1.8);
  tracked(doc, 'SECRETSAIL', (pw - w) / 2, ph * 0.86, 1.8);
};

const counts = (messages) => {
  const map = new Map();
  for (const m of messages) {
    const k = m.type || 'secret';
    map.set(k, (map.get(k) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};

/**
 * Bottles per month, as an unbroken run from the first month to the last: an
 * almanac with holes punched out of it is not a table, it is a list.
 */
const monthCounts = (messages) => {
  const map = new Map();
  for (const m of messages) {
    const d = new Date(m.createdAt);
    if (Number.isNaN(d.getTime())) continue;
    const k = d.getFullYear() * 12 + d.getMonth();
    map.set(k, (map.get(k) || 0) + 1);
  }
  if (!map.size) return [];
  const keys = [...map.keys()].sort((a, b) => a - b);
  const out = [];
  for (let k = keys[0]; k <= keys[keys.length - 1]; k++) out.push([k, map.get(k) || 0]);
  return out;
};

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

const drawn = {};

/* ------------------------------------------------------- 1 · the colophon */
drawn.colophon = (doc, ctx) => {
  const { c, pw, ph, assets, options, messages, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);
  frame(doc, c, pw, ph);

  drawRose(doc, pw / 2, ph * 0.245, 9, c.rule, c.board);

  setFace('garamond', 12.6);
  doc.setTextColor(...hexToRgb(c.ink));
  doc.text(LINE, pw / 2, ph * 0.5, { align: 'center' });
  doc.text(LINE2, pw / 2, ph * 0.5 + 7, { align: 'center' });

  const n = messages.length;
  const block = [
    `${n} ${n === 1 ? 'BOTTLE' : 'BOTTLES'} KEPT`,
    'SET IN EB GARAMOND AND CAVEAT',
    `MADE ON ${fmtDate(new Date().toISOString()).toUpperCase()}`,
    options.ownerName ? `THIS COPY IS ${String(options.ownerName).toUpperCase()}'S ALONE` : 'THIS COPY IS YOURS ALONE',
  ];
  setFace('mono', 5.4);
  doc.setTextColor(...hexToRgb('#3f3320'));
  let by = ph * 0.615;
  for (const line of block) {
    const w = measureTracked(doc, line, 0.7);
    tracked(doc, line, (pw - w) / 2, by, 0.7);
    by += 5.2;
  }
  foot(doc, c, pw, ph, setFace);
};

/* ------------------------------------------------------ 2 · the back cover */
drawn.backCover = (doc, ctx) => {
  const { c, pw, ph, assets, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);

  // the rose is the whole picture, so it is almost not there
  alpha(doc, 0.09);
  drawRose(doc, pw / 2, ph * 0.42, 52, c.rule, c.board);
  alpha(doc, 1);

  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.3);
  alpha(doc, 0.55);
  doc.line(pw / 2 - 8, ph * 0.405, pw / 2 + 8, ph * 0.405);
  alpha(doc, 1);

  setFace('garamond', 13.4);
  doc.setTextColor(...hexToRgb(c.ink));
  doc.text(LINE, pw / 2, ph * 0.45, { align: 'center' });
  doc.text(LINE2, pw / 2, ph * 0.45 + 7.4, { align: 'center' });

  setFace('mono', 5.6);
  doc.setTextColor(...hexToRgb('#4a3d24'));
  const w = measureTracked(doc, 'SECRETSAIL', 2.2);
  tracked(doc, 'SECRETSAIL', (pw - w) / 2, ph * 0.9, 2.2);
};

/* ---------------------------------------------------------- 3 · the legend */
drawn.legend = (doc, ctx) => {
  const { c, pw, ph, assets, messages, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);
  frame(doc, c, pw, ph);

  setFace('mono', 5.8);
  doc.setTextColor(...hexToRgb('#5b4a29'));
  const kick = 'L E G E N D';
  const kw = measureTracked(doc, kick, 2.2);
  tracked(doc, kick, (pw - kw) / 2, 30, 2.2);

  setFace('garamond', 8);
  doc.setTextColor(...hexToRgb('#6f6042'));
  doc.text('what the marks on these pages mean', pw / 2, 39, { align: 'center' });

  const rows = counts(messages);
  const n = Math.max(1, rows.length);
  const top = 54;
  const step = Math.min(15, 74 / n);
  const left = 30, right = pw - 30;

  rows.forEach(([type, count], i) => {
    const y = top + step * i;
    const accent = themeFor(type).accent || '#8d2f3c';
    doc.setFillColor(...hexToRgb(accent));
    doc.circle(left, y - 0.9, 1.5, 'F');

    setFace('mono', 5.8);
    doc.setTextColor(...hexToRgb('#3f3320'));
    tracked(doc, String(themeFor(type).label || type).toUpperCase(), left + 6, y, 1.0);

    doc.setTextColor(...hexToRgb('#5b4a29'));
    doc.text(String(count), right, y, { align: 'right' });

    doc.setDrawColor(...hexToRgb('#8d7a52'));
    doc.setLineWidth(0.12);
    doc.setLineDashPattern([0.6, 1.3], 0);
    alpha(doc, 0.6);
    doc.line(left + 6, y + 2.2, right, y + 2.2);
    doc.setLineDashPattern([], 0);
    alpha(doc, 1);
  });

  const yTot = top + step * rows.length + 4;
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.4);
  doc.line(left, yTot, right, yTot);

  const total = messages.length;
  setFace('mono', 5.8);
  doc.setTextColor(...hexToRgb('#3f3320'));
  tracked(doc, `${total} ${total === 1 ? 'ENTRY' : 'ENTRIES'}`, left, yTot + 6, 1.0);
  const year = messages.length ? new Date(messages[messages.length - 1].createdAt).getFullYear() : new Date().getFullYear();
  tracked(doc, String(year), right - measureTracked(doc, String(year), 1.2), yTot + 6, 1.2);

  setFace('mono', 5.0);
  doc.setTextColor(...hexToRgb('#4a3d24'));
  const lines = [`MADE ON ${fmtDate(new Date().toISOString()).toUpperCase()}`,
                 ctx.options.ownerName ? `THIS COPY IS ${String(ctx.options.ownerName).toUpperCase()}'S ALONE` : 'THIS COPY IS YOURS ALONE'];
  let by = 160;
  for (const line of lines) {
    const w = measureTracked(doc, line, 0.8);
    tracked(doc, line, (pw - w) / 2, by, 0.8);
    by += 4.6;
  }
  foot(doc, c, pw, ph, setFace, 5.6);
};

/* ------------------------------------------------------ 4 · the tide table */
drawn.tideTable = (doc, ctx) => {
  const { c, pw, ph, assets, messages, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);
  frame(doc, c, pw, ph);

  setFace('mono', 5.8);
  doc.setTextColor(...hexToRgb('#5b4a29'));
  const kick = 'B Y   M O N T H';
  tracked(doc, kick, (pw - measureTracked(doc, kick, 2.2)) / 2, 30, 2.2);

  setFace('garamond', 8);
  doc.setTextColor(...hexToRgb('#6f6042'));
  doc.text('when the bottles came back', pw / 2, 39, { align: 'center' });

  const months = monthCounts(messages);
  const left = 30, right = pw - 30;
  const top = 56;
  const n = Math.max(1, months.length);
  const step = Math.min(11, 78 / n);

  let lastYear = null;
  months.forEach(([key, count], i) => {
    const y = top + step * i;
    const month = key % 12;
    const year = Math.floor(key / 12);
    setFace('mono', 5.6);
    doc.setTextColor(...hexToRgb('#3f3320'));
    tracked(doc, ROMAN[month], left, y, 1.2);
    if (year !== lastYear) {
      doc.setTextColor(...hexToRgb('#8d7a52'));
      tracked(doc, String(year), left + 16, y, 0.6);
      lastYear = year;
    }

    doc.setTextColor(...hexToRgb('#5b4a29'));
    doc.text(String(count), right, y, { align: 'right' });

    doc.setDrawColor(...hexToRgb('#8d7a52'));
    doc.setLineWidth(0.12);
    doc.setLineDashPattern([0.6, 1.4], 0);
    alpha(doc, 0.5);
    doc.line(left + 25, y + 1.4, right - 6, y + 1.4);
    doc.setLineDashPattern([], 0);
    alpha(doc, 1);
  });

  const yTot = top + step * months.length + 4;
  doc.setDrawColor(...hexToRgb(c.rule));
  doc.setLineWidth(0.4);
  doc.line(left, yTot, right, yTot);

  setFace('mono', 5.8);
  doc.setTextColor(...hexToRgb('#3f3320'));
  tracked(doc, 'TOTAL', left, yTot + 6, 1.2);
  const total = `${messages.length} BOTTLES`;
  doc.text(total, right, yTot + 6, { align: 'right' });

  setFace('mono', 5.0);
  doc.setTextColor(...hexToRgb('#4a3d24'));
  const made = `MADE ON ${fmtDate(new Date().toISOString()).toUpperCase()}`;
  tracked(doc, made, (pw - measureTracked(doc, made, 0.8)) / 2, 166, 0.8);
  const copy = ctx.options.ownerName ? `THIS COPY IS ${String(ctx.options.ownerName).toUpperCase()}'S ALONE` : 'THIS COPY IS YOURS ALONE';
  tracked(doc, copy, (pw - measureTracked(doc, copy, 0.8)) / 2, 171, 0.8);
  foot(doc, c, pw, ph, setFace, 5.6);
};

/* --------------------------------------------------------- 5 · the wax seal */
drawn.waxSeal = (doc, ctx) => {
  const { c, pw, ph, assets, messages, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);

  setFace('caveat', 18);
  doc.setTextColor(...hexToRgb('#3f3320'));
  doc.text('what the sea kept,', pw / 2, ph * 0.36, { align: 'center' });
  doc.text('I keep.', pw / 2, ph * 0.36 + 9, { align: 'center' });

  // the seal: a disc with a rim, a shadow, and the monogram pressed into it
  const cx = pw / 2, cy = ph * 0.565, r = 14;
  alpha(doc, 0.22);
  doc.setFillColor(40, 8, 12);
  doc.circle(cx, cy + 0.8, r + 0.6, 'F');
  alpha(doc, 1);
  doc.setFillColor(141, 47, 60);
  doc.circle(cx, cy, r, 'F');
  doc.setFillColor(122, 38, 50);
  doc.circle(cx, cy, r - 1.6, 'F');
  doc.setFillColor(160, 62, 74);
  doc.circle(cx - 1.4, cy - 1.6, r - 4.2, 'F');
  doc.setTextColor(244, 226, 228);
  setFace('garamond', 13);
  doc.text('SS', cx, cy + 1.8, { align: 'center' });

  const n = messages.length;
  setFace('mono', 5.0);
  doc.setTextColor(...hexToRgb('#4a3d24'));
  const block = [
    `${n} ${n === 1 ? 'BOTTLE' : 'BOTTLES'} · MADE ${fmtDate(new Date().toISOString()).toUpperCase()}`,
    ctx.options.ownerName ? `THIS COPY IS ${String(ctx.options.ownerName).toUpperCase()}'S ALONE` : 'THIS COPY IS YOURS ALONE',
  ];
  let by = ph - 36;
  for (const line of block) {
    tracked(doc, line, (pw - measureTracked(doc, line, 0.8)) / 2, by, 0.8);
    by += 5;
  }
};

/* --------------------------------------------------------- 6 · the endpaper */
drawn.endpaper = (doc, ctx) => {
  const { c, pw, ph, assets, messages, setFace } = ctx;
  drawVellum(doc, c, pw, ph, assets);

  // the top cools, the foot warms: an endpaper, not a page
  const steps = 36;
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    alpha(doc, 0.05);
    doc.setFillColor(...hexToRgb('#8fa7b4'));
    doc.rect(0, (ph * 0.55 / steps) * i, pw, ph * 0.55 / steps + 0.2, 'F');
  }
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    alpha(doc, 0.04 * t);
    doc.setFillColor(...hexToRgb('#7a5a28'));
    doc.rect(0, ph * 0.7 + (ph * 0.3 / steps) * i, pw, ph * 0.3 / steps + 0.2, 'F');
  }
  alpha(doc, 1);

  // the maker's mark: two rings, no words
  const cx = pw / 2, cy = ph * 0.42;
  doc.setDrawColor(...hexToRgb('#5b4a29'));
  doc.setLineWidth(0.35);
  alpha(doc, 0.55);
  doc.circle(cx, cy, 4.2, 'S');
  doc.setLineWidth(0.2);
  doc.circle(cx, cy, 2.6, 'S');
  alpha(doc, 1);

  const n = messages.length;
  setFace('mono', 4.6);
  doc.setTextColor(...hexToRgb('#6f6042'));
  const block = [
    'SECRETSAIL',
    `${n} ${n === 1 ? 'BOTTLE' : 'BOTTLES'} · ${fmtDate(new Date().toISOString()).toUpperCase()}`,
    'SET IN EB GARAMOND AND CAVEAT',
    ctx.options.ownerName ? `THIS COPY IS ${String(ctx.options.ownerName).toUpperCase()}'S ALONE` : 'THIS COPY IS YOURS ALONE',
  ];
  let by = ph - 26;
  for (const line of block) {
    tracked(doc, line, (pw - measureTracked(doc, line, 1.5)) / 2, by, 1.5);
    by += 4;
  }
};

export const END_PAGES = [
  { key: 'colophon', num: 1, label: 'Colophon', note: 'rose, the line, count and date' },
  { key: 'backCover', num: 2, label: 'Back cover', note: 'one line, no technical block' },
  { key: 'legend', num: 3, label: 'Legend', note: 'a dot per type, with counts' },
  { key: 'tideTable', num: 4, label: 'Tide table', note: 'bottles returned per month' },
  { key: 'waxSeal', num: 5, label: 'Wax seal', note: 'handwriting and a red seal' },
  { key: 'endpaper', num: 6, label: 'Endpaper', note: 'almost silent, tiny imprint' },
];

/** Draw one closing page onto the current page of `doc`. */
export function drawEndPage(doc, key, ctx) {
  const fn = drawn[key];
  if (!fn) throw new Error('unknown end page: ' + key);
  fn(doc, ctx);
}

/**
 * The drawing primitives every page of the book shares.
 *
 * They live here, not in buildBook, because the book has more than one page
 * shape now: the sheets and cover (buildBook) and the six candidate closing
 * pages (lastPages). Two copies of `tracked` would drift the day someone fixes
 * letter-spacing in one of them.
 *
 * Everything is millimetres, because the whole book is laid out in mm.
 */

import { themeFor } from '../typeThemes.js';

/** `#abc` or `#aabbcc` -> [r, g, b]. */
export function hexToRgb(hex) {
  const h = String(hex || '#000').replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const v = parseInt(n, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return A.map((v, i) => Math.round(v + (B[i] - v) * t));
}

/** Toward white — for captions that must stay quiet. */
export function muted(hex, t) {
  const [r, g, b] = hexToRgb(hex);
  const f = (v) => Math.round(v + (255 - v) * (1 - t) * 0.55);
  return '#' + [f(r), f(g), f(b)].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Tracked uppercase label (jsPDF has no letter-spacing). */
export function tracked(doc, text, x, y, tracking) {
  let cx = x;
  for (const ch of String(text)) {
    doc.text(ch, cx, y);
    cx += doc.getTextWidth(ch) + tracking;
  }
  return cx;
}

export function measureTracked(doc, text, tracking) {
  let w = 0;
  for (const ch of String(text)) w += doc.getTextWidth(ch) + tracking;
  return w;
}

/** Greedy wrap that respects explicit newlines. */
export function wrap(doc, text, maxWidth) {
  const out = [];
  for (const para of String(text || '').split(/\r?\n/)) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (doc.getTextWidth(next) <= maxWidth || !line) line = next;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  return out;
}

/** jsPDF has no alpha fill; GState is the door to it. Never throw over a style. */
export function alpha(doc, value) {
  try {
    doc.setGState(new doc.GState({ opacity: value }));
  } catch { /* older jsPDF: the page simply draws flat */ }
}

export function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Roman month, the way a chart dates a landfall. */
export function fmtRomanDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  const months = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  return `${d.getDate()}.${months[d.getMonth()]}.${d.getFullYear()}`;
}

/** An eight-point rose: long cardinal points, short intercardinals. */
export function drawRose(doc, cx, cy, r, ink, board) {
  const fill = hexToRgb(ink);
  alpha(doc, 0.72);
  doc.setFillColor(...fill);
  for (let k = 0; k < 8; k++) {
    const a = (Math.PI / 4) * k;
    const long = k % 2 === 0;
    const len = long ? r : r * 0.56;
    const w = long ? r * 0.12 : r * 0.09;
    const tip = [cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    const b1 = [cx + Math.cos(a + Math.PI / 2) * w, cy + Math.sin(a + Math.PI / 2) * w];
    const b2 = [cx + Math.cos(a - Math.PI / 2) * w, cy + Math.sin(a - Math.PI / 2) * w];
    doc.triangle(cx, cy, b1[0], b1[1], tip[0], tip[1], 'F');
    doc.triangle(cx, cy, b2[0], b2[1], tip[0], tip[1], 'F');
  }
  alpha(doc, 1);
  doc.setFillColor(...hexToRgb(board));
  doc.circle(cx, cy, r * 0.2, 'F');
  doc.setDrawColor(...fill);
  doc.setLineWidth(0.25);
  doc.circle(cx, cy, r, 'S');
  doc.setLineWidth(0.15);
  doc.circle(cx, cy, r * 0.74, 'S');
}

/** The vellum board: cream, the parchment photograph showing through, a wash. */
export function drawVellum(doc, c, pw, ph, assets) {
  doc.setFillColor(...hexToRgb(c.board));
  doc.rect(0, 0, pw, ph, 'F');
  if (assets && assets.paper) {
    alpha(doc, c.paperOpacity == null ? 0.5 : c.paperOpacity);
    doc.addImage(assets.paper, 'JPEG', 0, 0, pw, ph, undefined, 'FAST');
    alpha(doc, 1);
  }
  const steps = 24;
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    alpha(doc, 0.05);
    doc.setFillColor(...mix('#93a9b4', c.board, t));
    doc.rect(0, (ph / steps) * i, pw, ph / steps + 0.2, 'F');
  }
  alpha(doc, 1);
}

/** Which embedded font carries this type's hand. */
export function handFor(theme) {
  const f = String((theme && theme.font) || '');
  if (/caveat|script|bradley/i.test(f)) return 'caveat';
  if (/plex|mono|courier/i.test(f)) return 'mono';
  if (/poppins|helvetica|arial|sans/i.test(f)) return 'poppins';
  return 'garamond';
}

/** The dot that marks a type, in that type's own seal colour. */
export function typeDot(doc, type, x, y, r) {
  const accent = themeFor(type).accent || '#8d2f3c';
  doc.setFillColor(...hexToRgb(accent));
  doc.circle(x, y, r, 'F');
}

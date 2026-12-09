/**
 * A small QR on the sheet, so the paper can still reach the sea.
 *
 * Each bottle's sheet carries the link to its own voyage page (/b/<id>) — the
 * public page, which shows where the bottle has drifted and nothing else: no
 * text, no author, no destination. A keepsake that can be scanned is still a
 * keepsake; the code is drawn as vector squares, not pasted as an image, so it
 * stays sharp at any zoom and costs a few kilobytes.
 *
 * The encoder is qrcode-generator (MIT), vendored in qrcode.js, pulled in only
 * with the book: a visitor who never presses "download" never loads it.
 */
import qrcode from './qrcode';

/** The matrix of a QR, true = dark. */
export function qrMatrix(text, ec = 'M') {
  const qr = qrcode(0, ec);       // 0 = pick the smallest version that fits
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const rows = [];
  for (let r = 0; r < n; r++) {
    const row = new Array(n);
    for (let c = 0; c < n; c++) row[c] = qr.isDark(r, c);
    rows.push(row);
  }
  return rows;
}

/**
 * Draw the code onto a jsPDF page.
 *
 * @param {jsPDF}  doc
 * @param {string} text   what to encode
 * @param {number} x, y   top-left corner, mm
 * @param {number} size   side of the printed code, mm (quiet zone included)
 * @param {Object} look   { ink, paper, quiet }
 */
export function drawQR(doc, text, x, y, size, look = {}) {
  const ink = look.ink || [46, 36, 20];
  const paper = look.paper || [246, 238, 218];
  const quiet = look.quiet == null ? 3 : look.quiet;

  const rows = qrMatrix(text);
  const n = rows.length;
  const total = n + quiet * 2;
  const cell = size / total;

  // the parchment panel keeps the code readable over the paper photograph
  doc.setFillColor(...paper);
  doc.rect(x, y, size, size, 'F');

  doc.setFillColor(...ink);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!rows[r][c]) continue;
      // +0.03mm overlap so adjacent modules never leave a hairline gap
      doc.rect(x + (c + quiet) * cell, y + (r + quiet) * cell, cell + 0.03, cell + 0.03, 'F');
    }
  }
}

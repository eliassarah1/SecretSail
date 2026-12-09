/**
 * "Keepsake book" — the client side of it.
 *
 * 2026-10-28 audit (run-2 NV4). The book used to be rendered in the browser:
 * jsPDF, the fonts, the parchment and the whole `buildBook` layout shipped in
 * the public bundle, and the paid/free difference was one optional argument.
 * Anyone who opened the console could press the paid book for free, so the
 * price was decoration rather than a control.
 *
 * Both the paid book AND the free preview are now pressed by the server
 * (`POST /api/book/download`, `POST /api/book/preview`). What is left here is
 * only what a client legitimately needs: fetching the bottles, turning server
 * rows into something the menu can list, and handing the returned bytes to the
 * browser as a download. No renderer, no fonts, no jsPDF.
 */
import api, { toUiMessage } from '../api';

/** Server rows -> the flat shape the account tray lists and the server expects. */
export const toBookItems = (rows) => (rows || []).map((row) => {
  const m = toUiMessage ? toUiMessage(row) : row;
  return {
    id: m.id,
    type: m.type,
    text: m.messageText || m.text || '',
    createdAt: m.createdAt,
    fromName: m.fromName || m.city || m.country || '',
  };
});

/* Kept so the header's call site keeps working. Nothing is warmed any more:
 * there is no renderer in this bundle to warm. */
export function warmBook() {
  return undefined;
}

/** Hand bytes from the server to the browser as a file. */
export function savePdfBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Fetch this account's sent bottles, ready to list in the tray. */
export async function loadBookRows() {
  const res = await api.messages('sent');
  const rows = Array.isArray(res) ? res : (res && (res.messages || res.items)) || [];
  return toBookItems(rows);
}

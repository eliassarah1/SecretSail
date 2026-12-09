/**
 * Assets the book needs at draw time, fetched from our own origin.
 *
 * They are NOT bundled into the app: a bundled base64 font would add ~1.5 MB
 * to every visitor's download for a feature most visitors never press. The
 * files sit in /pdf-fonts and /paper.jpg, are fetched once (and cached by the
 * browser), and are only requested when someone actually asks for a book.
 */

const FILES = {
  garamond: { url: '/pdf-fonts/EBGaramond-Regular.ttf', name: 'EBGaramond-Regular.ttf' },
  caveat: { url: '/pdf-fonts/Caveat-Regular.ttf', name: 'Caveat-Regular.ttf' },
  poppins: { url: '/pdf-fonts/Poppins.ttf', name: 'Poppins.ttf' },
  mono: { url: '/pdf-fonts/PlexMono.ttf', name: 'PlexMono.ttf' },
};

const toB64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000; // btoa on a megabyte string can blow the call stack
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(out);
};

let cache = null;

/** Load (once) every font and the parchment, as base64 jsPDF can embed. */
export async function loadBookAssets() {
  if (cache) return cache;
  const entries = await Promise.all(
    Object.entries(FILES).map(async ([key, meta]) => {
      const res = await fetch(meta.url);
      if (!res.ok) throw new Error('could not load ' + meta.url);
      const buf = await res.arrayBuffer();
      return [key, { name: meta.name, b64: toB64(buf) }];
    })
  );
  const paperRes = await fetch('/paper.jpg');
  const paper = paperRes.ok ? toB64(await paperRes.arrayBuffer()) : null;
  cache = { fonts: Object.fromEntries(entries), paper };
  return cache;
}

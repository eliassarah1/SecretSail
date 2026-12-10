/*
 * One clip, two weights, chosen once per page load.
 *
 * The sea behind the page used to be a single 1920x1080 file: 10 MB to pull
 * down and 1080p to decode, on a phone that draws it 219 px tall. That is why
 * the waves stuttered while the page scrolled. Two encodes live in
 * public/clips/ and this module picks the one the device can carry:
 *
 *   sea-480.mp4   854x480   2.0 MB   phones and save-data (drawn ~220 px tall)
 *   sea-720.mp4  1280x720   6.4 MB   small windows, tablets
 *   sea-1080.mp4 1920x1080  9.1 MB   wide windows, where it is drawn near 1:1
 *
 * Both are 30 fps H.264 at the same quality setting (SSIM 0.966 / 0.970 against
 * the master — the old 10 MB file measured 0.972), and both share one poster
 * frame, so the first paint is sea rather than a black rectangle.
 */

const BASE = process.env.PUBLIC_URL || '';
const VERSION = '10';   // bump when the encodes in public/clips change — the files
                       // are served immutable-for-a-year, so the URL is the cache key

export const CLIP_POSTER = `${BASE}/clips/sea-poster.jpg`;

function slowLink() {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!c) return false;
  if (c.saveData) return true;
  return /^(slow-)?2g$|^3g$/.test(c.effectiveType || '');
}

/** The lightest encode that still looks right at this window's width. */
export function clipSource() {
  // innerWidth, not screen.width: the window is what the clip is drawn in, and
  // an emulated or split-screen window is not the size of the glass.
  //
  // Phones used to get sea-480 because the old rule asked "is the window
  // narrow?", not "how many physical pixels will this be drawn on?". A 390 px
  // phone at 3x draws the clip on 1170 real pixels, so 480 lines looked soft.
  // The rule now multiplies the window by the device pixel ratio and picks the
  // encode that matches what the glass can actually show.
  const width = window.innerWidth || 1024;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const need = width * dpr;
  const name = slowLink() || need <= 640 ? 'sea-480' : need <= 1000 ? 'sea-720' : 'sea-1080';
  return `${BASE}/clips/${name}.mp4?v=${VERSION}`;
}

/**
 * Should the sea behind the page move at all?
 *
 * Autoplaying several megabytes of video is a data cost the visitor did not ask
 * for. If the link is metered (save-data) or the visitor asked the system for
 * less motion, the poster frame is shown instead — the page still looks like
 * the sea, it just holds still.
 */
export function clipAutoplay() {
  if (typeof window === 'undefined') return false;
  if (slowLink()) return false;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  return !(reduced && reduced.matches);
}

/** Preload only what is needed: the whole file if it will play, the poster otherwise. */
export function clipPreload() {
  return clipAutoplay() ? 'auto' : 'none';
}

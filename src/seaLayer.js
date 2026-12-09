/*
 * SeaLayer — the time-of-day sea and sky, variant 8.
 *
 * The ONLY thing this module changes is the sky and water BEHIND the content.
 * It never selects, styles, moves or reads the card, the SEND porthole, the
 * brand, the menu, Donate, Log in / Sign up, the notice strip or any text.
 * Every selector in seaLayer.css is scoped to #sea-layer or .seal-* — grep it
 * and you will find no rule that can reach the chrome.
 *
 * Design contract:
 *   - day adds NOTHING. No element is created, so the page is byte-identical
 *     to the site without this feature.
 *   - the layer is the FIRST child of <body>, z-index 1, pointer-events:none,
 *     so it paints above the video and below all content.
 *   - only transform and opacity are animated.
 *   - motion stops when the tab is hidden; prefers-reduced-motion freezes it.
 *   - no network requests, no storage, no cookies. (It is deliberately exempt
 *     from backgroundVideo's localStorage sound preference — nothing is read
 *     or written here.)
 *
 * Phase comes from the DEVICE CLOCK, not the server:
 *   05:00-07:59 dawn | 08:00-16:59 day | 17:00-19:59 dusk | 20:00-04:59 night
 *
 * ?sea=dawn|day|dusk|night overrides the clock for review, behind a strict
 * whitelist — anything else is ignored and the clock is used.
 */

import './seaLayer.css';

const PHASES = ['dawn', 'day', 'dusk', 'night'];
const RECHECK_MS = 5 * 60 * 1000;   // re-read the clock every 5 minutes
const FADE_MS = 2000;               // 2s cross-fade between phases
const LAYER_ID = 'sea-layer';

/** Whichever phase the device clock says it is. Wholly local. */
export function phaseForHour(h) {
  if (h >= 5 && h < 8) return 'dawn';
  if (h >= 8 && h < 17) return 'day';
  if (h >= 17 && h < 20) return 'dusk';
  return 'night';
}

/** ?sea=… override, strictly whitelisted. Anything else -> null. */
function previewPhase() {
  try {
    const v = new URLSearchParams(window.location.search).get('sea');
    return PHASES.indexOf(v) >= 0 ? v : null;
  } catch {
    return null;
  }
}

function currentPhase() {
  return previewPhase() || phaseForHour(new Date().getHours());
}

function clearLayer() {
  const old = document.getElementById(LAYER_ID);
  if (old) old.remove();
  document.documentElement.classList.remove(
    'seal-dawn', 'seal-day', 'seal-dusk', 'seal-night');
  document.documentElement.removeAttribute('data-seal-hidden');
}

function el(cls) {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function build(phase) {
  const layer = document.createElement('div');
  layer.id = LAYER_ID;
  layer.setAttribute('aria-hidden', 'true');
  layer.appendChild(el('seal-wash'));

  if (phase === 'dawn' || phase === 'dusk') {
    layer.appendChild(el('seal-sun'));
    layer.appendChild(el('seal-mist'));
    if (phase === 'dawn') layer.appendChild(el('seal-mist seal-mist-2'));
  } else if (phase === 'night') {
    layer.appendChild(el('seal-moon'));
    const stars = el('seal-stars');
    // deterministic field: the same sky on every load and every device
    let seed = 120826;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let i = 0; i < 36; i++) {
      const s = document.createElement('span');
      const size = 1 + Math.round(rnd() * 1.7);
      s.className = 'seal-star';
      s.style.left = (rnd() * 100).toFixed(2) + '%';
      s.style.top = (rnd() * 52 + 1).toFixed(2) + '%';
      s.style.width = size + 'px';
      s.style.height = size + 'px';
      s.style.animationDelay = (-rnd() * 7).toFixed(2) + 's';
      s.style.animationDuration = (4 + rnd() * 5).toFixed(2) + 's';
      stars.appendChild(s);
    }
    layer.appendChild(stars);
  }
  return layer;
}

let mountedPhase = null;
let timer = null;
let fadeTimer = null;

/* The pages that must not carry the sky. Exported because the router needs the
 * same list (index.js), and read here so the minute timer can honour it. */
export const SEALESS_ROUTES = ['/Sea'];

/* Is the current URL one of the sealess pages?
 *
 * The router monts/unmounts the layer on a route change, but the layer also
 * repaints itself on a timer (and on resize and on visibility change). Every
 * one of those paths used to rebuild the layer unconditionally — so one minute
 * after the sea map had stripped the sky, the timer put the sun straight back
 * on top of the map. This is the guard those paths now run through. A trailing
 * slash and a query string are ignored, so /Sea/ and /Sea?book=paid are the
 * same page. */
function isSealessPage() {
  if (typeof window === 'undefined' || !window.location || !window.location.pathname) return false;
  const loc = window.location;
  let path = loc.pathname.replace(/\/+$/, '');
  if (!path) path = '/';
  return SEALESS_ROUTES.indexOf(path) >= 0;
}

function apply(phase, animate) {
  if (isSealessPage()) {
    // the page removed the layer on purpose; do not paint it back
    clearLayer();
    mountedPhase = 'removed';
    return;
  }

  if (phase === 'day') {
    // cross-fade out if we were showing a phase, then leave nothing behind
    const old = document.getElementById(LAYER_ID);
    if (old && animate) {
      old.style.transition = `opacity ${FADE_MS}ms ease`;
      old.style.opacity = '0';
      window.clearTimeout(fadeTimer);
      fadeTimer = window.setTimeout(clearLayer, FADE_MS + 60);
    } else {
      clearLayer();
    }
    document.documentElement.classList.add('seal-day');
    mountedPhase = 'day';
    return;
  }

  const old = document.getElementById(LAYER_ID);
  if (old && animate) {
    // old layer fades out while the new one fades in underneath it
    old.style.transition = `opacity ${FADE_MS}ms ease`;
    old.style.opacity = '0';
    window.setTimeout(() => { if (old.parentNode) old.remove(); }, FADE_MS + 60);
  } else {
    clearLayer();
  }

  document.documentElement.classList.remove(
    'seal-dawn', 'seal-day', 'seal-dusk', 'seal-night');
  document.documentElement.classList.add('seal-' + phase);

  const layer = build(phase);
  if (animate) {
    layer.style.transition = `opacity ${FADE_MS}ms ease`;
    layer.style.opacity = '0';
  }
  document.body.insertBefore(layer, document.body.firstChild);
  if (animate) {
    // next frame, so the transition actually runs from 0
    requestAnimationFrame(() => {
      requestAnimationFrame(() => { layer.style.opacity = '1'; });
    });
  }
  mountedPhase = phase;
}

function tick(animate) {
  const want = currentPhase();
  if (want === mountedPhase) return;
  apply(want, animate);
}

/** Mount once. Returns a cleanup function. */
export function initSeaLayer() {
  if (typeof document === 'undefined') return () => {};

  // the layer must not exist on the map or the legal pages: they call
  // removeSeaLayer() on mount (see SEALESS_ROUTES below).
  const start = () => {
    tick(false);
    window.clearInterval(timer);
    timer = window.setInterval(() => tick(true), RECHECK_MS);
  };

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });

  const onVis = () => {
    const hidden = document.hidden ? '1' : '0';
    document.documentElement.setAttribute('data-seal-hidden', hidden);
  };
  document.addEventListener('visibilitychange', onVis);
  onVis();

  return () => {
    window.clearInterval(timer);
    window.clearTimeout(fadeTimer);
    document.removeEventListener('visibilitychange', onVis);
    clearLayer();
    mountedPhase = null;
  };
}

/**
 * For pages that must NOT carry the layer (the sea map's tiles, the legal
 * pages). Mount calls this in an effect and it unmounts on the way out.
 */
export function removeSeaLayer() {
  clearLayer();
  mountedPhase = 'removed';
}

/** Re-arm after leaving a sealess page. */
export function restoreSeaLayer() {
  if (mountedPhase === 'removed') {
    mountedPhase = null;
    if (!isSealessPage()) tick(false);
  }
}

export default initSeaLayer;

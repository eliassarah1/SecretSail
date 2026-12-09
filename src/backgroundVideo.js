/*
 * Sound for the background clips — one source of truth.
 *
 * Two things have to hold at once, and they pull in opposite directions:
 *
 *   1. the clip must always be *playing*. Muted autoplay is the only kind a
 *      browser never blocks, so the <Player> is rendered muted and sound is
 *      added afterwards. If the browser answers an unrequested unmute with a
 *      pause, the clip goes straight back to muted-but-playing — it is never
 *      left parked on the play button.
 *   2. the speaker button must never lie. The icon is driven by the real
 *      <video>.muted value (observed through the element's own
 *      volumechange/play/pause events), not by a copy of it that can drift out
 *      of date — which is exactly what made the old button behave backwards.
 *
 * The visitor's choice is remembered (localStorage `secretsail.sound`), so a
 * page they navigate to afterwards starts the way they left it, and a refresh
 * keeps it too.
 */

const RECHECK_MS = 400;
const SCAN_MS = 1000;
const KEEP_PLAYING_FOR_MS = 8000;   // only auto-resume a clip while it is new,
                                    // so a deliberate pause on the controls sticks

const KEY = 'secretsail.sound';
const REFUSED = new WeakSet();      // browser blocked sound for this element
const SEEN = new WeakMap();         // element -> first time we saw it
const WATCHED = new WeakSet();
const SUBSCRIBERS = new Set();

let wantSound = readPreference();

function readPreference() {
  try {
    return window.localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;                    // private mode etc. — sound on by default
  }
}

function writePreference(value) {
  try {
    window.localStorage.setItem(KEY, value ? 'on' : 'off');
  } catch { /* nothing we can do — the session still behaves correctly */ }
}

const videos = () => Array.from(document.querySelectorAll('video'));

/** Real state of the clip on screen (falls back to the stored choice). */
export function isSoundOn() {
  const v = document.querySelector('video');
  return v ? !v.muted : wantSound;
}

/** The header icon subscribes here so it can never drift out of date. */
export function subscribeSound(fn) {
  SUBSCRIBERS.add(fn);
  fn(isSoundOn());
  return () => SUBSCRIBERS.delete(fn);
}

function notify() {
  const on = isSoundOn();
  SUBSCRIBERS.forEach((fn) => {
    try { fn(on); } catch { /* a listener must not break playback */ }
  });
}

function watch(video) {
  if (WATCHED.has(video)) return;
  WATCHED.add(video);
  ['volumechange', 'play', 'pause', 'loadeddata'].forEach((ev) =>
    video.addEventListener(ev, notify)
  );
}

function ensurePlaying(video) {
  if (!video.paused) return;
  const first = SEEN.get(video);
  if (first && Date.now() - first > KEEP_PLAYING_FOR_MS) return;  // visitor paused it
  const p = video.play();
  if (p && typeof p.catch === 'function') p.catch(() => {});
}

function mute(video) {
  video.muted = true;
  REFUSED.delete(video);
}

function trySound(video, fromGesture) {
  if (!video.muted) return;                       // already has sound
  if (REFUSED.has(video) && !fromGesture) return; // refused once — wait for a tap
  video.muted = false;
  window.setTimeout(() => {
    if (video.muted) return;                      // muted again meanwhile, fine
    if (video.paused) {
      mute(video);
      ensurePlaying(video);
      REFUSED.add(video);                         // browser said no: muted, playing
    }
    notify();
  }, RECHECK_MS);
}

function apply(video, fromGesture) {
  if (!SEEN.has(video)) SEEN.set(video, Date.now());
  watch(video);
  ensurePlaying(video);
  if (!wantSound) {
    mute(video);
    return;
  }
  trySound(video, fromGesture);
}

/** Speaker button: flip the sound and remember it. */
export function toggleSound() {
  const turningOn = !isSoundOn();
  wantSound = turningOn;
  writePreference(wantSound);

  videos().forEach((v) => {
    if (turningOn) {
      REFUSED.delete(v);
      apply(v, true);                             // the click is the gesture
    } else {
      mute(v);
    }
  });
  notify();
}

function onGesture(e) {
  // a tap on the player's own controls is the visitor's business, not ours
  if (e && e.target && e.target.closest && e.target.closest('.video-react')) return;
  videos().forEach((v) => apply(v, true));
}

export function initBackgroundSound() {
  // videos arrive with their route, so look again a few times after load
  [400, 1200, 2500, 5000].forEach((ms) => window.setTimeout(() => videos().forEach((v) => apply(v, false)), ms));
  window.setInterval(() => videos().forEach((v) => apply(v, false)), SCAN_MS);

  ['pointerdown', 'touchstart', 'keydown'].forEach((ev) =>
    window.addEventListener(ev, onGesture, { passive: true })
  );
}

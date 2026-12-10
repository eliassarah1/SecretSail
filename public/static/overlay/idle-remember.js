/* Remember when this phone last touched the site.
 *
 * The in-app idle guard (src/api.js → startIdleLogout) counts 15 minutes of no
 * interaction and then drops the session — but its deadline lives only in the
 * page's memory. Close the browser, shut the laptop, or let the OS throw the
 * tab away (all normal on a phone), and the next open starts a brand-new
 * countdown: a session days old looks signed in again. Measured 2026-11-09:
 * logged in, switched apps, closed the browser, came back hours later — still
 * signed in.
 *
 * This writes the moment of the last real input to localStorage on every page,
 * so the timestamp outlives the page, and checks it when the site is opened.
 * Older than 15 minutes → the session is dropped before the app paints, and a
 * protected page sends the visitor to sign in, exactly like the in-app guard.
 *
 * Deliberately the same two keys the app uses (secretsail.user for the cached
 * session) and the same 15-minute limit as src/index.js SessionGuard. Nothing
 * else on the page is read, written or hidden.
 */
(function () {
  'use strict';

  var LIMIT_MS = 15 * 60 * 1000;          // same limit as SessionGuard
  var THROTTLE_MS = 5000;                 // one write per 5s of activity
  var STAMP_KEY = 'secretsail.lastActive';
  var USER_KEY = 'secretsail.user';
  var PUBLIC_PAGES = ['/', '/Sea', '/LogInAndSignUp', '/Google'];

  var lastWrite = 0;
  // "Nobody was signed in a moment ago, so whoever is signed in now has just
  // logged in and gets a full 15 minutes." Without this, logging in on the
  // landing page would be cut short by a stamp left over from an older visit.
  var sawSignedOut = false;

  function readUser() {
    try {
      var raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function readStamp() {
    try {
      var raw = localStorage.getItem(STAMP_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function writeStamp(mark) {
    try {
      localStorage.setItem(STAMP_KEY, JSON.stringify({ mark: mark, at: Date.now() }));
    } catch (e) { /* private mode: never break the page over this */ }
  }

  function clearStamp() {
    try { localStorage.removeItem(STAMP_KEY); } catch (e) { /* ignore */ }
  }

  function markOf(user) {
    return (user && (user.userName || user.email)) || 'session';
  }

  function expire() {
    try { localStorage.removeItem(USER_KEY); } catch (e) { /* ignore */ }
    clearStamp();
    var here = window.location.pathname;
    if (PUBLIC_PAGES.indexOf(here) === -1) window.location.replace('/LogInAndSignUp');
  }

  function check() {
    var user = readUser();
    if (!user) {
      sawSignedOut = true;
      clearStamp();
      return;
    }
    if (sawSignedOut) {
      sawSignedOut = false;
      writeStamp(markOf(user));
      return;
    }
    var stamp = readStamp();
    if (!stamp || stamp.mark !== markOf(user) || typeof stamp.at !== 'number') {
      writeStamp(markOf(user));
      return;
    }
    if (Date.now() - stamp.at >= LIMIT_MS) expire();
  }

  function touch() {
    if (!readUser()) return;
    var now = Date.now();
    if (now - lastWrite < THROTTLE_MS) return;
    lastWrite = now;
    writeStamp(markOf(readUser()));
  }

  var EVENTS = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'pointerdown', 'wheel', 'click'];
  for (var i = 0; i < EVENTS.length; i++) {
    window.addEventListener(EVENTS[i], touch, { passive: true, capture: true });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') check();
  });
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('DOMContentLoaded', check);
  window.addEventListener('load', check);

  sawSignedOut = !readUser();
  check();                                  // before anything else renders
  window.setInterval(check, 30000);          // and while the page stays open
})();

/* Seamless background-video loop (v3).
 *
 * Native <video loop> restarts the decoder at the seam: a freeze of a few
 * hundred ms, which is what reads as "a cut". Keep a second decoded buffer on
 * top of the real video and crossfade into it just before the end, so the
 * restart always happens while invisible.
 *
 * State machine (single rAF loop, no nested chains):
 *   play -> fade -> swap -> play ...
 * A watchdog re-starts the buffer if the browser pauses it mid-fade, and a fade
 * that overruns its window is abandoned rather than left hanging.
 */
(function () {
  'use strict';

  var FADE = 3.0;                // seconds: the end plays over the start
  var SEL = '/clips/sea-';

  function isSea(v) {
    var s = v.currentSrc || v.getAttribute('src') || '';
    return s.indexOf(SEL) !== -1;
  }

  function setup(v) {
    if (v.dataset.seaRole) return;
    if (!isSea(v) || !v.parentNode) return;
    v.dataset.seaRole = 'front';

    var clone = v.cloneNode(false);
    clone.removeAttribute('id');
    clone.removeAttribute('autoplay');
    clone.loop = false;
    clone.dataset.seaRole = 'back';
    clone.muted = !!v.muted;
    clone.defaultMuted = !!v.muted;
    clone.setAttribute('preload', 'auto');
    clone.setAttribute('aria-hidden', 'true');
    clone.setAttribute('playsinline', '');

    var cs = getComputedStyle(v);
    var fit = cs.objectFit === 'fill' ? 'fill' : (cs.objectFit || 'cover');
    clone.style.cssText =
      'position:fixed;inset:0;width:100%;height:100%;' +
      'object-fit:' + fit + ';' +
      'filter:' + (cs.filter || 'none') + ';' +
      'mix-blend-mode:' + (cs.mixBlendMode || 'normal') + ';' +
      'opacity:0;pointer-events:none;transition:none;';
    // NOTE: deliberately does NOT copy v.className — the app pauses any element
    // carrying its Video class, which would freeze this buffer mid-fade.
    v.parentNode.appendChild(clone);

    var front = v;
    var back = clone;
    var state = 'play';
    var fadeStartedAt = 0;
    var stuck = 0;

    window.__seaLoop = function () {
      return {
        state: state,
        front: front.dataset.seaRole,
        frontT: +front.currentTime.toFixed(2),
        backT: +back.currentTime.toFixed(2),
        backPaused: back.paused,
        backOpacity: back.style.opacity,
        frontPaused: front.paused
      };
    };

    function beginFade() {
      state = 'fade';
      fadeStartedAt = performance.now();
      stuck = 0;
      back.muted = front.muted;            // try a full audio+video crossfade
      try { back.currentTime = 0; } catch (e) {}
      var pr = back.play();
      if (pr && pr.catch) {
        pr.catch(function () {             // sound blocked: overlap silently
          back.muted = true;
          back.play().catch(function () {});
        });
      }
    }

    function swap() {
      var old = front;
      var wantSound = !old.muted;
      old.style.opacity = '0';
      old.volume = 0;
      old.pause();
      front = back;
      back = old;
      front.style.opacity = '1';
      if (wantSound) { front.muted = false; front.defaultMuted = false; }
      front.volume = 1;
      try { back.currentTime = 0; } catch (e) {}
      state = 'play';
    }

    function tick(now) {
      requestAnimationFrame(tick);
      if (!front.duration || isNaN(front.duration)) return;
      if (front.duration < FADE * 3) return;
      if (v.loop) v.loop = false;          // we drive the loop ourselves
      if (back.loop) back.loop = false;

      if (state === 'play') {
        if (front.paused) {                // never leave a dead video on screen
          if (front.ended || front.currentTime >= front.duration - 0.05) {
            try { front.currentTime = 0; } catch (e) {}
          }
          front.play().catch(function () {});
          return;
        }
        if (front.duration - front.currentTime <= FADE + 0.02) beginFade();
        return;
      }

      // ---- fade: driven by wall clock, not by the video's own timestamps
      // (the app re-applies loop=true to its element, so currentTime wraps and a
      //  content-time based progress can collapse back to 0 mid-fade)
      if (back.paused && !back.ended && stuck < 400) {
        stuck++;
        back.play().catch(function () {});
      }
      var p = (now - fadeStartedAt) / ((FADE - 0.05) * 1000);
      if (p < 0) p = 0;
      if (p > 1) p = 1;
      back.style.opacity = p;
      if (!front.muted && !back.muted) {
        front.volume = Math.cos(p * Math.PI / 2);
        back.volume = Math.sin(p * Math.PI / 2);
      }
      if (p >= 1 || now - fadeStartedAt > FADE * 4000) swap();
    }

    requestAnimationFrame(tick);
  }

  function scan() {
    var list = document.querySelectorAll('video');
    for (var i = 0; i < list.length; i++) setup(list[i]);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan);
  else scan();
  setInterval(scan, 600);
})();

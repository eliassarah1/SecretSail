/* sky-sunset.js — the sun actually goes INTO the sea.
 *
 * THE PROBLEM THIS FIXES
 * The site's own sun path is a symmetric arc that stops at the horizon:
 *
 *   h  = sin(pi * smoothstep(t))        // 0 .. 1 .. 0
 *   py = horizon - h * (horizon - top)  // h = 0  =>  disc CENTRE on the horizon
 *
 * So the lowest the sun ever gets is "half a disc under the water", and it only
 * reaches that on the final frame. From about 18:00 onwards it stops moving
 * (0.5 px in 15 minutes) and merely fades, then at 18:30 the site switches the
 * sun off. Net effect: a disc that floats at the waterline, dims and disappears
 * — it reads exactly like the moon, which arcs across the sky and never touches
 * the water.
 *
 * WHAT THIS DOES
 * In the last SINK_MIN minutes before the sun's own sunset (and the first
 * SINK_MIN minutes after its sunrise) the disc is pushed DOWN by a margin, so
 * it descends through the waterline and is progressively swallowed. The clip
 * from sky-horizon.js then cuts everything below the real water, which turns
 * the descent into a proper immersion: the visible top edge keeps sinking while
 * the cut rises through the disc until nothing is left.
 *
 * WHY margin-top AND NOT transform
 * The app bundle rewrites the sun's inline `transform` (which is also its
 * position) every 30 s and on every resize. If we wrote transform too we would
 * be fighting it, and its `transition: transform 1.2s linear` would drag our
 * values behind. margin-top is a property the app never touches, so the two
 * compose cleanly: the app owns x/y, we own a pure downward offset.
 *
 * WHAT IS NOT TOUCHED
 * Only .seal-sun, only its vertical offset. Not the moon, not the stars, not
 * the wash, not any chrome, not any other page. When the sun is not on screen
 * the offset is set back to 0 and that is the only write that happens.
 */
(function () {
  'use strict';

  var SUNRISE = 360;      /* 06:00 — same numbers the app bundle uses */
  var SUNSET  = 1110;     /* 18:30 */
  var SINK_MIN = 30;      /* how long the sun takes to go under / come out */
  var TICK = 120;         /* ms */
  var CLEARANCE = 6;      /* px the disc sinks past "fully under" */
  var HORIZON_ROW = 419 / 720;

  /* How far we have already pushed the disc. Read back from the element
     itself, never from a remembered number: the site can rebuild the layer,
     and a phone fires resize every time its address bar slides away. A cached
     value would then be subtracted twice and the disc would walk up the
     screen a little on every resize. Reading the real value makes every pass
     self-correcting. */
  function appliedOffset(sun) {
    var v = parseFloat(sun.style.marginTop);
    return isNaN(v) ? 0 : v;
  }

  /* The waterline, taken from the background video the same way
     sky-horizon.js does it, so both files cut on exactly the same line. */
  function horizonY() {
    var v = document.querySelector('video');
    if (v && v.videoWidth && v.videoHeight) {
      var r = v.getBoundingClientRect();
      if (r.width && r.height) {
        var scale = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
        var shown = v.videoHeight * scale;
        var top = r.top + (r.height - shown) / 2;
        return top + shown * HORIZON_ROW;
      }
    }
    return window.innerHeight * 0.582;
  }

  /* The minute of the day the app is painting, honouring its own two
     overrides so a preview looks exactly like the real clock would.
     `preview` is true only for ?sea=… without an explicit ?time=: that is a
     still frame of a phase, not a moment on the day's arc, so the sink is
     skipped and the sun is left exactly where the site puts it. */
  function clock() {
    try {
      var q = new URLSearchParams(window.location.search);
      var t = q.get('time');
      var m = t && /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
      if (m) return { minute: 60 * Number(m[1]) + Number(m[2]), preview: false };
      var sea = q.get('sea');
      var fixed = { dawn: 360, day: 750, dusk: 1110, night: 1320 };
      if (sea && Object.prototype.hasOwnProperty.call(fixed, sea)) {
        return { minute: fixed[sea], preview: true };
      }
    } catch (e) { /* ignore */ }
    var d = new Date();
    return { minute: 60 * d.getHours() + d.getMinutes(), preview: false };
  }

  function ease(k) {
    k = k < 0 ? 0 : k > 1 ? 1 : k;
    return k * k * (3 - 2 * k);
  }

  /* 0 while the sun is high, 1 when it must be fully under the water. */
  function sinkAmount(t) {
    if (t >= SUNSET - SINK_MIN && t <= SUNSET) {
      return ease((t - (SUNSET - SINK_MIN)) / SINK_MIN);
    }
    if (t >= SUNRISE && t <= SUNRISE + SINK_MIN) {
      return 1 - ease((t - SUNRISE) / SINK_MIN);
    }
    return 0;
  }

  function paint() {
    var sun = document.querySelector('#sea-layer .seal-sun');
    if (!sun) return;

    var vis = sun.style.visibility !== 'hidden' &&
              parseFloat(window.getComputedStyle(sun).opacity) > 0.01;
    if (!vis) {
      if (appliedOffset(sun) !== 0) sun.style.setProperty('margin-top', '0px', 'important');
      return;
    }

    var c = clock();
    var want = c.preview ? 0 : sinkAmount(c.minute);

    var box = sun.getBoundingClientRect();
    if (!box.height) return;

    /* the site's own position, with none of our offset applied */
    var was = appliedOffset(sun);
    var baseTop = box.top - was;
    var h = box.height;

    /* The line the disc has to disappear under.
       Desktop: the real waterline in the video, which the site's own sun path
       is anchored to, so the two agree.
       Phone: the message card often sits over the water, but only where the
       card actually is. The sun rides near the left edge at dawn and the right
       edge at dusk, and on a phone there is a strip of open sea beside the
       card. So test the card's own box against the sun's column: if the sun is
       beside the card, the water is visible right there and that is the
       horizon. Only when the card really is over that column does the card's
       top edge become the horizon. */
    var water = horizonY();
    var line = water;
    var lift = 0;
    if (window.innerWidth <= 600) {
      var card = document.querySelector('.SendMessg');
      if (card) {
        var cr = card.getBoundingClientRect();
        var sx = box.left + box.width / 2;
        if (sx > cr.left && sx < cr.right && cr.top < line) line = cr.top - 2;
      }
      /* If the site parks the disc below that line, lift it back onto it —
         otherwise it spends the low hours hidden behind the card. */
      var over = (baseTop + h) - line;
      if (over > 0) lift = -over;
    }

    /* Travel all the way to the line — no cap. If the disc starts well above
       the water (a phone parks it high), it needs the whole distance back or
       it visibly rises out of the middle of the sky instead of the sea. */
    var centreNow = baseTop + h / 2 + lift;
    var need = (line + h / 2 + CLEARANCE) - centreNow;
    if (need < 0) need = 0;

    var dy = Math.round((lift + need * want) * 10) / 10;
    if (Math.abs(dy - was) < 0.2) return;
    sun.style.setProperty('margin-top', dy + 'px', 'important');
  }

  paint();
  window.setInterval(paint, TICK);
  window.addEventListener('resize', paint);
  window.addEventListener('orientationchange', paint);
  window.addEventListener('load', paint);
  document.addEventListener('visibilitychange', paint);
})();

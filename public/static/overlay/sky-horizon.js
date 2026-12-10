/* sky-horizon.js — the sun is cut off by the real sea horizon.
 *
 * WHAT THIS DOES
 * At dawn and dusk the sun sinks towards the water. Anything of the disc that is
 * BELOW the sea's horizon line is not painted: it disappears into the water,
 * exactly like the real thing. Nothing else on the page is touched — not the
 * message card, not the notice strip, not the buttons. Only the sun, and only
 * against the waterline.
 *
 * WHERE THE HORIZON IS
 * Taken from the background video itself, not guessed. The clip is 1920x1080
 * shown with object-fit: cover, and its waterline sits at row 419 of 720, so the
 * line is computed from the video's rendered box: it stays right on tall
 * phones, wide desktops and every size in between.
 *
 * WHY THE CLIP RECT IS BIGGER THAN THE SUN
 * clip-path clips the glow as well as the disc, which is what we want below the
 * water — but a plain inset() would also shave the glow at the sides and the
 * top with a straight edge. The negative insets keep the side glow intact and
 * only the bottom edge lands exactly on the horizon.
 *
 * Inline styles are set !important because the app bundle rewrites the sun's
 * transform and opacity on its own schedule.
 */
(function () {
  'use strict';

  var HORIZON_ROW = 419 / 720;   // waterline inside the clip, measured
  var PAD = 260;                 // px of glow kept outside the disc box
  var TICK = 200;                // ms

  function horizonY() {
    var v = document.querySelector('video');
    if (v && v.videoWidth && v.videoHeight) {
      var r = v.getBoundingClientRect();
      if (r.width && r.height) {
        /* object-fit: cover -> the clip is scaled to fill, cropped top/bottom */
        var scale = Math.max(r.width / v.videoWidth, r.height / v.videoHeight);
        var shown = v.videoHeight * scale;
        var top = r.top + (r.height - shown) / 2;
        return top + shown * HORIZON_ROW;
      }
    }
    return window.innerHeight * 0.582;   // same line, if the video is not up yet
  }

  function paint() {
    var host = document.getElementById('sea-layer');
    if (!host) return;
    var sun = host.querySelector('.seal-sun');
    if (!sun) return;

    var box = sun.getBoundingClientRect();
    if (!box.height) return;

    var under = (box.bottom - horizonY()) / box.height * 100;   // % below the sea
    if (under <= 0.4) {
      sun.style.setProperty('clip-path', 'none', 'important');
    } else {
      if (under > 100) under = 100;
      sun.style.setProperty('clip-path',
        'inset(-' + PAD + 'px -' + PAD + 'px ' + under.toFixed(1) + '% -' + PAD + 'px)',
        'important');
    }
  }

  paint();
  window.setInterval(paint, TICK);
  window.addEventListener('resize', paint);
  window.addEventListener('orientationchange', paint);
  window.addEventListener('load', paint);
  document.addEventListener('visibilitychange', paint);
})();

'use strict';

/**
 * The share card, drawn server-side — "Waterline".
 *
 * This is the 1200x630 image a link preview shows. It is built only from the
 * same public payload the /b/:id page may read: distance, days, origin city,
 * position, status. There is deliberately no argument for message text here —
 * the secret cannot reach this file.
 *
 * The idea: one sheet, torn along the waterline. Above the line the paper (the
 * letter, never shown); below it the water that carried it, with the numbers.
 *
 * sharp (libvips) rasterises the SVG; the two typefaces are installed on the
 * host (see fonts note in README) so the preview matches the site.
 */

const sharp = require('sharp');

const KICKER = {
  drifting: 'A BOTTLE, STILL TRAVELLING',
  washed_ashore: 'A BOTTLE, WASHED ASHORE',
  waiting_shore: 'A BOTTLE, WAITING ON A SHORE',
  picked_up: 'A BOTTLE, SOMEONE OPENED IT',
  gone: 'A BOTTLE, THE SEA KEPT IT',
};

const STATUS_WORD = {
  drifting: 'At sea',
  washed_ashore: 'Ashore',
  waiting_shore: 'On a shore',
  picked_up: 'Opened',
  gone: 'Lost',
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]
));

const cap = (w) => (w
  ? String(w).trim().split(/\s+/).map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(' ')
  : 'a coast');

function coords(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return '';
  const ns = la >= 0 ? 'N' : 'S';
  const ew = lo >= 0 ? 'E' : 'W';
  return `${Math.abs(la).toFixed(2)}°${ns} · ${Math.abs(lo).toFixed(2)}°${ew}`;
}

// The torn waterline: the same edge the site uses, as a path.
const SEA_EDGE = 'M0 404 C 58 388, 118 416, 188 405 C 258 394, 318 422, 392 411 '
  + 'C 466 400, 516 428, 596 416 C 676 404, 736 432, 816 418 '
  + 'C 896 404, 956 432, 1036 420 C 1106 410, 1160 426, 1200 414';

function buildSvg(pub, id) {
  const kmRaw = Math.round(Number(pub && pub.kmDone) || 0);
  const km = kmRaw.toLocaleString('en-US');
  const days = Math.max(1, Math.round(Number(pub && pub.daysAtSea) || 0));
  const place = cap(pub && pub.fromName);
  const status = (pub && pub.status) || 'drifting';
  const kicker = KICKER[status] || KICKER.drifting;
  const statusWord = STATUS_WORD[status] || STATUS_WORD.drifting;
  const num = String(Math.abs(Number(id) || 0)).padStart(4, '0');
  const fix = coords(pub && pub.lat, pub && pub.lon);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="paper" gradientUnits="userSpaceOnUse" cx="240" cy="0" r="1150">
      <stop offset="0%" stop-color="#fffdf6"/>
      <stop offset="52%" stop-color="#faf5e7"/>
      <stop offset="100%" stop-color="#f0e7d1"/>
    </radialGradient>
    <linearGradient id="stain" gradientUnits="userSpaceOnUse" x1="0" y1="296" x2="0" y2="436">
      <stop offset="0%" stop-color="#c6af83" stop-opacity="0"/>
      <stop offset="58%" stop-color="#c4ac7c" stop-opacity=".30"/>
      <stop offset="100%" stop-color="#b29868" stop-opacity=".55"/>
    </linearGradient>
    <linearGradient id="sea" gradientUnits="userSpaceOnUse" x1="0" y1="386" x2="0" y2="630">
      <stop offset="0%" stop-color="#2f7787"/>
      <stop offset="16%" stop-color="#1a5162"/>
      <stop offset="46%" stop-color="#0c303c"/>
      <stop offset="78%" stop-color="#051d26"/>
      <stop offset="100%" stop-color="#03141b"/>
    </linearGradient>
    <linearGradient id="rule" gradientUnits="userSpaceOnUse" x1="76" y1="0" x2="1124" y2="0">
      <stop offset="0%" stop-color="#123540" stop-opacity=".34"/>
      <stop offset="62%" stop-color="#123540" stop-opacity=".10"/>
      <stop offset="100%" stop-color="#123540" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <rect width="1200" height="630" fill="url(#paper)"/>
  <rect x="0" y="296" width="1200" height="142" fill="url(#stain)"/>

  <!-- water, torn edge on top -->
  <path d="${SEA_EDGE} L1200 630 L0 630 Z" fill="url(#sea)"/>
  <path d="${SEA_EDGE}" fill="none" stroke="#bfe3e8" stroke-opacity=".45" stroke-width="1.6"/>

  <g fill="none" stroke="#5fa7b6" stroke-opacity=".22" stroke-width="1">
    <path d="M-20 470 C 140 448 300 492 470 470 C 640 448 800 492 980 470 C 1120 452 1180 480 1220 472"/>
    <path d="M-20 522 C 150 500 320 546 500 522 C 680 498 840 544 1010 522 C 1130 506 1190 532 1220 526"/>
    <path d="M-20 574 C 160 552 340 600 520 574 C 700 548 860 594 1030 572 C 1140 558 1195 582 1220 578"/>
    <path d="M-20 620 C 170 600 360 640 540 618 C 720 596 880 636 1050 616 C 1150 604 1200 622 1220 620"/>
  </g>

  <!-- header -->
  <g font-family="IBM Plex Mono" font-size="11" letter-spacing="3.2">
    <text x="76" y="76" fill="#123540">SECRET<tspan fill="#a8894b">SAIL</tspan><tspan fill="#123540">  ·  PASSAGE TICKET</tspan></text>
  </g>
  <text x="1124" y="76" text-anchor="end" font-family="IBM Plex Mono" font-size="9"
        letter-spacing="2.4" fill="#8b8874">№ ${esc(num)}  /  TORN AT THE WATERLINE</text>
  <rect x="76" y="99.5" width="1048" height="1" fill="url(#rule)"/>

  <!-- cream half -->
  <text x="78" y="138" font-family="IBM Plex Mono" font-size="9.5" letter-spacing="3"
        fill="#a8894b">${esc(kicker)}</text>

  <g font-family="Playfair Display" font-size="53" fill="#0e2c35" letter-spacing="-.4">
    <text x="74" y="202">Somebody’s letter,</text>
    <text x="74" y="265" font-style="italic" fill="#123a45">and no name on it.</text>
  </g>

  <!-- water half -->
  <text x="76" y="430" font-family="IBM Plex Mono" font-size="9" letter-spacing="2.4"
        fill="#7fb6bf">BELOW THE LINE  —  ${esc(km)} KM OF WATER</text>

  <g font-family="IBM Plex Mono" font-size="8.5" letter-spacing="1.7" fill="#6ba2ac">
    <text x="76" y="462">DISTANCE RUN</text>
    <text x="250" y="462">AT SEA</text>
    <text x="392" y="462">STATUS</text>
  </g>

  <g font-family="Playfair Display" font-size="40" fill="#eef8f8" letter-spacing="-.5">
    <text x="74" y="504" xml:space="preserve">${esc(km)}<tspan font-family="IBM Plex Mono" font-size="11" letter-spacing="1" fill="#7fb6bf"> km</tspan></text>
    <text x="248" y="504" xml:space="preserve">${days}<tspan font-family="IBM Plex Mono" font-size="11" letter-spacing="1" fill="#7fb6bf"> days</tspan></text>
    <text x="390" y="504" font-size="26" letter-spacing="0">${esc(statusWord)}</text>
  </g>

  <!-- route, bottom right -->
  <g fill="none" stroke="#d9b978" stroke-linecap="round">
    <path d="M832 556 C 898 556, 916 512, 982 512 C 1040 512, 1068 538, 1116 534"
          stroke-width="9" stroke-opacity=".13"/>
    <path d="M832 556 C 898 556, 916 512, 982 512 C 1040 512, 1068 538, 1116 534"
          stroke-width="1.8"/>
  </g>
  <circle cx="832" cy="556" r="3.4" fill="#d9b978"/>
  <circle cx="1116" cy="534" r="5" fill="#d9b978"/>
  <circle cx="1116" cy="534" r="11" fill="none" stroke="#d9b978" stroke-opacity=".45"/>

  <g font-family="IBM Plex Mono" font-size="8" letter-spacing="1.6" fill="#7fb6bf">
    <text x="824" y="588">${esc(place.toUpperCase())}</text>
    <text x="1124" y="588" text-anchor="end">${esc(fix || 'LAST FIX')}</text>
  </g>

  <text x="76" y="606" font-family="IBM Plex Mono" font-size="7.5" letter-spacing="2.2"
        fill="#4f8089">SECRETSAIL  ·  THROWN ${days} ${days === 1 ? 'DAY' : 'DAYS'} AGO  ·  NO NAME ATTACHED</text>
</svg>`;
}

async function ogPng(pub, id) {
  const svg = buildSvg(pub, id);
  return sharp(Buffer.from(svg), { density: 72 }).png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { ogPng, buildSvg };

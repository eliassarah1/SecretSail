import React from 'react';
import './supportButton.css';

/**
 * The tip jar.
 *
 * The site and every message are free, always — this only ever asks, it never
 * gates anything.
 *
 * The mark is an ANCHOR STRUCK INTO AN OLD GOLD COIN: the site's own emblem on
 * the one object that reads as "treasure" everywhere in the world. It replaced
 * the CSS treasure chest, which at 26px collapsed into a brown blob — a chest
 * needs a lid, a body, a band and a lock to be legible, and that is four
 * details too many at icon size. A coin is one silhouette.
 *
 * The anchor is drawn as SVG rather than CSS shapes so it stays crisp on every
 * pixel ratio; the gold face behind it is CSS so it can carry the engraving
 * shadow and the hover light.
 *
 * Props
 *   variant="floating"  fixed to the bottom-left of the viewport (public page)
 *   variant="inline"    sits in the page flow (signed-in send page)
 */
const SupportButton = ({ variant = 'floating' }) => (
  <a
    className={`supportChest supportChest-${variant}`}
    href="https://donate.stripe.com/3cI6oHbam4iS1Dc5qF5Vu00"
    target="_blank"
    rel="noopener noreferrer"
    title="Donate — support SecretSail (free to use, always)"
    aria-label="Donate — support SecretSail"
  >
    <span className="chestArt" aria-hidden="true">
      <span className="coinGlint" />
      <span className="coinFace">
        <svg className="coinAnchor" viewBox="0 0 13 14" aria-hidden="true">
          <circle cx="6.5" cy="2.6" r="1.5" />
          <path d="M6.5 4.1 V10" />
          <path d="M3 6.2 H10" />
          <path d="M2 8.4 Q6.5 13.2 11 8.4" />
        </svg>
      </span>
      <span className="coinRim" />
    </span>
    <span className="chestText">
      <b>Donate</b>
      <i>support the author</i>
    </span>
  </a>
);

export default SupportButton;

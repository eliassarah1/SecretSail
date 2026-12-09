import React, { useEffect, useId, useRef, useState } from "react";
import "./portholeSend.css";

/**
 * The Send control, as a brass porthole.
 *
 * The button is a window into the water. Pressing it casts the bottle: it
 * falls through the glass, bubbles trailing, and the sea keeps it. The idea is
 * that sending a secret should look like committing something to the water,
 * not like confirming a form.
 *
 * Rules this control keeps:
 *  - It is a real <button>. The drawing is decoration; the label is the truth.
 *  - The send fires on click, immediately. The animation plays OVER the result,
 *    it never delays the request. A slow network must not look like a dead
 *    button, so the press feedback (scale + ring) is instant and CSS-only.
 *  - If the send fails the porthole returns to rest with the draft intact —
 *    the parent reports that through `notice`.
 *  - prefers-reduced-motion: no drop; the states change instantly.
 */
const PortholeSend = ({ onSend, notice, disabled = false }) => {
  // idle -> casting (bottle falling) -> adrift (sent)
  const [phase, setPhase] = useState("idle");
  const timer = useRef(null);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // The result, not the click, decides what the porthole shows.
  useEffect(() => {
    if (notice === "success") {
      setPhase("adrift");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setPhase("idle"), 1800);
    } else if (notice === "error") {
      setPhase("idle");
    }
  }, [notice]);

  const handleClick = (e) => {
    if (disabled) return;
    if (onSend) onSend(e);
    setPhase("casting");
    window.clearTimeout(timer.current);
    // Safety net: if no notice ever arrives (offline, hung request) the
    // porthole must not stay mid-air forever.
    timer.current = window.setTimeout(
      () => setPhase((p) => (p === "casting" ? "idle" : p)),
      7000
    );
  };

  return (
    <button
      type="button"
      className={`portholeSend is-${phase}`}
      onClick={handleClick}
      disabled={disabled}
      aria-label={phase === "adrift" ? "Message sent" : "Send your message"}
    >
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id={`sea${uid}`} cx="50%" cy="30%" r="75%">
            <stop offset="0" stopColor="#1d86b2" />
            <stop offset="1" stopColor="#04141d" />
          </radialGradient>
          <linearGradient id={`brass${uid}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#e9d2a5" />
            <stop offset="0.45" stopColor="#a37a3f" />
            <stop offset="1" stopColor="#dcc094" />
          </linearGradient>
        </defs>

        <circle cx="60" cy="60" r="50" fill={`url(#brass${uid})`} />
        <circle cx="60" cy="60" r="43" fill={`url(#sea${uid})`} />
        <circle
          cx="60" cy="60" r="50" fill="none"
          stroke="#6d4d24" strokeWidth="1.4" opacity="0.55"
        />
        <g fill="#7d5a2c" opacity="0.9">
          <circle cx="60" cy="14" r="2.1" />
          <circle cx="92" cy="28" r="2.1" />
          <circle cx="106" cy="60" r="2.1" />
          <circle cx="92" cy="92" r="2.1" />
          <circle cx="60" cy="106" r="2.1" />
          <circle cx="28" cy="92" r="2.1" />
          <circle cx="14" cy="60" r="2.1" />
          <circle cx="28" cy="28" r="2.1" />
        </g>

        <text
          className="phEngrave" x="60" y="64" textAnchor="middle"
          fontSize="10" letterSpacing="3.2" fill="#cfe8f4"
        >
          SEND
        </text>

        {/* the bottle that is being cast */}
        <g className="phBottle">
          <g transform="translate(60,58) rotate(74)">
            <rect x="-7" y="-15" width="14" height="27" rx="6" fill="#c9e6f2" opacity="0.85" />
            <rect x="-3" y="-24" width="6" height="10" rx="2.4" fill="#c9e6f2" opacity="0.85" />
            <rect x="-3.4" y="-29" width="6.8" height="5.4" rx="1.8" fill="#b07a3f" />
          </g>
        </g>

        <g className="phBubbles" fill="#bfe6f7">
          <circle cx="49" cy="36" r="2.6" />
          <circle cx="68" cy="30" r="1.8" />
          <circle cx="74" cy="46" r="2.2" />
          <circle cx="44" cy="52" r="1.6" />
        </g>

        {/* where the bottle ends up: far below, small and settled */}
        <g className="phDrown">
          <g transform="translate(60,92) rotate(74) scale(0.58)">
            <rect x="-7" y="-15" width="14" height="27" rx="6" fill="#c9e6f2" />
            <rect x="-3" y="-24" width="6" height="10" rx="2.4" fill="#c9e6f2" />
            <rect x="-3.4" y="-29" width="6.8" height="5.4" rx="1.8" fill="#b07a3f" />
          </g>
        </g>

        <text
          className="phAdrift" x="60" y="50" textAnchor="middle"
          fontSize="8.5" letterSpacing="2.4" fill="#8fc6dd"
        >
          ADRIFT
        </text>
      </svg>
    </button>
  );
};

export default PortholeSend;

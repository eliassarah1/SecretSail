import React, { useCallback, useEffect, useRef, useState } from "react";
import "./sandDelete.css";

/**
 * "The tide takes it" — the delete control, as a name written in sand.
 *
 * Press and hold for a little over a second and the water rises over the
 * words; let go and it drains back, the account untouched. The hold is the
 * confirmation of intent, so a stray tap can never start a deletion.
 *
 * Deliberate choices:
 *  - The water is driven by rAF writing straight to the DOM, not by React
 *    state, so a held finger does not re-render the profile page 60 times a
 *    second.
 *  - Phones own the long-press (selection menus, context menus, scrolling), so
 *    the strip sets touch-action:none, disables the iOS callout and suppresses
 *    the context menu. Without those the gesture loses to the OS.
 *  - The hold is an ADDITION, never the only way through: Enter or Space on the
 *    focused button opens the same confirmation panel immediately. Screen
 *    readers therefore hear a normal button.
 *  - Letting go is a cancel, and the typed-word + password confirmation still
 *    follows. Two deliberate acts, not one.
 */
const HOLD_MS = 1200;

const SandDelete = ({ onArm, disabled = false }) => {
  const [holding, setHolding] = useState(false);
  const water = useRef(null);
  const bar = useRef(null);
  const raf = useRef(0);
  const startedAt = useRef(0);
  const fired = useRef(false);

  const paint = useCallback((p) => {
    const pct = (Math.max(0, Math.min(1, p)) * 100).toFixed(1) + "%";
    if (water.current) water.current.style.height = pct;
    if (bar.current) bar.current.style.width = pct;
  }, []);

  const stop = useCallback(
    (drain) => {
      if (raf.current) {
        cancelAnimationFrame(raf.current);
        raf.current = 0;
      }
      startedAt.current = 0;
      setHolding(false);
      if (drain) paint(0);
    },
    [paint]
  );

  useEffect(
    () => () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    },
    []
  );

  const step = useCallback(() => {
    if (!startedAt.current) return;
    const p = Math.min(1, (performance.now() - startedAt.current) / HOLD_MS);
    paint(p);
    if (p >= 1) {
      if (!fired.current) {
        fired.current = true;
        if (onArm) onArm();
      }
      stop(true);
      return;
    }
    raf.current = requestAnimationFrame(step);
  }, [onArm, paint, stop]);

  const begin = (e) => {
    if (disabled || startedAt.current) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    fired.current = false;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (_) {
      /* older browsers: pointerup still arrives on the element */
    }
    startedAt.current = performance.now();
    setHolding(true);
    raf.current = requestAnimationFrame(step);
  };

  // Only an explicit release cancels. Drifting off the strip mid-hold does not,
  // because pointer capture keeps the gesture alive — cancelling there would
  // punish a steady thumb.
  const release = () => {
    if (!fired.current) stop(true);
  };

  const onKeyDown = (e) => {
    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      if (!disabled && onArm) onArm();
    }
  };

  return (
    <div className="sandDelWrap">
      <button
        type="button"
        className={"sandDel" + (holding ? " is-holding" : "")}
        disabled={disabled}
        onPointerDown={begin}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        aria-label="Delete my account. Press and hold for one second, or press Enter to open the confirmation."
      >
        <span className="sandDelWords" aria-hidden="true">DELETE ACCOUNT</span>
        <span className="sandDelWater" ref={water} aria-hidden="true" />
        <span className="sandDelBar" ref={bar} aria-hidden="true" />
      </button>
      <p className="sandDelHint" aria-hidden="true">
        {holding ? "keep holding…" : "press and hold"}
      </p>
    </div>
  );
};

export default SandDelete;

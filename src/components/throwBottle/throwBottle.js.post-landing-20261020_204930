import React, { useEffect, useRef, useState } from 'react';
import './throwBottle.css';

/**
 * The throw, played over the page the moment a bottle is committed to the sea.
 *
 * Purely decorative: it animates a send the server has ALREADY accepted, so it
 * can never claim a success that did not happen.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS COMPONENT WAS REWRITTEN (the "sometimes no bottle" bug)
 *
 * The old version was driven by two blind setTimeout() calls in the parent
 * (2400ms to unmount, 3700ms to restore the form). If the browser was busy, or
 * the send resolved slowly, or the tab was backgrounded (timers are throttled
 * to 1/minute there), those timers and the 2.2s CSS animation drifted apart.
 * The result was intermittent: sometimes a full throw, sometimes a bottle that
 * popped in at its final frame, sometimes nothing visible at all.
 *
 * It also mounted the bottle at `bottom: 46vh` on a page the user may have
 * scrolled, and reused a single fixed animation delay for the ripples, so the
 * splash could fire before the bottle arrived.
 *
 * Now:
 *   * mount is driven by a real React state change (never a timer),
 *   * the bottle's own animationend is the trigger for the splash: the foot
 *     marker is read at that exact frame and the first ripple starts there,
 *   * the overlay stays mounted until the last ripple ends, so the splash is
 *     never cut off by the bottle's unmount,
 *   * a safety timer only fires if an animationend event never arrives
 *     (e.g. the element was removed from the DOM mid-flight),
 *   * the landing point is measured from the actual bottle, so the ripple
 *     follows the bottle on any screen size instead of using fixed vw/vh.
 * ---------------------------------------------------------------------------
 */

const OldBottle = () => (
  <div className="bottleArt">
    <div className="bottleCork" />
    <div className="bottleLip" />
    <div className="bottleNeck" />
    <div className="bottleShoulder" />
    <div className="bottleBody">
      <div className="bottleNote" />
      <div className="bottleGlass" />
      <div className="bottleShine" />
    </div>
  </div>
);

/**
 * @param {number} nonce     changes on every send so a second bottle re-triggers
 *                           the animation even while one is already in flight
 * @param {() => void} onLanded called when the bottle reaches opacity 0; the
 *                           parent uses this to bring the form back
 * @param {() => void} onDone called once, when the whole show (bottle + ripples)
 *                           has finished
 */
const ThrowBottle = ({ nonce = 0, onLanded, onDone }) => {
  const [done, setDone] = useState(false);
  const [ripplesOn, setRipplesOn] = useState(false);
  const [rippleAt, setRippleAt] = useState(null);
  const footRef = useRef(null);

  // The bottle and the ripples have different jobs. The bottle's end is the
  // exact frame it disappears, so that is when the first ripple is placed and
  // started. The overlay must survive a little longer for the rings to expand,
  // which is why onLanded and onDone are separate callbacks.
  const landed = useRef(false);
  const finished = useRef(false);

  const land = () => {
    if (landed.current) return;
    landed.current = true;

    // Read the real screen position of the bottle's foot on its final frame.
    // The marker lives inside .throwBottle, so it already carries the throw's
    // translate, rotation and scale. This is the only position that can be
    // pixel-exact on every viewport.
    const foot = footRef.current;
    if (foot) {
      const box = foot.getBoundingClientRect();
      setRippleAt({
        x: box.left + box.width / 2,
        y: box.top + box.height / 2,
      });
    }
    setRipplesOn(true);

    // Bring the form back now — the bottle is gone; the rings play over it.
    if (onLanded) onLanded();
  };

  // Fire onDone exactly once — from the last ripple's animationend or the
  // safety net.
  const complete = () => {
    if (finished.current) return;
    finished.current = true;
    land(); // in case the bottle's own end event never arrived
    if (onDone) onDone();
    setDone(true);
  };

  useEffect(() => {
    // Safety net only. 2.2s bottle + 1.6s longest ripple + headroom. If we get
    // here an animationend never fired (background tab, reduced motion,
    // element detached) and the overlay/form must not be left stranded.
    const t = setTimeout(complete, 6000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  if (done) return null;

  return (
    <div className="throwOverlay" aria-hidden="true" key={nonce}>
      <div className="throwBottle" onAnimationEnd={land}>
        <OldBottle />
        <span ref={footRef} className="bottleFoot" />
      </div>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className={
            'throwRipple' +
            (i === 1 ? ' r2' : i === 2 ? ' r3' : '') +
            (ripplesOn ? ' go' : '')
          }
          style={rippleAt ? { left: rippleAt.x, top: rippleAt.y } : undefined}
          onAnimationEnd={i === 2 ? complete : undefined}
        />
      ))}
    </div>
  );
};

export default ThrowBottle;

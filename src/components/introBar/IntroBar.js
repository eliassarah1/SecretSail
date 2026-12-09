import React, { useEffect, useState } from "react";
import "./IntroBar.css";

// A small dismissible info bar that greets a visitor on landing.
// It shows for `seconds` with a live countdown, then swaps to a "Got it"
// button. Clicking the button hides it. It resets on every page load (the
// dismissed flag lives only in memory, never in storage), so a fresh visit
// always sees it again.
const IntroBar = ({ seconds = 2 }) => {
    // Real deadline (ms) rather than a ticking integer, so the bar disappears
    // on time even if the tab throttles timers in the background.
    const [deadline] = useState(() => Date.now() + seconds * 1000);
    const [left, setLeft] = useState(seconds);
    const [done, setDone] = useState(false);
    const [hidden, setHidden] = useState(false);

    useEffect(() => {
        if (done || hidden) return;
        const tick = () => {
            const ms = deadline - Date.now();
            if (ms <= 0) { setDone(true); return; }
            setLeft(Math.ceil(ms / 1000));
        };
        tick();
        const id = setInterval(tick, 100);
        return () => clearInterval(id);
    }, [deadline, done, hidden]);

    if (hidden) return null;

    return (
        <div className={`introBar${done ? " isReady" : ""}`}>
            <span className="introIcon" aria-hidden="true">ⓘ</span>
            <p className="introText">
                <span className="introTitle">Anonymous messages.</span>
                {" "}The receiver sees your words, nothing about you.
                Anyone can lie here — never send money or personal details.
            </p>

            {!done
                ? <span className="introCount" title="Reads for a moment">{left}s</span>
                : <button className="introBtn" onClick={() => setHidden(true)}>Got It</button>}
        </div>
    );
};

export default IntroBar;

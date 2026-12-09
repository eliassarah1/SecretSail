import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { useBetween } from "use-between";
import './sendMessage.css';
import ThrowBottle from "../throwBottle/throwBottle";
import { Link } from "react-router-dom";
import SupportButton from "../supportButton/supportButton";
import api, { isLoggedIn, toUiMessage, detectLocation } from "../../api";
import PortholeSend from "./PortholeSend";
import { themeFor, themeVars, typeKey } from "../../typeThemes";
import "../legal/legal.css";



/**
 * `trailingSlot` renders to the RIGHT of the Send button, on the same row and
 * inside the same centred flex row. The anonymous landing page passes its
 * "Log in / Sign up" pill through here so it sits beside Send instead of
 * floating in the top-right corner.
 *
 * The signed-in pages pass nothing, so the row is byte-identical to before:
 * one centred button. That is deliberate — this component is shared, and the
 * logged-in layout must not shift because the public page asked for a neighbour.
 */
const SendMessage = ({ trailingSlot = null }) => {
    const state = useSelector((state) => state.data);
    const { MessageOption, setBottleClassName, setSendMessagesBox, userInfo } = useBetween(state.useShareState);
    const [messageText, setMessageText] = useState({
        message: ""
    });

    // True while the box is lifted out of the page and covers the whole screen.
    // Nothing is copied or re-mounted: it is the same textarea, the same type
    // and the same Send — only the sheet's size changes. Expanding is for
    // writing a long confession on a phone, where the inline box is short.
    const [expanded, setExpanded] = useState(false);

    // The writing box grows with the text so a long message is never hidden
    // behind a scrollbar. We reset to auto first, then set the height to the
    // real scroll height — that makes it shrink again when text is deleted.
    const textareaRef = React.useRef(null);
    const growTextarea = () => {
        const el = textareaRef.current;
        if (!el) return;
        // Full screen: the textarea is a flex child that fills the sheet, so an
        // inline pixel height would fight the layout (and pin it to whatever it
        // was when the text was last typed). Hand height back to CSS.
        if (expanded) {
            el.style.height = "";
            return;
        }
        el.style.height = "auto";
        el.style.height = el.scrollHeight + "px";
    };
    // Grow on every keystroke (and once on mount for any pre-filled text).
    // `expanded` is a dependency so the height is handed back to CSS the moment
    // the box opens, and measured again the moment it closes.
    useEffect(growTextarea, [messageText.message, expanded]);

    // While the box fills the screen the page behind it must not scroll, the
    // Escape key must bring it back, and the caret should already be in the
    // writing area — expanding is for writing, not for looking.
    useEffect(() => {
        if (!expanded) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        const onKeyDown = (event) => {
            if (event.key === "Escape") setExpanded(false);
        };
        window.addEventListener("keydown", onKeyDown);
        const focusTimer = setTimeout(() => {
            const el = textareaRef.current;
            if (el) el.focus({ preventScroll: true });
        }, 40);
        return () => {
            document.body.style.overflow = previousOverflow;
            window.removeEventListener("keydown", onKeyDown);
            clearTimeout(focusTimer);
        };
    }, [expanded]);



    const [optionState, setOptionState] = useState("secret");
    const [sendError, setSendError] = useState("");
    // True when the last bottle went to the outside reserve instead of the pool.
    const [outsideAlert, setOutsideAlert] = useState(false);

    // Plays the throw animation — set only after the server has accepted the
    // bottle, so the sea is never shown for a send that failed.
    //
    // `nonce` changes on every send. Without it, sending a second bottle while
    // one animation was still running left the element mounted with the same
    // props, React reused it, and the CSS animation never restarted — one of
    // the reasons the throw only appeared "sometimes".
    const [throwing, setThrowing] = useState(false);
    const [throwNonce, setThrowNonce] = useState(0);

    // True while the form is folded away for the throw. The form is hidden by
    // React state, NOT by writing style.visibility on a DOM node — that is what
    // made the anonymous page behave differently from the logged-in one, and
    // left the box invisible when a timer was throttled or the component
    // re-mounted mid-flight.
    const [formHidden, setFormHidden] = useState(false);

    // Bring the form back once the throw has actually finished. Called by
    // ThrowBottle through onDone, so the timing is the animation's own.
    //
    // The watchdog is not a substitute for onDone — it is a backstop. If the
    // callback is ever missed (component unmounted mid-flight, an exception in
    // the animation handler), the form must still come back. Leaving it
    // folded away forever is far worse than a slightly early return.
    // The bottle and the splash are two visual beats now. `restoreForm`
    // brings the form back the moment the bottle vanishes; `finishThrow`
    // releases the throw state when the last ripple has expanded. Keeping
    // them separate is what lets the ripples start on the bottle's final
    // frame instead of while it is still in the air.
    const formWatchdog = React.useRef(null);
    const restoreForm = () => {
      setFormHidden(false);
    };
    const finishThrow = () => {
      if (formWatchdog.current) { clearTimeout(formWatchdog.current); formWatchdog.current = null; }
      setThrowing(false);
      setFormHidden(false);
    };

    useEffect(() => () => {
      if (formWatchdog.current) clearTimeout(formWatchdog.current);
    }, []);

    // The notice bar: which kind is showing, and a live countdown to auto-hide.
    // `notice` is 'success' | 'error' | '' ; `secondsLeft` ticks down each
    // second; once it hits 0 the notice disappears COMPLETELY — it used to
    // collapse into a small "Sent" pill that stayed on screen forever, which
    // left a permanent artefact over the form.
    const [notice, setNotice] = useState('');
    const [secondsLeft, setSecondsLeft] = useState(0);
    const NOTICE_MS = 2500;
    const noticeTimer = React.useRef(null);

    // Show a notice and start its countdown from the top. Calling it again
    // (a second send) restarts cleanly instead of stacking timers.
    // The bar lives for NOTICE_MS (2.5s); the visible counter is derived from
    // the real deadline, so a short bar still counts down honestly instead of
    // claiming "6s" while vanishing early.
    const showNotice = (kind) => {
      if (noticeTimer.current) clearInterval(noticeTimer.current);
      const deadline = Date.now() + NOTICE_MS;
      setNotice(kind);
      setSecondsLeft(NOTICE_MS / 1000);
      noticeTimer.current = setInterval(() => {
        const msLeft = deadline - Date.now();
        if (msLeft <= 0) {
          clearInterval(noticeTimer.current);
          noticeTimer.current = null;
          setNotice(''); // countdown done -> gone entirely
          setSecondsLeft(0);
          return;
        }
        setSecondsLeft(msLeft / 1000);
      }, 100);
    };

    const dismissNotice = () => {
      if (noticeTimer.current) clearInterval(noticeTimer.current);
      noticeTimer.current = null;
      setNotice('');
      setSecondsLeft(0);
    };

    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => () => { if (noticeTimer.current) clearInterval(noticeTimer.current); }, []);

    // The bottle's own route needs the sender's whereabouts. Signed-out
    // visitors get located by IP only (no permission prompt mid-sentence);
    // signed-in senders refresh it too, so a bottle thrown while travelling
    // starts from where they really are, not where they signed up.
    const [place, setPlace] = useState({ city: "", country: "" });
    useEffect(() => {
        let cancelled = false;
        detectLocation().then((found) => {
            if (!cancelled && found) setPlace({ city: found.city || "", country: found.country || "" });
        });
        return () => { cancelled = true; };
    }, []);

    const messageHandle = (event) => {

        const value = event.target.value;

        setMessageText((lastValue) => {
            return {
                ...lastValue,
                message: value
            }
        });



    }

    const sendMessageBtn = () => {

        const outgoingText = messageText.message.trim();
        const outgoingType = optionState || "secret";

        if (outgoingText == "") return;
        // A second click while a bottle is in the air is ignored, so two
        // sends cannot interleave their animations.
        if (throwing) return;

        // Hand the screen back before the bottle is thrown: the whole point of
        // the animation is watching it leave, and it plays over the page, not
        // over a full-screen sheet. The text is untouched.
        setExpanded(false);

        // The form folds away for the length of the throw on BOTH pages. Same
        // state, same duration, same restore — it used to be a direct DOM
        // style write behind a 3.7s timer, which is why the anonymous page
        // could leave the box hidden and the logged-in page did not.
        setFormHidden(true);
        // Backstop alongside ThrowBottle's own onDone: if the callback is ever
        // missed the form still comes back rather than staying folded away.
        if (formWatchdog.current) clearTimeout(formWatchdog.current);
        formWatchdog.current = setTimeout(finishThrow, 7000);
        setBottleClassName("bottleAnimation");

        // A sender never picks a recipient, and that holds whether or not they
        // have an account. Signed in  -> the live pool (someone gets it soon).
        // Signed out -> the outside reserve table, kept for a thin day.
        const loggedIn = isLoggedIn();
        const request = loggedIn
            ? api.send(outgoingType, outgoingText, place)
            : api.sendOutside(outgoingType, outgoingText, place);

        request
            .then((saved) => {
                setSendError("");
                setOutsideAlert(!loggedIn);
                if (loggedIn) {
                    setSendMessagesBox((oldArray) => [...oldArray, toUiMessage(saved)]);
                }
                // The throw plays only now — after the bottle is really at sea.
                setThrowNonce((n) => n + 1);
                setThrowing(true);
                showNotice('success');
            })
            .catch((err) => {
                setOutsideAlert(false);
                setSendError(err.message);
                setBottleClassName("");
                setFormHidden(false);
                showNotice('error');
            });

        setMessageText((lastValue) => {
            return {
                ...lastValue,
                message: ""
            }
        });
    }





    const changeSelection = (e) => {
        setOptionState(e.target.value);

    }

    var option = MessageOption.map((item, i) => {

        return (

            <option className="optionsMenu" value={item.option} key={i} id={i} >
                {item.label || item.option}
            </option>


        )
    })


    return (

        <div className="Send">
            {/* ------------<throw animation>--------------*/}
            {/* The bottle still arcs into the sea, but the overlay no longer
                paints its own blue sea sheet over the page — that sheet covered
                the message box and hid the real background. The bottle now
                falls into the *actual* sea video behind the page, so the throw
                reads as landing in the same water you are looking at. */}
            {throwing && <ThrowBottle nonce={throwNonce} onLanded={restoreForm} onDone={finishThrow} />}
            {/* ------------</throw animation>--------------*/}

            {/* ------------<notice bar>--------------*/}
            {/* Shows for NOTICE_SECONDS, then disappears on its own. There is no
                minimise button and no leftover pill: an earlier version
                collapsed into a permanent "Sent" chip that sat over the form
                forever. The × still lets the user clear it early. */}

            {notice === 'success' && (
                <div className="notice notice-success">
                    <span className="noticeIcon" aria-hidden="true">✓</span>
                    <span className="noticeText">
                        {outsideAlert
                            ? "Your bottle is saved and waiting for the sea"
                            : "Your message has been sent successfully"}
                    </span>
                    <span className="noticeCount" title="Auto-hides in">{Math.min(3, Math.max(1, Math.ceil(secondsLeft - 0.45)))}s</span>
                    <button className="noticeX" onClick={dismissNotice} title="Dismiss" aria-label="Dismiss">&times;</button>
                </div>
            )}

            {notice === 'error' && (
                <div className="notice notice-error">
                    <span className="noticeIcon" aria-hidden="true">!</span>
                    <span className="noticeText">{sendError}</span>
                    <span className="noticeCount" title="Auto-hides in">{Math.min(3, Math.max(1, Math.ceil(secondsLeft - 0.45)))}s</span>
                    <button className="noticeX" onClick={dismissNotice} title="Dismiss" aria-label="Dismiss">&times;</button>
                </div>
            )}

            {/* ------------</notice bar>--------------*/}




            <div
                className={`SendMessg type-${typeKey(optionState)}${expanded ? " is-expanded" : ""}`}
                style={themeVars(optionState)}
                hidden={formHidden}
                aria-hidden={formHidden || undefined}
            >

                <div className="typeHead">
                    <span className="typeSeal" aria-hidden="true" />
                    <span className="typeName">
                        Message type:
                        <b>{themeFor(optionState).label}</b>
                    </span>
                    <span className="typeBlurb">{themeFor(optionState).blurb}</span>
                    {/* Expands the sheet to the whole screen. The icon points
                        outwards when closed and inwards when open, so the same
                        button always shows what it will do next. */}
                    <button
                        type="button"
                        className="expandBtn"
                        onClick={() => setExpanded((open) => !open)}
                        aria-label={expanded ? "Collapse the message box" : "Expand the message box"}
                        aria-expanded={expanded}
                        title={expanded ? "Collapse (Esc)" : "Expand to full screen"}
                    >
                        {expanded ? (
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                                <path d="M1.8 6.2h4.4V1.8M9.8 1.8v4.4h4.4M14.2 9.8h-4.4v4.4M6.2 14.2v-4.4H1.8"
                                    fill="none" stroke="currentColor" strokeWidth="1.4"
                                    strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        ) : (
                            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                                <path d="M6.2 1.8H1.8v4.4M14.2 6.2V1.8H9.8M9.8 14.2h4.4V9.8M1.8 9.8v4.4h4.4"
                                    fill="none" stroke="currentColor" strokeWidth="1.4"
                                    strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        )}
                    </button>
                </div>
                <select
                    className="SelectedBox"
                    onChange={changeSelection}
                    value={optionState}
                    aria-label="Message type"
                    title="Message type"
                >
                    {option}

                </select>

                <p className="loginText"> Only the message will be sent to someone, without sending any information about you.</p>
                <p className="homePageText">Do you have something to write? What are you waiting for — start writing now.</p>
                <textarea name="postContent"
                    ref={textareaRef}
                    aria-label="Your message"
                    placeholder="type your message here..."
                    value={messageText.message}
                    onChange={messageHandle}
                  
                />

                {/* The action row. With no trailingSlot (every signed-in page)
                    this is exactly the old layout: one centred Send button.
                    On the public page the auth pill rides along beside it. */}
                <div className={'sendRow' + (trailingSlot ? ' sendRow-hasTrailing' : '')}>
                    <PortholeSend onSend={sendMessageBtn} notice={notice} />
                    {trailingSlot}
                </div>

                <div className="legal-links">
                    <Link to="/Privacy">Privacy</Link>
                    <span aria-hidden="true">·</span>
                    <Link to="/Terms">Terms</Link>
                </div>

            </div>

            {/* The same tip jar the public page shows, in the flow beneath the
                form. Signed-in senders had no way to support the project at
                all — the only tip link lived on the anonymous landing page.
                Gated on isLoggedIn(): this component is shared by both pages,
                and without the check the anonymous landing page showed two
                chests at once (its own floating one plus this). */}
            {!formHidden && isLoggedIn() && <SupportButton variant="floating" />}

        </div>

    );
}

export default SendMessage;
import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useBetween } from "use-between";
import './selectMessage.css'
import DriftMap from '../driftMap/driftMap';
import { shareBottle } from '../../../shareBottle';
import { themeFor, themeVars, typeKey } from '../../../typeThemes';

//  when user click to read any message

const SelectMessages = (props) => {

    var data = props.props;
    const onClose = props.onClose;
    const location = useLocation();
    const navigate = useNavigate();
    const isSentBox = location.pathname == '/SendMessages';

    // Small, honest feedback for the share button: "Shared" when the native
    // sheet took it, "Link copied" when we fell back to the clipboard.
    const [shareNote, setShareNote] = useState('');
    const shareTimer = React.useRef(null);
    useEffect(() => () => { if (shareTimer.current) clearTimeout(shareTimer.current); }, []);

    if (!data || !Array.isArray(data.array)) return null;
    if (data.array.length === 0) return null;

    // Clamp the index instead of trusting the caller. It used to be read
    // straight out of the shared object and written to in a mount effect
    // (`data.index = data.array.length - 1`), which mutated state that belongs
    // to the parent; when the list then shrank the reader indexed past the end,
    // got `undefined`, and threw — the blank page.
    const rawIndex = Number(data.index);
    const index = Number.isFinite(rawIndex)
        ? Math.min(Math.max(rawIndex, 0), data.array.length - 1)
        : data.array.length - 1;

    const msg = data.array[index];
    if (!msg) return null;

    // A sent bottle's heading must not name the destination until it has
    // been picked up — that is the whole point of the secret. While it is
    // still drifting we say what it is, not where it is going. Received
    // bottles always show the sender's country.
    const isMine = isSentBox || msg.mine;
    const destKnown = isMine
        ? !!(msg.driftStatus && msg.driftStatus.toCountry)
        : true;
    const headingName = destKnown ? msg.country : '';
    const heading = isMine
        ? (destKnown ? `Message to ${headingName}` : 'Message You Wrote')
        : `Message from ${headingName}`;

    // A bottle only shows the link to the public sea while it is still out
    // there. Sunk bottles and ones already picked up are taken off the map
    // (see public.js), so a link would land on nothing — we do not offer it.
    const driftStage = msg.driftStatus ? msg.driftStatus.stage : null;
    const onTheSea = isSentBox && !!driftStage
        && driftStage !== 'sank' && driftStage !== 'picked_up';

    // Sharing is offered on your OWN bottle, and only while the public page
    // behind the link still exists. A sunk bottle 404s there, so no button.
    // The link itself carries the id and nothing else — see src/shareBottle.js.
    const canShare = isSentBox && !!driftStage && driftStage !== 'sank';

    const onShareBottle = async () => {
        const result = await shareBottle(msg.id);
        if (result === 'cancelled') return;
        setShareNote(result === 'shared' ? 'Shared' : result === 'copied' ? 'Link copied' : 'Could not share');
        if (shareTimer.current) clearTimeout(shareTimer.current);
        shareTimer.current = setTimeout(() => setShareNote(''), 2200);
    };

    return (

        <div
            className={`SelectMessages type-${typeKey(msg.type)}`}
            style={themeVars(msg.type)}
        >

            {/* The way out of the mobile reader. It is drawn INSIDE the
                parchment card so it sits on the card's own corner, not on the
                modal shell behind it (which made it float off the page). Only
                shown when the caller hands us a close handler — the desktop
                panel has no x. */}
            {onClose && (
                <button
                    type="button"
                    className="modleClose"
                    aria-label="Close"
                    onClick={onClose}
                >
                    ×
                </button>
            )}

            <h3>{heading}</h3>

            {/* The type travels with the bottle: the reader knows what kind of
                letter they have been handed before reading a word of it. */}
            <span className="typeTag">
                <span className="typeTagSeal" aria-hidden="true" />
                {themeFor(msg.type).label}
                <i>{themeFor(msg.type).blurb}</i>
            </span>

            <div className="details messageTextSelect">{msg.messageText}</div>

            <div className=" details date"> {msg.date} </div>

            {/* Your own bottles get the drift view: where it is now and
                how long it sat in the surf before someone picked it up.
                Received bottles show no route — the sender stays unknown. */}
            {isSentBox && msg.driftStatus && <DriftMap status={msg.driftStatus} />}

            {/* The bridge between this bottle's own page and the same bottle
                out on the shared sea. It carries the message id so the sea
                opens on that exact dot instead of the middle of the map.
                A brass-rimmed bearing: the compass rose from the sender's
                own drift view, so the button and the map read as one. */}
            {(onTheSea || canShare) && (
            <div className="selectActions">
            {onTheSea && (
                <button
                    type="button"
                    className="seeOnSea"
                    onClick={() => navigate(`/Sea?bottle=${msg.id}`)}
                >
                    <span className="seeOnSeaRose" aria-hidden="true">
                        <span className="seeOnSeaNeedle" />
                        <span className="seeOnSeaNp nN">N</span>
                        <span className="seeOnSeaNp nE">E</span>
                        <span className="seeOnSeaNp nS">S</span>
                        <span className="seeOnSeaNp nW">W</span>
                    </span>
                    <span className="seeOnSeaText">Find it on the sea</span>
                    <span className="seeOnSeaArrow" aria-hidden="true">↗</span>
                </button>
            )}
            {canShare && (
                <button
                    type="button"
                    className="shareBottleBtn"
                    onClick={onShareBottle}
                    title="Share where this bottle has drifted — never what it says"
                >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                        <path d="M11.5 5.2a2.1 2.1 0 1 0-2-2.9L5.2 4.6a2.1 2.1 0 1 0 0 2.9l4.3 2.3a2.1 2.1 0 1 0 .6-1.4L5.8 6.1a2.1 2.1 0 0 0 0-.9l4.3-2.3c.1.9.5 1.6 1.4 1.9z"
                              fill="currentColor" stroke="none" />
                    </svg>
                    {shareNote || 'Share this bottle'}
                </button>
            )}
            </div>
            )}

        </div>

    );
}

export default SelectMessages;

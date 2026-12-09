import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { NavLink, useLocation } from "react-router-dom";
import { useBetween } from "use-between";
import Header from "../Header/Header";
import SelectMessages from "../selectMessage/selectMessage";
import './message.css'
import ScrollImage from '../../../photo/scroll.png'
import { clipSource, CLIP_POSTER, clipAutoplay, clipPreload } from '../../../backgroundClip'
import { ControlBar, Player } from "video-react";
import Modal from 'react-bootstrap/Modal';
import api, { toUiMessage, isLoggedIn, stageLabel, formatDuration } from '../../../api';

//   ------------------------------------ component for BOTH SEND and RECEIVED messages ---------------------------

const Messages = () => {
    // <get the data from rducers>
    const state = useSelector((state) => state.data);
    const { sendMessagesBox, setSendMessagesBox, receivedMessagesBox, setReceivedMessagesBox, bookFilter } = useBetween(state.useShareState);
    // </get the data from rducers>

    const [indexOfSelectMessage, setIndexOfSelectMessage] = useState(0)
    const [screenWidth, setScreenWidth] = useState(window.innerWidth)



    const location = useLocation();

    const isSentBox = location.pathname == "/SendMessages";
    var array = receivedMessagesBox;
    if (isSentBox)
        array = sendMessagesBox;

    // The keepsake-book panel writes `bookFilter` for the box it was opened on,
    // so the list follows those ticks immediately — no request, no Apply step.
    // Only rows of a hidden style disappear, and only in the box the ticks were
    // made in: unticking on Your Bottles must never quietly hide the Ashore
    // list (both pages now carry the book, each with its own ticks).
    const box = isSentBox ? 'sent' : 'received';
    const hiddenTypes = (bookFilter && bookFilter[box]) || [];
    const list = hiddenTypes.length
        ? (array || []).filter((m) => !hiddenTypes.includes(m.type))
        : (array || []);

    const [modleMessg, setModleMessg] = useState(false);

    const handleModleMessg = () => setModleMessg(false);
    const [loadError, setLoadError] = useState("");
    useEffect(() => {
        // load this box from the backend
        let cancelled = false;
        setLoadError("");
        if (!isLoggedIn()) {
            setLoadError("Please log in to see your messages");
            if (location.pathname == "/SendMessages") setSendMessagesBox([]);
            else setReceivedMessagesBox([]);
            return () => { cancelled = true; };
        }
        const box = location.pathname == "/SendMessages" ? "sent" : "received";
        api.messages(box)
            .then((res) => {
                if (cancelled) return;
                const list = (res.messages || []).map(toUiMessage);
                if (box === "sent") setSendMessagesBox(list);
                else setReceivedMessagesBox(list);
            })
            .catch((err) => {
                if (!cancelled) setLoadError(err.message);
            });
        return () => { cancelled = true; };
    }, [location.pathname])

    // A bottle washes in on its own schedule, so the inbox is polled instead of
    // waiting for a manual refresh. The list is only swapped when the set of
    // message ids actually changed — otherwise a poll would close whatever the
    // reader has open and wipe the read markers every minute.
    useEffect(() => {
        if (location.pathname == "/SendMessages" || !isLoggedIn()) return;
        const tick = () => {
            api.messages("received")
                .then((res) => {
                    const list = (res.messages || []).map(toUiMessage);
                    setReceivedMessagesBox((prev) => {
                        const ids = (prev || []).map((m) => m.id).join(',');
                        const next = list.map((m) => m.id).join(',');
                        return ids === next ? prev : list;
                    });
                })
                .catch(() => { });
        };
        const id = setInterval(tick, 60000);
        return () => clearInterval(id);
    }, [location.pathname])

    // Keep the selected index inside the list. Deleting the last bottle (or a
    // poll shrinking the list) used to leave the index pointing past the end,
    // which made the reader render `undefined` and blank the whole page.
    useEffect(() => {
        const len = (list || []).length;
        if (len === 0) {
            if (indexOfSelectMessage !== 0) setIndexOfSelectMessage(0);
            return;
        }
        if (indexOfSelectMessage > len - 1) setIndexOfSelectMessage(len - 1);
    }, [list, indexOfSelectMessage])

    const handleClickMessg = (index) => {

        setIndexOfSelectMessage(index);

        setModleMessg(true)

        // Reading the bottle marks it read for THIS reader — unless the reader
        // is the author. A sender opening their own bottle must never mark it
        // read: the "picked up and read" stage belongs to whoever found it, and
        // letting the author write that made a sent bottle claim a stranger had
        // read it the moment the author clicked it.
        const clicked = list[index];
        if (!clicked) return;
        if (!isSentBox && !clicked.mine) {
            clicked.read = true;
            api.markRead(clicked.id).catch(() => { });
        }
        for (var i = 0; i < list.length; i++) {
            if (i == index)
                list[index].openMessage = true;
            else
                list[i].openMessage = false;
        }
        if (location.pathname == "/SendMessages")
            setSendMessagesBox([...array])
        else
            setReceivedMessagesBox([...array])


    }

    const handleRemoveItem = (id) => {
        // The row may already be gone (a poll swapped the list between render
        // and click), and clicking the bin twice is common. Guard the lookup —
        // an unguarded null deref here threw out of the click handler and
        // unmounted the whole route, which is the white screen.
        const deleteMessg = document.querySelector(`.message${id}`);
        if (deleteMessg) deleteMessg.classList.add("deleteMessg");

        // Take the row out of the UI first so a failed request cannot leave a
        // ghost behind, then tell the server.
        if (isSentBox) {
            setSendMessagesBox([...(sendMessagesBox || [])].filter(item => String(item.id) != String(id)));
        } else {
            setReceivedMessagesBox([...(receivedMessagesBox || [])].filter(item => String(item.id) != String(id)));
        }

        api.remove(id).catch((err) => {
            // Put the message back if the server refused, rather than lying
            // about a delete that never happened.
            console.warn('delete failed', err);
            api.messages(isSentBox ? 'sent' : 'received')
                .then((res) => {
                    const list = (res.messages || []).map(toUiMessage);
                    if (isSentBox) setSendMessagesBox(list);
                    else setReceivedMessagesBox(list);
                })
                .catch(() => { });
        });
    }
    useEffect(() => {
        setScreenWidth(window.innerWidth)

    }, [window.innerWidth])

    // Clamp the index used by the reader as well: even if the effect above has
    // not run yet, the reader must never index past the end of the list.
    const safeIndex = list.length ? Math.min(Math.max(indexOfSelectMessage, 0), list.length - 1) : 0;

    const messagesList = list.length ? (

        list.map((item, i) => {
            return (
                // Key by the message id, not the array position: rows get
                // deleted and reordered, and an index key makes React reuse the
                // wrong node (the delete animation landed on the wrong row).
                <div key={item.id} id={item.id}>
                    <div className={`message message${item.id}${!isSentBox && item.read ? ' isReadRow' : ''}`}
                        style={{ background: item.openMessage ? 'rgba(125, 172, 211, 0.5)' : 'rgb(255, 255, 255, 0.6)' }}

                    >
                        <img src={ScrollImage}></img>

                        <div>
                            <div style={{ display: 'flex', width: "100%", }}>
                                {location.pathname == '/SendMessages' ? <h5 onClick={() => handleClickMessg(i)}>Message You Wrote</h5> : <h5 onClick={() => handleClickMessg(i)}>Message from {item.country}</h5>}
                                {/* On Ashore only: a bottle still corked means the
                                    reader has not opened it; once read it is drawn
                                    as an empty outline. The sender's own box has
                                    nothing to mark — every bottle there is
                                    already theirs. */}
                                {!isSentBox && (
                                    <span
                                        className={'bottleMark' + (item.read ? ' isRead' : '')}
                                        role="img"
                                        aria-label={item.read ? 'already read' : 'not opened yet'}
                                        title={item.read ? 'already read' : 'not opened yet'}
                                    >
                                        <svg viewBox="0 0 18 38" aria-hidden="true" focusable="false">
                                            <path className="cork" d="M6.6 1h4.8v5H6.6z" />
                                            <path className="glass" d="M6.8 6h4.4v5.2c0 1.6 2.4 2.4 2.4 6.2V33a3 3 0 01-3 3H7.4a3 3 0 01-3-3V17.4c0-3.8 2.4-4.6 2.4-6.2z" />
                                            <path className="shine" d="M6.4 18.5h1.4v10H6.4z" />
                                        </svg>
                                    </span>
                                )}
                                <i className="fa fa-trash-o" aria-hidden="true" title="delete" onClick={() => handleRemoveItem(item.id)}></i>

                            </div>
                <div className="messageDetails" onClick={() => handleClickMessg(i)}>

                                <div className="messageText">{item.messageText}</div>
                                <span className=" messageDate">{item.date}</span>

                            </div>
                            {item.driftStatus && (
                                <div className="messageDriftLine">
                                    <span className={`driftChip stage-${item.driftStatus.stage}`}>
                                        {stageLabel(item.driftStatus.stage)}
                                    </span>
                                    <span className="driftChipMeta">
                                        {item.outcomeLabel
                                            ? item.outcomeLabel
                                            : item.driftStatus.atSea
                                            ? `${item.driftStatus.kmDone} km travelled · ${item.driftStatus.etaLabel || 'adrift on the open sea'}`
                                            : `ashore · ${item.driftStatus.hoursInSurf < 48
                                                  ? item.driftStatus.hoursInSurf + ' h'
                                                  : item.driftStatus.daysInSurf + ' d'} in the surf`}
                                    </span>
                                </div>
                            )}
                        </div>
                    </div>


                </div>
            )
        })
    ) : <div ></div>
    return (

        <div className="Messages">
            {/* Same as Home: the design carries no visible page title, so the
                heading exists for screen readers only. */}
            <h1 className="sr-only">{location.pathname == '/SendMessages' ? 'Your bottles' : 'Bottles found'}</h1>
            <div style={{ zIndex: 4 }}>
                <Header />
            </div>

            <div className="MessagesCont" >

                <div className="Video">
                    <Player autoPlay={clipAutoplay()} loop muted playsInline preload={clipPreload()} aspectRatio="16:9" poster={CLIP_POSTER} src={clipSource()} className="Video" >
                    </Player>

                </div>

                {array.length == 0 && <div className="noMessg">{loadError ? loadError : "No bottles yet."}</div>}
                {array.length > 0 && list.length == 0 && (
                    <div className="noMessg">No bottle of that style in this box</div>
                )}

                <div className="MessagesBox" style={{ zIndex: 1 }} >{messagesList}</div>
                <div style={{ width: '100%', zIndex: 0 }}  >
                    <div className="selectMess"> <SelectMessages props={{ array: list, index: safeIndex }} /> </div>
                    {screenWidth <= 990 && <Modal show={modleMessg} onHide={handleModleMessg} size='lg' className="modle">

                        <Modal.Body>
                            {/* The x is drawn by the card itself (see
                                SelectMessages), so it sits on the parchment's
                                own corner rather than floating on the modal
                                shell behind it. */}
                            <SelectMessages props={{ array: list, index: safeIndex }} onClose={handleModleMessg} />
                        </Modal.Body>

                    </Modal>
                    }

                </div>
            </div>


        </div>

    );
}
export default Messages;

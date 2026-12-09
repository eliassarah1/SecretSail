import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { NavLink } from "react-router-dom";
import { useBetween } from "use-between";
import Header from "../Header/Header";

import './Profile.css'
import EditProfile from "./editProfile";
import { avatarGlyphFor, avatarById } from '../../../lib/avatars';
import { api, isLoggedIn } from '../../../api';
import { clipSource, CLIP_POSTER, clipAutoplay, clipPreload } from '../../../backgroundClip'
import { Player } from "video-react";

/**
 * The Profile page — your page in the story.
 *
 * The page no longer explains the project in grey fine print. It TELLS the
 * story of what has happened to you since you arrived, in the order it
 * happened:
 *
 *   1. You chose a mark — no face, no address, just a thing to be seen as.
 *   2. You gave the sea N bottles. Nobody has read them but the water.
 *   3. N of them came back — someone, somewhere, read words you will never
 *      be able to trace, and they will never be able to trace you.
 *
 * The two numbers are the story; everything else is a quiet footer. The old
 * page's "An address is on file / No face, no name" block was a settings
 * explanation nobody asked for — it answered a question the user never had,
 * on the page where they come to see themselves. It is gone. The facts it was
 * trying to convey live inside the steps, where they mean something, and the
 * rest of the space is given back to the user: a line to keep, and a reason
 * to send the next bottle.
 */
const Profile = () => {

    const state = useSelector((state) => state.data);
    const {
        sendMessagesBox, receivedMessagesBox, userInfo,
        editProfile, setEditProfile
    } = useBetween(state.useShareState);

    const handleEdit = () => setEditProfile(false);
    const handleSaved = () => setEditProfile(false);

    // A chosen mark, or a stable one derived from the username for accounts
    // that predate avatars. `null` means the account has an uploaded photo.
    const markGlyph = avatarGlyphFor(userInfo);
    const mark = avatarById(userInfo && userInfo.avatar);

    // Real counts, not placeholders: what you have thrown, what came back.
    const [sentCount, setSentCount] = useState(sendMessagesBox.length || 0);
    const [receivedCount, setReceivedCount] = useState(receivedMessagesBox.length || 0);
    // The sea's own totals — the same numbers a new visitor sees, so the page
    // places this one person inside something larger than their own account.
    const [seaTotals, setSeaTotals] = useState(null);

    useEffect(() => {
        if (!isLoggedIn()) return undefined;
        let alive = true;
        api.messages('sent')
            .then((res) => { if (alive) setSentCount((res.messages || []).length); })
            .catch(() => { });
        api.messages('received')
            .then((res) => { if (alive) setReceivedCount((res.messages || []).length); })
            .catch(() => { });
        // The sea's totals, for the "one of many" line only. /api/stats needs a
        // signed-in caller, which this page always is; a failure simply hides
        // the line — it is never load-bearing.
        api.stats()
            .then((res) => { if (alive) setSeaTotals(res || null); })
            .catch(() => { });
        return () => { alive = false; };
    }, []);

    // How long this account has been at sea, in plain words.
    const joined = (() => {
        const raw = userInfo && userInfo.createdAt;
        if (!raw) return '';
        const then = new Date(raw).getTime();
        if (!Number.isFinite(then)) return '';
        const days = Math.max(0, Math.floor((Date.now() - then) / 86400000));
        if (days === 0) return 'joined today';
        if (days === 1) return 'sailing for 1 day';
        if (days < 30) return `sailing for ${days} days`;
        const months = Math.floor(days / 30);
        return months === 1 ? 'sailing for a month' : `sailing for ${months} months`;
    })();

    const hasEmail = !!(userInfo && userInfo.email);

    // The sentence that belongs to where this person actually is in the
    // story. Empty accounts are told what to do, not shown a row of zeros.
    const chapter = (() => {
        if (sentCount === 0) {
            return {
                kicker: 'before the first bottle',
                line: 'Nothing has left your hands yet. When it does, it goes out with no name on it — and nobody, not even the sea, will say it was yours.',
            };
        }
        if (receivedCount === 0) {
            return {
                kicker: 'still out there',
                line: `${sentCount === 1 ? 'One bottle is' : `${sentCount} bottles are`} riding the water with your words inside and no way back to you. That is what makes them safe to say.`,
            };
        }
        return {
            kicker: 'the sea answered',
            line: `${receivedCount === 1 ? 'One bottle came' : `${receivedCount} bottles came`} to your shore. Someone wrote to nobody in particular, and it reached you.`,
        };
    })();

    // A closing line worth keeping. Chosen by how much this person has given,
    // so it changes as the account grows instead of being the same wall text.
    const keepLine = (() => {
        if (sentCount === 0) return 'Say the thing you cannot say out loud. No one will know it was you.';
        if (receivedCount === 0) return 'The words you let go of are still moving. They are not lost.';
        if (receivedCount < sentCount) return 'More went out than came back. That was always the deal with the sea.';
        return 'The sea gave back as much as you gave it. Keep the exchange going.';
    })();

    return (
        <div className="ProfilePage">
            <Header></Header>

            <Player autoPlay={clipAutoplay()} loop muted playsInline preload={clipPreload()} aspectRatio="16:9" poster={CLIP_POSTER} src={clipSource()} className="Video">
            </Player>

            <main className="profileLog">

                {/* ---------- step 1: the mark ---------- */}
                <section className="logMark">
                    <div className="markRing">
                        <div className="imgProfile">
                            {markGlyph
                                ? <span className="avatarMark" aria-hidden="true">{markGlyph}</span>
                                : <img src={userInfo.src} alt="" />}
                        </div>
                    </div>

                    <button
                        className="markEdit"
                        onClick={() => setEditProfile(true)}
                        aria-label="Edit profile"
                        title="Edit profile"
                    >
                        <i className="fa fa-pencil" aria-hidden="true"></i>
                    </button>
                </section>

                <section className="logIdentity">
                    <span className="logStep">i · the mark you chose</span>
                    <h1 className="logName">{userInfo.userName || 'unnamed sailor'}</h1>
                    {mark && <p className="logMarkName">{mark.glyph} {mark.name} — {mark.hint}</p>}
                    {!mark && markGlyph && <p className="logMarkName">your mark</p>}
                    <p className="logMarkWhy">
                        No photograph. No full name. A reader will never see this — it exists so that
                        <em> you </em> can recognise yourself here.
                    </p>
                    {joined && <p className="logJoined">{joined}</p>}
                </section>

                {/* ---------- the thread that runs through the two steps ---------- */}
                <div className="logThread" aria-hidden="true">
                    <span className="threadDot" />
                    <span className="threadLine" />
                    <span className="threadDot" />
                </div>

                {/* ---------- step 2 and 3: what you gave, what came back ---------- */}
                <section className="logTally">
                    <NavLink to="/SendMessages" className="tallyCard">
                        <span className="tallyStep">ii</span>
                        <span className="tallyNum">{sentCount}</span>
                        <span className="tallyLabel">adrift</span>
                        <span className="tallyHint">
                            {sentCount === 0
                                ? 'nothing sent yet — the sea is waiting'
                                : sentCount === 1
                                    ? 'bottle you gave to the sea'
                                    : 'bottles you gave to the sea'}
                        </span>
                    </NavLink>

                    <NavLink to="/ReceivedMessages" className="tallyCard">
                        <span className="tallyStep">iii</span>
                        <span className="tallyNum">{receivedCount}</span>
                        <span className="tallyLabel">returned</span>
                        <span className="tallyHint">
                            {receivedCount === 0
                                ? 'none have found your shore yet'
                                : receivedCount === 1
                                    ? 'bottle that found your shore'
                                    : 'bottles that found your shore'}
                        </span>
                    </NavLink>
                </section>

                {/* ---------- where you are in the story right now ---------- */}
                <section className="logChapter">
                    <span className="chapterKicker">{chapter.kicker}</span>
                    <p className="chapterLine">{chapter.line}</p>
                </section>

                {/* ---------- something worth keeping ---------- */}
                <figure className="logKeep">
                    <blockquote>{keepLine}</blockquote>
                    {seaTotals && (seaTotals.bottles || seaTotals.users) && (
                        <figcaption>
                            {seaTotals.bottles && typeof seaTotals.bottles.written === 'number' && (
                                <span>{seaTotals.bottles.written.toLocaleString()} bottles written into the sea</span>
                            )}
                            {typeof seaTotals.users === 'number' && (
                                <span>{seaTotals.users.toLocaleString()} people who chose a mark</span>
                            )}
                        </figcaption>
                    )}
                </figure>

                <div className="logActions">
                    <NavLink to="/SendMessages"><button className="logAction">Write a bottle</button></NavLink>
                    <button className="logAction ghost" onClick={() => setEditProfile(true)}>Edit profile</button>
                </div>

                {/* The email line is kept, but only where it belongs: as a small
                    factual footnote, not as half of the page's centrepiece. */}
                <p className="logFoot">
                    {hasEmail
                        ? 'Your address is used for arrival notices only. It never appears on a bottle.'
                        : 'No email on file — you will not be told when a bottle arrives.'}
                </p>
            </main>

            {/* TASK 5E-5: this dialog had NO accessible name, which axe reports as
                a serious violation (aria-dialog-name). It predates this task and
                affects every modal user, but it is a real defect and a one-line
                fix: give the dialog the same name its trigger already uses. */}
            {/* The editor lives IN the page, under the log — not in a pop-up.
                It used to be a Bootstrap Modal, which covered the page, dimmed
                everything behind it and read like a system dialog. A profile
                editor is a page section, so it renders here in the same centred
                column and is shown only when the sailor asks for it. */}
            {editProfile && (
                <section
                    className="profileEditSection"
                    aria-labelledby="editProfileTitle"
                >
                    <h2 id="editProfileTitle" className="profileEditTitle">Edit profile</h2>
                    <EditProfile onSaved={handleSaved} />
                    <div className="profileEditFooter">
                        <button
                            type="button"
                            className="logAction ghost"
                            onClick={handleEdit}
                        >
                            Close
                        </button>
                    </div>
                </section>
            )}
        </div>
    );
}

export default Profile;

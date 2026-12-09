import React, { useEffect, useState } from "react";
import { NavLink } from "react-router-dom";
import { useSelector } from "react-redux";
import { useBetween } from "use-between";
import Header from "../Header/Header";
import api, { authState, onAuthChange } from '../../../api';
import './HomePage.css'
import { clipSource, CLIP_POSTER, clipAutoplay, clipPreload } from '../../../backgroundClip'
import SendMessage from "../../sendMessageText/sendMessage";
import IntroBar from "../../introBar/IntroBar";
import {ControlBar, Player} from "video-react";




/* Your bottles, at a glance.
 *
 * A returning sailor's first question is "are my bottles still out there?".
 * The Sea page has the full "my bottles" view; this card answers the question
 * on the home page and links through. It reads the SAME personal endpoint
 * (/api/sea/mine) as the sea page, so the privacy model is unchanged: your own
 * bottles, only yours, and nothing at all when signed out. No replies, no
 * chat — just where your bottles stand. */
const YourBottlesCard = () => {
    const [auth, setAuth] = useState(() => authState());
    const [mine, setMine] = useState(null);

    useEffect(() => {
        const sync = () => setAuth(authState());
        const off = onAuthChange(sync);
        window.addEventListener('storage', sync);
        return () => {
            off();
            window.removeEventListener('storage', sync);
        };
    }, []);

    useEffect(() => {
        if (auth.status !== 'in') { setMine(null); return undefined; }
        let alive = true;
        api.seaMine()
            .then((res) => { if (alive) setMine(res); })
            .catch(() => { if (alive) setMine(null); });
        return () => { alive = false; };
    }, [auth.status]);

    // Nothing to say to a stranger, and nothing to say while the count is zero
    // — the send form already carries that moment.
    if (auth.status !== 'in' || !mine || !mine.total) return null;

    const s = mine.stats || {};
    return (
        <NavLink to="/Sea" className="yourBottlesCard">
            <span className="yourBottlesCount">{mine.total}</span>
            <span className="yourBottlesText">
                of your {mine.total === 1 ? 'bottle is' : 'bottles are'} still out there
                <small>
                    {(s.drifting || 0)} at sea · {(s.washed_ashore || 0)} ashore · {(s.waiting_shore || 0)} waiting on a shore
                </small>
            </span>
            <span className="yourBottlesGo">Follow them →</span>
        </NavLink>
    );
};

const HomePage = () => {

     // <get the data from rducers>
    const state = useSelector((state) => state.data);
    const { bottleClassName, hidHomeIntro, sethidHomeIntro } = useBetween(state.useShareState);
     // </get the data from rducers>

    const body = document.querySelector("body");
    body.style.background = 'none';

    return (

        <div className="HomePage">
            {/* Every screen needs one top-level heading. The design has no room
                for a visible title here, so it is announced, not drawn. */}
            <h1 className="sr-only">Your log</h1>

            <Player autoPlay={clipAutoplay()} loop muted playsInline preload={clipPreload()} aspectRatio="16:9" poster={CLIP_POSTER} src={clipSource()} className="Video">
            </Player>

            <Header />

            <div className="continer">
                <div className="intro">
                    <IntroBar seconds={2} />
                </div>

                <div className="secondSection">

                    <YourBottlesCard />

                    <SendMessage />


                </div>





            </div>


        </div>

    )
}

export default HomePage;
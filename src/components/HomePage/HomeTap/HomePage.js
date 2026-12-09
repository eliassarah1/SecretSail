import React, { useEffect, useState } from "react";
import { useSelector } from "react-redux";
import { useBetween } from "use-between";
import Header from "../Header/Header";
import './HomePage.css'
import { clipSource, CLIP_POSTER, clipAutoplay, clipPreload } from '../../../backgroundClip'
import SendMessage from "../../sendMessageText/sendMessage";
import IntroBar from "../../introBar/IntroBar";
import {ControlBar, Player} from "video-react";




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

                    <SendMessage />


                </div>





            </div>


        </div>

    )
}

export default HomePage;
import React, { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "../../api";
import "./BottleShare.css";

/**
 * The public side of a bottle — what a shared link opens.
 *
 * It reads the *public* endpoints only (`/api/public/bottle/:id` and
 * `/trail`), which return a whitelist: position, distance, days at sea, origin
 * city, stage. There is no text, no type, no author and no destination in that
 * payload, so this page cannot leak a secret even if it tried.
 *
 * The look is the "sounding" card: deep water, contour lines, one hairline
 * route, the distance as the only monument. A stranger should feel the depth
 * of the wait before they read a single statistic.
 */

const STAGES = {
  drifting: {
    chip: "still drifting",
    head: "from home.",
    lede: "Nobody has opened it yet. It is somewhere the sender has never been.",
    fix: "still out there",
  },
  washed_ashore: {
    chip: "washed ashore",
    head: "from home.",
    lede: "The sea put it down on a coast. Whoever finds it next decides what happens.",
    fix: "on a shore",
  },
  waiting_shore: {
    chip: "waiting on a shore",
    head: "from home.",
    lede: "It is sitting on a beach, unclaimed, in the surf line.",
    fix: "on a shore",
  },
  picked_up: {
    chip: "someone opened it",
    head: "from home.",
    lede: "The bottle is off the water now. What it said stays between the two of them.",
    fix: "opened",
  },
  gone: {
    chip: "the sea kept it",
    head: "from home.",
    lede: "It never made land. Some bottles do not.",
    fix: "lost",
  },
};

const stageOf = (s) => STAGES[s] || STAGES.drifting;

const km = (n) => Math.round(Number(n) || 0).toLocaleString("en-US");
const cap = (w) => (w
  ? String(w).trim().split(/\s+/).map((x) => x.charAt(0).toUpperCase() + x.slice(1)).join(" ")
  : "");
const days = (n) => {
  const d = Number(n) || 0;
  return d < 1 ? `${Math.max(1, Math.round(d * 24))} h` : `${Math.round(d)} d`;
};
const coords = (lat, lon) => {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return "";
  const la = Number(lat), lo = Number(lon);
  return `${Math.abs(la).toFixed(2)}°${la >= 0 ? "N" : "S"} · ${Math.abs(lo).toFixed(2)}°${lo >= 0 ? "E" : "W"}`;
};

/** A small chart of the path so far. Plain SVG — no tiles, no libraries, no
 *  network. It draws only what /trail already returned: where it has BEEN. */
function Trail({ points, fromName }) {
  const geometry = useMemo(() => {
    const pts = (points || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
    if (pts.length < 2) return null;

    const lats = pts.map((p) => p.lat);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const spanLat = Math.max(maxLat - minLat, 0.4);
    // x is time, not longitude: the voyage must read left-to-right even when
    // the bottle is sailing west. The card is a record of a journey, not a map.
    const W = 1000, H = 260, PAD = 26, RIGHT = 96;

    const x = (i) => PAD + (i / Math.max(1, pts.length - 1)) * (W - PAD - RIGHT);
    const y = (lat) => PAD + ((maxLat - lat) / spanLat) * (H - PAD * 2);

    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.lat).toFixed(1)}`).join(" ");
    return {
      d,
      start: [x(0), y(pts[0].lat)],
      end: [x(pts.length - 1), y(pts[pts.length - 1].lat)],
      W, H,
    };
  }, [points]);

  if (!geometry) {
    return (
      <div className="bsChart bsChart-empty">
        <span>no track yet — the sea has not logged a fix</span>
      </div>
    );
  }

  const { d, start, end, W, H } = geometry;
  return (
    <div className="bsChart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="the path the bottle has taken so far">
        <defs>
          <linearGradient id="bsFade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#ffd9a0" stopOpacity=".25" />
            <stop offset="100%" stopColor="#ffd9a0" stopOpacity="1" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <g key={f} stroke="#1e4b57" strokeWidth="1">
            <line x1={W * f} y1="10" x2={W * f} y2={H - 10} strokeDasharray="2 8" />
            <line x1="10" y1={H * f} x2={W - 10} y2={H * f} strokeDasharray="2 8" />
          </g>
        ))}
        <path d={d} fill="none" stroke="url(#bsFade)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={start[0]} cy={start[1]} r="4.5" fill="#04161d" stroke="#9fd8dd" strokeWidth="2" />
        <circle cx={end[0]} cy={end[1]} r="5.5" fill="#ffd9a0" />
        <circle cx={end[0]} cy={end[1]} r="15" fill="none" stroke="#ffd9a0" strokeWidth="1" opacity=".35" />
        <circle cx={end[0]} cy={end[1]} r="26" fill="none" stroke="#ffd9a0" strokeWidth="1" opacity=".14" />
        <text x={start[0] + 10} y={start[1] + 4} className="bsChartLbl">{fromName || "thrown here"}</text>
        <text x={end[0] + 12} y={end[1] + 4} className="bsChartLbl bsChartLbl-now">last fix</text>
      </svg>
    </div>
  );
}

/** The contour field behind everything: fixed, cheap, no images. */
function Sea({ variant = "page" }) {
  return (
    <svg className={`bsSea bsSea-${variant}`} viewBox="0 0 1200 630" preserveAspectRatio="none" aria-hidden="true">
      <g fill="none" stroke="#2c6f7c" strokeWidth="1" opacity=".55">
        <path d="M-40 120 C 180 60 300 150 470 120 C 640 90 720 10 900 40 C 1060 68 1140 10 1250 0" />
        <path d="M-40 176 C 190 110 320 210 500 176 C 660 146 760 66 930 96 C 1080 122 1160 60 1250 52" />
        <path d="M-40 236 C 200 168 340 276 520 236 C 690 198 800 122 960 152 C 1090 176 1170 116 1250 110" />
        <path d="M-40 300 C 210 230 360 344 540 300 C 710 258 830 184 980 214 C 1100 238 1180 178 1250 172" />
        <path d="M-40 366 C 220 296 380 412 560 366 C 730 322 860 252 1000 282 C 1110 306 1190 244 1250 238" />
        <path d="M-40 434 C 230 364 400 480 580 434 C 750 390 880 322 1010 352 C 1120 376 1200 312 1250 306" />
        <path d="M-40 500 C 240 432 420 548 600 500 C 770 456 900 390 1020 420 C 1130 444 1200 380 1250 374" />
        <path d="M-40 566 C 250 500 440 612 620 566 C 790 522 920 458 1030 488 C 1130 512 1210 448 1250 442" />
      </g>
      <g fill="none" stroke="#3d8b96" strokeWidth="1.2" opacity=".42">
        <path d="M-40 148 C 185 86 310 182 488 148 C 652 116 742 38 916 68 C 1072 94 1150 36 1250 28" />
        <path d="M-40 268 C 205 200 350 310 530 268 C 700 228 815 152 970 182 C 1096 206 1174 146 1250 140" />
        <path d="M-40 400 C 225 330 390 446 570 400 C 740 356 870 286 1006 316 C 1116 340 1194 278 1250 272" />
        <path d="M-40 534 C 245 466 430 582 610 534 C 780 490 912 424 1026 454 C 1136 478 1214 414 1250 408" />
      </g>
    </svg>
  );
}

export default function BottleShare() {
  const { id } = useParams();
  const bottleId = Number(id);
  const [bottle, setBottle] = useState(null);
  const [trail, setTrail] = useState(null);
  const [state, setState] = useState("loading"); // loading | ready | gone

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    api.publicBottle(bottleId)
      .then((data) => {
        if (cancelled) return;
        setBottle(data);
        setState("ready");
        return api.publicTrail(bottleId).then((t) => { if (!cancelled) setTrail(t); }).catch(() => {});
      })
      .catch(() => { if (!cancelled) setState("gone"); });
    return () => { cancelled = true; };
  }, [bottleId]);

  const stage = stageOf(bottle && bottle.status);
  const sailed = Math.round((bottle && bottle.kmDone) || 0);

  return (
    <div className="bs">
      <header className="bsTop">
        <Link to="/LogInAndSignUp" className="bsBrand">
          <b>SECRETSAIL</b>
          <span>a secret told to the sea</span>
        </Link>
        <Link to="/Sea" className="bsSeaLink">the open sea ↗</Link>
      </header>

      {state === "loading" && (
        <main className="bsWrap"><p className="bsLoading">looking for the bottle…</p></main>
      )}

      {state === "gone" && (
        <main className="bsWrap bsWrap-gone">
          <p className="bsKicker">bottle № {Number.isFinite(bottleId) ? bottleId : "—"}</p>
          <h1 className="bsHead"><span>Not on</span><em>the water.</em></h1>
          <p className="bsLede">This bottle has either been opened and taken off the sea, or it never existed.</p>
          <div className="bsCta">
            <Link to="/LogInAndSignUp" className="bsBtn">Throw your own</Link>
            <Link to="/Sea" className="bsBtn bsBtn-ghost">See the sea</Link>
          </div>
        </main>
      )}

      {state === "ready" && bottle && (
        <main className="bsWrap">
          <div className="bsHero">
            <p className="bsKicker">bottle № {bottle.id} · <span>{stage.chip}</span></p>
            <h1 className="bsHead">
              {sailed < 1
                ? <><span>Just</span><em>thrown.</em></>
                : <><span>{km(sailed)} <small>km</small></span><em>{stage.head}</em></>}
            </h1>
            <p className="bsLede">{stage.lede}</p>
          </div>

          <aside className="bsMeta">
            <p className="bsMetaLine">bottle № {bottle.id}</p>
            <p className="bsMetaLine bsMetaCoords">{coords(bottle.lat, bottle.lon)}</p>
            <p className="bsMetaLine bsMetaStatus">{stage.chip}</p>
            <p className="bsMetaFix">last fix<br /><b>{stage.fix}</b><br />{days(bottle.daysAtSea)} at sea</p>
          </aside>

          <div className="bsDeep">
            <div className="bsStain" aria-hidden="true" />
            <svg className="bsEdge" viewBox="0 0 1200 30" preserveAspectRatio="none" aria-hidden="true">
              <path
                d="M0 20 C 46 10 96 28 152 20 C 208 12 246 30 306 22 C 366 14 404 32 464 23
                   C 524 14 566 32 626 23 C 686 14 724 32 784 24 C 844 16 886 32 946 24
                   C 1006 16 1044 32 1104 24 C 1150 18 1180 26 1200 22 L1200 30 L0 30 Z"
                fill="#2f7787"
              />
            </svg>
            <div className="bsWater">
              <Sea variant="deep" />
              <div className="bsDeepIn">
                <Trail points={trail && trail.points} fromName={cap(bottle.fromName)} />

                <dl className="bsStats">
                  <div><dt>distance sailed</dt><dd>{sailed < 1 ? <small>just thrown</small> : <>{km(sailed)} <small>km</small></>}</dd></div>
                  <div><dt>thrown from</dt><dd>{cap(bottle.fromName) || "a coast"}</dd></div>
                  <div><dt>days at sea</dt><dd>{days(bottle.daysAtSea)}</dd></div>
                  <div><dt>thrown on</dt><dd>{bottle.droppedAt ? new Date(bottle.droppedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—"}</dd></div>
                </dl>

                <p className="bsNote">
                  This is everything a stranger can see: where it left, where it is, how far it has come.
                  Never the words, never the type, never who wrote it or who it is for. The secret stays in the bottle.
                </p>

                <div className="bsCta">
                  <Link to="/LogInAndSignUp" className="bsBtn">Throw your own</Link>
                  <Link to="/Sea" className="bsBtn bsBtn-ghost">See the sea</Link>
                </div>

                <footer className="bsFoot">No names. No messages. Only the water.</footer>
              </div>
            </div>
          </div>
        </main>
      )}

      {state !== "ready" && (
        <footer className="bsFoot">No names. No messages. Only the water.</footer>
      )}
    </div>
  );
}

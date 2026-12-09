import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useSearchParams } from 'react-router-dom';
import { MapContainer, TileLayer, Marker, Popup, Polyline, CircleMarker, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import api, { isLoggedIn, authState, onAuthChange } from '../../api';
import { restoreSeaLayer } from '../../seaLayer';
import Header from '../HomePage/Header/Header';
import './Sea.css';

/**
 * The public sea.
 *
 * This is the only page on the site that shows other people's bottles to a
 * visitor who is not signed in — so it shows the least it possibly can. A
 * bottle here is a dot on the water: where it was thrown from, how far it has
 * come, how long it has been adrift, and whether it is still aimed at someone
 * or waiting on its shore.
 *
 * It never shows the text, who wrote it, or where it is going. The server
 * strips those fields before they ever reach this page (see server/public.js),
 * and this component only reads the whitelisted voyage fields.
 */

const BOTTLE_PIN = L.divIcon({
  className: 'seaPin',
  html: '<div class="seaPinDot"><span class="seaPinMini"></span></div>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

const ORIGIN_PIN = L.divIcon({
  className: 'seaPin',
  html: '<div class="seaPinDot seaPinOrigin">⚓</div>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

const SELECTED_PIN = L.divIcon({
  className: 'seaPin',
  html: '<div class="seaPinDot seaPinSelected"><span class="seaPinMini"></span></div>',
  iconSize: [28, 28],
  iconAnchor: [14, 14],
});

/* "Fresh today": thrown within the last 24 hours. The public payload already
 * carries `droppedAt` for every bottle on the map, so this slice costs no new
 * data — it is the same whitelisted voyage fields, newest first. */
const FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
const isFresh = (b) => {
  const t = Date.parse((b && b.droppedAt) || 0);
  return Number.isFinite(t) && Date.now() - t < FRESH_WINDOW_MS;
};

/** One line of the route a bottle has travelled so far. */
const fmtDays = (d) => {
  const n = Number(d) || 0;
  if (n < 1) return `${Math.round(n * 24)} h`;
  return `${n.toFixed(1)} d`;
};

/**
 * The public stage vocabulary, mirroring the server's publicVoyage() status.
 * One map, used by the tally, the card badge and the popup, so the label on
 * the Sea tab can never disagree with the bottle's own detail page.
 */
const STAGE = {
  drifting: { label: 'at sea', cls: 'drifting', popup: 'At sea' },
  washed_ashore: { label: 'ashore', cls: 'waiting', popup: 'Ashore' },
  waiting_shore: { label: 'unclaimed', cls: 'waiting', popup: 'Unclaimed' },
  picked_up: { label: 'found', cls: 'drifting', popup: 'Found' },
  gone: { label: 'the sea kept it', cls: 'waiting', popup: 'The sea kept it' },
};
const stageOf = (s) => STAGE[s] || STAGE.drifting;

/**
 * Keeps a marker ref per bottle id so a list click can open that marker's own
 * popup (Leaflet only opens popups on the marker instance, not by coordinate).
 */
const SeaBottleMarker = ({ bottle, selected, markerRefs, onSelect }) => {
  const ref = useRef(null);
  const setRef = (node) => {
    ref.current = node;
    if (node) markerRefs.current[bottle.id] = node;
  };
  const isWaiting = bottle.status === 'waiting_shore' || bottle.status === 'washed_ashore';
  const isSelected = selected && selected.id === bottle.id;

  useEffect(() => {
    // Closing happens elsewhere; opening is driven by the `selected` state so a
    // list click and a pin click both land on the same marker popup.
    if (isSelected && ref.current) {
      ref.current.openPopup();
    }
  }, [isSelected]);

  return (
    <Marker
      ref={setRef}
      position={[bottle.lat, bottle.lon]}
      icon={isSelected ? SELECTED_PIN : isWaiting ? ORIGIN_PIN : BOTTLE_PIN}
      zIndexOffset={isSelected ? 1000 : 0}
      // Clicking the pin selects the bottle, exactly like clicking its card in
      // the list below: same state, so the trail is fetched and drawn either way.
      eventHandlers={{ click: () => onSelect && onSelect(bottle) }}
    >
      <Popup autoPan={false} keepInView={false}>
        <b>{stageOf(bottle.status).popup}</b>
        <br />
        Thrown from {bottle.fromName || 'somewhere'}
        <br />
        {bottle.kmDone} km · {fmtDays(bottle.daysAtSea)} adrift
      </Popup>
    </Marker>
  );
};

/**
 * Pins that land on the same spot.
 *
 * Bottles are thrown from cities, so several share one point: nine bottles
 * thrown from Beijing are nine pins on one pixel, and only the top one can be
 * tapped. Anything the screen cannot separate — pins closer than GROUP_PX — is
 * drawn as ONE float carrying the count. Tapping it opens the list of bottles
 * inside, so every bottle stays reachable without inventing positions.
 *
 * The grouping is done in SCREEN pixels, so it follows the zoom: pins that
 * collide at z6 come apart by themselves at z9.
 */
const GROUP_PX = 26;

const stackIcon = (n) => L.divIcon({
  className: 'seaStackIcon',
  // The number is decorative; screen readers get the sentence (same trick the
  // patch floats use), so the marker is not an unnamed button.
  html: '<div class="seaStackFloat">'
    + '<span class="seaStackB"></span><span class="seaStackB"></span><span class="seaStackB"></span>'
    + `<b class="seaStackN">${n}</b>`
    + `<span class="seaSrOnly">${n} bottles in this spot, tap to list them</span>`
    + '</div>',
  iconSize: [44, 44],
  iconAnchor: [22, 22],
});

const SeaStackMarkers = ({ bottles, selected, markerRefs, onSelect, onOpenStack }) => {
  const map = useMap();
  const [groups, setGroups] = useState([]);
  const [view, setView] = useState(0);
  useMapEvents({
    zoomend: () => setView((v) => v + 1),
    moveend: () => setView((v) => v + 1),
  });

  useEffect(() => {
    const pts = bottles
      .filter((b) => b.lat != null && b.lon != null)
      .map((b) => ({ b, p: map.latLngToContainerPoint([b.lat, b.lon]) }));
    const used = new Set();
    const out = [];
    for (let i = 0; i < pts.length; i += 1) {
      if (used.has(i)) continue;
      used.add(i);
      const group = [pts[i].b];
      for (let j = i + 1; j < pts.length; j += 1) {
        if (used.has(j)) continue;
        if (pts[j].p.distanceTo(pts[i].p) <= GROUP_PX) {
          used.add(j);
          group.push(pts[j].b);
        }
      }
      out.push(group);
    }
    setGroups(out);
  }, [bottles, map, view]);

  // A bottle chosen from a stack has no pin of its own — the float is what the
  // map draws for that spot. Without this it would be impossible to see WHICH
  // of the nine was picked (they all share one coordinate, so zooming cannot
  // separate them either). The chosen bottle is drawn again, on top, as the
  // normal selected pin: its popup opens and its wake is drawn from it.
  const pickedInStack = selected && groups.some(
    (g) => g.length > 1 && g.some((b) => b.id === selected.id)
  );

  return (
    <>
      {groups.map((group) => {
        if (group.length === 1) {
          return (
            <SeaBottleMarker
              key={group[0].id}
              bottle={group[0]}
              selected={selected}
              markerRefs={markerRefs}
              onSelect={onSelect}
            />
          );
        }
        const lat = group.reduce((s, b) => s + b.lat, 0) / group.length;
        const lon = group.reduce((s, b) => s + b.lon, 0) / group.length;
        const holdsSelection = selected && group.some((b) => b.id === selected.id);
        return (
          <Marker
            key={`stack-${group[0].id}-${group.length}`}
            position={[lat, lon]}
            icon={stackIcon(group.length)}
            zIndexOffset={holdsSelection ? 500 : 0}
            eventHandlers={{ click: () => onOpenStack && onOpenStack(group) }}
          />
        );
      })}
      {pickedInStack && (
        <SeaBottleMarker
          key={`picked-${selected.id}`}
          bottle={selected}
          selected={selected}
          markerRefs={markerRefs}
          onSelect={onSelect}
        />
      )}
    </>
  );
};

/**
 * The parchment card that lists one stack.
 *
 * It is NOT a balloon hung off the pin: on a 320px map a nine-row balloon is
 * clipped by the map edge. A card pinned to the bottom of the water always
 * fits, scrolls on its own, and gives every row a 46px thumb target.
 */
const SeaStackSheet = ({ stack, anon, selected, onPick, onClose }) => {
  if (!stack || !stack.length) return null;
  return (
    <div className="seaStackSheet" role="dialog" aria-label={`${stack.length} bottles in this spot`}>
      <div className="seaStackHead">
        <span className="seaStackSeal" aria-hidden="true">⚓</span>
        <span className="seaStackTitle">
          <b>{stack.length} bottles in this spot</b>
          <small>{anon ? 'tap one to look closer' : 'tap one to trace its path'}</small>
        </span>
        <button type="button" className="seaStackX" onClick={onClose} aria-label="Close">×</button>
      </div>
      <div className="seaStackList">
        {stack.map((b) => {
          const waiting = b.status === 'waiting_shore' || b.status === 'washed_ashore';
          return (
            <button
              type="button"
              key={b.id}
              className={`seaStackRow${selected && selected.id === b.id ? ' isSelected' : ''}`}
              onClick={() => onPick(b)}
            >
              <span className={`seaPinDot seaStackDot${waiting ? ' seaPinOrigin' : ''}`} aria-hidden="true">
                {waiting ? '⚓' : <span className="seaPinMini" />}
              </span>
              <span className="seaStackText">
                {/* The pin's own popup already says "Thrown from X" to a
                    signed-out visitor, so the card says it too: one bottle
                    cannot describe itself two different ways on one page. */}
                <b>
                  {stageOf(b.status).popup}
                  <em>{` · from ${b.fromName || 'somewhere'}`}</em>
                </b>
                <small>{b.kmDone} km · {fmtDays(b.daysAtSea)} adrift</small>
              </span>
              <span className="seaStackGo" aria-hidden="true">›</span>
            </button>
          );
        })}
      </div>
      <p className="seaStackFoot">
        {anon
          ? 'Simulated drift between real places — there is no live GPS at sea.'
          : 'Too close together to tap one by one — so they are listed here instead.'}
      </p>
    </div>
  );
};

/**
 * Tapping the water closes the card — the usual way out of a sheet, and cheaper
 * than aiming for the small × on a phone.
 */
const CloseOnMapClick = ({ onClose }) => {
  useMapEvents({ click: () => onClose && onClose() });
  return null;
};

/**
 * Keeps the tapped float in the strip of water the card leaves visible.
 *
 * The card is pinned to the bottom of the map and takes most of it on a phone.
 * Without this nudge the float the visitor just tapped can end up behind the
 * card, and the map looks like it lost the spot.
 */
const PanAboveSheet = ({ point }) => {
  const map = useMap();
  const lat = point ? point[0] : null;
  const lon = point ? point[1] : null;
  useEffect(() => {
    if (lat == null || lon == null) return;
    const size = map.getSize();
    const target = L.point(size.x / 2, size.y * 0.14);
    const now = map.latLngToContainerPoint([lat, lon]);
    map.panBy([now.x - target.x, now.y - target.y], { animate: true, duration: 0.4 });
  }, [lat, lon, map]);
  return null;
};

/**
 * Unwrap a trail's longitudes so the drawn line takes the SHORT way round the
 * globe.
 *
 * The server publishes real coordinates, so a Pacific leg can arrive as
 * `-179.95 → 180`. Leaflet interpolates those literally, from one end of the
 * world to the other, and the line sweeps across every continent in between —
 * the "trail crosses land" seen on screen even though both points, and the
 * 0.05° step between them, are water. Re-adding 360 to any step longer than
 * half a globe keeps every hop inside ±180 of the previous point, which is the
 * same rule the server's own land test uses.
 */
const unwrapLons = (pts) => {
  if (!Array.isArray(pts) || pts.length < 2) return pts || [];
  const out = [{ lat: pts[0].lat, lon: pts[0].lon }];
  for (let i = 1; i < pts.length; i++) {
    const prev = out[i - 1];
    let lon = pts[i].lon;
    while (lon - prev.lon > 180) lon -= 360;
    while (lon - prev.lon < -180) lon += 360;
    out.push({ lat: pts[i].lat, lon });
  }
  return out;
};

/**
 * Pans/zooms the map to the selected bottle so the list and the map are linked.
 * Runs ONCE per selection — never again while that bottle stays selected.
 *
 * This used to re-run on every change of the trail object. `points` is rebuilt
 * from `trail` on each render, so it is a fresh array every time, and the effect
 * fired on any unrelated re-render (the 120s sea poll, a hover, a popup
 * opening). The result: once a visitor selected a bottle and tried to drag the
 * map to follow the trail, the map yanked itself back to the bottle. They could
 * never pan anywhere.
 *
 * The guard is the bottle ID, not the array: the same bottle is focused exactly
 * once, however many times React re-renders. A different bottle focuses again.
 */
const FocusSelected = ({ selected, trail, markerRefs }) => {
  const map = useMap();
  // The trail for the CURRENT selection only — a stale trail for a bottle the
  // visitor already clicked away from must not drive the viewport.
  const points =
    trail && selected && trail.id === selected.id ? trail.points : null;

  // Which bottle we have already framed. `null` after a deselect, so picking
  // the same bottle again does re-centre (that is what the visitor asked for).
  const framedFor = useRef(null);

  // A trail arriving after the first frame must still be able to widen the
  // view — but only when we have NOT framed yet, never once the visitor has
  // taken control of the map by dragging it.
  const framedTrail = useRef(null);

  // Has the visitor touched the map since this bottle was selected? Set by any
  // real gesture (drag, wheel, pinch, box-zoom, keyboard pan) and cleared when
  // a new bottle is selected. Once true, NOTHING in this component may move the
  // viewport again for that selection — that is the whole promise of the fix.
  const userGestured = useRef(false);

  // The trail length we last framed for. Depended on instead of the `points`
  // array identity: the poll builds a fresh array every tick even when the
  // trail has not changed, and array identity was what re-armed the effect.
  const framedLen = useRef(-1);

  // Which bottle the visitor's gesture applied to. Lets a gesture suppress
  // re-centring for one bottle without suppressing it for the next one picked.
  const framedForMarker = useRef(null);

  useEffect(() => {
    const mark = () => { userGestured.current = true; };
    // `dragstart`/`zoomstart` cover drag, pinch, wheel, double-click and the
    // +/- buttons; `keydown` covers arrow-key panning.
    const events = ['dragstart', 'zoomstart', 'touchstart', 'wheel', 'keydown'];
    events.forEach((ev) => map.on(ev, mark));
    return () => { events.forEach((ev) => map.off(ev, mark)); };
  }, [map]);

  useEffect(() => {
    if (!selected || selected.lat == null || selected.lon == null) {
      framedFor.current = null;
      framedTrail.current = null;
      framedLen.current = -1;
      framedForMarker.current = null;
      userGestured.current = false;
      return;
    }
    // Already framed this bottle: the visitor owns the viewport from here on.
    if (framedFor.current === selected.id) return;
    // The visitor took the map themselves. That pledge is per-bottle: the map
    // must not move again for THIS bottle, but picking another one is a fresh
    // request and deserves its single fit.
    if (userGestured.current) {
      if (framedForMarker.current === selected.id) return;
      userGestured.current = false;
    }
    framedForMarker.current = selected.id;

    const z = map.getZoom();
    // The popup belongs to the marker, not to the map: any programmatic move
    // must put it back afterwards, or a click leaves the visitor on a pin with
    // no card open.
    const reopen = () => {
      const m = markerRefs && markerRefs.current && markerRefs.current[selected.id];
      if (!m) return;
      map.once('moveend', () => {
        try { m.openPopup(); } catch (e) { /* marker already gone */ }
      });
    };
    try {
      /* Zooming out to frame a whole voyage is right when the visitor arrives
       * from the list or a link at world scale — and wrong when they are
       * already leaning into a patch of water and tap one pin: the map then
       * snaps back to the wide view and the bottle they chose is lost.
       * So: close up (z5+) the viewport NEVER leaves the zoom it is at, and a
       * voyage is only framed when doing so zooms in, not out. */
      if (z >= 5) {
        reopen();
        map.flyTo([selected.lat, selected.lon], z, { duration: 0.45 });
        framedFor.current = selected.id;
        return;
      }
      if (points && points.length >= 2) {
        const b = L.latLngBounds(points.map((p) => [p.lat, p.lon]));
        const fitZ = map.getBoundsZoom(b, false, L.point(60, 60));
        if (fitZ >= z) {
          reopen();
          map.flyToBounds(b, { padding: [60, 60], duration: 0.7, maxZoom: 6 });
          framedFor.current = selected.id;
          framedTrail.current = selected.id;
          framedLen.current = points.length;
          return;
        }
        // The voyage is wider than the screen already: keep this zoom and
        // centre the bottle instead of pulling the map back out.
        reopen();
        map.flyTo([selected.lat, selected.lon], z, { duration: 0.5 });
        framedFor.current = selected.id;
        framedTrail.current = selected.id;
        framedLen.current = points.length;
        return;
      }
      // No trail yet: centre the dot without changing how close we are.
      // LATCH HERE TOO. The old code left the latch unset so that a trail
      // arriving later could still widen the view — which meant every re-render
      // (the sea poll, a hover, the popup reopening) re-ran flyTo and dragged
      // the map back to the bottle the moment the visitor panned to follow the
      // trail. The latch is set now, and the later-trail widening is handled
      // explicitly below, only while the visitor has not touched the map.
      reopen();
      map.flyTo([selected.lat, selected.lon], Math.max(z, 4), { duration: 0.6 });
      framedFor.current = selected.id;
      framedLen.current = 0;
    } catch (e) {
      /* ignore */
    }
    // Deps use the trail LENGTH, not the points array: the poll hands us a new
    // array identity every tick even when the trail is unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, points ? points.length : 0, map]);

  // A trail that arrives AFTER the dot-centred frame may still widen the view to
  // the whole voyage — but only if it actually adds points, only for the same
  // bottle, and only while the visitor has not taken the map themselves.
  useEffect(() => {
    if (!selected || !points || points.length < 2) return;
    if (framedTrail.current === selected.id) return;
    if (framedLen.current === points.length) return;
    if (userGestured.current) return;
    if (map.getZoom() >= 5) return;
    try {
      const b = L.latLngBounds(points.map((p) => [p.lat, p.lon]));
      const fitZ = map.getBoundsZoom(b, false, L.point(60, 60));
      if (fitZ < map.getZoom()) return; // never zoom out from close water
      const m = markerRefs && markerRefs.current && markerRefs.current[selected.id];
      if (m) map.once('moveend', () => { try { m.openPopup(); } catch (e) { /* gone */ } });
      map.flyToBounds(b, { padding: [60, 60], duration: 0.7, maxZoom: 6 });
      framedTrail.current = selected.id;
      framedLen.current = points.length;
    } catch (e) {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, points ? points.length : 0, map]);

  return null;
};

/**
 * Loads the bottles that are actually inside the current viewport once the map
 * is zoomed in far enough to draw single bottles.
 *
 * Zoomed out, the sea comes from one world-wide request (total, tally, cells).
 * That request can only carry a sample of individual bottles — the newest 500 —
 * so a float reading "8 bottles in this patch" could open onto empty water when
 * those 8 were old bottles outside the sample. This asks the server for the
 * WINDOW instead: every bottle in view, up to the cap.
 */
const ViewBottleLoader = ({ zoom, onLoad, lockRef }) => {
  const map = useMap();
  const timer = useRef(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // A dive already fetched exactly the bottles its float counted. A viewport
  // fetch after it would WIDEN the window by the on-screen padding and the pin
  // count would stop matching the number that was just tapped (tapped 131, saw
  // 219). So the loader stays quiet until the visitor themself moves the map:
  // a real gesture carries `originalEvent`, flyToBounds does not. Time-based
  // suppression was not enough — the tail of the fly animation can land after
  // any fixed delay.
  const locked = () => !!(lockRef && lockRef.current);

  const fetchView = () => {
    const b = map.getBounds();
    const bbox = [
      b.getSouth().toFixed(4),
      b.getWest().toFixed(4),
      b.getNorth().toFixed(4),
      b.getEast().toFixed(4),
    ].join(',');
    api.publicMap(bbox)
      .then((res) => onLoad(res || null))
      .catch(() => { /* keep whatever is already drawn */ });
  };

  const schedule = () => {
    if (locked()) return;
    if (timer.current) clearTimeout(timer.current);
    // Debounced: panning fires moveend often, and each call is a real request.
    timer.current = setTimeout(fetchView, 250);
  };

  useMapEvents({
    // The visitor grabbed the map: from here on the window is theirs, so the
    // pins follow the screen again.
    movestart: (e) => { if (e && e.originalEvent && lockRef) lockRef.current = false; },
    zoomstart: (e) => { if (e && e.originalEvent && lockRef) lockRef.current = false; },
    moveend: () => { if (zoomRef.current >= 5) schedule(); },
    zoomend: () => { if (zoomRef.current >= 5) schedule(); },
  });

  useEffect(() => {
    if (zoom >= 5) schedule();
    return () => { if (timer.current) clearTimeout(timer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  return null;
};

/**
 * When a tally card filters the sea, frame what is left. A filtered sea is
 * framed from the CELLS, not from the 500 newest bottles: the sample can be one
 * cluster (the newest 500 all thrown from the same coast), and framing that
 * dives into a nearly empty patch of water while 600 other bottles sit off
 * screen. Cells describe every bottle the filter keeps, so the view matches the
 * number on the card.
 *
 * It fits once per filter (not on every 60s poll), and clearing the filter
 * zooms back out to the whole sea.
 */
const FitFilter = ({ bottles, cells, filter }) => {
  const map = useMap();
  const fittedFor = useRef(null);

  useEffect(() => {
    if (fittedFor.current === filter) return;
    // "mine" is a source, not a cell field: the cells describe the public sea
    // and carry no per-user split, so framing from them would fit the whole
    // water. Frame the bottles themselves instead.
    const points = filter && filter !== 'mine' && filter !== 'fresh' && cells && cells.length
      ? cells.filter((c) => (c[filter] || 0) > 0).map((c) => [c.lat, c.lon])
      : bottles.filter((b) => b.lat != null && b.lon != null).map((b) => [b.lat, b.lon]);
    fittedFor.current = filter;
    if (!points.length) return;
    try {
      map.flyToBounds(points, {
        padding: [50, 50],
        duration: 0.7,
        // Never dive deeper than z3 on a filter: the map is drawing patches of
        // water there, and a z6 frame would show two of them and nothing else.
        maxZoom: filter ? 3 : 4,
      });
    } catch (e) {
      /* ignore */
    }
    // `bottles`/`cells` only supply coordinates; fitting again when the poll
    // adds a bottle would yank the map while the user is reading it, so the
    // fittedFor guard deliberately limits this to one fit per filter value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, bottles.length, cells, map]);

  return null;
};

/**
 * Reports the current zoom, so the map can switch between "one bubble per
 * region" and "one pin per bottle". Purely a view concern — the data is the
 * same either way.
 */
const ZoomWatcher = ({ onZoom }) => {
  const map = useMapEvents({ zoomend: () => onZoom(map.getZoom()) });
  useEffect(() => {
    onZoom(map.getZoom());
  }, [map, onZoom]);
  return null;
};

/**
 * Region bubbles for when there are more bottles than pixels.
 *
 * At world zoom a sea of thousands cannot be drawn bottle by bottle: the pins
 * overlap into a smear, and the browser has to place every one of them. The
 * server aggregates the same sea into 5-degree cells and this draws one circle
 * per cell, sized and labelled with its count. Clicking a bubble dives into that
 * patch of water, where the individual bottles are drawn again.
 */
const SeaClusters = ({ cells, filter, onDive }) => {
  const map = useMap();
  const [zoom, setZoom] = useState(() => map.getZoom());
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) });

  // A tally card narrows the sea, so it has to narrow the floats too. The
  // server sends every cell with its own status split, which means the filtered
  // map is redrawn from the same response — no second request, and no pinning
  // the float size on the unfiltered total.
  const source = useMemo(
    // `...c` keeps ci/cj: the square a float stands for must come from the
    // server's integer cell index, never from the rounded centroid.
    //
    // "mine" is not a cell field. The cells count the public sea and know
    // nothing about authors, so a "mine" filter must not go through them —
    // `c['mine']` is always undefined and would empty the water. The caller
    // hides the floats for that filter anyway; returning no cells makes the
    // intent explicit rather than relying on the hidden markup.
    () => {
      if (filter === 'mine') return [];
      return filter
        ? cells.map((c) => ({ ...c, count: c[filter] || 0 })).filter((c) => c.count > 0)
        : cells;
    },
    [cells, filter]
  );

  // Draw one float per ~55 px of screen, whatever the zoom: 20 degrees at the
  // world view, 10 at z3, the server's own 5 degrees from z4 in. That keeps a
  // float about as wide as the water it stands for — no stack of beads around
  // Europe at z2, no sudden thinning out when you zoom.
  const bucket = zoom <= 2 ? 20 : zoom === 3 ? 10 : 5;
  const shown = useMemo(() => {
    // Every float carries the EXACT square(s) it stands for, in whole cells.
    // The server sends each cell's integer index (ci, cj) for exactly this
    // reason: a centroid rounded to two decimals can land on the far side of a
    // cell edge, so a guessed square pulled in a neighbouring cell's bottles —
    // that is how a float could promise 31 and open onto 40 pins.
    const cellsOf = (c) => ({
      i: Number.isFinite(c.ci) ? c.ci : Math.floor(c.lat / 5),
      j: Number.isFinite(c.cj) ? c.cj : Math.floor(c.lon / 5),
    });
    if (bucket === 5) {
      // A 5-degree cell is exactly the square it sits in, so the bubble can
      // frame that square when tapped.
      return source.map((c) => {
        const { i, j } = cellsOf(c);
        return {
          ...c,
          keys: [`${i}:${j}`],
          minLat: i * 5, maxLat: (i + 1) * 5,
          minLon: j * 5, maxLon: (j + 1) * 5,
        };
      });
    }
    const merged = new Map();
    for (const c of source) {
      const { i, j } = cellsOf(c);
      // Group by the float's own square, derived from the cell index — never
      // from the centroid, which may belong to the next square along.
      const key = Math.floor(i * 5 / bucket) + ':' + Math.floor(j * 5 / bucket);
      // Bounds are the CELL SQUARES the float stands for, not the spread of
      // their centroids: a bottle sits anywhere inside its 5-degree square, so
      // centroid bounds would cut the edges off and the dive would open onto
      // fewer bottles than the float promised.
      const m = merged.get(key);
      if (m) {
        m.count += c.count;
        m.slat += c.lat * c.count;
        m.slon += c.lon * c.count;
        m.keys.push(`${i}:${j}`);
        m.minLat = Math.min(m.minLat, i * 5); m.maxLat = Math.max(m.maxLat, (i + 1) * 5);
        m.minLon = Math.min(m.minLon, j * 5); m.maxLon = Math.max(m.maxLon, (j + 1) * 5);
      } else {
        merged.set(key, {
          count: c.count, slat: c.lat * c.count, slon: c.lon * c.count,
          keys: [`${i}:${j}`],
          minLat: i * 5, maxLat: (i + 1) * 5, minLon: j * 5, maxLon: (j + 1) * 5,
        });
      }
    }
    return Array.from(merged.values()).map((m) => ({
      count: m.count,
      lat: m.slat / m.count,
      lon: m.slon / m.count,
      keys: m.keys,
      minLat: m.minLat, maxLat: m.maxLat, minLon: m.minLon, maxLon: m.maxLon,
    }));
  }, [source, bucket]);

  // Size is RELATIVE to the busiest patch, not to an absolute bottle count.
  // Fixed maths would go wrong in both directions: at 2.5k bottles every float
  // would be a shrimp, and at 100k every float would hit the cap and the sea
  // would turn into 400 identical marbles. Relative keeps the whole 14-44 px
  // range in use whatever the traffic is.
  const busiest = Math.max(1, ...shown.map((c) => c.count));
  return (
  <>
    {shown.map((c) => {
      // Square-root because the eye reads diameter, not area.
      const s = 14 + 30 * Math.sqrt(c.count / busiest);
      // A patch of 1-4 is a bead with nothing written on it — a number that
      // small would be noise. Five and up gets the count written in the glass.
      const label = c.count >= 10000 ? `${Math.round(c.count / 1000)}k`
        : c.count >= 1000 ? `${(c.count / 1000).toFixed(1)}k`
          : c.count >= 5 ? String(c.count) : '';
      const icon = L.divIcon({
        className: 'seaClusterIcon',
        // The number is decorative; screen readers get the full sentence, and
        // the blank beads (1-4 bottles) stop being unnamed buttons.
        html: `<div class="seaFloat" style="width:${s}px;height:${s}px;font-size:${Math.round(s * 0.4)}px">`
          + `<span aria-hidden="true">${label}</span>`
          + `<span class="seaSrOnly">${c.count} ${c.count === 1 ? 'bottle' : 'bottles'} in this patch</span>`
          + `</div>`,
        iconSize: [s, s],
        iconAnchor: [s / 2, s / 2],
      });
      return (
        <Marker
          key={`${Math.round(c.lat * 100)},${Math.round(c.lon * 100)},${c.count}`}
          position={[c.lat, c.lon]}
          icon={icon}
          eventHandlers={{
            click: () => {
              // Frame the PATCH, not a point — exactly the cells this float
              // counted. No padding: a padded box reaches into the next cell
              // along and the pins would outnumber the number just tapped.
              const bounds = L.latLngBounds(
                [c.minLat, c.minLon],
                [c.maxLat, c.maxLon],
              );
              map.flyToBounds(bounds, { padding: [24, 24], duration: 0.7, maxZoom: 7 });
              if (onDive) onDive(c);
            },
          }}
        >
          <Tooltip direction="top" offset={[0, -s / 2 - 4]} className="seaClusterLabel">
            {c.count} {c.count === 1 ? 'bottle' : 'bottles'} in this patch — click to look closer
          </Tooltip>
        </Marker>
      );
    })}
  </>
  );
};

const Sea = () => {
  // ---------------------------------------------------- simulation OFF here
  // This page carries NO weather simulation: no sun, no moon, no stars, no
  // drifting mist, no sky wash. The route list in seaLayer.js already refuses
  // to mount the layer on /Sea, but three things can still put it on screen:
  // an older bundle held in a browser cache, the layer's own 5-minute repaint
  // timer, and a resize or visibility change.
  //
  // This effect is the page's own belt-and-braces: it marks <html> while the
  // page is mounted, and Sea.css hides every seal-* node under that mark. The
  // class is removed on unmount, so no other page is ever affected. It also
  // removes any layer that is already in the DOM on arrival.
  useEffect(() => {
    const root = document.documentElement;
    const strip = () => {
      const layer = document.getElementById('sea-layer');
      if (layer) layer.remove();
      root.classList.remove(
        'seal-dawn', 'seal-day', 'seal-dusk', 'seal-night');
    };
    root.classList.add('sea-sim-off');
    strip();
    document.addEventListener('visibilitychange', strip);
    window.addEventListener('resize', strip);
    return () => {
      document.removeEventListener('visibilitychange', strip);
      window.removeEventListener('resize', strip);
      root.classList.remove('sea-sim-off');
      // Leaving the page: let the layer re-arm for the next screen. index.js
      // does this on route change too; calling it here keeps the two in step
      // if the sea is ever reached without the gate running.
      restoreSeaLayer();
    };
  }, []);

  // Anonymous visitors (no account) get the sea as a BROADCAST, not a directory:
  // only the map, big and clear. No per-bottle list and no trail, so they can
  // never read where a bottle was thrown from or the path it has taken. A
  // signed-in user still gets the full list + traceable routes.
  //
  // BUGFIX (2026-10-29): `anon` used to come from `isLoggedIn()`, which only
  // reads the token's own `exp` claim. That claim can be perfectly valid while
  // the SERVER has already retired the token — a second sign-in bumps the
  // account's `tv` and kills every older token (see /api/auth/login). The page
  // then locked itself into broadcast mode (no list, no trail) while the header
  // still showed the account from cached localStorage: a signed-in visitor saw
  // the anonymous sea and reasonably reported the page as broken.
  //
  // The page no longer decides for itself. It subscribes to the SHARED auth
  // state (api.js), the same one every other component can read, so the header
  // and the Sea can never disagree again. `ended` is the case that used to be
  // silent: a session existed and the server refused it. That must be SHOWN,
  // not swallowed.
  const [auth, setAuth] = useState(() => authState());
  useEffect(() => {
    const sync = () => setAuth(authState());
    const off = onAuthChange(sync);
    window.addEventListener('focus', sync);
    window.addEventListener('storage', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      off();
      window.removeEventListener('focus', sync);
      window.removeEventListener('storage', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);
  const anon = auth.status !== 'in';
  const sessionEnded = auth.status === 'ended';
  const [bottles, setBottles] = useState([]);
  // What the server says about the WHOLE sea, not just the 500 it sent: the
  // true count, the per-status tally, and the 5-degree cells the map draws when
  // zoomed out. Without this the page can only ever describe the sample it was
  // given, which is how "500 bottles" looked like a lie.
  const [cells, setCells] = useState([]);
  const [meta, setMeta] = useState({ total: 0, shown: 0, capped: false, stats: null });
  const [zoom, setZoom] = useState(2);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  // Which status card is acting as a filter. `null` = show everything. The
  // tally cards are buttons on the signed-in page; clicking one narrows BOTH
  // the map pins and the list to that status, clicking it again clears it.
  const [filter, setFilter] = useState(null);
  // Bottles inside the viewport, loaded once the map is zoomed in. `null`
  // means "not loaded yet, keep using the world sample".
  const [viewBottles, setViewBottles] = useState(null);
  const [viewTruncated, setViewTruncated] = useState(false);
  const skipViewFetch = useRef(false);
  // Which stack the parchment card is showing, and who is in it. The ids (not
  // the objects) are kept so the 120s poll can refresh a row's numbers without
  // closing the card, and a bottle that leaves the sea drops out of it.
  const [stackIds, setStackIds] = useState(null);

  // A visitor who signs out in another tab must not be left on a filtered map
  // with the tally hidden (there would be no card left to click to clear it).
  useEffect(() => {
    if (anon) setFilter(null);
  }, [anon]);
  // The path the selected bottle has travelled, fetched on demand. Keyed by id
  // so a stale response for a bottle the visitor has already clicked away from
  // can be discarded instead of drawn over the new selection.
  const [trail, setTrail] = useState(null);
  const [trailFor, setTrailFor] = useState(null);
  const markerRefs = useRef({});
  const cardRefs = useRef({});
  const [searchParams] = useSearchParams();
  // The "see it on the sea" link from a bottle's own page carries its id.
  // We honour it once the bottle is actually in the list — a bottle already
  // picked up or sunk is not on the map, so the link quietly does nothing.
  const wantedId = Number(searchParams.get('bottle')) || null;
  const [deepLinked, setDeepLinked] = useState(false);

  /* Rows for the list when a tab is chosen (2026-10-28 bugfix). The whole-sea
   * payload carries only the newest 500 bottles, and unclaimed bottles are the
   * OLDEST — so the "unclaimed" tab had a true count of 1,246 over an empty
   * list. Clicking a tab now asks the server for the newest of that bucket
   * specifically, which always returns rows if the count is non-zero.
   * `null` = no tab selected, the list falls back to the sea sample. */
  const [filterBottles, setFilterBottles] = useState(null);
  const [filterLoading, setFilterLoading] = useState(false);

  /* "My bottles" is its OWN source, not a status. The public sea is anonymous
   * (it ships no author) and only carries the newest 500 bottles, so the page
   * cannot find your bottles by filtering what it already has — an old one of
   * yours simply would not be in the sample. So when the mine card is the
   * active filter the list and pins read this instead. `null` = not loaded. */
  const [mineBottles, setMineBottles] = useState(null);
  const [mineTotal, setMineTotal] = useState(0);
  const isMineFilter = filter === 'mine';
  // The active tab, readable from the poll's long-lived closure (see loadFilter).
  const filterRef = useRef(filter);
  filterRef.current = filter;
  // Same for the signed-out flag (see loadMine).
  const anonRef = useRef(anon);
  anonRef.current = anon;

  /* Both of these are re-run by the 20 s poll below, not just on mount.
   * Previously each fired exactly once — "my bottles" on login, the tab list
   * on the tab press — so a visitor sitting on a tab watched a frozen list
   * while the tally above it kept moving. The counts and their rows must age
   * out together, or the page argues with itself. */
  const loadMine = useCallback((alive) => {
    // Signed out: nothing personal to load, and the card is hidden anyway.
    // Loaded even when the card is NOT the active filter, so the number on the
    // card is true before anyone taps it.
    // `anon` is read from a ref for the same reason as the tab: the poll's
    // closure is installed once and would otherwise keep the mount-time value.
    if (anonRef.current) { setMineBottles(null); setMineTotal(0); return; }
    api.seaMine()
      .then((res) => {
        if (alive && !alive()) return;
        setMineBottles(res.bottles || []);
        setMineTotal(res.total || 0);
      })
      .catch(() => { if (!alive || alive()) setMineBottles([]); });
  }, []);

  const loadFilter = useCallback((alive) => {
    // Read the CURRENT tab from a ref, not from this closure. The poll installs
    // its interval once; a callback captured then would keep asking for the tab
    // that was selected at mount (none), so the list would silently refresh as
    // the whole sea instead of the chosen bucket.
    const tab = filterRef.current;
    // "mine" has its own loader; asking the public endpoint for status=mine
    // would just be ignored and return the whole sea. "fresh" needs no server
    // bucket at all: fresh bottles are the NEWEST, so the whole-sea sample
    // (sorted newest-first) always holds them, and the slice happens below.
    if (!tab || tab === 'mine' || tab === 'fresh') { setFilterBottles(null); setFilterLoading(false); return; }
    setFilterLoading(true);
    api
      .publicMap(null, tab)
      .then((res) => { if (!alive || alive()) setFilterBottles(res.bottles || []); })
      .catch(() => { if (!alive || alive()) setFilterBottles([]); })
      .finally(() => { if (!alive || alive()) setFilterLoading(false); });
  }, []);

  useEffect(() => {
    let alive = true;
    const live = () => alive;
    loadMine(live);
    return () => { alive = false; };
  }, [loadMine, auth.status]);

  /* Bottle of the day: one anonymous bottle the server picks for everyone,
   * changed once a day. Same public voyage data the map already serves — no
   * text, no author. Fetched once per visit; the 20 s sea poll below does not
   * need to repeat it (the answer only changes at midnight UTC). */
  const [featured, setFeatured] = useState(null);
  useEffect(() => {
    let alive = true;
    api
      .publicFeatured()
      .then((res) => { if (alive) setFeatured((res && res.bottle) || null); })
      .catch(() => { /* no card when the sea is empty or the server is down */ });
    return () => { alive = false; };
  }, []);

  const load = () => {
    api
      .publicMap()
      .then((res) => {
        setBottles(res.bottles || []);
        setCells(res.cells || []);
        setMeta({
          total: res.total || (res.bottles || []).length,
          shown: res.shown || (res.bottles || []).length,
          capped: !!res.capped,
          stats: res.stats || null,
        });
        setLoadError('');
      })
      .catch((err) => setLoadError(err.message))
      .finally(() => setLoading(false));
  };

  /* One request per tab press, not per render. The tab's own count already
   * came from the whole sea, so nothing here can make the number disagree. */
  useEffect(() => {
    let alive = true;
    const live = () => alive;
    loadFilter(live);
    return () => { alive = false; };
    // `filter` is the trigger on purpose: loadFilter is stable (it reads the
    // tab from a ref), so without listing filter here a tab press would never
    // fetch that bucket's rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadFilter, filter, auth.status]);

  useEffect(() => {
    load();
    // Bottles drift and new ones are thrown, so the sea is refreshed on a slow
    // timer. Nothing here is personal, so a poll cannot disturb anyone.
    //
    // 20 s. It used to be 120 s "for half the traffic, same live-enough feel",
    // but the server's snapshot is now rebuilt the instant a bottle lands, so
    // the poll is what decides how long the tally card can disagree with the
    // map. At 120 s a bottle could land, drop its pin, and leave "at sea"
    // reading 56 for two more minutes — exactly the bug the user reported.
    // The answer is unchanged most of the time, and the endpoint answers that
    // with a 304 (ETag), so 20 s costs almost nothing. A hidden tab still
    // costs zero: a phone left on this page must not poll in the background,
    // and coming back to the tab refreshes at once.
    const tick = () => {
      if (document.hidden) return;
      load();
      // The tally and the rows under it must age out together. Refreshing only
      // the whole-sea sample left a chosen tab (and "my bottles", which had no
      // timer at all) showing rows from whenever it was opened, while the
      // count above kept moving — the page arguing with itself.
      loadFilter(null);
      loadMine(null);
    };
    const id = setInterval(tick, 20000);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadFilter, loadMine]);

  const center = useMemo(() => {
    const withPos = bottles.filter((b) => b.lat != null && b.lon != null);
    if (!withPos.length) return [20, 0];
    const lat = withPos.reduce((s, b) => s + b.lat, 0) / withPos.length;
    const lon = withPos.reduce((s, b) => s + b.lon, 0) / withPos.length;
    return [lat, lon];
  }, [bottles]);

  // Counts describe the WHOLE sea when the server supplies them; the local
  // fallback only ever describes the loaded sample, so it is the last resort.
  const atSea = meta.stats ? meta.stats.drifting : bottles.filter((b) => b.status === 'drifting').length;
  const waiting = meta.stats ? meta.stats.waiting_shore : bottles.filter((b) => b.status === 'waiting_shore').length;
  const arrived = meta.stats ? meta.stats.washed_ashore : bottles.filter((b) => b.status === 'washed_ashore').length;
  // `read` (picked_up) is no longer its own card — a picked-up bottle is
  // ashore, and it stays in the shore bucket. The count is gone rather than
  // kept unused: CRA treats an unused local as a build-breaking lint error.

  // The tally doubles as the filter bar. Keep the counts on the FULL sea so a
  // filter never makes its own number change; only the map/list narrow.
  //
  // Five cards, fixed. "found" used to appear only once a bottle had been read,
  // which made the row jump between three and four items; the seats are now
  // at sea / ashore / unclaimed / fresh today / my bottles, so the row is
  // always the same width and nothing shifts under a thumb that is already
  // reaching for it. The "found" bucket is not lost: a picked-up bottle is
  // ashore, and it stays visible in the list.
  //
  // `freshToday` counts bottles thrown in the last 24 hours over the WHOLE
  // sea (server). The local fallback only counts the loaded sample — the
  // last resort.
  const freshToday = meta.stats && meta.stats.fresh_today != null
    ? meta.stats.fresh_today
    : bottles.filter(isFresh).length;

  const filters = [
    { key: 'drifting', label: 'at sea', count: atSea },
    { key: 'washed_ashore', label: 'ashore', count: arrived },
    { key: 'waiting_shore', label: 'unclaimed', count: waiting },
    // What is new since yesterday's visit — the card a returning visitor taps
    // first. Same public voyage data as every other card.
    { key: 'fresh', label: 'fresh today', count: freshToday },
    // Your own bottles. The number is kept fresh by the fetch above; the server
    // counts every one of yours on the water, at any stage — a bottle you threw
    // that has already landed is yours to follow too.
    { key: 'mine', label: 'my bottles', count: mineTotal },
  ];
  const isFreshFilter = filter === 'fresh';

  const visibleBottles = useMemo(() => {
    // "My bottles" reads its own endpoint; the public sample cannot contain an
    // old bottle of yours, so filtering it here would under-count.
    if (isMineFilter) return mineBottles || [];
    // "Fresh today" is a slice of the sample itself: fresh bottles are the
    // newest, and the sample is sorted newest-first, so nothing fresh is ever
    // missing from it.
    if (isFreshFilter) return bottles.filter(isFresh);
    // A chosen tab shows the bucket the server was asked for. Without this the
    // list could only ever show bottles that happened to be in the newest-500
    // sample — which never includes an unclaimed one (2026-10-28 bugfix).
    if (filter) return filterBottles || [];
    return bottles;
  }, [bottles, filter, filterBottles, isMineFilter, isFreshFilter, mineBottles]);

  // Pins come from the viewport once it has been loaded, so a zoomed-in view
  // never falls back to "the newest 500 bottles in the world" — which is what
  // made a float's number disagree with what appeared after zooming.
  const pinBottles = useMemo(() => {
    const source = zoom >= 5 && viewBottles && !isMineFilter ? viewBottles : visibleBottles;
    // "My bottles" already IS the filtered set; the status filter below would
    // otherwise try to match a bottle's status against the word "mine" and
    // empty the map.
    const list = isFreshFilter
      ? source.filter(isFresh)
      : filter && !isMineFilter
        ? source.filter((b) => b.status === filter)
        : source;
    /* The zoomed-in set is a viewport WINDOW, refreshed on every pan/fly. If the
     * bottle in hand falls outside the newest window its marker unmounts, and
     * with it the open popup — the visitor's click then reads as "the card
     * closed itself". The selected bottle is therefore always kept in the set,
     * even when the window has moved past it. */
    if (selected && !list.some((b) => b.id === selected.id)) {
      return [...list, selected];
    }
    return list;
  }, [zoom, viewBottles, visibleBottles, filter, selected, isMineFilter, isFreshFilter]);

  // A STABLE array: the grouping layer keys its effect on this, and a fresh
  // array on every render would regroup forever.
  const pinMarkers = useMemo(
    () => pinBottles.filter((b) => b.lat != null && b.lon != null),
    [pinBottles]
  );

  // The bottles inside the open stack, re-read from the live source on every
  // render: the poll can move one of them, and a bottle that has left the sea
  // must fall out of the card instead of lingering there as a stale row.
  const stackList = useMemo(() => {
    if (!stackIds) return null;
    const source = zoom >= 5 && viewBottles ? viewBottles : visibleBottles;
    const byId = new Map(source.map((b) => [b.id, b]));
    const list = stackIds.map((id) => byId.get(id)).filter(Boolean);
    return list.length ? list : null;
  }, [stackIds, zoom, viewBottles, visibleBottles]);

  // Middle of the open stack, for the nudge that keeps it above the card.
  const stackAnchor = useMemo(() => {
    if (!stackList || !stackList.length) return null;
    const lat = stackList.reduce((s, b) => s + b.lat, 0) / stackList.length;
    const lon = stackList.reduce((s, b) => s + b.lon, 0) / stackList.length;
    return [lat, lon];
  }, [stackList]);

  const openStack = (group) => setStackIds(group.map((b) => b.id));
  const closeStack = () => setStackIds(null);
  const pickFromStack = (b) => {
    setSelected(b);
    // Close the card first: the pin, its popup and its wake must not be hidden
    // behind the card the tap came from.
    setStackIds(null);
  };

  // The floats only exist from z5 in, so leaving that zoom must not leave a
  // card open over a map that no longer shows the stack it describes.
  useEffect(() => {
    if (zoom < 5) setStackIds(null);
  }, [zoom]);

  // Tapping a float frames its patch. Ask the server for that patch's bottles
  // straight away so the pins are already there when the zoom settles, instead
  // of waiting for the moveend fetch.
  const dive = (c) => {
    skipViewFetch.current = true;
    // The float's own squares, with the far edges pulled in. 0.001 degrees
    // (~110 m) and NOT a hair: the box is serialised to 4 decimals, so a
    // 0.00005 inset rounds straight back to the cell edge (9.99995 -> 10.0000)
    // and the window reaches into the next cell again. Routes run on a coarse
    // lattice, so bottles really do sit exactly on 5-degree lines.
    const EPS = 0.001;
    const bbox = [c.minLat, c.minLon, c.maxLat - EPS, c.maxLon - EPS]
      .map((n) => Number(n).toFixed(4))
      .join(',');
    // Belt and braces: keep only bottles whose OWN cell is one this float
    // counted. `cell` is the index the server counted the bottle in; falling
    // back to lat/lon maths only matters for an older server. Either way the
    // pins can never outnumber the number that was tapped.
    const keys = new Set(c.keys || []);
    api.publicMap(bbox)
      .then((res) => {
        const got = (res && res.bottles) || [];
        const mine = keys.size
          ? got.filter((b) => keys.has(b.cell || `${Math.floor(b.lat / 5)}:${Math.floor(b.lon / 5)}`))
          : got;
        setViewBottles(mine);
        setViewTruncated(!!(res && res.capped));
      })
      .catch(() => { /* the moveend fetch will try again */ });
  };

  const toggleFilter = (key) => {
    setFilter((current) => (current === key ? null : key));
    // Drop the selection so a trail/popup for a bottle that the new filter
    // hides cannot stay on the map by itself, and close any open stack: its
    // bottles may be exactly the ones the filter just hid.
    setSelected(null);
    setStackIds(null);
  };

  // Clicking a card selects that bottle: highlight it, pan the map to it and
  // open its popup, so the list and the map are two views of the same thing.
  const selectFromList = (b) => {
    setSelected(b);
    const marker = markerRefs.current[b.id];
    if (marker) marker.openPopup();
  };

  // Fetch the selected bottle's trail. Cleared immediately on deselect so a
  // previous bottle's line never lingers under a new one. The `trailFor` guard
  // discards a late response for a bottle the visitor has already moved off.
  useEffect(() => {
    if (!selected) {
      setTrail(null);
      setTrailFor(null);
      return undefined;
    }
    let alive = true;
    const id = selected.id;
    const stale = () => {
      // A 404 means the bottle left the sea while the visitor was looking at
      // it (delivered, or sunk). Drop the stale dot from the map immediately
      // rather than leaving a pin for a bottle that is no longer there.
      setBottles((prev) => prev.filter((b) => b.id !== id));
      setSelected((cur) => (cur && cur.id === id ? null : cur));
    };
    api
      .publicTrail(id)
      .then((res) => {
        if (!alive) return;
        const ok = res && Array.isArray(res.points) && res.points.length > 1;
        // Tag with the bottle id so FocusSelected can tell a current trail from
        // a stale one, and re-frame the map only for the live selection.
        setTrail(ok ? { id, points: res.points, kmDone: res.kmDone } : null);
        setTrailFor(id);
      })
      .catch((err) => {
        if (!alive) return;
        setTrail(null);
        setTrailFor(id);
        if (err && err.status === 404) stale();
      });
    return () => {
      alive = false;
    };
  }, [selected]);

  // The link from a bottle's own page lands here with ?bottle=<id>. Once that
  // bottle is in the list, open on it: highlight the card, pan the map, open
  // its popup and scroll the card into view — so the visitor sees the very
  // dot they came for, not the middle of the sea. Runs once.
  useEffect(() => {
    if (deepLinked || !wantedId || loading) return;
    const match = bottles.find((b) => Number(b.id) === wantedId);
    if (!match) return;
    setSelected(match);
    const marker = markerRefs.current[match.id];
    if (marker) marker.openPopup();
    const card = cardRefs.current[match.id];
    if (card && card.scrollIntoView) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setDeepLinked(true);
  }, [bottles, loading, wantedId, deepLinked]);

  return (
    <div className={`Sea ${anon ? 'Sea--broadcast' : ''}`}>
      <Header />
      <div className="seaShell">
        {/* A session that the server ended must SAY SO. Before this banner the
            page silently fell back to the anonymous view, so a signed-in visitor
            lost the list and the trail with no explanation and reported the
            page as broken (2026-10-29). The banner names what happened and
            offers the one action that fixes it. */}
        {sessionEnded && (
          <div className="seaNotice" role="status">
            <span className="seaNoticeText">
              Your session ended — you were signed in somewhere else, or it expired.
            </span>
            <NavLink className="seaNoticeBtn" to="/LogInAndSignUp?signin=1">
              Sign in again
            </NavLink>
          </div>
        )}
        <header className="seaHead">
          <div>
            <NavLink to={isLoggedIn() ? '/Home' : '/LogInAndSignUp?signin=1'} className="seaBack">
              ← {isLoggedIn() ? 'Back to your bottles' : 'Sign in'}
            </NavLink>
            <h1>The sea</h1>
            <p className="seaSub">
              {sessionEnded
                ? 'Showing the public sea. Sign in again to get your list and trails back.'
                : anon
                  ? 'Every bottle still out there, right now. Sign in to see where each one came from.'
                  : 'Every bottle still out there, right now — click one to trace its path.'}
            </p>
          </div>
          <div
            className={`seaTally${filters.length >= 4 ? ' seaTally--four' : ''}${isMineFilter ? ' seaTally--mine' : ''}`}
            style={{ display: anon ? 'none' : undefined }}
          >
            {filters.map(({ key, label, count }) => {
              const active = filter === key;
              return (
                <button
                  type="button"
                  key={key}
                  className={`seaTallyItem${active ? ' isActive' : ''}`}
                  onClick={() => toggleFilter(key)}
                  aria-pressed={active}
                  title={
                    active
                      ? `Showing only ${label} — click to show all`
                      : `Show only bottles ${label}`
                  }
                >
                  <b>{count}</b>
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </header>

        {/* Bottle of the day. One anonymous bottle for everyone, voyage data
            only — the same whitelist the map serves. Tapping it selects the
            bottle exactly like a list click, so the trail and popup behave the
            same whether or not the visitor is signed in. */}
        {featured && (
          <button
            type="button"
            className="seaFeatured"
            onClick={() => selectFromList(featured)}
            title="One bottle the sea is showing off today — click to follow it"
          >
            <span className="seaFeaturedKicker">Bottle of the day</span>
            <span className="seaFeaturedBody">
              Thrown from {featured.fromName || 'somewhere'} · {featured.kmDone} km · {fmtDays(featured.daysAtSea)} adrift
            </span>
            <span className="seaFeaturedGo">
              {stageOf(featured.status).popup} — follow it on the sea →
            </span>
          </button>
        )}

        <div className="seaMapWrap">
          {/* The stage is position:relative so the stack card can sit on the
              water itself instead of being a balloon clipped by the map edge. */}
          <div className="seaMapStage">
          <MapContainer
            center={center}
            zoom={2}
            minZoom={1}
            scrollWheelZoom
            className="seaMapCanvas"
            attributionControl={false}
          >
            {/* Esri "World Street Map" basemap. Light/normal look, as the user
                rejected the dark map. Chosen over OpenStreetMap (volunteer
                servers forbid app use and block us) and CARTO (now serves an
                "API KEY REQUIRED" watermark instead of map pixels). Esri's
                public basemap servers are built for app traffic and need no
                key. */}
            <TileLayer
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"
              maxZoom={16}
              attribution="Tiles &copy; Esri"
            />
            <ZoomWatcher onZoom={setZoom} />
            <ViewBottleLoader
              zoom={zoom}
              lockRef={skipViewFetch}
              onLoad={(res) => {
                setViewBottles((res && res.bottles) || []);
                setViewTruncated(!!(res && res.capped));
              }}
            />
            <FocusSelected selected={selected} trail={trail} markerRefs={markerRefs} />
            <PanAboveSheet point={stackAnchor} />
            <CloseOnMapClick onClose={closeStack} />
            <FitFilter bottles={visibleBottles} cells={cells} filter={filter} />
            {/* The travelled path of the selected bottle. Drawn UNDER the pins
                (it is added before them) so the dot is never hidden by its own
                wake. Only ever the path so far — never the route ahead.
                Signed-in only: for an anonymous visitor the trail would reveal
                where the bottle came from, which the sea page must not expose. */}
            {!anon && trail && trailFor === selected?.id && trail.points.length > 1 && (
              <Polyline
                positions={unwrapLons(trail.points).map((pt) => [pt.lat, pt.lon])}
                pathOptions={{
                  color: '#e0b45c',
                  weight: 2,
                  opacity: 0.85,
                  dashArray: '4 6',
                  lineCap: 'round',
                  // NOTE: Leaflet does not reliably carry `className` through
                  // pathOptions onto the rendered <path>, so the glow is applied
                  // via the pane-wide rule in Sea.css instead. Kept here as a
                  // hint only; the real styling is colour/weight/dash above.
                }}
              />
            )}
            {/* Zoomed out: one bubble per patch of water, because a pin per
                bottle turns into a smear long before the numbers get large.
                Zoomed in: the bottles themselves, each one clickable.

                "My bottles" is the exception: the region floats are built from
                the PUBLIC sea's cells, which carry no author, so they cannot
                represent a personal filter — filtering them by "mine" left the
                map empty while the card read 8. When this filter is active the
                individual pins are drawn at every zoom instead: your own
                bottles are few by nature, so a smear is not a risk. */}
            {zoom >= 5 || isMineFilter || isFreshFilter ? (
              <SeaStackMarkers
                bottles={pinMarkers}
                selected={selected}
                markerRefs={markerRefs}
                onSelect={selectFromList}
                onOpenStack={openStack}
              />
            ) : (
              <SeaClusters cells={cells} filter={filter} onDive={dive} />
            )}
          </MapContainer>

          {/* The bottles of one stack, on parchment over the water. Signed-in
              visitors get the origin on each row; an anonymous visitor sees the
              same rows the pins already show them, and no wake to trace. */}
          <SeaStackSheet
            stack={stackList}
            anon={anon}
            selected={selected}
            onPick={pickFromStack}
            onClose={closeStack}
          />
          </div>
          <p className="seaMapNote">
            {zoom >= 5 || isMineFilter || isFreshFilter
              ? `Showing ${pinBottles.length.toLocaleString()} bottle${pinBottles.length === 1 ? '' : 's'} in this view${viewTruncated ? ' — the busiest 600 of them' : ''}. `
              : filter
                ? `Showing only ${(filters.find((f) => f.key === filter) || {}).label} — ${((filters.find((f) => f.key === filter) || {}).count || 0).toLocaleString()} bottles, grouped by patch of water. Zoom in for single bottles. `
                // Every bottle is on the map at this zoom — as a patch. Saying
                // "the newest 500" here was the line that made the numbers look
                // like a lie: 2,507 bottles were drawn, 500 were claimed.
                : `All ${(meta.total || meta.shown).toLocaleString()} bottles on the water, grouped by patch — tap a float to look closer. `}
            Simulated routes between real places — there is no live GPS at sea.
          </p>
        </div>

        {loading && !bottles.length && <div className="seaEmpty">Reading the tide…</div>}

        {!loading && loadError && <div className="seaEmpty seaErr">{loadError}</div>}

        {!loading && !loadError && !bottles.length && (
          <div className="seaEmpty">
            <div className="seaEmptyGlyph">🌊</div>
            <p>The sea is empty right now.</p>
            <p className="seaEmptySub">
              No bottles are out there at this moment. Throw one and give it somewhere to go.
            </p>
          </div>
        )}

        {/* The list and the tally are a signed-in view. An anonymous visitor
            sees the sea itself and nothing that identifies where a bottle came
            from — no origin names, no distances, no route. */}
        {!anon && (
        <div className="seaList">
          {filter && filterLoading && !visibleBottles.length && (
            <div className="seaEmpty">Reading the tide…</div>
          )}
          {!filterLoading && visibleBottles.map((b) => (
            <button
              key={b.id}
              ref={(node) => { cardRefs.current[b.id] = node; }}
              className={`seaCard ${selected && selected.id === b.id ? 'isSelected' : ''}`}
              onClick={() => selectFromList(b)}
            >
              <span className={`seaCardBadge ${stageOf(b.status).cls}`}>
                {stageOf(b.status).label}
              </span>
              <span className="seaCardWhere">from {b.fromName || 'somewhere'}</span>
              <span className="seaCardMeta">
                {b.kmDone} km · {fmtDays(b.daysAtSea)}
              </span>
            </button>
          ))}
        </div>
        )}

        <footer className="seaFoot">
          <NavLink to={isLoggedIn() ? '/Home' : '/LogInAndSignUp?signin=1'} className="seaCta">
            {isLoggedIn() ? 'Throw another bottle' : 'Sign in to throw a bottle'}
          </NavLink>
          {anon && (
            <p className="seaAnonNote">
              The sea is open to anyone. Sign in only if you want to throw, follow a
              bottle's voyage, or receive one.
            </p>
          )}
        </footer>
      </div>
    </div>
  );
};

export default Sea;

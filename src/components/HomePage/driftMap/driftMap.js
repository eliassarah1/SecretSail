import React, { useEffect } from 'react';
import { MapContainer, TileLayer, Polyline, Marker, Popup, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { stageLabel, formatDuration } from '../../../api';
import './driftMap.css';

/**
 * The sender's view of where a bottle is.
 *
 * HONEST LIMITS: only the two ends are real — the city it was thrown from and
 * the city it washed up on. Everything between is a simulation drawn along the
 * great-circle route between them; there is no GPS at sea. The map says so.
 */

// Leaflet's default marker images break under CRA's asset pipeline, so the
// pins are drawn as inline divs instead.
const pin = (color, glyph) =>
  L.divIcon({
    className: 'driftPin',
    html: `<div class="driftPinDot" style="background:${color}">${glyph}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });

const START_PIN = pin('#2f6f9f', '⚓');
const END_PIN = pin('#7a5c1e', '🏝');
// The bottle pin is a small corked-glass bottle, not a champagne emoji.
const BOTTLE_PIN = L.divIcon({
  className: 'driftPin',
  html: '<div class="driftPinDot driftPinBottle" style="background:#e8a33d">'
    + '<span class="driftPinMini"></span></div>',
  iconSize: [26, 26],
  iconAnchor: [13, 13],
});

/** Keep the whole route in frame whenever the bottle moves. When the
 *  destination is still secret, frame just the start and the live position. */
function FitRoute({ from, to, now }) {
  const map = useMap();
  useEffect(() => {
    const pts = [
      [from.lat, from.lon],
      [now.lat, now.lon],
    ];
    if (to) pts.push([to.lat, to.lon]);
    // pad the box a little when the two live ends are close, so a nearly
    // stationary bottle does not zoom to street level
    const lats = pts.map((p) => p[0]);
    const lons = pts.map((p) => p[1]);
    const padLat = Math.max(0.6, (Math.max(...lats) - Math.min(...lats)) * 0.15);
    const padLon = Math.max(0.6, (Math.max(...lons) - Math.min(...lons)) * 0.15);
    const bounds = L.latLngBounds(
      [Math.min(...lats) - padLat, Math.min(...lons) - padLon],
      [Math.max(...lats) + padLat, Math.max(...lons) + padLon]
    );
    try {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 6 });
    } catch (e) {
      /* a single point cannot be bounds-fitted; leave the default view */
    }
  }, [from.lat, from.lon, to && to.lat, to && to.lon, now.lat, now.lon, map]);
  return null;
}

const fmt = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';

const DriftMap = ({ status, compact = false }) => {
  if (!status || !status.from) return null;

  const { from, to, position, stage, stages, done } = status;

  // While the bottle is still out there, the destination is a secret: we draw
  // only where it has been and where it is now — no end pin, no line pointing
  // at the place, no total distance. Once it is picked up, `to` arrives from
  // the server and the whole route is revealed.
  const revealed = !!to;

  // The travelled leg is solid; the leg still ahead is dotted (only once the
  // destination is known).
  const travelled = [
    [from.lat, from.lon],
    [position.lat, position.lon],
  ];
  const ahead = revealed
    ? [
        [position.lat, position.lon],
        [to.lat, to.lon],
      ]
    : [];

  const stageIndex = stages ? stages.findIndex((s) => !s.done) : -1;
  const activeKey = stageIndex === -1 ? (stages ? stages.length - 1 : 0) : stageIndex;

  return (
    <div className={`driftMap ${compact ? 'compact' : ''}`}>
      <div className="driftMapHead">
        <span className={`driftBadge stage-${stage}`}>{stageLabel(stage)}</span>
        <span className="driftSimNote">simulated route · real endpoints</span>
      </div>

      <MapContainer
        center={[position.lat, position.lon]}
        zoom={compact ? 2 : 3}
        scrollWheelZoom={false}
        className="driftMapCanvas"
        attributionControl={false}
      >
        {/* OpenStreetMap's own tiles are free and need no API key. CARTO (used
            before) now serves an "API KEY REQUIRED" watermark instead of map
            pixels, which made the map look blank. */}
        <TileLayer
          url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"
          maxZoom={16}
          attribution="Tiles &copy; Esri"
        />
        <FitRoute from={from} to={to} now={position} />

        <Polyline positions={travelled} pathOptions={{ color: '#2f6f9f', weight: 3, opacity: 0.85 }} />
        {revealed && (
          <Polyline
            positions={ahead}
            pathOptions={{ color: '#8aa4b8', weight: 2, dashArray: '6 8', opacity: 0.8 }}
          />
        )}

        <Marker position={[from.lat, from.lon]} icon={START_PIN}>
          <Popup>Thrown from {from.name}</Popup>
        </Marker>

        {revealed && (
          <Marker position={[to.lat, to.lon]} icon={END_PIN}>
            <Popup>Aimed at {status.toCountry || to.name} — the bottle drifted there and was read</Popup>
          </Marker>
        )}

        {stage !== 'picked_up' && stage !== 'sank' && (
          <Marker position={[position.lat, position.lon]} icon={BOTTLE_PIN}>
            <Popup>
              Drifting — {status.kmDone} km{revealed ? ` of ${status.kmTotal} km` : ' travelled so far'}
            </Popup>
          </Marker>
        )}
      </MapContainer>

      <div className="driftStats">
        <div className="driftStat">
          <b>{status.daysAtSea}</b>
          <span>days at sea</span>
        </div>
        <div className="driftStat">
          <b>
            {status.kmDone}
            {revealed && <small> / {status.kmTotal} km</small>}
            {!revealed && <small> km</small>}
          </b>
          <span>{revealed ? `${status.kmPerDay || 900} km per day` : 'travelled so far'}</span>
        </div>
        <div className="driftStat">
          <b>{status.atSea ? (status.etaLabel || 'adrift') : 'arrived'}</b>
          <span>{status.atSea ? 'no fixed arrival' : 'ashore'}</span>
        </div>
        {!status.atSea && (
          <div className="driftStat">
            <b>{status.hoursInSurf < 48 ? `${status.hoursInSurf} h` : `${status.daysInSurf} d`}</b>
            <span>{status.stage === 'picked_up' ? 'in the surf before pickup' : 'waiting in the surf'}</span>
          </div>
        )}
      </div>

      {revealed && status.rehanded && (
        <p className="driftRehand">
          Handed on to reader #{status.handedTo} in {status.toCountry || 'the same country'} — the
          bottle was already ashore, so it did not travel again.
        </p>
      )}

      {!status.atSea && status.stage !== 'picked_up' && status.minutesToRehand > 0 && (
        <p className="driftRehand">
          If nobody picks it up within {status.surfTimeoutDays} days it will be offered to another
          reader {revealed ? `in ${status.toCountry || 'the same country'}` : 'somewhere along the same shore'} — no second voyage.
        </p>
      )}

      {status.outcomeLabel && (
        <p className="driftOutcome">{status.outcomeLabel}</p>
      )}

      <ol className="driftTimeline">
        {stages.map((s, i) => (
          <li key={s.key} className={i < activeKey || (i === activeKey && s.done) ? 'done' : i === activeKey ? 'active' : ''}>
            <span className="driftDot" />
            <span className="driftStageName">{stageLabel(s.key)}</span>
            <span className="driftStageAt">{fmt(s.at)}</span>
          </li>
        ))}
      </ol>

      <p className="driftDisclaimer">
        {revealed
          ? `The sea route is a simulation between two real places (${from.name} → ${status.toCountry || to.name}). It is not live GPS.`
          : `The bottle was thrown from ${from.name}. Where it ends up stays a secret until someone picks it up — the route is a simulation, not live GPS.`}
      </p>
    </div>
  );
};

export default DriftMap;

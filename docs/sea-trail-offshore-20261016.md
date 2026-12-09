# Trails wander offshore + pin-click fix + route bug sweep

**Date:** 2026-10-16
**Folder:** `/mnt/d/New folder/Elias_D_Drive/SecretSail`
**Backup:** `backups/anonymous-sea-20261016_133924/`, `backups/sea-routes.json.bak-*`

## 1. Clicking a pin on the map now draws the trail

Reported: "once i click on the bottle in the map in the sea tab, the trace not
appeared, i have to click on the bottle from the list under the map".

Cause: `SeaBottleMarker` had **no click handler**. The `Marker` only rendered a
Leaflet `Popup`; `selected` was set solely by `selectFromList()` on the list
cards. The trail is fetched by an effect keyed on `selected`, so a pin click
requested nothing.

Fix (`src/components/Sea/Sea.js`): pass `onSelect={selectFromList}` into
`SeaBottleMarker` and wire `eventHandlers={{ click: () => onSelect(bottle) }}`.

Verified: clicking a pin fired `/api/public/bottle/46/trail` and drew a
polyline (91 points) on `.leaflet-overlay-pane`.

## 2. Trails now wander into open sea

Reported: "most of the traces of the bottles are near the shores of the
countries, can you make the traces go to the middle of the sea sometimes ... it
makes it more real".

Root cause: the router returns the **shortest** water path, and the shortest
path between two ports is a coast-hugger — it rounds every headland at the
minimum legal distance.

Fix — `offshoreDrift(route, a, b, seed)` in `server/searoute.js`:

- Hash-seeds from the route key (FNV-1a), so a given voyage **always** drifts
  the same way — a reload never reshuffles it.
- ~1/3 of routes are left alone; the rest bulge progressively further out
  (up to ~4 degrees / ~450 km) with 1–3 displaced mid-route vertices.
- Displacement is perpendicular to local travel; both sides are tried and the
  one the land mask accepts wins.
- A bulge is rejected unless the vertex is water, **both** new legs are water,
  and the point 15% further along the push is also water (this last test is
  what stops a nudge sliding *inland* along a long shoreline).
- Endpoints are pinned — the bottle still leaves its real port and arrives at
  its real shore. Only the open-sea middle wanders.

Applied to both paths: precomputed cache entries and live-computed routes.

**Result:** 36 of 44 routes now reach >150 km offshore; average furthest point
is ~614 km out. The four that still hug are genuinely short hops
(Gdansk→Poland ≈ 26 km) where hugging is correct.

## 3. Two real routing bugs found while testing

Regression-checking the drift surfaced a **pre-existing** broken route
(San Diego → Tokyo, 50.4% land *before* any drift was applied). Two faults:

**3a. Longitude-wrap test used the search box, not the endpoints.**
`wrapX` was `|goal - start| > xLimit`. `maskSeaPath` retries with escalating
margins (3, 15, 45, 360 degrees); at margin 360 the box spans the globe, so the
test was true for every long route. Now judged from the real endpoint cells:
`spanCells > xLimit && (fullCells - spanCells) < spanCells`.

**3b. Wrapping teleported to the box edge.**
`nx = hiX` moved the search hundreds of degrees in one step. That is what
produced the 265-degree leg leaping California → Japan through the continents.
Now `nx += xLimit * 2` (one full circle), the land mask is read at the
circle-normalised longitude, and path points are normalised back onto
-180..180 on output.

**Result:** San Diego → Tokyo 50.4% → **0.05%** land.

## Verification

- **All 44 routes: 0 above 0.5% land, worst 0.05%.** Total compute 39 ms.
- Cache regenerated: `server/data/sea-routes.json` (2528 KB, 44 routes, 0 with
  no water path).
- Precompute wall time ~297 s offline (slowest single route 42.8 s).
- Live trails served correctly for bottles 23 (286 pts), 46 (1624 pts), 55 (7).
- Browser: pin click draws the trail; vision confirms the line "curves
  significantly out into the open ocean", not along the coast.
- `db.json` untouched (52 messages).

## Files

- `server/searoute.js` — `offshoreDrift`, wrap fixes, output normalisation
- `src/components/Sea/Sea.js` — pin click → select
- `server/data/sea-routes.json` — regenerated cache
- `docs/anonymous-bottles-on-sea-20261016.md` — companion doc

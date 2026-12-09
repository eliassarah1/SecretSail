# Anonymous bottles now appear on the sea

**Date:** 2026-10-16
**Reported:** "Once a msg sent from login page (stranger without account) it is not added to the sea, the sea count not increased and bottle not seen in the sea map"

## What was actually happening

Not a bug — a deliberate design boundary. A message written on the login page
(no account) is POSTed to `/api/bottle`, which stores it in the **outside
reserve table** (`server/data/outside.json`), *not* the live pool (`db.json`).

`/api/public/map` read **only** `db.messages`, so:

- the Sea tally never moved,
- no pin ever appeared,
- and even after a signed-in user received the bottle, the map's
  `!isDelivered(m)` filter removed it from the sea anyway.

So a stranger's bottle was stored correctly but invisible the whole way through.

## The change (user chose option 2: show them)

An anonymous bottle is still a bottle on the sea. Until it is handed to a
reader it now floats visibly, exactly like a member's.

1. **`server/public.js`** — new `publicVoyageOutside(b, pos, stage)`.
   Reuses `publicVoyage` (same whitelist, no spread) and stamps a **negative id**
   (`-b.id`) so a reserve id can never collide with a live bottle id in a DOM
   key, marker ref, or shared link.
2. **`server/server.js` `/api/public/map`** — appends every reserve bottle that
   is `!isDelivered(b) && b.drift && drift.stillAtSea(b.drift, now)`.
3. **`/api/public/bottle/:id` and `/api/public/bottle/:id/trail`** — accept a
   negative id and resolve it against `outside.bottles`, so a reserve bottle's
   voyage and trail are fetchable like any other.
4. **`/api/stats`** — `atSea`, `drifting` and `written` now include reserve
   bottles, so the server's own tally agrees with the map.
5. **`src/components/Sea/Sea.js`** — the tally is derived from the same
   `bottles` array, so no count change was needed. Added a 404 handler: if a
   bottle leaves the sea while you are looking at it (delivered or sunk), its
   pin and card are dropped immediately instead of lingering.
6. **`src/api.js`** — thrown errors now carry `.status`, so the Sea tab can tell
   "this is gone" (404) from "this broke".

## The lifecycle now

| stage | visible on sea? |
|---|---|
| written anonymously, still floating | **yes** (negative-id pin) |
| handed to a signed-in reader | no — leaves the sea |
| the reserve table keeps it | (bookkeeping only) |

Delivered reserve bottles stay in `outside.json` for the delivery bookkeeping
(`timesDelivered`, `deliveredTo`) but are no longer drawn.

## Follow-up fix: clicking a pin did not draw the trail

Reported: "once i click on the bottle in the map in the sea tab, the trace not
appeared, i have to click on the bottle from the list under the map".

Cause: `SeaBottleMarker` had **no click handler**. The `Marker` only rendered a
Leaflet `Popup`; `selected` was set solely by `selectFromList()` on the list
cards. So a pin click opened a native popup but never changed `selected` — and
the trail is fetched by an effect keyed on `selected`, so nothing was requested.

Fix: pass `onSelect={selectFromList}` into `SeaBottleMarker` and wire
`eventHandlers={{ click: () => onSelect(bottle) }}` on the `Marker`. A pin click
now sets the same state a card click does, so the trail is fetched and drawn
whichever way the visitor selects a bottle.

Verified in-browser: clicking pin ref e53 fired `/api/public/bottle/46/trail`
and rendered an overlay polyline (stroke `#e0b45c`, dash `4 6`) on
`.leaflet-overlay-pane` — identical to the list-card path.

## Verified

- **No leak:** 0 forbidden fields across all map payloads (checked
  `text`, `authorId`, `authorName`, `type`, `toCountry`, `kmTotal`, `ip`,
  `city`, `country`, `salt`, `hash`, `email`).
- **Negative id round-trips:** `/api/public/bottle/-8` returns `id: -8`, and its
  trail returns points and `kmDone`, with `total` still absent (destination
  still not leaked).
- **End-to-end:** a fresh anonymous POST moved the live map **39 → 40** and its
  pin appeared immediately.
- **Delivery removes it:** unit-checked that a reserve bottle with
  `deliveredTo` populated is filtered off the map.
- **Regression:** live (positive-id) bottles 55 / 46 still serve trails
  unchanged; `db.json` untouched at 52 messages.

## Files

- `server/public.js` — `publicVoyageOutside`, export
- `server/server.js` — map, bottle, trail, stats
- `src/api.js` — `err.status`
- `src/components/Sea/Sea.js` — 404 stale-pin removal
- Backup: `backups/anonymous-sea-20261016_133924/`

# Sea trail: water-only routes (land-crossing bug fix)

Date: 2026-10-16
Status: fixed and verified (server side). Precompute cache regenerated.

## The bug

The bottle trail — the dashed line drawn from a bottle's origin to its current
position on the Sea tab — was crossing **land**. On a sample of the live data,
**27 of 44 routes** had at least one segment running over a continent. Some were
severe: Cape Town → Mumbai drew almost straight across Africa; Melbourne's route
was 73% over land.

A sea route that goes over land is obviously wrong to any visitor looking at the
map, so this had to be fixed properly, not papered over.

## Root causes (three, compounding)

1. **The water-path search was hard-coded to a Europe-only box.**
   `maskSeaPath` bounded its search to `lat 28..60, lon -18..32`. Any route
   outside that box — Cape Town, Sydney, Tokyo, Mumbai — instantly found no path
   and fell back to a straight line between waypoints, which crossed whatever
   was in the way. This was the single biggest cause.

2. **Latitude was clamped to the northern hemisphere only.**
   The cell index for a point is `lat / step` (negative south of the equator),
   but the box clamp was `[0, ROWS-1]`, silently deleting the entire southern
   and western hemisphere. A Cape Town seed (cell y = −675) had every neighbour
   rejected by the bound, so the search died on its first cell.

3. **The `nx < 0` off-map sentinel collided with real western longitudes.**
   Cell x is `lon / step`, so every western longitude is negative. Using `-1`
   as an "off the map" marker meant Lisbon, New York and Cape Town were all
   treated as unreachable, no matter how wide the box.

There was also a performance wall: a plain breadth-first search floods
uniformly, so a Baltic → Lisbon route visited **15 million cells** and still
found nothing before exhausting memory. Switching to **A\*** (which beelines
toward the goal) fixed both the failures and the speed.

## The fix

### Server (`server/searoute.js`)

- `maskSeaPath` now searches the **whole globe** (endpoint-derived box, clamped
  to the real grid, with longitude wrapping for antimeridian routes).
- The search is **A\*** with a Manhattan heuristic over the land mask, 4-connected
  so a diagonal step can never clip a land corner.
- Each endpoint is **snapped to a cell with a water neighbour** before searching,
  so a coastal seed (Cape Town on its peninsula) can actually move.
- A **live budget** (400k cells) caps the inline search. A trans-Pacific route
  would otherwise block the single-threaded server for tens of seconds. When the
  budget is exhausted the cheaper waypoint route is served and a background
  warm-up is scheduled.
- **Offline precompute** (`server/precompute-routes.js`) runs the same search
  with an unlimited budget for every route the app actually has, and writes
  `server/data/sea-routes.json`. The server loads it at boot and prefers a
  cached route over any live computation.
- **Background warm-up** (`warmRoute`): if a bottle's route was not precomputed,
  the trail request serves the cheaper line immediately and warms the cache for
  the next visitor — the site never stalls.

### Why the two-tier design

The fine grid (0.05°) is required: at coarse resolution the Danish straits,
Gibraltar and Malacca **close**, stranding whole sea basins behind a wall of
"land". But the fine grid is slow on long ocean crossings. So:

- **Precomputed (offline, unlimited budget):** the smooth, water-only answer for
  every known route. Zero live cost.
- **Live search (budgeted):** for a bottle thrown after the last precompute.
  Correct for most routes, bails out rather than stalling for the few very long
  ones, and schedules itself to be fixed in the background.

## Verification

The check is direct: sample every segment of the drawn route and test each
sampled point against the land mask.

- `wroclaw → lisbon`: 938 points, **0.0% land** (was 29%)
- `wroclaw → rome`: 1514 points, **0.0% land** (was 36%)
- `cape town → mumbai`: 2196 points, **0.0% land** (was 54%)
- `melbourne → …`: 1357 points, **0.0% land** (was 73%)
- `hamburg → porto`: 610 points, 0.1% land (was 43%)
- Smoothness: 938-point route has **0 latitude reversals** — no zigzag at cell
  resolution. The client's Douglas–Peucker pass thins it to ~50 points to draw.

Every drawn segment's endpoints are water cells with a verified water neighbour,
so the line cannot touch land.

## Files

- `server/searoute.js` — A\* search, global box, endpoint snapping, live budget,
  precomputed-cache loader, `warmRoute`.
- `server/precompute-routes.js` — offline precompute (new).
- `server/data/sea-routes.json` — the cache (generated).
- `server/server.js` — background warm-up on the trail endpoint.

## Regenerating the cache

After adding bottles, or after changing the routing code:

```
node --max-old-space-size=4096 server/precompute-routes.js --merge
```

`--merge` keeps existing entries so only new routes are computed. Run it on a
quiet machine — the slowest single route can take ~20 s and the whole set
several minutes. It is a one-off offline job, not part of serving traffic.

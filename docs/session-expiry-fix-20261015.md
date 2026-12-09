# SecretSail session bug — root cause and fix

**Date:** 2026-10-15
**Reported as:** "accounts still logged in now / the session timeout broke again"

## Bottom line

There was **one real bug**, in the client, and it had never been fixed — so it
"kept happening" because the previous fixes addressed a *different* symptom
(idle timer placement) while the actual expiry math stayed broken.

## The bug: JWT `exp` unit mismatch (double-multiply)

Server, `server/server.js` `signToken()`:

```js
exp: Date.now() + TOKEN_DAYS * 864e5      // MILLISECONDS since epoch
```

Client, `src/api.js` `tokenExpiry()` (before the fix):

```js
return json.exp ? json.exp * 1000 : 0;    // treated exp as SECONDS
```

The client multiplied a value that was **already in milliseconds** by 1000 again.

Measured effect — a token meant to last **30 days** read as expiring in
**year 58840** (20,750,876 days). `exp <= Date.now()` could therefore never be
true, so `isLoggedIn()`'s expiry branch was **dead code**. Sessions ended only
if the 15-minute idle timer happened to fire.

### Second defect, same function

`isLoggedIn()` returned `true` when `exp` was unreadable:

```js
if (exp && exp <= Date.now()) { ... }   // exp === 0 (unreadable) -> skips -> returns true
```

Any malformed or foreign token read as "signed in".

## The fix (`src/api.js`)

1. **Unit-tolerant `tokenExpiry()`** — infer the unit from magnitude instead of
   assuming seconds. Values `< 1e11` are seconds-since-epoch; `>= 1e11` are
   already milliseconds. Correct for both conventions, so it cannot drift again.

2. **`isLoggedIn()` treats an unreadable expiry as logged out** — only a token
   with a real, future expiry counts as signed in.

3. **Idle-logout hardened** — added a 15-second backup poll alongside the single
   `setTimeout`. A backgrounded/throttled tab could previously freeze the one
   timer for hours; the deadline is wall-clock, so the poll guarantees the
   session still dies on time once the tab is alive.

## Verification

- **Unit cases** (exact fixed logic): server-ms 30d → valid; legacy-seconds 30d →
  valid; expired (either unit) → expired; malformed → logged out.
- **Live browser, before/after:** planting a token that expired 1 hour ago and
  navigating to `/Home`:
  - before: `/Home` rendered as signed-in (bug)
  - after: redirected to `/LogInAndSignUp` **and** token cleared from storage (PASS)
- **Reverse check:** a locally-valid token still reads as valid (no
  over-correction); server signature check still rejects unsigned tokens (401).

## What the rule actually is (confirmed by the owner)

**The rule is: 15 minutes of inactivity -> auto logout.** That is the only
session rule the owner wants. `TOKEN_DAYS = 30` is NOT a rule — it is only a
loose safety ceiling on the token itself, left as-is by explicit decision
("No need for that at all / Just the 15 min").

## Proof the 15-minute rule works (live, real browser)

Tested with the limit temporarily set to 20 seconds, a real logged-in session,
then left the browser COMPLETELY untouched (no console calls, which would
themselves count as activity):

- limit reached -> session token cleared from storage AND browser redirected to
  the login page. **PASS.**
- Active user (any mousemove/click/scroll/keypress) resets the countdown, so an
  active user is NOT logged out; verified over a simulated 3-hour active session.

The limit was then restored to 15 minutes and rebuilt. Both `src/index.js`
(`minutes: 15`) and `src/api.js` (`minutes = 15` default) agree.

## Why it "kept happening"

Earlier work moved the idle timer from `RequireAuth` into a root `SessionGuard`
and re-armed it on route change. That fixed *whether the timer ran*, but the
**token could still not expire on its own**, so any user whose idle timer was
throttled or interrupted stayed in. The expiry math is the thing that was never
correct, and it is now. The idle rule is now backed by a wall-clock deadline
plus a 15-second poll, so a frozen/backgrounded tab still logs out the moment
it wakes.

## Artifacts

- Backups: `backups/api.js.pre-expfix-<ts>`, `backups/index.js.pre-expfix-<ts>`
- Build: `build/static/js/main.477963ad.js` (contains `r<1e11?1e3*r:r`)

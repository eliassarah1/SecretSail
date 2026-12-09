# SecretSail — the bottle model

Plain-English description of how messages move. The code that implements it is
`server/server.js`; the tuning values are at the top of that file.

## Sending

A sender **never** chooses a recipient, and the code does not accept one — even
if a request tries to name a target, the field is ignored. Your message goes into
an open pool and drifts until the server hands it to exactly one person.

There are two tables:

| table | file | written by |
|---|---|---|
| live bottles | `server/data/db.json` → `messages` | signed-in users |
| outside bottles | `server/data/outside.json` → `bottles` | anyone, **no account needed** |

## Receiving

When you open Received Messages the server hands you a bottle, chosen uniformly
at random:

1. first from **live bottles** (never one you wrote)
2. only when that pool is dry, from the **outside reserve**

Rules:

- **One recipient per bottle.** A bottle handed to you is not handed to anyone
  else. If you delete it, it goes back to sea for somebody else — but never to
  you again.
- **One bottle per cooldown.** Default 10 minutes plus up to 6 minutes of random
  jitter, so arrivals are not on a metronome. The inbox polls itself every
  minute, so a bottle appears without a refresh.

## The outside reserve

Messages written with no login are kept in their own table and are **not** shown
to users while there is enough real traffic. They are tapped only when:

- the live pool is empty, **or**
- the number of active users in the last 7 days falls below
  `RESERVE_MIN_ACTIVE_USERS` (default 10).

That is the point of the table: it keeps the site alive on a quiet day instead
of showing empty inboxes.

## Location

The city is captured when the account is created — from the browser if allowed,
otherwise from the IP — and stored on the account. It is also copied onto every
bottle the account sends, and the inbox shows it as *"Message from `<city>`"*.
The country is kept as a fallback.

## Tuning

Every value is an environment variable, so nothing needs a code edit:

```bash
DELIVERY_COOLDOWN_MIN=10        # minutes between bottles for one reader
DELIVERY_COOLDOWN_JITTER_MIN=6  # random extra, in minutes
ACTIVE_WINDOW_DAYS=7            # what "active user" means
RESERVE_MIN_ACTIVE_USERS=10     # below this, the reserve opens
OUTSIDE_PER_IP_PER_HOUR=10      # anonymous sends allowed per IP
RESERVE_MIN_AGE_MIN=0           # how long an outside bottle must sit first
```

## Checking it

`GET /api/stats` reports both tables, the active-user count, whether the reserve
is open, and the cooldown in force.

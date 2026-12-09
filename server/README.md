# SecretSail API

Zero-dependency Node.js backend for the SecretSail React app (users + message
store). No database server to install: state lives in `server/data/secretsail.db`
(SQLite via `node:sqlite`, one file, no npm dependency).

## Run

```bash
node server/server.js          # http://localhost:4000
PORT=4100 node server/server.js
npm run server                 # same thing, from the project root
```

The React dev server proxies `/api` to `http://localhost:4000` (see
`"proxy"` in `package.json`), so the app just calls `/api/...`.

For a production build served from a different origin, set
`REACT_APP_API_BASE=https://your-api-host` before `npm run build`.

## Storage & security

State lives in one SQLite file: **`server/data/secretsail.db`** (WAL mode, one
table per collection, records stored as JSON so the app code is unchanged).
`server/store-sqlite.js` owns it: every save writes only the rows that changed,
inside a single transaction, and refuses a write that would empty a table.

The pre-migration JSON files (`db.json`, `outside.json`) are imported once on
first start (flagged in the store's `meta` table) and are then left untouched on
disk as a frozen backup. Rolling DB backups (`secretsail.db.bak-*`, newest 5)
are taken at every start.

| Concern | How it works |
|---|---|
| Users + messages | `server/data/secretsail.db` → tables `users`, `messages` |
| Anonymous reserve | same file → table `outside` |
| Id counters | same file → `meta` (`seq.user`, `seq.message`, `seq.outside`) |
| Passwords | `crypto.scryptSync` + per-user 16-byte salt. Never stored in clear |
| Sessions | HS256 JWT, 30-day expiry, signed with `server/data/.secret` (generated on first run, gitignored) |
| Google sign-in | the ID token is verified against Google's `tokeninfo` endpoint before a session is issued |
| `server/data/` | gitignored — delete the folder to wipe all accounts and messages |

Requires **Node >= 22.5** (`node:sqlite`, no native build, no npm dependency).

## Endpoints

| Method | Path | Auth | Body / notes |
|---|---|---|---|
| GET | `/api/health` | – | counts + uptime |
| POST | `/api/auth/register` | – | `{userName, email, password}` → `{token, user}` |
| POST | `/api/auth/login` | – | `{userName, password}` (userName may be the email) |
| POST | `/api/auth/google` | – | `{credential}` = Google ID token |
| GET | `/api/me` | ✔ | current profile |
| PATCH | `/api/me` | ✔ | `{userName?, email?, photo?, bio?, country?, password?}` |
| GET | `/api/messages?box=sent\|received&type=<optional>` | ✔ | `sent` = bottles you wrote, `received` = bottles handed to you |
| POST | `/api/messages` | ✔ | `{type, text}` where type ∈ `secret \| confession \| motivation \| Diary` |
| PATCH | `/api/messages/:id` | ✔ | `{read:true}` marks it read for you |
| DELETE | `/api/messages/:id` | ✔ | author deletes it, receiver removes it from their box |

## How "received" works

There is no friend list: every bottle goes into a per-category pool. When you
open **Received Messages**, the server hands you undelivered bottles from that
pool — never your own — marks them delivered to you, and returns them. That is
why the same bottle is only ever received once per account.

## Quick manual test

```bash
curl -s localhost:4000/api/health
curl -s -X POST localhost:4000/api/auth/register -H 'Content-Type: application/json' \
     -d '{"userName":"alice","email":"alice@example.com","password":"secret1"}'
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login -H 'Content-Type: application/json' \
     -d '{"userName":"alice","password":"secret1"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
curl -s -X POST localhost:4000/api/messages -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{"type":"secret","text":"hello from a bottle"}'
curl -s "localhost:4000/api/messages?box=sent" -H "Authorization: Bearer $TOKEN"
```

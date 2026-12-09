# SecretSail

An anonymous "message in a bottle" web app: write a secret, a confession, a bit
of motivation or a diary entry, drop it in the sea, and receive bottles that
other people let go. You never see who wrote what.

- **Frontend** — Create React App (React 18), `src/`
- **Backend** — zero-dependency Node.js API, `server/`

## Run it locally

Two terminals, both from the project root:

```bash
node server/server.js    # 1. API on http://localhost:4000
npm start                # 2. app on http://localhost:3000
```

The dev server proxies `/api` to the backend (`"proxy"` in `package.json`), so
there is nothing to configure. Register an account in the app, or use the API
directly — see `server/README.md`.

## How it fits together

```
Browser (react, port 3000)
   │  fetch('/api/...')            ← src/api.js is the only place that talks HTTP
   ▼
CRA dev-server proxy (package.json → "proxy": "http://localhost:4000")
   ▼
Node API (server/server.js, port 4000)
   ▼
server/data/db.json   ← users, messages, hashed passwords (gitignored)
```

| Piece | File |
|---|---|
| API client (token storage, all calls) | `src/api.js` |
| Shared app state (user session, message boxes) | `src/reducers/reducers.js` |
| Login / sign-up screen | `src/components/LogInAndSignUp/logInAndSignUp.js` |
| Google sign-in | `src/components/signUpWithGoogle/signUpWithGoogle.js` |
| Write a bottle | `src/components/sendMessageText/sendMessage.js` |
| Sent / received lists | `src/components/HomePage/MessageTap/Message.js` |

Message categories are the four the UI already offered: `secret`,
`confession`, `motivation`, `Diary`.

## Behaviour worth knowing

- **Accounts are real now.** Register or log in; the session is a JWT kept in
  `localStorage` and passwords are scrypt-hashed server-side.
- **Received messages are a pool.** A bottle you write is handed to one other
  account the next time they open Received Messages — never back to you.
- **Log out** (avatar menu) clears the local session.

## Notes / next steps

- Everything is served by CRA's dev server in development (`npm start`, port 3000).
- **Production / remote:** `npm run build` then `node server/server.js` — the
  backend serves `build/` and the API together on port **4000**, one origin, no CORS.
- `node_modules/` and `build/` are gitignored — run `npm install` after cloning.

## Remote access from a phone

```bash
./server/remote.sh          # build if needed, serve on :4000, open a public HTTPS URL
```

It prints a `https://<random>.trycloudflare.com` address and saves it to
`~/.secretsail-url`. Ctrl-C stops both. **Quick-tunnel URLs are random and
change every restart** — for a permanent address, either run a *named* Cloudflare
tunnel on your own domain, or forward a router port to this machine and use your
public IP (needs a Windows firewall rule + WSL port relay + a router rule, and
you should terminate HTTPS yourself).

The launcher needs `cloudflared` on PATH or at `~/bin/cloudflared`.


## The share card (link previews)

Every `/b/<id>` link advertises its own 1200x630 PNG at `/og/bottle/<id>.png`.
It is drawn server-side (`server/og-card.js`, SVG -> PNG via `sharp`) from the
same public whitelist the page uses: distance, days at sea, origin city,
coordinates and status. The message text is not an argument to that renderer,
so a preview cannot leak a secret.

The card is a single sheet torn along the waterline: cream paper above (the
letter, never shown), the water it crossed below, with the numbers. Because the
message is not available here, the headline is a fixed line — *"Somebody's
letter, and no name on it."* — and only the kicker, figures and route change
per bottle.

Requirements on the host:

```bash
npm install sharp                 # libvips-backed rasteriser
mkdir -p ~/.fonts && cp PlayfairDisplay.ttf PlayfairDisplay-Italic.ttf \
  IBMPlexMono-Regular.ttf ~/.fonts/ && fc-cache -f
```

The typefaces are only needed by the *server* (WhatsApp and other crawlers never
run the site's webfonts). The generic fallback for unknown bottles stays at
`public/og/bottle.png`.

## Build output: `build.live`, not `build`

`npm run build` writes to `build.live/` and `server.js` serves it (set by
`STATIC_DIR=build.live` in `.env`).

Why the odd name: renaming the old `build/` directory from WSL left a stuck
DrvFs directory entry — the name `build` now exists on the Windows side but is
unreadable from WSL (`stat` says "No such file", `mkdir` says "File exists").
Every build into that name silently 404s. `build.live` is a clean entry and is
what the running server points at. If a WSL restart ever clears the stale
entry, `build/` can be used again — change the npm script and `STATIC_DIR`
together if you do.

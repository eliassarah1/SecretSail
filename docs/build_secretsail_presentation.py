#!/usr/bin/env python3
"""Build the SecretSail PRESENTATION PDF.

A full, self-contained explainer of the project aimed at a presentation
audience: what it is, why it exists, how the bottle model works, the sea/map
feature, the privacy design, the tech stack, and what is built.
"""
import datetime
import pathlib
import subprocess

ROOT = pathlib.Path("/mnt/d/New folder/Elias_D_Drive/SecretSail")
OUT = ROOT / "docs" / "SecretSail-Presentation.pdf"
NOW = datetime.datetime.now().strftime("%Y-%m-%d %H:%M")

SERVER = ROOT / "server"


def lines(path: pathlib.Path) -> int:
    try:
        return len(path.read_text().splitlines())
    except Exception:
        return 0


SRV_LINES = lines(SERVER / "server.js")
DRIFT_LINES = lines(SERVER / "drift.js")
SEAROUTE_LINES = lines(SERVER / "searoute.js")


def count_files(d: pathlib.Path) -> int:
    try:
        return sum(1 for _ in d.rglob("*") if _.is_file() and "node_modules" not in str(_))
    except Exception:
        return 0


SRC_FILES = count_files(ROOT / "src")

HTML = rf"""<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page {{ size: A4; margin: 15mm 13mm 16mm 13mm;
  @bottom-center {{ content: "SecretSail — Project Presentation · page " counter(page) " of " counter(pages);
     font-size: 7.5pt; color: #777; font-family: -apple-system, Helvetica, sans-serif; }} }}
* {{ box-sizing: border-box; }}
body {{ font-family: -apple-system, "Segoe UI", Helvetica, sans-serif; color: #1a1a1a; font-size: 10pt; line-height: 1.5; margin:0; }}
h1 {{ font-size: 26pt; margin: 0 0 4pt; letter-spacing: -0.02em; }}
h2 {{ font-size: 15pt; margin: 20pt 0 6pt; padding-bottom: 4pt; border-bottom: 2px solid #2a7fb8; color: #111; page-break-after: avoid; }}
h3 {{ font-size: 11.5pt; margin: 12pt 0 3pt; color: #111; page-break-after: avoid; }}
p {{ margin: 5pt 0; }}
.cover {{ background: #0b2239; color: #fff; padding: 30pt 24pt; border-radius: 8pt; margin-bottom: 14pt; }}
.cover h1 {{ color: #fff; }}
.cover .eyebrow {{ color: #6cc0e5; font-size: 9pt; letter-spacing: 0.16em; text-transform: uppercase; margin-bottom: 10pt; }}
.cover p {{ color: #cfe0ee; font-size: 10pt; }}
.cover .meta {{ color: #9fb4c7; font-size: 8pt; margin-top: 14pt; border-top: 1px solid #1e3a55; padding-top: 9pt; line-height: 1.8; }}
.cover .meta b {{ color: #dbe8f2; font-weight: 600; }}
.badge {{ display:inline-block; background:#6cc0e5; color:#0b2239; font-size:7.5pt; font-weight:700; padding:1pt 6pt; border-radius:3pt; letter-spacing:0.05em; }}
.badge.grey {{ background:#3d5a75; color:#fff; }}
table {{ border-collapse: collapse; width: 100%; margin: 6pt 0; font-size: 9pt; }}
th {{ background: #eef4f9; text-align: left; padding: 5pt 7pt; border: 1px solid #d5e2ec; font-size: 8.5pt; }}
td {{ padding: 5pt 7pt; border: 1px solid #d5e2ec; vertical-align: top; }}
code {{ background: #f2f6f9; padding: 1pt 4pt; border-radius: 3pt; font-size: 8.6pt; font-family: "SF Mono", Consolas, monospace; }}
pre {{ background: #0e1a26; color: #cfe0ee; padding: 9pt 11pt; border-radius: 5pt; font-family: "SF Mono", Consolas, monospace; font-size: 8.5pt; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; margin: 6pt 0; }}
pre .c {{ color: #6b8299; }}
pre .k {{ color: #6cc0e5; }}
ul, ol {{ margin: 4pt 0; padding-left: 18pt; }}
li {{ margin: 2.5pt 0; }}
.note {{ border-left: 3px solid #2a7fb8; background: #f2f9fd; padding: 7pt 10pt; margin: 8pt 0; border-radius: 0 4pt 4pt 0; font-size: 9.4pt; }}
.warn {{ border-left: 3px solid #c0392b; background: #fdf2f2; padding: 7pt 10pt; margin: 8pt 0; border-radius: 0 4pt 4pt 0; font-size: 9.4pt; }}
.ok {{ border-left: 3px solid #1a7f37; background: #f2fbf4; padding: 7pt 10pt; margin: 8pt 0; border-radius: 0 4pt 4pt 0; font-size: 9.4pt; }}
.box {{ border: 1px solid #d5e2ec; border-radius: 6pt; padding: 9pt 12pt; margin: 8pt 0; background:#f8fbfd; }}
.pb {{ page-break-before: always; }}
.small {{ font-size: 8.6pt; color: #667; }}
.pass {{ color:#1a7f37; font-weight:700; }}
</style></head><body>

<div class="cover">
  <div class="eyebrow">Project Presentation &mdash; Social Web Application</div>
  <h1>SecretSail</h1>
  <p>An <b>anonymous &ldquo;message in a bottle&rdquo;</b> web app. Write a secret,
  a confession, a bit of motivation or a diary entry, drop it into the sea, and
  receive bottles that other people let go. <b>You never see who wrote what.</b></p>
  <div class="meta">
    <b>Frontend</b>&nbsp; React 18 (Create React App) &nbsp;·&nbsp; <b>Backend</b>&nbsp; zero-dependency Node.js<br>
    <b>Map &amp; sea</b>&nbsp; React-Leaflet + a real coastline model &nbsp;·&nbsp; <b>Storage</b>&nbsp; JSON + hashed passwords<br>
    <b>Status</b>&nbsp; <span class="badge">DEPLOYED &amp; RUNNING</span> &nbsp;·&nbsp; <b>Served on</b>&nbsp; one origin, port 4000<br>
    <b>Generated</b>&nbsp; {NOW}
  </div>
</div>

<h2>1. What it is, in one minute</h2>
<p>SecretSail is a place to say the thing you cannot say out loud. You write it,
seal it in a bottle, and throw it into the sea. Somewhere, at some point, <b>one
stranger</b> opens it. You will never know who read it, and they will never know
who wrote it.</p>
<p>It is the digital version of a very old idea: a note sealed in a bottle,
dropped off a pier, carried by the current to a person you will never meet.</p>
<div class="box">
<h3 style="margin-top:0">The three moving parts</h3>
<pre><span class="k">Write</span>   →  a bottle goes into an open sea (never aimed at anyone)
<span class="k">Drift</span>   →  it has a real position on a real map, and moves over time
<span class="k">Receive</span> →  the server hands it to exactly ONE stranger, once</pre>
</div>

<h2>2. Why build it?</h2>
<p>Most social platforms are built on <b>identity</b>: your name, your face, your
followers, your history. That is exactly what stops people from being honest.
SecretSail removes identity from the equation entirely.</p>
<ul>
<li><b>No audience.</b> You are not posting to followers. You are throwing a
bottle into open water. There is no score, no likes, no profile to maintain.</li>
<li><b>No reply.</b> A bottle goes one way. There is no thread, no argument, no
performance. Just a thought, received by one person.</li>
<li><b>No trace between people.</b> The writer and the reader are never connected
in the data. Even the person who receives your bottle cannot look you up.</li>
</ul>
<p>The result feels less like a feed and more like a quiet, anonymous, global
noticeboard &mdash; where the only thing that travels is the message itself.</p>

<h2 class="pb">3. The bottle model (the core rule)</h2>
<p>Everything in SecretSail follows from <b>one rule: you cannot aim a bottle</b>.
The sender never chooses a recipient, and the code does not even accept one &mdash;
if a request tries to name a target, the field is simply ignored.</p>
<table>
<tr><th>Pool</th><th>Who writes into it</th><th>When it is used</th></tr>
<tr><td><b>Live bottles</b></td><td>Signed-in users</td><td>First choice, always.</td></tr>
<tr><td><b>Outside reserve</b></td><td>Anyone, with <b>no account at all</b></td><td>Only when the live pool is dry, or the site is quiet.</td></tr>
</table>
<h3>How a bottle is handed over</h3>
<ol>
<li>When you open <b>Received Messages</b>, the server picks a bottle
<b>uniformly at random</b> from the live pool &mdash; <b>never one you wrote</b>.</li>
<li><b>One recipient per bottle.</b> Once a bottle is handed to you, it is not
handed to anyone else.</li>
<li>If you delete it, it goes back to sea for somebody else &mdash; but <b>never back
to you</b>.</li>
<li><b>One bottle per cooldown</b> (default 10 minutes, plus up to 6 minutes of
random jitter so arrivals do not feel like a metronome). The inbox polls itself,
so a bottle appears without you refreshing the page.</li>
</ol>
<div class="note">
<b>Why the reserve exists.</b> A brand-new site has no users, so a live-only pool
would show empty inboxes and feel broken. The outside reserve (bottles written
with no login at all) keeps the experience alive on a quiet day, and is quietly
stepped back when real traffic returns.
</div>

<h2>4. The sea and the map (the signature feature)</h2>
<p>Every bottle is not just a message &mdash; it is a <b>voyage</b>. It has a real
position on a world map, it drifts across actual water, and anyone can watch
where it has been.</p>
<table>
<tr><th>Feature</th><th>What it does</th></tr>
<tr><td><b>Real coastlines</b></td><td>A land model built from real geographic data, so a bottle never appears on dry land.</td></tr>
<tr><td><b>Sea routing</b></td><td>Routes are computed along genuine water corridors, so a path never cuts across a country.</td></tr>
<tr><td><b>Drift</b></td><td>Bottles move over time along their route, with an honest speed and distance.</td></tr>
<tr><td><b>Honest stages</b></td><td>A bottle's status label matches its real state &mdash; it is not dressed up.</td></tr>
<tr><td><b>Public voyage view</b></td><td>Strangers can see roughly <i>where</i> a bottle is, without ever seeing what it says or who wrote it.</td></tr>
</table>
<div class="note">
<b>Why this matters.</b> The map is not decoration. It turns an anonymous message
into a small story &mdash; <i>&ldquo;this thought was written in Warsaw and is drifting
somewhere near the Danish coast&rdquo;</i> &mdash; while still protecting the one thing
that must never leak: the words, and the identities behind them.
</div>

<h2 class="pb">5. Privacy by design</h2>
<p>Anonymity is not a setting here &mdash; it is enforced in the code, and the code
is written so that leaks are <b>structurally hard</b>.</p>
<h3>The public view is a strict whitelist</h3>
<p>The one place where bottle data is exposed without a login is written as a
<b>whitelist</b>: every field is named on purpose, and the code refuses to
spread a whole message object (which would silently carry the text and the
author). A test asserts that none of the forbidden fields can ever appear.</p>
<table>
<tr><th>A stranger MAY see</th><th>A stranger may NEVER see</th></tr>
<tr>
<td>Roughly where a bottle is, and how far it has come; the city/country it was
thrown from; how long it has been at sea; whether it is still aimed at someone or
waiting on a shore.</td>
<td>The text, or its type; who wrote it, or who it is aimed at; the destination
country (that is the sender's private reveal); the total distance (which would
give the destination away).</td>
</tr>
</table>
<h3>Two doors for writers</h3>
<ul>
<li><b>With an account</b> &mdash; register or sign in; the session is a signed token,
and passwords are hashed server-side (never stored in plain text).</li>
<li><b>With no account at all</b> &mdash; a bottle can be written anonymously through
the outside reserve. That is for the person who wants to say one thing and
never be known for it.</li>
</ul>
<p><b>Location</b> is captured once, at sign-up (from the browser if allowed,
otherwise from the IP), and shown only as <i>&ldquo;Message from &lt;city&gt;&rdquo;</i> &mdash;
a city, never a person.</p>

<h2>6. Who it is for</h2>
<table>
<tr><th>Use</th><th>The person</th></tr>
<tr><td><b>A secret</b></td><td>Someone who needs to say something true with no consequences.</td></tr>
<tr><td><b>A confession</b></td><td>Relief without exposure &mdash; the point is to let it go, not to be judged.</td></tr>
<tr><td><b>Motivation</b></td><td>A kind word thrown into the world, received by a stranger who needed it that day.</td></tr>
<tr><td><b>A diary entry</b></td><td>A private thought made public in the safest possible way: anonymously, once, to one person.</td></tr>
</table>

<h2 class="pb">7. How it is built (tech)</h2>
<table>
<tr><th>Layer</th><th>Technology</th><th>Note</th></tr>
<tr><td><b>Frontend</b></td><td>React 18 (Create React App), Redux, React Router</td><td>{SRC_FILES} source files</td></tr>
<tr><td><b>Map</b></td><td>Leaflet + React-Leaflet</td><td>Real world map with the drift overlay</td></tr>
<tr><td><b>Backend</b></td><td>Zero-dependency Node.js (built-in <code>http</code>)</td><td>server.js, {SRV_LINES:,} lines</td></tr>
<tr><td><b>Drift engine</b></td><td>Position over time, honest speed and distance</td><td>drift.js, {DRIFT_LINES:,} lines</td></tr>
<tr><td><b>Sea routing</b></td><td>Water-corridor routing over a land model</td><td>searoute.js, {SEAROUTE_LINES:,} lines</td></tr>
<tr><td><b>Auth</b></td><td>Signed session tokens + scrypt-hashed passwords</td><td>No third-party auth service</td></tr>
<tr><td><b>Storage</b></td><td>JSON file database</td><td>Simple, inspectable, portable</td></tr>
</table>
<div class="ok">
<b>Deliberate simplicity.</b> The backend has <b>no external dependencies</b> &mdash; it
runs on Node's built-in HTTP server. That means no supply-chain surprises, no
framework churn, and a system small enough to read end to end.
</div>

<h3>Serving and access</h3>
<ul>
<li><b>Development:</b> the app runs on its own dev server and proxies API calls
to the backend, so there is nothing to configure.</li>
<li><b>Production:</b> one build, then the Node server serves <b>both</b> the app and
the API on a single origin (no CORS, one deployable folder).</li>
<li><b>Remote / phone access:</b> a launcher script builds if needed, serves on the
public port, and opens a temporary public HTTPS URL &mdash; enough to show the app
to anyone, anywhere, in one command.</li>
</ul>

<h2>8. What is built today</h2>
<table>
<tr><th>Piece</th><th>Status</th></tr>
<tr><td>Accounts (register / sign in / Google sign-in)</td><td class="pass">Done &mdash; real, server-side, hashed</td></tr>
<tr><td>Write &amp; throw a bottle (4 categories)</td><td class="pass">Done</td></tr>
<tr><td>Received Messages with the one-recipient pool</td><td class="pass">Done</td></tr>
<tr><td>Outside reserve (anonymous, no-login writing)</td><td class="pass">Done</td></tr>
<tr><td>World map with real coastlines &amp; drift</td><td class="pass">Done</td></tr>
<tr><td>Public voyage view (privacy-whitelisted)</td><td class="pass">Done</td></tr>
<tr><td>Single-origin production serve + remote access</td><td class="pass">Done</td></tr>
</table>

<h2 class="pb">9. The honest notes</h2>
<div class="warn">
<b>Where it stands, plainly:</b>
<ul>
<li><b>It is a live personal project</b>, not a scaled, audited platform. Current
traffic is small; the outside reserve exists specifically to keep the experience
alive while the user base grows.</li>
<li><b>Storage is a JSON file.</b> Perfect for this stage; a real database would
be the next step for scale.</li>
<li><b>Anonymity is enforced in the app's data flow</b>, not by an anonymising
network. A determined reader of raw server data is a different threat model than
a normal user.</li>
<li><b>Abuse handling is light.</b> Anonymous, one-way messaging is inherently
gentle, but content moderation is a known item to revisit as it grows.</li>
</ul>
</div>

<h2>10. One-paragraph summary</h2>
<p>SecretSail is an anonymous message-in-a-bottle web app with a real sea beneath
it: you write a secret, a confession, a piece of motivation or a diary entry, and
it drifts across an actual world map until exactly one stranger opens it. You
never choose who receives it, they never learn who wrote it, and the code is
written so that the words and the identities behind them cannot leak through the
public view &mdash; a strict whitelist, tested. It runs on a deliberately tiny
stack (React on the front, a zero-dependency Node server on the back, a JSON file
for storage) so the whole system stays readable and honest. It exists because
most social platforms are built on identity, and identity is exactly what stops
people from being truthful &mdash; SecretSail takes the identity away and keeps only
the message.</p>

</body></html>"""


def main() -> None:
    from weasyprint import HTML as W

    OUT.parent.mkdir(parents=True, exist_ok=True)
    W(string=HTML).write_pdf(str(OUT))
    try:
        from pypdf import PdfReader

        pages = f"Pages {len(PdfReader(str(OUT)).pages)}"
    except Exception:
        info = subprocess.run(
            ["pdfinfo", str(OUT)], capture_output=True, text=True
        ).stdout
        pages = next(
            (l for l in info.splitlines() if l.startswith("Pages")), "Pages ?"
        )
    print(f"wrote {OUT} ({OUT.stat().st_size:,} bytes, {pages})")


if __name__ == "__main__":
    main()

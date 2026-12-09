#!/usr/bin/env bash
# Copy the book's pure renderer into the server so the paid PDF can be built
# server-side.
#
# Why: the book used to be rendered in the browser from messages the client
# already held, which made the €3.99 paywall unenforceable — anyone could call
# downloadBook() from the console. Rendering it on the server means the file only
# exists for an account the server has marked as paid.
#
# src/pdf/{buildBook,draw,lastPages}.js and src/typeThemes.js are pure (the
# module header says so: no DOM, no fetch, runs in Node), so they are copied
# byte-for-byte with one import path rewritten. `server/book/package.json` marks
# the folder as ESM so CommonJS server code can `await import()` it.
#
# Run this after any change to the book's design, then restart the server:
#   bash tools/sync-book.sh && <restart>
set -euo pipefail
cd "$(dirname "$0")/.."

DEST=server/book
mkdir -p "$DEST"

cp src/pdf/buildBook.js "$DEST/buildBook.js"
cp src/pdf/draw.js "$DEST/draw.js"
cp src/pdf/lastPages.js "$DEST/lastPages.js"
cp src/typeThemes.js "$DEST/typeThemes.js"

# The renderer lives one level deeper in src, so its import of the themes file
# has to become a sibling path here (BOTH buildBook and draw import it).
sed -i "s#from '../typeThemes.js'#from './typeThemes.js'#" "$DEST/buildBook.js" "$DEST/draw.js" "$DEST/lastPages.js"

printf '{\n  "type": "module"\n}\n' > "$DEST/package.json"

echo "[sync-book] copied buildBook/draw/lastPages/typeThemes into $DEST"

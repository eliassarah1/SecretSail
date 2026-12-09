#!/usr/bin/env bash
# Build the site without taking it down.
#
# Rebuilding straight into the served directory empties it first, so for the
# whole build every page answers with the API's 404 JSON — which is exactly
# what visitors saw while a build was running.
#
# This builds into build.next, copies the new assets in first (their filenames
# carry a content hash, so the old page keeps working against them), and swaps
# index.html last. The site keeps serving the previous page until the new one
# is complete.
set -euo pipefail

cd "$(dirname "$0")/.."
NEXT=build.next
LIVE=build.live

echo "[build-live] building into $NEXT …"
rm -rf "$NEXT"
BUILD_PATH="$NEXT" npx react-scripts build

if [ ! -f "$NEXT/index.html" ]; then
  echo "[build-live] no index.html in $NEXT — the live site was not touched." >&2
  exit 1
fi

echo "[build-live] copying assets (index.html last) …"
( cd "$NEXT" && find . -type f ! -name index.html -print0 ) | while IFS= read -r -d '' f; do
  mkdir -p "$LIVE/$(dirname "$f")"
  cp "$NEXT/$f" "$LIVE/$f"
done

# The one file that makes the swap visible.
cp "$NEXT/index.html" "$LIVE/index.html"

# Old hashed chunks are harmless and let an open tab finish its session; prune
# only what the previous two builds cannot possibly still need.
echo "[build-live] done. live index.html is $(wc -c < "$LIVE/index.html") bytes."

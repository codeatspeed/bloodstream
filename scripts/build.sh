#!/bin/sh
# Build everything: the program, the WASM modules and the npm package. Works on macOS and Linux.
# native.sh and wasm.sh say what they need; the package needs Node.js.
set -eu
cd "$(dirname "$0")/.."
sh scripts/native.sh
sh scripts/wasm.sh

# The npm package, and dist/bloodstream.js.
[ -d npm/node_modules ] || npm --prefix npm ci
node npm/build.mjs
for f in dist/bloodstream dist/bloodstream.wasm dist/bloodstream-interact.wasm; do
  echo "$f $(wc -c < "$f") bytes, $(gzip -9c "$f" | wc -c) gzipped"
done

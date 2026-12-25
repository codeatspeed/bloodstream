#!/bin/sh
# CLI end-to-end timings, including process startup.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
OUT="$ROOT/bench/out"
mkdir -p "$OUT"
BS="$ROOT/dist/bloodstream"
MD="$ROOT/bench/node_modules/.bin/mdream"
HF=$(command -v hyperfine)

run_one() {
  name="$1"
  file="$2"
  echo "=== CLI $name ==="
  "$HF" --warmup 5 --min-runs 50 --export-json "$OUT/cli-$name.json" \
    "cat '$file' | '$BS' > /dev/null" \
    "cat '$file' | '$MD' > /dev/null"
}

run_one wikipedia-medium "$ROOT/bench/fixtures/wikipedia-medium.html"
run_one github-docs-large "$ROOT/bench/fixtures/github-docs-large.html"
run_one wikipedia-xl "$ROOT/bench/fixtures/wikipedia-xl.html"

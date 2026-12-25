#!/bin/sh
# CLI end-to-end timings, including process startup.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
OUT="$ROOT/bench/out"
mkdir -p "$OUT"
BS="$ROOT/dist/bloodstream"
MD="${MDREAM_BIN:-$(command -v mdream)}"
HF=$(command -v hyperfine)
if [ -z "$MD" ] || [ ! -x "$MD" ]; then
  echo "native mdream binary not found; install with: cargo +stable install mdream --locked --version 2.3.0" >&2
  exit 1
fi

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

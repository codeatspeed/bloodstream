#!/bin/sh
# Peak RSS for CLI conversions.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
OUT="$ROOT/bench/out"
mkdir -p "$OUT"
: > "$OUT/rss.txt"
measure() {
  label="$1"
  shift
  /usr/bin/time -f "$label rss_kb=%M" "$@" > /dev/null
}
for pair in \
  "wikipedia-medium:$ROOT/bench/fixtures/wikipedia-medium.html" \
  "github-docs-large:$ROOT/bench/fixtures/github-docs-large.html" \
  "wikipedia-xl:$ROOT/bench/fixtures/wikipedia-xl.html"
do
  name=${pair%%:*}
  file=${pair#*:}
  echo "== $name ==" | tee -a "$OUT/rss.txt"
  /usr/bin/time -f "bloodstream rss_kb=%M" "$ROOT/dist/bloodstream" "$file" > /dev/null 2>> "$OUT/rss.txt"
  /usr/bin/time -f "mdream rss_kb=%M" "$ROOT/bench/node_modules/.bin/mdream" < "$file" > /dev/null 2>> "$OUT/rss.txt"
done
cat "$OUT/rss.txt"

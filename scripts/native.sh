#!/bin/sh
# Build dist/bloodstream, the command line program. Needs only Blood 0.0.22.
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"

mkdir -p dist
RAW=$(mktemp -d)
trap 'rm -r "$RAW"' EXIT
case "$(uname)" in
  Darwin) PROFDATA="xcrun llvm-profdata"; OUT=dist/bloodstream ;;
  Linux) PROFDATA=$(ls /usr/bin/llvm-profdata* 2>/dev/null | tail -1); PROFDATA=${PROFDATA:-llvm-profdata}; OUT=dist/bloodstream ;;
  *) PROFDATA=none; OUT=dist/bloodstream.exe ;;
esac

# Profile-guided when llvm-profdata is there: build with counters, convert some pages, build again.
# The training pages are not the seven from mdream that the benchmarks compare on.
native() { blood build --release --lto full --opt 3 "$@"; }
profiled() {
  $PROFDATA merge --help >/dev/null 2>&1 || return 1
  native --pgo generate="$RAW/counts" -o "$RAW/train" || return 1
  for page in github-docs-large wikipedia-medium wikipedia-xl; do
    for mode in "" --minimal; do
      "$RAW/train" --pure-bench "bench/fixtures/$page.html" 5 $mode >/dev/null
      "$RAW/train" $mode "bench/fixtures/$page.html" >/dev/null
    done
  done
  $PROFDATA merge -o "$RAW/profile" "$RAW/counts" && native --pgo use="$RAW/profile" -o "$OUT"
}
if ! profiled; then
  echo "native.sh: building without a profile (about 12% slower)" >&2
  native -o "$OUT"
fi
case "$(uname)" in
  # Stripping voids the ad-hoc signature, and macOS kills a program whose signature is wrong.
  Darwin) strip dist/bloodstream; codesign --force --sign - dist/bloodstream ;;
  Linux) strip dist/bloodstream ;;
esac
"./$OUT" --version

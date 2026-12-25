#!/bin/sh
# Build dist/bloodstream (native) and the WASM modules, and stage the npm package.
# Works on macOS and Linux. Needs Blood 0.0.22; the WASM step also needs a clang and wasm-ld from
# LLVM 20+ and wasm-opt. On macOS: brew install llvm lld binaryen
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"

mkdir -p dist npm/wasm
RAW=$(mktemp -d)
trap 'rm -r "$RAW"' EXIT

# Profile-guided when llvm-profdata is there: build with counters, convert some pages, build again.
# The training pages are not the seven from mdream that the benchmarks compare on.
if [ "$(uname)" = Darwin ]; then PROFDATA="xcrun llvm-profdata"; else PROFDATA=llvm-profdata; fi
native() { blood build --release --lto full --opt 3 "$@"; }
if $PROFDATA merge --help >/dev/null 2>&1; then
  native --pgo generate="$RAW/counts" -o "$RAW/train"
  for page in github-docs-large wikipedia-medium wikipedia-xl; do
    for mode in "" --minimal; do
      "$RAW/train" --pure-bench "bench/fixtures/$page.html" 5 $mode >/dev/null
      "$RAW/train" $mode "bench/fixtures/$page.html" >/dev/null
    done
  done
  $PROFDATA merge -o "$RAW/profile" "$RAW/counts"
  native --pgo use="$RAW/profile" -o dist/bloodstream
else
  echo "build.sh: no llvm-profdata, building without a profile (about 12% slower)" >&2
  native -o dist/bloodstream
fi
strip dist/bloodstream
# Stripping voids the ad-hoc signature, and macOS kills a binary whose signature is wrong.
if [ "$(uname)" = Darwin ]; then codesign --force --sign - dist/bloodstream; fi
./dist/bloodstream --version

# First existing tool among Homebrew's keg-only LLVM and PATH.
pick() {
  name=$1
  for dir in /opt/homebrew/opt/"$2"*/bin /usr/local/opt/"$2"*/bin /usr/lib/llvm-*/bin; do
    if [ -x "$dir/$name" ]; then echo "$dir/$name"; return; fi
  done
  command -v "$name" || { echo "build.sh: $name not found" >&2; exit 1; }
}
BLOOD_CC=${BLOOD_CC:-$(pick clang llvm)}
BLOOD_WASM_LD=${BLOOD_WASM_LD:-$(pick wasm-ld lld)}
export BLOOD_CC BLOOD_WASM_LD

wasm() {
  blood build "$1" --target wasm32 --release --emit cdylib --opt s --lto thin -o "$RAW/$2"
  wasm-opt -Oz --converge --strip-debug --strip-producers --enable-simd --enable-bulk-memory \
    --enable-mutable-globals --enable-sign-ext --enable-nontrapping-float-to-int "$RAW/$2" -o "dist/$2"
  chmod 644 "dist/$2"
}
wasm bloodstream.wasm.bloodstream_open bloodstream.wasm
wasm bloodstream.wasm_interact.bloodstream_interact bloodstream-interact.wasm

# The npm platform package for this machine.
case "$(uname)-$(uname -m)" in
  Darwin-arm64) cp dist/bloodstream npm/platforms/darwin-arm64/ ;;
  Darwin-x86_64) cp dist/bloodstream npm/platforms/darwin-x64/ ;;
  Linux-x86_64) cp dist/bloodstream npm/platforms/linux-x64/ ;;
esac
cp dist/bloodstream.js dist/bloodstream.wasm dist/bloodstream-interact.wasm npm/wasm/
for f in dist/bloodstream dist/bloodstream.wasm dist/bloodstream-interact.wasm; do
  echo "$f $(wc -c < "$f") bytes, $(gzip -9c "$f" | wc -c) gzipped"
done

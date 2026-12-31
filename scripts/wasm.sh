#!/bin/sh
# Build the two WASM modules. Needs Blood 0.0.22, a clang and wasm-ld from LLVM 20+, and wasm-opt.
# On macOS: brew install llvm lld binaryen
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.blood/bin:$PATH"

mkdir -p dist
RAW=$(mktemp -d)
trap 'rm -r "$RAW"' EXIT

# First existing tool among Homebrew's keg-only LLVM and PATH.
pick() {
  name=$1
  for dir in /opt/homebrew/opt/"$2"*/bin /usr/local/opt/"$2"*/bin /usr/lib/llvm-*/bin; do
    if [ -x "$dir/$name" ]; then echo "$dir/$name"; return; fi
  done
  command -v "$name" || { echo "wasm.sh: $name not found" >&2; exit 1; }
}
BLOOD_CC=${BLOOD_CC:-$(pick clang llvm)}
BLOOD_WASM_LD=${BLOOD_WASM_LD:-$(pick wasm-ld lld)}
export BLOOD_CC BLOOD_WASM_LD

wasm() {
  blood build "$1" --target wasm32 --release --emit cdylib --opt s --lto thin -o "$RAW/$2"
  wasm-opt -Oz --converge --low-memory-unused --strip-debug --strip-producers --enable-simd --enable-bulk-memory \
    --enable-mutable-globals --enable-sign-ext --enable-nontrapping-float-to-int "$RAW/$2" -o "dist/$2"
  chmod 644 "dist/$2"
}
wasm bloodstream.wasm.bloodstream_open bloodstream.wasm
wasm bloodstream.wasm_interact.bloodstream_interact bloodstream-interact.wasm

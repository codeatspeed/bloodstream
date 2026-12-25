#!/bin/sh
# Reproducible native + WASM build for Bloodstream.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"
export PATH="${HOME}/.blood/bin:${PATH}"
if [ -z "${BLOOD_WASM_LD:-}" ]; then
  if command -v wasm-ld >/dev/null 2>&1; then
    :
  elif [ -x /usr/local/rustup/toolchains/1.83.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/wasm-ld ]; then
    export PATH="/usr/local/rustup/toolchains/1.83.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld:$PATH"
    export BLOOD_WASM_LD="/usr/local/rustup/toolchains/1.83.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/wasm-ld"
  fi
fi

mkdir -p dist
blood test
blood build --release --lto thin --opt 3 -o dist/bloodstream
strip -s dist/bloodstream 2>/dev/null || true

# Slim WASM package: engine + interact + presets + exports only.
WASMDIR=$(mktemp -d)
mkdir -p "$WASMDIR/src/engine"
cp src/presets.blood src/interact.blood src/wasm.blood "$WASMDIR/src/"
cp src/engine/tags.blood src/engine/entities.blood src/engine/lexer.blood src/engine/converter.blood "$WASMDIR/src/engine/"
cat > "$WASMDIR/package.blood" << 'EOF'
Package {
    name: "bloodstream.wasm"
    src: "."
    ffi: Ffi { symbols: ["bloodstream_convert", "bloodstream_version"] }
}
EOF
(
  cd "$WASMDIR"
  blood build bloodstream.wasm.bloodstream_convert --target wasm32 --release --emit cdylib --opt z --lto thin -o "$ROOT/dist/bloodstream.raw.wasm"
)
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --converge --enable-simd --enable-bulk-memory --enable-mutable-globals --enable-sign-ext --strip-debug --strip-producers \
    dist/bloodstream.raw.wasm -o dist/bloodstream.wasm
elif [ -x /tmp/binwasm/node_modules/binaryen/bin/wasm-opt ]; then
  /tmp/binwasm/node_modules/binaryen/bin/wasm-opt -Oz --converge --enable-simd --enable-bulk-memory --enable-mutable-globals --enable-sign-ext --strip-debug --strip-producers \
    dist/bloodstream.raw.wasm -o dist/bloodstream.wasm
else
  cp dist/bloodstream.raw.wasm dist/bloodstream.wasm
fi
rm -rf "$WASMDIR"
ls -la dist/bloodstream dist/bloodstream.wasm

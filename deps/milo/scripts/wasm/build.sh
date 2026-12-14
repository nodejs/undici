#!/bin/sh
set -efu

mode=${1:-all}
wasm_opt=${WASM_OPT:-wasm-opt}
wasm_opt_flags=${WASM_OPT_FLAGS:--O3}
target=wasm32-unknown-unknown

# Older Binaryen releases only expose the full bulk memory feature.
bulk_memory=--enable-bulk-memory-opt
if ! "$wasm_opt" --help | grep -q -- --enable-bulk-memory-opt; then
  bulk_memory=--enable-bulk-memory
fi

prepare_docker() {
  # Copy only build inputs from the read-only checkout, excluding host artifacts.
  work=$(mktemp -d)
  cd "$work"
  for crate in macros parser scripts; do
    mkdir "$crate"
    cp -R "/src/$crate/src" "/src/$crate/Cargo.toml" "/src/$crate/Cargo.lock" "$crate/"
  done
  cp -R /src/macros/constants macros/
  mkdir parser/wasm
  cp -R /src/parser/wasm/src parser/wasm/
  cp /src/CODE_OF_CONDUCT.md /src/LICENSE.md /src/README.md .

  # Alpine's rust-wasm target belongs to the system compiler, not rustup.
  export RUSTC=/usr/bin/rustc
}

build() {
  profile=$1
  shift
  output=../dist/wasm/$profile/binary
  mkdir -p "$output"

  for variant in simd no-simd; do
    flags=
    simd=
    if [ "$variant" = simd ]; then
      flags="-C target-feature=+simd128"
      simd=--enable-simd
    fi

    RUSTFLAGS="${RUSTFLAGS:-} $flags" "${CARGO:-cargo}" rustc --locked --release --lib --crate-type cdylib \
      --target-dir target --target "$target" "$@" -- --cfg milo_standalone
    # Both variants require bulk memory regardless of the optimization flags.
    "$wasm_opt" $wasm_opt_flags "$bulk_memory" $simd \
      -o "$output/$variant.wasm" "target/$target/release/milo_parser.wasm"
  done

  ../scripts/target/release/postbuild-wasm "$profile"
}

case "$mode" in
  docker) prepare_docker ;;
  release|debug|all) cd "$(dirname "$0")/../.." ;;
  *) echo "Usage: $0 [release|debug|all|docker]" >&2; exit 1 ;;
esac

cd parser
RUSTFLAGS= "${CARGO:-cargo}" build --locked --release --manifest-path ../scripts/Cargo.toml \
  --target-dir ../scripts/target --bin postbuild-wasm

if [ "$mode" != debug ]; then
  build release
fi
if [ "$mode" != release ]; then
  build debug --features debug
fi

if [ "$mode" = docker ]; then
  cp -R ../dist/wasm/. /output/
fi

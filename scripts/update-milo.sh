#!/usr/bin/env bash
set -e

if [[ $# != 1 || ! $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <version> (e.g. 0.12.0)" >&2
  exit 1
fi

if [[ ! -f build/milo.js || ! -d deps/milo ]]; then
  echo "Run this script from the Undici root directory." >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git clone --depth 1 --branch "v$1" https://github.com/ShogunPanda/milo.git "$tmp/milo"
git -C "$tmp/milo" archive -o "$tmp/milo.tar" HEAD \
  LICENSE.md README.md CODE_OF_CONDUCT.md \
  macros/{Cargo.toml,Cargo.lock,constants,src} \
  scripts/{Cargo.toml,Cargo.lock,src/lib.rs,src/bin/postbuild-wasm.rs,wasm/build.sh} \
  parser/{Cargo.toml,Cargo.lock,src,wasm/src}

rm -rf deps/milo
mkdir deps/milo
tar -xf "$tmp/milo.tar" -C deps/milo
git -C "$tmp/milo" rev-parse HEAD > deps/milo/REVISION

npm run build:milo

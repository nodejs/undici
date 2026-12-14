#!/usr/bin/env bash
set -e

if [[ $# != 1 || ! $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <version> (e.g. 9.3.1)" >&2
  exit 1
fi

if [[ ! -f build/llhttp.js || ! -d deps/llhttp ]]; then
  echo "Run this script from the Undici root directory." >&2
  exit 1
fi

undici="$PWD"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

git clone --depth 1 --branch "v$1" https://github.com/nodejs/llhttp.git "$tmp"
cd "$tmp"
npm install
npm run build

cd "$undici"
rm -rf deps/llhttp/src deps/llhttp/include lib/llhttp
mkdir -p deps/llhttp/src deps/llhttp/include lib/llhttp

cp "$tmp/src/native/api.c" "$tmp/src/native/http.c" "$tmp/build/c/llhttp.c" deps/llhttp/src/
cp "$tmp/build/llhttp.h" deps/llhttp/include/
cp "$tmp"/lib/llhttp/{constants,utils}.{js,d.ts} lib/llhttp/

npm run build:llhttp

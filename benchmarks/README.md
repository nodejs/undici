# Benchmarks

```sh
npm i # in the repository root
cd benchmarks
npm run bench
```

The benchmark dependencies are `devDependencies` in the root `package.json`.
The `package.json` in this folder contains only scripts: do not add
dependencies to it.

## History

- [#2614](https://github.com/nodejs/undici/pull/2614) added `axios`, `got`,
  `node-fetch` and `request` to the root `devDependencies`.
- [#2766](https://github.com/nodejs/undici/pull/2766) moved the benchmark
  dependencies to `benchmarks/package.json`, to shrink the root `node_modules`
  and to avoid security warnings when running `npm ci`.
- They were later moved back to the root, without `request` (deprecated, and the
  source of the security warnings) and `uWebSockets.js` (installed from GitHub
  rather than npm, about 90 MB).

This folder is not published to npm: [`.npmignore`](../.npmignore) ignores
everything that it does not explicitly re-include.

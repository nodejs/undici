'use strict'

const { execFileSync } = require('node:child_process')
const { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const writeWasmChunk = require('./write-wasm-chunk')

const WASM_BUILDER_CONTAINER = 'ghcr.io/nodejs/wasm-builder@sha256:5ecea9516595a114abd0f1b8f5458b293f116fe40906249b61b5f2be040bc203' // v0.0.11
const WASM_OPT_FLAGS = process.env.WASM_OPT_FLAGS || '-O4 --converge --strip-debug --strip-dwarf --strip-producers'
const source = join(__dirname, '../deps/milo')
const output = join(__dirname, '../lib/milo')
const work = mkdtempSync(join(tmpdir(), 'undici-milo-'))

try {
  if (process.argv[2] === '--docker') {
    const platform = process.env.WASM_PLATFORM
    console.log(`Milo builder: ${WASM_BUILDER_CONTAINER}`)

    // Keep the container's writable output inside a private host directory.
    const artifacts = join(work, 'artifacts')
    mkdirSync(artifacts)
    chmodSync(artifacts, 0o777)
    execFileSync('docker', [
      'run', '--rm', ...(platform ? ['--platform', platform] : []),
      '-v', `${__dirname}:/home/node/build/build:ro`,
      '-v', `${source}:/home/node/build/deps/milo:ro`,
      '-v', `${artifacts}:/home/node/build/lib/milo`,
      '-e', 'RUSTC=/usr/bin/rustc',
      WASM_BUILDER_CONTAINER, 'node', 'build/milo.js'
    ], { stdio: 'inherit' })
    cpSync(artifacts, output, { recursive: true })
  } else {
    // Node.js records stdout from build:wasm in wasm_build_env.txt.
    console.log(`Milo revision: ${readFileSync(join(source, 'REVISION'), 'utf8').trim()}`)
    for (const tool of [process.env.RUSTC || 'rustc', process.env.CARGO || 'cargo', process.env.WASM_OPT || 'wasm-opt']) {
      execFileSync(tool, ['--version'], { stdio: 'inherit' })
    }

    // Milo writes Cargo targets and release packages relative to its source tree.
    cpSync(source, work, { recursive: true })
    execFileSync('sh', ['scripts/wasm/build.sh', 'release'], {
      cwd: work,
      env: { ...process.env, WASM_OPT_FLAGS },
      stdio: 'inherit'
    })

    const release = join(work, 'dist/wasm/release/package-cjs')
    mkdirSync(output, { recursive: true })
    writeWasmChunk(join(release, 'binary', 'no-simd.wasm'), join(output, 'milo-wasm.js'))
    writeWasmChunk(join(release, 'binary', 'simd.wasm'), join(output, 'milo_simd-wasm.js'))
    cpSync(join(release, 'src', 'runtime.js'), join(output, 'runtime.js'))
    cpSync(join(release, 'LICENSE.md'), join(output, 'LICENSE.md'))
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}

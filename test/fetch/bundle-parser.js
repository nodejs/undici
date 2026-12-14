'use strict'

const { test } = require('node:test')
const { execFile } = require('node:child_process')
const { join, relative } = require('node:path')
const { promisify } = require('node:util')
const { rolldown } = require('rolldown')

const execFileAsync = promisify(execFile)
const cwd = join(__dirname, '../..')

async function getBundleOutput (define) {
  const bundle = await rolldown({
    input: join(cwd, 'index-fetch.js'),
    cwd,
    platform: 'node',
    ...(define ? { transform: { define } } : {})
  })
  try {
    const { output } = await bundle.generate({
      format: 'cjs',
      keepNames: true,
      charset: 'ascii',
      comments: {
        legal: true,
        annotation: true,
        jsdoc: false
      }
    })
    const inputs = output.flatMap(chunk =>
      chunk.type === 'chunk'
        ? Object.keys(chunk.modules).map(id => relative(cwd, id).replace(/\\/g, '/'))
        : []
    )
    return { output, inputs }
  } finally {
    await bundle.close()
  }
}

test('Node.js core bundle excludes Milo', async (t) => {
  const { output, inputs } = await getBundleOutput({ esbuildDetection: '1' })

  t.assert.strictEqual(output.length, 1)
  t.assert.ok(inputs.includes('lib/llhttp/llhttp-wasm.js'))
  t.assert.ok(inputs.includes('lib/llhttp/llhttp_simd-wasm.js'))
  t.assert.ok(!inputs.includes('lib/dispatcher/parser-h1.js'))
  t.assert.ok(!inputs.some(path => path.startsWith('lib/milo/')))
})

test('ordinary bundles retain experimental Milo', async (t) => {
  const { inputs } = await getBundleOutput()

  t.assert.ok(inputs.includes('lib/dispatcher/parser-h1.js'))
  t.assert.ok(inputs.includes('lib/milo/runtime.js'))
  t.assert.ok(inputs.includes('lib/milo/milo_simd-wasm.js'))
  t.assert.ok(inputs.includes('lib/milo/milo-wasm.js'))
})

for (const simd of ['0', '1']) {
  for (const milo of ['false', '1', 'true']) {
    test(`Node.js core uses only llhttp with UNDICI_NO_WASM_SIMD=${simd} and UNDICI_USE_MILO=${milo}`, async (t) => {
      const { stdout, stderr } = await execFileAsync(process.execPath, [join(__dirname, '../fixtures/core-bundle-parser.js')], {
        env: {
          ...process.env,
          UNDICI_NO_WASM_SIMD: simd,
          UNDICI_USE_MILO: milo
        },
        timeout: 30000
      })

      t.assert.strictEqual(stdout, '')
      t.assert.strictEqual(stderr, '')
    })
  }
}

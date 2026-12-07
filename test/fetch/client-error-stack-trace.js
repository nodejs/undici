'use strict'

const { test, after } = require('node:test')
const { sep, basename, join } = require('node:path')
const { mkdtemp, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const esbuild = require('esbuild')
const { fetch, setGlobalDispatcher, getGlobalDispatcher, Agent } = require('../..')

const execFileAsync = promisify(execFile)

const projectFolder = basename(join(__dirname, '..', '..'))
const { fetch: fetchIndex } = require('../../index-fetch')

const previousDispatcher = getGlobalDispatcher()
setGlobalDispatcher(new Agent({
  headersTimeout: 500,
  connectTimeout: 500
}))

after(() => {
  setGlobalDispatcher(previousDispatcher)
})

test('FETCH: request errors and prints trimmed stack trace', async (t) => {
  try {
    await fetch('http://a.com')
  } catch (error) {
    const stackLines = error.stack.split('\n')
    t.assert.ok(stackLines[0].includes('TypeError: fetch failed'))
    t.assert.ok(stackLines.some(line => line.includes(`lib${sep}web${sep}fetch${sep}index.js`)))
    t.assert.ok(stackLines.some(line => line.includes(`${projectFolder}${sep}index.js`)))
    t.assert.ok(stackLines.some(line => line.includes(__filename)))
  }
})

test('FETCH-index: request errors and prints trimmed stack trace', async (t) => {
  try {
    await fetchIndex('http://a.com')
  } catch (error) {
    const stackLines = error.stack.split('\n')
    t.assert.ok(stackLines[0].includes('TypeError: fetch failed'))
    t.assert.ok(stackLines.some(line => line.includes(`lib${sep}web${sep}fetch${sep}index.js`)))
    t.assert.ok(stackLines.some(line => line.includes(`${projectFolder}${sep}index-fetch.js`)))
    t.assert.ok(stackLines.some(line => line.includes(__filename)))
  }
})

test('FETCH-index bundled fallback preserves the caller stack trace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'undici-fetch-stack-'))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const outfile = join(dir, 'index-fetch.cjs')
  await esbuild.build({
    entryPoints: [join(__dirname, '..', '..', 'index-fetch.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    define: { __filename: 'undefined' },
    keepNames: true
  })

  const script = `
    const { fetch } = require(${JSON.stringify(outfile)})
    async function caller () {
      await fetch('http://127.0.0.1:1')
    }
    caller().catch((error) => {
      process.stdout.write(JSON.stringify({ stack: error.stack }))
    })
  `
  const { stdout } = await execFileAsync(process.execPath, ['-e', script])
  const { stack } = JSON.parse(stdout)

  t.assert.ok(stack.includes('TypeError: fetch failed'))
  t.assert.ok(stack.includes('caller ('), stack)
})

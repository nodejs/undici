'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')

// https://github.com/nodejs/undici/issues/4009
// Object.freeze(globalThis) is irreversible, and node:test runs each file in
// its own process, so this file sets values before freezing and checks that
// both setters still take effect afterwards.

const {
  Agent,
  fetch,
  getGlobalDispatcher,
  setGlobalDispatcher,
  getGlobalOrigin,
  setGlobalOrigin
} = require('..')

// Set before the freeze: these become read-only properties of globalThis.
const originalDispatcher = getGlobalDispatcher()
setGlobalOrigin('http://before.test')

Object.freeze(globalThis)

test('setGlobalDispatcher takes effect after globalThis is frozen', (t) => {
  t.plan(2)

  const agent = new Agent()
  t.after(() => setGlobalDispatcher(originalDispatcher))

  setGlobalDispatcher(agent)
  t.assert.strictEqual(getGlobalDispatcher(), agent)
  t.assert.notStrictEqual(getGlobalDispatcher(), originalDispatcher)
})

test('setGlobalOrigin takes effect after globalThis is frozen', async (t) => {
  t.plan(4)

  const server = createServer((req, res) => res.end(req.url)).listen(0)
  t.after(() => server.close())
  await once(server, 'listening')
  const origin = `http://localhost:${server.address().port}`

  setGlobalOrigin(origin)
  t.assert.strictEqual(getGlobalOrigin().href, `${origin}/`)

  // fetch() resolves relative URLs against the new global origin.
  const res = await fetch('/relative')
  t.assert.strictEqual(await res.text(), '/relative')

  setGlobalOrigin(undefined)
  t.assert.strictEqual(getGlobalOrigin(), undefined)

  t.assert.throws(() => setGlobalOrigin('ftp://example.com'), TypeError)
})

'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { fetch, setGlobalOrigin } = require('../..')

// https://github.com/nodejs/undici/issues/4740
// undici does not implement CORS, so the first request of a fetch() is always
// handled as "basic", whatever its origin. A redirect must not change that: a
// cross-origin redirect used to make the response "cors", "opaque" (status 0,
// empty body) or a network error, depending on the request mode.

async function listen (t, handler) {
  const server = createServer(handler).listen(0)
  t.after(() => server.close())
  await once(server, 'listening')
  return `http://localhost:${server.address().port}`
}

async function setup (t) {
  const respond = (other) => (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: `${other()}/target` })
      res.end()
      return
    }
    res.writeHead(200, { 'x-custom': 'yes' })
    res.end('body')
  }
  const a = await listen(t, respond(() => b))
  const b = await listen(t, respond(() => a))
  return { a, b }
}

for (const withGlobalOrigin of [false, true]) {
  for (const mode of ['cors', 'no-cors', 'same-origin']) {
    test(`a cross-origin redirect in "${mode}" mode is handled like the first request${withGlobalOrigin ? ' with a global origin' : ''}`, async (t) => {
      t.plan(8)

      const { a, b } = await setup(t)
      if (withGlobalOrigin) {
        setGlobalOrigin(a)
        t.after(() => setGlobalOrigin(undefined))
      }

      // Without a redirect, a request to the other origin is "basic".
      const direct = await fetch(`${b}/target`, { mode })
      t.assert.strictEqual(direct.type, 'basic')
      t.assert.strictEqual(direct.status, 200)
      t.assert.strictEqual(direct.headers.get('x-custom'), 'yes')
      t.assert.strictEqual(await direct.text(), 'body')

      // a redirects to b: the response must look the same.
      const redirected = await fetch(`${a}/redirect`, { mode })
      t.assert.strictEqual(redirected.type, 'basic')
      t.assert.strictEqual(redirected.status, 200)
      t.assert.strictEqual(redirected.headers.get('x-custom'), 'yes')
      t.assert.strictEqual(await redirected.text(), 'body')
    })
  }
}

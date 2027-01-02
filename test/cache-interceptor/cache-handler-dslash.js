'use strict'

const { tspl } = require('@matteo.collina/tspl')
const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { Agent, interceptors } = require('../..')
const MemoryCacheStore = require('../../lib/cache/memory-cache-store')

function makeServer (handler) {
  const s = createServer(handler); s.unref(); return s
}
async function listen (server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}

// RFC 9111 s4.4: a successful response to an unsafe request (DELETE/POST/PUT)
// must invalidate the request URI AND any URIs in Location/Content-Location.
//
// deleteLocationTargets calls getSameOriginPath(cacheKey, locationValue).
// When cacheKey.path starts with '//' the old code interpreted it as a
// protocol-relative URL, hijacked requestUrl to a different origin, and
// returned undefined so deleteCachedUri was never called for the Location target.
//
// The fix mirrors buildRequestUrl (redirect-handler.js) using
//   new URL(`${originUrl.origin}${rawPath}`)
// to keep the double-slash path on the original origin.
//
// Setup: cache a GET for /api/data, DELETE with a cross-host double-slash path
// whose response has Location: /api/data. The /api/data cache entry must be
// evicted. Without the fix it persists (stale).

test('cache-handler: getSameOriginPath invalidates Location target when DELETE path is cross-host double-slash', async (t) => {
  const { strictEqual } = tspl(t, { plan: 2 })

  let getDataCalls = 0
  const server = makeServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/data') {
      getDataCalls++
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'max-age=300' })
      return res.end('cached-data')
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { location: '/api/data' })
      return res.end('deleted')
    }
    res.writeHead(404); res.end()
  })

  const port = await listen(server)
  const origin = 'http://127.0.0.1:' + port
  // localhost != 127.0.0.1 as HTTP origins => triggers the protocol-relative bug
  const dslashPath = '//localhost:' + port + '/delete-target'

  const store = new MemoryCacheStore()
  const agent = new Agent().compose(interceptors.cache({ store }))

  const r1 = await agent.request({ origin, method: 'GET', path: '/api/data' })
  await r1.body.text()
  strictEqual(getDataCalls, 1, 'GET /api/data hits server on first request')

  const r2 = await agent.request({ origin, method: 'DELETE', path: dslashPath })
  await r2.body.text()
  // With fix: getSameOriginPath returns '/api/data', deleteCachedUri evicts entry
  // Without fix: returns undefined, stale entry persists

  const r3 = await agent.request({ origin, method: 'GET', path: '/api/data' })
  await r3.body.text()
  strictEqual(getDataCalls, 2, 'GET /api/data reaches server after Location-based invalidation')

  await agent.close(); server.close()
})

test('cache-handler: getSameOriginPath invalidates Content-Location target when DELETE path is cross-host double-slash', async (t) => {
  const { strictEqual } = tspl(t, { plan: 2 })

  let getCalls = 0
  const server = makeServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/resource') {
      getCalls++
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'max-age=300' })
      return res.end('resource-data')
    }
    if (req.method === 'DELETE') {
      res.writeHead(200, { 'content-location': '/api/resource' })
      return res.end('deleted')
    }
    res.writeHead(404); res.end()
  })

  const port = await listen(server)
  const origin = 'http://127.0.0.1:' + port
  const dslashPath = '//localhost:' + port + '/other-resource'

  const store = new MemoryCacheStore()
  const agent = new Agent().compose(interceptors.cache({ store }))

  const r1 = await agent.request({ origin, method: 'GET', path: '/api/resource' })
  await r1.body.text()
  strictEqual(getCalls, 1, 'GET /api/resource hits server on first request')

  const r2 = await agent.request({ origin, method: 'DELETE', path: dslashPath })
  await r2.body.text()

  const r3 = await agent.request({ origin, method: 'GET', path: '/api/resource' })
  await r3.body.text()
  strictEqual(getCalls, 2, 'GET /api/resource reaches server after Content-Location-based invalidation')

  await agent.close(); server.close()
})

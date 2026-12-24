'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { fetch, Agent } = require('../..')

test('fetch surfaces the elapsed headers timeout on the cause', async (t) => {
  const server = createServer(() => {}).listen(0)
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')

  const dispatcher = new Agent({ headersTimeout: 300 })
  t.after(() => dispatcher.destroy())

  await t.assert.rejects(fetch(`http://localhost:${server.address().port}`, { dispatcher }), (err) => {
    t.assert.ok(err instanceof TypeError)
    t.assert.strictEqual(err.message, 'fetch failed')
    t.assert.strictEqual(err.cause.code, 'UND_ERR_HEADERS_TIMEOUT')
    t.assert.strictEqual(err.cause.timeout, 300)
    return true
  })
})

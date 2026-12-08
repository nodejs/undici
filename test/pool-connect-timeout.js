'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const net = require('node:net')
const { once } = require('node:events')
const { fetch, Agent } = require('..')

// A server that accepts the TCP connection but never answers the TLS
// handshake keeps every request in its connect phase, where only the connect
// timeout can end it.
test('queued requests share the connect timeout of the failed protocol probe', { timeout: 20000 }, async (t) => {
  const sockets = []
  const server = net.createServer((socket) => { sockets.push(socket) })
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const connectTimeout = 1000
  const dispatcher = new Agent({ connect: { timeout: connectTimeout } })
  t.after(() => dispatcher.destroy())

  const url = `https://127.0.0.1:${server.address().port}/`
  const started = performance.now()

  const elapsed = await Promise.all([1, 2, 3, 4, 5, 6].map(async () => {
    await assert.rejects(fetch(url, { dispatcher }), (err) => err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT')
    return performance.now() - started
  }))

  // One connect timeout for all of them: they were queued behind a single
  // protocol probe, so none of them started a connect of its own.
  assert.ok(Math.max(...elapsed) < 2 * connectTimeout, `timeouts ran one after another: ${elapsed.map((ms) => `${ms.toFixed(0)}ms`).join(', ')}`)
})

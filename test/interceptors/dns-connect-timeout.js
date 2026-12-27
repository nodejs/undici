'use strict'

const assert = require('node:assert/strict')
const { once } = require('node:events')
const { readFileSync } = require('node:fs')
const { createServer: createHttpsServer } = require('node:https')
const { createServer } = require('node:net')
const { join } = require('node:path')
const { test } = require('node:test')
const { Agent, interceptors } = require('../..')

test('dns retries an Undici connect timeout on the other address family', { timeout: 10000 }, async t => {
  const sockets = new Set()
  const stalled = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  stalled.listen({ host: '::1', port: 0, ipv6Only: true })
  try {
    await once(stalled, 'listening')
  } catch (err) {
    if (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL') {
      t.skip('IPv6 loopback is unavailable')
      return
    }
    throw err
  }

  const fixture = filename => readFileSync(join(__dirname, '../fixtures', filename))
  const port = stalled.address().port
  let requests = 0
  const healthy = createHttpsServer({ key: fixture('key.pem'), cert: fixture('cert.pem') }, (_req, res) => {
    requests++
    res.end('healthy')
  })
  const agent = new Agent({ connect: { ca: fixture('ca.pem'), timeout: 500 } })
  t.after(async () => {
    await agent.destroy()
    for (const socket of sockets) socket.destroy()
    healthy.closeAllConnections()
    await Promise.all([
      new Promise(resolve => stalled.close(resolve)),
      new Promise(resolve => healthy.close(resolve))
    ])
  })
  healthy.listen(port, '127.0.0.1')
  await once(healthy, 'listening')

  const dispatcher = agent.compose(interceptors.dns({
    affinity: 6,
    lookup (_origin, _options, callback) {
      callback(null, [
        { address: '::1', family: 6, ttl: 10000 },
        { address: '127.0.0.1', family: 4, ttl: 10000 }
      ])
    }
  }))
  const { body } = await dispatcher.request({
    origin: `https://agent1:${port}`,
    // Keep this regression independent of the SNI fallback fix in PR #6016.
    servername: 'agent1',
    path: '/',
    method: 'GET'
  })
  assert.equal(await body.text(), 'healthy')
  assert.equal(requests, 1)
})

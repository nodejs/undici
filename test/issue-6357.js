'use strict'

const assert = require('node:assert')
const { once } = require('node:events')
const { createServer } = require('node:https')
const { test } = require('node:test')
const pem = require('@metcoder95/https-pem')

const { Agent, fetch, interceptors } = require('..')

test('Issue #6357 - DNS interceptor keeps TLS connections for hostnames sharing an IP', async (t) => {
  const handshakes = []
  const server = createServer(pem, (req, res) => {
    res.end(req.headers.host)
  })
  server.on('secureConnection', (socket) => handshakes.push(socket.servername))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const agent = new Agent({
    connections: 1,
    connect: { rejectUnauthorized: false }
  })
  t.after(async () => {
    await agent.close()
    server.close()
    await once(server, 'close')
  })

  const dispatcher = agent.compose(interceptors.dns({
    lookup: (_origin, _opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }])
  }))

  for (const hostname of ['a.test', 'b.test', 'a.test', 'b.test']) {
    const host = `${hostname}:${server.address().port}`
    const response = await fetch(`https://${host}/`, { dispatcher })
    assert.strictEqual(await response.text(), host)
  }

  assert.deepStrictEqual(handshakes, ['a.test', 'b.test'])
})

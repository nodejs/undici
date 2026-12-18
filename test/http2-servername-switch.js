'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const http2 = require('node:http2')
const pem = require('@metcoder95/https-pem')
const { Client } = require('..')

// On HTTP/2 the Client closes its session itself when the next request needs
// another TLS server name. The requests waiting at that moment were not
// refused by the peer, so the close must not use up their replay budget: a
// request queued behind two server name switches must still be sent.
test('h2: requests waiting through servername switches are not failed', async (t) => {
  const server = http2.createSecureServer(pem, (req, res) => {
    res.end(req.headers[':authority'])
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const client = new Client(`https://127.0.0.1:${server.address().port}`, {
    allowH2: true,
    connect: { rejectUnauthorized: false }
  })
  t.after(() => client.close())

  const hosts = ['a.test', 'b.test', 'a.test', 'b.test']
  const bodies = await Promise.all(hosts.map(async (host) => {
    const { body } = await client.request({ path: '/', method: 'GET', headers: { host } })
    return body.text()
  }))

  assert.deepStrictEqual(bodies, hosts)
})

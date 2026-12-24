'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const http2 = require('node:http2')
const { Client } = require('..')

const key = readFileSync(join(__dirname, 'fixtures', 'key.pem'), 'utf8')
const cert = readFileSync(join(__dirname, 'fixtures', 'cert.pem'), 'utf8')
const ca = readFileSync(join(__dirname, 'fixtures', 'ca.pem'), 'utf8')

test('switching servername does not use up the replay budget of queued requests', async (t) => {
  const server = http2.createSecureServer({ key, cert, allowHTTP1: true }, (req, res) => {
    const host = (req.headers[':authority'] ?? req.headers.host).split(':')[0]
    setTimeout(() => res.end(host), 50)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const client = new Client(`https://127.0.0.1:${server.address().port}`, {
    allowH2: true,
    connect: { ca, checkServerIdentity: () => undefined }
  })
  t.after(() => client.destroy())

  const request = (servername) =>
    client.request({
      path: '/',
      method: 'GET',
      servername,
      headers: { host: servername }
    }).then((res) => res.body.text())

  const bodies = await Promise.all([
    request('a.test'),
    request('b.test'),
    request('c.test')
  ])

  assert.deepStrictEqual(bodies, ['a.test', 'b.test', 'c.test'])
})

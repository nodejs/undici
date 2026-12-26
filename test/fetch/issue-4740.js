'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { fetch } = require('../..')
const { closeServerAsPromise } = require('../utils/node-http')

// A same-origin redirect to a URL with credentials is allowed in the default mode.
test('same-origin redirect to a URL with credentials is followed', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://user:pass@localhost:' + server.address().port + '/target' })
      res.end()
      return
    }
    res.end('ok')
  }).listen(0, '127.0.0.1')
  t.after(closeServerAsPromise(server))
  await once(server, 'listening')

  const url = `http://localhost:${server.address().port}/redirect`
  const res = await fetch(url)
  t.assert.strictEqual(await res.text(), 'ok')
  t.assert.strictEqual(res.status, 200)
})

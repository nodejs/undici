'use strict'

const { test, after } = require('node:test')
const { Client } = require('..')
const { createServer } = require('node:http')
const { once } = require('node:events')

test('handle a lot of headers', async (t) => {
  t.plan(3, { wait: true })

  const headers = {}
  for (let n = 0; n < 64; ++n) {
    headers[n] = String(n)
  }

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeHead(200, headers)
    res.end()
  })
  after(() => server.close())
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ifError(err)
    const headers2 = {}
    for (let n = 0; n < 64; ++n) {
      headers2[n] = data.headers[n]
    }
    t.assert.deepStrictEqual(headers2, headers)
    data.body
      .resume()
      .on('end', () => {
        t.assert.ok(true, 'pass')
      })
  })
})

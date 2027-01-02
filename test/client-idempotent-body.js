'use strict'

const { test, after } = require('node:test')
const { Client } = require('..')
const { createServer } = require('node:http')

test('idempotent retry', async (t) => {
  t.plan(11, { wait: true })

  const body = 'world'
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    let buf = ''
    req.on('data', data => {
      buf += data
    }).on('end', () => {
      t.assert.strictEqual(buf, body)
      res.end()
    })
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 2
    })
    after(() => client.close())

    const _err = new Error()

    for (let n = 0; n < 4; ++n) {
      client.stream({
        path: '/',
        method: 'PUT',
        idempotent: true,
        blocking: false,
        body
      }, () => {
        throw _err
      }, (err) => {
        t.assert.strictEqual(err, _err)
      })
    }
  })
})

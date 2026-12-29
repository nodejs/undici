'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { fetch, FormData } = require('../..')

// https://github.com/nodejs/undici/issues/4065
for (const [name, Implementation] of [['undici', FormData], ['global', globalThis.FormData]]) {
  for (const status of [307, 308]) {
    test(`multipart/form-data boundary is stable across a ${status} redirect (${name} FormData)`, async (t) => {
      const server = createServer((req, res) => {
        if (req.url === '/first') {
          res.writeHead(status, { Location: '/second' })
          res.end()
          return
        }

        res.setHeader('content-type', req.headers['content-type'])
        req.pipe(res)
      }).listen(0)

      t.after(() => server.close())
      await once(server, 'listening')

      const formData = new Implementation()
      formData.append('test', 'data')

      const response = await fetch(`http://localhost:${server.address().port}/first`, {
        method: 'POST',
        body: formData
      })

      assert.strictEqual((await response.formData()).get('test'), 'data')
    })
  }
}

'use strict'

const { test } = require('node:test')
const { Client } = require('..')
const { PassThrough } = require('node:stream')

test('connect-abort', async t => {
  t.plan(2, { wait: true })

  const client = new Client('http://localhost:1234', {
    connect: (_, cb) => {
      client.destroy()
      cb(null, new PassThrough({
        destroy (err, cb) {
          t.assert.strictEqual(err.name, 'ClientDestroyedError')
          cb(null)
        }
      }))
    }
  })

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.strictEqual(err.name, 'ClientDestroyedError')
  })
})

'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { Readable } = require('node:stream')
const { Response, Request } = require('../..')

// https://github.com/nodejs/undici/issues/6463
test('cancelling an unread Response body destroys the Node.js stream', async () => {
  const stream = Readable.from(['a', 'b'])
  await new Response(stream).body.cancel()
  assert.strictEqual(stream.destroyed, true)
})

test('cancelling an unread Request body destroys the Node.js stream', async () => {
  const stream = Readable.from(['a', 'b'])
  const request = new Request('http://example.com', {
    method: 'POST',
    body: stream,
    duplex: 'half'
  })
  await request.body.cancel()
  assert.strictEqual(stream.destroyed, true)
})

'use strict'

const { test } = require('node:test')
const { Readable } = require('node:stream')
const { Request, Response } = require('../..')

test('cancelling an unread body destroys its node stream', async (t) => {
  const responseStream = Readable.from(['a', 'b'])
  await new Response(responseStream).body.cancel()
  t.assert.strictEqual(responseStream.destroyed, true)

  const requestStream = Readable.from(['a', 'b'])
  const request = new Request('http://localhost', { method: 'POST', body: requestStream, duplex: 'half' })
  await request.body.cancel()
  t.assert.strictEqual(requestStream.destroyed, true)
})

test('cancelling a partly read body destroys its node stream', async (t) => {
  const stream = Readable.from(['a', 'b'])
  const reader = new Response(stream).body.getReader()
  await reader.read()
  await reader.cancel()
  t.assert.strictEqual(stream.destroyed, true)
})

test('cancelling an unread body with an error does not emit it on its node stream', async (t) => {
  const stream = Readable.from(['a', 'b'])
  stream.on('error', (error) => t.assert.fail(error))
  await new Response(stream).body.cancel(new Error('client disconnected'))
  t.assert.strictEqual(stream.destroyed, true)
})

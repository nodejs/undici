'use strict'

const { once } = require('node:events')
const { createServer } = require('node:net')
const { test } = require('node:test')
const { fetch, Agent } = require('../..')

// https://github.com/nodejs/undici/issues/6372
test('body rejects when onResponseError is called synchronously from onResponseEnd', async (t) => {
  t.plan(2)

  const server = createServer((socket) => {
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\nhello')
    })
  }).listen(0, '127.0.0.1')

  await once(server, 'listening')

  const error = new Error('failed at end')
  const dispatcher = new Agent().compose((dispatch) => (opts, handler) => dispatch(opts, {
    onRequestStart: (...args) => handler.onRequestStart(...args),
    onResponseStart: (...args) => handler.onResponseStart(...args),
    onResponseData: (...args) => handler.onResponseData(...args),
    onResponseError: (...args) => handler.onResponseError(...args),
    onResponseEnd: (controller) => handler.onResponseError(controller, error)
  }))

  t.after(async () => {
    await dispatcher.close()
    server.close()
  })

  const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { dispatcher })

  await t.assert.rejects(res.text(), (err) => {
    t.assert.strictEqual(err.cause, error)
    return err instanceof TypeError && err.message === 'terminated'
  })
})

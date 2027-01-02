'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { createHash } = require('node:crypto')
const { Agent, WebSocketStream } = require('../..')

// https://github.com/nodejs/undici/issues/6503
test('WebSocketStream accepts dispatcher and headers options', async (t) => {
  let requestHead

  const server = createServer((socket) => {
    socket.on('error', () => {})

    socket.once('data', (head) => {
      requestHead = String(head)

      const key = /sec-websocket-key: (.*)\r\n/i.exec(requestHead)[1]
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')

      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
        `Upgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)

      // Answer the client's close frame with a close frame of its own.
      socket.once('data', () => {
        socket.end(Buffer.from([0x88, 2, 0x03, 0xe8]))
      })
    })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  let dispatches = 0

  class TestAgent extends Agent {
    dispatch (options, handler) {
      dispatches++
      return super.dispatch(options, handler)
    }
  }

  const dispatcher = new TestAgent()
  t.after(() => dispatcher.close())

  const stream = new WebSocketStream(`ws://127.0.0.1:${server.address().port}/`, {
    dispatcher,
    headers: { 'x-undici-test': 'headers' }
  })

  await stream.opened
  stream.close()
  await stream.closed

  t.assert.ok(dispatches > 0, 'expected the custom dispatcher to be used')
  t.assert.match(requestHead, /\r\nx-undici-test: headers\r\n/i)
})

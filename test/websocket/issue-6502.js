'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { createHash } = require('node:crypto')
const { WebSocket } = require('../..')

// https://github.com/nodejs/undici/issues/6502
test('WebSocket echoes the reason in the close frame it sends in answer', async (t) => {
  let answered

  const server = createServer((socket) => {
    socket.on('error', () => {})

    socket.once('data', (head) => {
      const key = /sec-websocket-key: (.*)\r\n/i.exec(String(head))[1]
      const accept = createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64')

      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\n' +
        `Upgrade: websocket\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)

      // Close frame: code 1000, reason "bye"
      socket.write(Buffer.concat([Buffer.from([0x88, 5, 0x03, 0xe8]), Buffer.from('bye')]))

      socket.once('data', (frame) => {
        const length = frame[1] & 127
        const mask = frame.subarray(2, 6)
        const body = Buffer.from(frame.subarray(6, 6 + length).map((byte, i) => byte ^ mask[i % 4]))

        answered = {
          code: body.readUInt16BE(0),
          reason: body.subarray(2).toString()
        }

        socket.end()
      })
    })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/`)
  t.after(() => ws.close())

  await once(ws, 'close')

  t.assert.deepStrictEqual(answered, { code: 1000, reason: 'bye' })
})

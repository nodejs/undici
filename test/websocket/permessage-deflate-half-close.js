'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { WebSocket } = require('../..')

function frame (opcode, payload, compressed) {
  const first = 0x80 | (compressed ? 0x40 : 0) | opcode
  return Buffer.concat([Buffer.from([first, payload.length]), payload])
}

// https://github.com/nodejs/undici/issues/6409
test('a compressed message followed by a close frame and a half-close is delivered before the close', async (t) => {
  const server = createServer()
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n`)
    socket.once('data', () => {
      const deflated = zlib.deflateRawSync('done', { finishFlush: zlib.constants.Z_SYNC_FLUSH })
      socket.write(frame(1, deflated.subarray(0, deflated.length - 4), true))
      socket.end(frame(8, Buffer.from([0x03, 0xe8])))
    })
    socket.on('error', () => {})
  })
  server.listen(0)
  await once(server, 'listening')
  t.after(() => server.close())

  const events = []
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  ws.onopen = () => ws.send('bye')
  ws.onmessage = ({ data }) => events.push(`message ${data}`)
  ws.onerror = () => events.push('error')

  const [event] = await once(ws, 'close')
  events.push(`close ${event.code}`)

  t.assert.deepStrictEqual(events, ['message done', 'close 1000'])
})

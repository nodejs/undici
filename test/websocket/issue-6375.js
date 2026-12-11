'use strict'

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocket } = require('../..')
const { uid } = require('../../lib/web/websocket/constants')

function textFrame (payload) {
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
}

// https://github.com/nodejs/undici/issues/6375
test('no message event after the connection failed on a frame in the same chunk', async (t) => {
  const sockets = new Set()
  const server = createServer()

  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})

    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + uid)
      .digest('base64')

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )

    // Three text frames in one chunk; the second is not valid UTF-8, so the
    // client fails the connection while the third is still unparsed.
    setTimeout(() => {
      if (!socket.destroyed) {
        socket.write(Buffer.concat([
          textFrame(Buffer.from('m1')),
          textFrame(Buffer.from([0xff])),
          textFrame(Buffer.from('m2'))
        ]))
      }
    }, 50)
  })

  server.listen(0)
  await once(server, 'listening')

  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)
  const events = []

  ws.addEventListener('message', (event) => events.push(`message(${event.data}) readyState=${ws.readyState}`))
  ws.addEventListener('error', () => events.push('error'))
  ws.addEventListener('close', (event) => events.push(`close(${event.code})`))

  await once(ws, 'close')

  t.assert.deepStrictEqual(events, [
    'message(m1) readyState=1',
    'error',
    'close(1006)'
  ])
})

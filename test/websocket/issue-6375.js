'use strict'

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocket } = require('../..')
const { tspl } = require('@matteo.collina/tspl')

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function textFrame (payload) {
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
}

test('no message event is fired after the connection failed', async (t) => {
  const { deepStrictEqual, completed } = tspl(t, { plan: 1 })

  const sockets = new Set()
  const server = createServer()

  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})

    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + GUID)
      .digest('base64')

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )

    // Three text frames in one chunk. The second one is not valid UTF-8, so
    // the client fails the connection when it reads it. The third frame must
    // not be delivered as a message event after the error event.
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

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)

  const log = []
  ws.addEventListener('message', (event) => {
    log.push(`message(${event.data}) readyState=${ws.readyState}`)
  })
  ws.addEventListener('error', () => log.push('error'))
  await new Promise((resolve) => {
    ws.addEventListener('close', (event) => {
      log.push(`close(${event.code})`)
      resolve()
    })
  })

  deepStrictEqual(log, [
    'message(m1) readyState=1',
    'error',
    'close(1006)'
  ])

  await completed
})

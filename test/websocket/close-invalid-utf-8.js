'use strict'

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')
const { tspl } = require('@matteo.collina/tspl')

test('Receiving a close frame with invalid utf-8', async (t) => {
  const assert = tspl(t, { plan: 2 })

  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    ws.close(1000, Buffer.from([0xFF, 0xFE]))

    ws.on('close', (code) => {
      assert.equal(code, 1007)
    })
  })

  const events = []
  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  ws.addEventListener('close', (e) => {
    events.push({ type: 'close', code: e.code })
  })

  ws.addEventListener('error', () => {
    events.push({ type: 'error' })
  })

  t.after(() => {
    server.close()
    ws.close()
  })

  await once(ws, 'close')

  // An error event should be propagated immediately, then we should receive
  // a close event with a 1006 code. The code is 1006, and not 1007 (as we send
  // the server) because the connection is closed before the server responds.
  assert.deepStrictEqual(events, [
    { type: 'error' },
    { type: 'close', code: 1006 }
  ])

  await assert.completed
})

test('Does not fire message events after connection fails on invalid utf-8 frame', async (t) => {
  const assert = tspl(t, { plan: 1 })
  const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
  const textFrame = (payload) => Buffer.concat([Buffer.from([0x81, payload.length]), payload])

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
  ws.addEventListener('message', (event) => log.push(`message(${event.data}) readyState=${ws.readyState}`))
  ws.addEventListener('error', () => log.push('error'))

  await once(ws, 'close')
  log.push('close')

  assert.deepStrictEqual(log, [
    'message(m1) readyState=1',
    'error',
    'close'
  ])

  await assert.completed
})

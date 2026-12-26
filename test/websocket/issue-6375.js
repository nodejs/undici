'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { WebSocket } = require('../..')
const { tspl } = require('@matteo.collina/tspl')

test('invalid UTF-8 text frame does not deliver buffered frames that follow it', async (t) => {
  const { deepStrictEqual, equal, completed } = tspl(t, { plan: 3 })

  const server = createServer()
  server.listen(0)
  await once(server, 'listening')
  t.after(() => server.close())

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = require('node:crypto')
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )

    // FIN + TEXT, payload "m1"
    const m1 = Buffer.from([0x81, 0x02, 0x6d, 0x31])
    // FIN + TEXT, invalid UTF-8 payload
    const bad = Buffer.from([0x81, 0x02, 0xff, 0xfe])
    // FIN + TEXT, payload "m2"
    const m2 = Buffer.from([0x81, 0x02, 0x6d, 0x32])

    socket.write(Buffer.concat([m1, bad, m2]))
  })

  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  const events = []
  ws.addEventListener('message', (e) => {
    events.push({ type: 'message', data: e.data, readyState: ws.readyState })
  })
  ws.addEventListener('error', () => {
    events.push({ type: 'error' })
  })
  ws.addEventListener('close', (e) => {
    events.push({ type: 'close', code: e.code, reason: e.reason })
  })

  await once(ws, 'close')

  deepStrictEqual(events, [
    { type: 'message', data: 'm1', readyState: WebSocket.OPEN },
    { type: 'error' },
    { type: 'close', code: 1006, reason: '' }
  ])
  equal(events.some((e) => e.data === 'm2'), false)

  await completed
})

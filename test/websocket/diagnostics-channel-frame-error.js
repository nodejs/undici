'use strict'

const { test } = require('node:test')
const dc = require('node:diagnostics_channel')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { createHash } = require('node:crypto')
const { WebSocket } = require('../..')
const { uid } = require('../../lib/web/websocket/constants')

function createRawUpgradeServer (onSocket) {
  const server = createServer()
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = createHash('sha1').update(key + uid).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    onSocket(socket)
  })
  return server
}

test('diagnostics channel - undici:websocket:frameError on invalid opcode', async (t) => {
  const server = createRawUpgradeServer((socket) => {
    // FIN=1, opcode=0x3 (reserved non-control), length=0
    socket.write(Buffer.from([0x83, 0x00]))
  })

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const errors = []
  const onFrameError = (message) => {
    errors.push(message)
  }

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof Error)
  t.assert.match(errors[0].error.message, /Invalid opcode/)
})

test('diagnostics channel - undici:websocket:frameError on invalid UTF-8 text frame', async (t) => {
  const server = createRawUpgradeServer((socket) => {
    // FIN=1, opcode=0x1 (TEXT), length=2, invalid UTF-8 bytes 0xFF 0xFE
    socket.write(Buffer.from([0x81, 0x02, 0xff, 0xfe]))
  })

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const errors = []
  const onFrameError = (message) => {
    errors.push(message)
  }

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof Error)
})

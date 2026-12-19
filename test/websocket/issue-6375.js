'use strict'

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocket } = require('../..')
const { tspl } = require('@matteo.collina/tspl')

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function createTextFrame (payload) {
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
}

function createMaskedTextFrame (payload) {
  const mask = Buffer.from([0x01, 0x02, 0x03, 0x04])
  const masked = Buffer.from(payload)
  for (let i = 0; i < masked.length; i++) {
    masked[i] ^= mask[i & 3]
  }
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked])
}

function setupUpgradeServer (t, onSocket) {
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

    onSocket(socket)
  })

  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })

  return server
}

test('does not emit message events after connection fails in same chunk (#6375)', async (t) => {
  const assert = tspl(t, { plan: 1 })

  const server = setupUpgradeServer(t, (socket) => {
    setTimeout(() => {
      if (!socket.destroyed) {
        socket.write(Buffer.concat([
          createTextFrame(Buffer.from('m1')),
          createTextFrame(Buffer.from([0xff])),
          createTextFrame(Buffer.from('m2'))
        ]))
      }
    }, 50)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const log = []

  ws.addEventListener('message', (event) => {
    log.push(`message(${event.data}) readyState=${ws.readyState}`)
  })
  ws.addEventListener('error', () => {
    log.push(`error readyState=${ws.readyState}`)
  })

  const closePromise = new Promise((resolve) => {
    ws.addEventListener('close', (event) => {
      log.push(`close(${event.code})`)
      resolve()
    })
  })

  await closePromise

  assert.deepStrictEqual(log, [
    `message(m1) readyState=${WebSocket.OPEN}`,
    `error readyState=${WebSocket.CLOSING}`,
    'close(1006)'
  ])

  await assert.completed
})

test('stops parsing remaining invalid frames in the same chunk after failure (#6375)', async (t) => {
  const assert = tspl(t, { plan: 1 })

  const server = setupUpgradeServer(t, (socket) => {
    setTimeout(() => {
      if (!socket.destroyed) {
        socket.write(Buffer.concat([
          createTextFrame(Buffer.from([0xff])),
          createMaskedTextFrame(Buffer.from('after-fail'))
        ]))
      }
    }, 50)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const log = []

  ws.addEventListener('message', (event) => {
    log.push(`message(${event.data})`)
  })
  ws.addEventListener('error', () => {
    log.push('error')
  })

  const closePromise = new Promise((resolve) => {
    ws.addEventListener('close', (event) => {
      log.push(`close(${event.code})`)
      resolve()
    })
  })

  await closePromise

  assert.deepStrictEqual(log, [
    'error',
    'close(1006)'
  ])

  await assert.completed
})

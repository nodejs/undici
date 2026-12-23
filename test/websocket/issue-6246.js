'use strict'

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocket } = require('../..')

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function frame (opcode, fin, text) {
  const payload = Buffer.from(text)
  return Buffer.concat([
    Buffer.from([(fin ? 0x80 : 0x00) | opcode, payload.length]),
    payload
  ])
}

function textFrame (text) {
  return frame(0x01, true, text)
}

async function startWebSocketServer (t, frames) {
  const sockets = new Set()
  const server = createServer()

  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))

    const key = req.headers['sec-websocket-key']
    const accept = createHash('sha1').update(key + GUID).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )

    setTimeout(() => {
      if (!socket.destroyed) {
        socket.write(Buffer.concat(frames))
      }
    }, 50)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })

  return `ws://127.0.0.1:${server.address().port}`
}

test('each uncompressed message is dispatched in its own task', { timeout: 60000 }, async (t) => {
  t.plan(1)

  const url = await startWebSocketServer(t, [
    textFrame('m1'),
    textFrame('m2'),
    textFrame('m3')
  ])
  const ws = new WebSocket(url)
  t.after(() => ws.close())

  const log = []
  await new Promise((resolve) => {
    ws.addEventListener('message', (event) => {
      log.push(event.data)
      queueMicrotask(() => {
        log.push(`microtask(${event.data})`)
        if (event.data === 'm3') resolve()
      })
    })
  })

  t.assert.deepStrictEqual(log, [
    'm1', 'microtask(m1)',
    'm2', 'microtask(m2)',
    'm3', 'microtask(m3)'
  ])
})

test('fragmented uncompressed messages also yield a microtask checkpoint before the next message', { timeout: 60000 }, async (t) => {
  t.plan(1)

  const url = await startWebSocketServer(t, [
    frame(0x01, false, 'm1-'),
    frame(0x00, true, 'end'),
    textFrame('m2')
  ])
  const ws = new WebSocket(url)
  t.after(() => ws.close())

  const log = []
  await new Promise((resolve) => {
    ws.addEventListener('message', (event) => {
      log.push(event.data)
      queueMicrotask(() => {
        log.push(`microtask(${event.data})`)
        if (event.data === 'm2') resolve()
      })
    })
  })

  t.assert.deepStrictEqual(log, [
    'm1-end', 'microtask(m1-end)',
    'm2', 'microtask(m2)'
  ])
})

test('an awaited continuation from one message runs before the next message', { timeout: 60000 }, async (t) => {
  t.plan(1)

  const url = await startWebSocketServer(t, [
    textFrame('first'),
    textFrame('second')
  ])
  const ws = new WebSocket(url)
  t.after(() => ws.close())

  let ready = false
  const seenBySecond = new Promise((resolve) => {
    ws.addEventListener('message', async (event) => {
      if (event.data === 'first') {
        await null
        ready = true
      } else {
        resolve(ready)
      }
    })
  })

  t.assert.strictEqual(await seenBySecond, true)
})

'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')

const { WebSocket } = require('../..')

function startWsServer () {
  const received = []
  const sockets = new Set()
  const server = createServer()

  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => sockets.delete(socket))

    const key = req.headers['sec-websocket-key']
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')

    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )

    let buf = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f
        const masked = (buf[1] & 0x80) !== 0
        const len = buf[1] & 0x7f
        if (len >= 126) break
        const headerLen = 2 + (masked ? 4 : 0)
        if (buf.length < headerLen + len) break
        const payload = Buffer.from(buf.subarray(headerLen, headerLen + len))
        if (masked) {
          const mask = buf.subarray(2, 6)
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
        }
        buf = buf.subarray(headerLen + len)
        if (opcode === 8) {
          socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8]))
          socket.end()
        } else {
          received.push(`${opcode}:${payload.toString('utf8')}`)
        }
      }
    })
  })

  return {
    server,
    received,
    cleanup () {
      for (const s of sockets) s.destroy()
      server.closeAllConnections?.()
      server.close()
    }
  }
}

// https://github.com/nodejs/undici/issues/6364
test('ws.send(erroredBlob) fails the connection instead of crashing or deadlocking SendQueue', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-blob-'))
  const file = path.join(dir, 'payload.bin')
  fs.writeFileSync(file, 'hello-blob')

  const { server, received, cleanup } = startWsServer()
  t.after(() => {
    cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const events = []
  ws.addEventListener('error', () => events.push('error'))
  ws.addEventListener('close', (e) => events.push(`close:${e.code}:${e.wasClean}`))
  await once(ws, 'open')

  const blob = await fs.openAsBlob(file)

  ws.send('before')
  while (!received.includes('1:before')) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }

  // Mutating the file invalidates the file-backed Blob so blob.arrayBuffer() rejects
  fs.appendFileSync(file, '-modified')

  ws.send(blob)
  ws.send('after')

  await once(ws, 'close')

  assert.strictEqual(ws.readyState, WebSocket.CLOSED)
  assert.deepStrictEqual(events, ['error', 'close:1006:false'])
  assert.deepStrictEqual(received, ['1:before'])
})

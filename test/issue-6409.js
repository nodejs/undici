'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { WebSocket, WebSocketStream } = require('..')

// https://github.com/nodejs/undici/issues/6409

function frame (opcode, payload, compressed) {
  const len = payload.length
  const first = 0x80 | (compressed ? 0x40 : 0) | opcode
  const head = len < 126 ? Buffer.from([first, len]) : Buffer.from([first, 126, len >> 8, len & 255])
  return Buffer.concat([head, payload])
}

function compressedPayload (message) {
  const deflated = zlib.deflateRawSync(message, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
  return deflated.subarray(0, deflated.length - 4)
}

async function withServer (onClientMessage, fn) {
  const server = createServer()
  server.on('upgrade', (req, socket) => {
    const accept = crypto.createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Extensions: permessage-deflate\r\n\r\n`
    )
    socket.once('data', () => onClientMessage(socket))
    socket.on('error', () => {})
  })
  server.listen(0)
  await once(server, 'listening')
  try {
    await fn(server.address().port)
  } finally {
    server.close()
  }
}

function sendCompressedThenClose (socket, messages, { split }) {
  const close = frame(8, Buffer.from([0x03, 0xe8]))
  const frames = messages.map((message) => frame(1, compressedPayload(message), true))
  if (!split) {
    socket.end(Buffer.concat([...frames, close]))
    return
  }

  // Force the close frame onto a later read than the compressed message, so the
  // parser has to finish an in-flight inflate before the queued close bytes.
  for (const item of frames) {
    socket.write(item)
  }
  setImmediate(() => socket.end(close))
}

async function websocketOutcome (port) {
  return await new Promise((resolve) => {
    const received = []
    const ws = new WebSocket(`ws://127.0.0.1:${port}`)
    ws.onopen = () => ws.send('bye')
    ws.onmessage = (event) => { received.push(event.data) }
    ws.onclose = (event) => resolve({ code: event.code, received })
  })
}

async function streamOutcome (port) {
  const wss = new WebSocketStream(`ws://127.0.0.1:${port}`)
  const { readable, writable } = await wss.opened
  const writer = writable.getWriter()
  await writer.write('bye')
  const reader = readable.getReader()
  const received = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received.push(typeof value === 'string' ? value : Buffer.from(value).toString())
    }
  } catch {
    // An unclean close rejects the readable stream.
  }

  try {
    const info = await wss.closed
    return { code: info.closeCode, received }
  } catch (err) {
    return { code: err.closeCode, received }
  }
}

async function collect (runs, open) {
  const outcomes = {}
  for (let i = 0; i < runs; i++) {
    const outcome = await open()
    const key = `${outcome.code} ${outcome.received.join('|') || 'without the message'}`
    outcomes[key] = (outcomes[key] ?? 0) + 1
  }
  return outcomes
}

test('compressed message before close and half-close is delivered to WebSocket', { timeout: 60000 }, async (t) => {
  const runs = 50
  await withServer((socket) => {
    sendCompressedThenClose(socket, ['done'], { split: false })
  }, async (port) => {
    const outcomes = await collect(runs, () => websocketOutcome(port))
    t.assert.deepStrictEqual(outcomes, { '1000 done': runs })
  })
})

test('compressed message and a later close frame are delivered to WebSocket', { timeout: 60000 }, async (t) => {
  const runs = 25
  await withServer((socket) => {
    sendCompressedThenClose(socket, ['done'], { split: true })
  }, async (port) => {
    const outcomes = await collect(runs, () => websocketOutcome(port))
    t.assert.deepStrictEqual(outcomes, { '1000 done': runs })
  })
})

test('compressed messages before close and half-close are delivered to WebSocketStream', { timeout: 60000 }, async (t) => {
  const runs = 25
  await withServer((socket) => {
    sendCompressedThenClose(socket, ['one', 'two'], { split: false })
  }, async (port) => {
    const outcomes = await collect(runs, () => streamOutcome(port))
    t.assert.deepStrictEqual(outcomes, { '1000 one|two': runs })
  })
})

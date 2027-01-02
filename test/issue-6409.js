'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const crypto = require('node:crypto')
const zlib = require('node:zlib')
const { WebSocket, WebSocketStream, Agent, buildConnector, getGlobalDispatcher, setGlobalDispatcher } = require('..')
const { ByteParser } = require('../lib/web/websocket/receiver')
const { PerMessageDeflate } = require('../lib/web/websocket/permessage-deflate')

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

const closeFrame = frame(8, Buffer.from([0x03, 0xe8]))
const invalidUtf8 = Buffer.from([0xff, 0xfe])
// A deflate block with the reserved block type 0b11.
const invalidDeflate = Buffer.from([0x07, 0x00, 0x00])

async function withServer (t, onClientMessage, fn) {
  const server = createServer()
  const sockets = new Set()
  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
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
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })
  server.listen(0)
  await once(server, 'listening')
  await fn(server.address().port)
}

function sendCompressedThenClose (socket, messages) {
  const frames = messages.map((message) => frame(1, compressedPayload(message), true))
  socket.end(Buffer.concat([...frames, closeFrame]))
}

async function websocketOutcome (port, options) {
  return await new Promise((resolve) => {
    const received = []
    let errored = false
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, options)
    ws.onopen = () => ws.send('bye')
    ws.onmessage = (event) => { received.push(event.data) }
    ws.onerror = () => { errored = true }
    ws.onclose = (event) => resolve({ code: event.code, wasClean: event.wasClean, errored, received })
  })
}

async function streamOutcome (port) {
  const wss = new WebSocketStream(`ws://127.0.0.1:${port}`)
  const closed = wss.closed.then(
    (info) => ({ code: info.closeCode, wasClean: true }),
    (err) => ({ code: err.closeCode, wasClean: false })
  )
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

  return { ...await closed, received }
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
  await withServer(t, (socket) => {
    sendCompressedThenClose(socket, ['done'])
  }, async (port) => {
    const outcomes = await collect(runs, () => websocketOutcome(port))
    t.assert.deepStrictEqual(outcomes, { '1000 done': runs })
  })
})

// Holds the inflate result until the client socket has closed, so the close
// frame is still unparsed when the socket close is handled.
function holdInflateUntilSocketCloses (t, webSocket) {
  const inflating = Promise.withResolvers()
  const socketClosed = Promise.withResolvers()

  const decompress = PerMessageDeflate.prototype.decompress
  t.mock.method(PerMessageDeflate.prototype, 'decompress', function (chunk, fin, callback) {
    inflating.resolve()
    decompress.call(this, chunk, fin, (...args) => {
      socketClosed.promise.then(() => setImmediate(() => callback(...args)))
    })
  })

  const connect = buildConnector({})
  const dispatcher = new Agent({
    webSocket,
    connect (options, callback) {
      connect(options, (err, socket) => {
        socket?.once('close', () => socketClosed.resolve())
        callback(err, socket)
      })
    }
  })
  t.after(() => dispatcher.close())

  return { inflating: inflating.promise, dispatcher }
}

test('a close frame queued behind an in-flight inflate is parsed before the socket close', { timeout: 10000 }, async (t) => {
  const message = frame(1, compressedPayload('done'), true)
  const { inflating, dispatcher } = holdInflateUntilSocketCloses(t)

  const queuedLengths = []
  const write = ByteParser.prototype.write
  t.mock.method(ByteParser.prototype, 'write', function (chunk, ...args) {
    const result = write.call(this, chunk, ...args)
    queuedLengths.push(this.writableLength)
    return result
  })

  await withServer(t, async (socket) => {
    socket.write(message)
    await inflating
    socket.end(closeFrame)
  }, async (port) => {
    const outcome = await websocketOutcome(port, { dispatcher })

    t.assert.deepStrictEqual(queuedLengths, [message.length, message.length + closeFrame.length])
    t.assert.deepStrictEqual(outcome, { code: 1000, wasClean: true, errored: false, received: ['done'] })
  })
})

test('compressed messages before close and half-close are delivered to WebSocketStream', { timeout: 60000 }, async (t) => {
  const runs = 25
  await withServer(t, (socket) => {
    sendCompressedThenClose(socket, ['one', 'two'])
  }, async (port) => {
    const outcomes = await collect(runs, () => streamOutcome(port))
    t.assert.deepStrictEqual(outcomes, { '1000 one|two': runs })
  })
})

for (const trigger of ['compressed', 'uncompressed']) {
  test(`closing from onmessage for the ${trigger} message while the socket close is deferred still ends cleanly`, { timeout: 10000 }, async (t) => {
    const { dispatcher } = holdInflateUntilSocketCloses(t)
    await withServer(t, (socket) => {
      socket.end(Buffer.concat([
        frame(1, compressedPayload('compressed'), true),
        frame(1, Buffer.from('uncompressed')),
        closeFrame
      ]))
    }, async (port) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { dispatcher })
      ws.onopen = () => ws.send('bye')
      ws.onmessage = (event) => {
        if (event.data === trigger) ws.close(1000)
      }
      const [event] = await once(ws, 'close')
      t.assert.strictEqual(event.code, 1000)
      t.assert.strictEqual(event.wasClean, true)
    })
  })
}

// A non-final compressed text fragment: RSV1 and opcode 0x1 without FIN.
const fragmentPayload = compressedPayload('ok')
const firstFragment = Buffer.concat([Buffer.from([0x41, fragmentPayload.length]), fragmentPayload])

const failures = [
  {
    name: 'invalid UTF-8 in a compressed message',
    frames: [frame(1, compressedPayload(invalidUtf8), true)],
    received: []
  },
  {
    name: 'invalid UTF-8 in an uncompressed message behind a compressed one',
    frames: [frame(1, compressedPayload('ok'), true), frame(1, invalidUtf8)],
    received: ['ok']
  },
  {
    name: 'an inflate error',
    frames: [frame(1, invalidDeflate, true)],
    received: []
  },
  {
    name: 'an invalid opcode behind a compressed message',
    frames: [frame(1, compressedPayload('ok'), true), Buffer.from([0x83, 0x00])],
    received: ['ok']
  },
  {
    name: 'a masked frame behind a compressed message',
    frames: [frame(1, compressedPayload('ok'), true), Buffer.from([0x81, 0x80])],
    received: ['ok']
  },
  {
    name: 'too many compressed fragments',
    frames: [firstFragment, frame(0, Buffer.alloc(0))],
    webSocket: { maxFragments: 1 },
    received: []
  },
  {
    name: 'an invalid opcode after a non-final compressed fragment',
    frames: [firstFragment, Buffer.from([0x83, 0x00])],
    received: []
  }
]

// The failure is sent in one chunk and the close frame is queued in a second
// chunk while inflate is held. The socket closes before inflate finishes.
for (const failure of failures) {
  const data = Buffer.concat(failure.frames)
  const label = `${failure.name} followed by a queued close frame`

  const send = (inflating) => async (socket) => {
    socket.write(data)
    await inflating
    socket.end(closeFrame)
  }

  test(`WebSocket fails on ${label}`, { timeout: 10000 }, async (t) => {
    const { inflating, dispatcher } = holdInflateUntilSocketCloses(t, failure.webSocket)
    await withServer(t, send(inflating), async (port) => {
      t.assert.deepStrictEqual(await websocketOutcome(port, { dispatcher }), {
        code: 1006,
        wasClean: false,
        errored: true,
        received: failure.received
      })
    })
  })

  test(`WebSocketStream fails on ${label}`, { timeout: 10000 }, async (t) => {
    // WebSocketStream has no dispatcher option and uses the global one.
    const previous = getGlobalDispatcher()
    const { inflating, dispatcher } = holdInflateUntilSocketCloses(t, failure.webSocket)
    setGlobalDispatcher(dispatcher)
    t.after(() => setGlobalDispatcher(previous))
    await withServer(t, send(inflating), async (port) => {
      const { code, wasClean } = await streamOutcome(port)
      t.assert.deepStrictEqual({ code, wasClean }, { code: 1006, wasClean: false })
    })
  })
}

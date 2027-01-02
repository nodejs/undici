'use strict'

const { test } = require('node:test')
const dc = require('node:diagnostics_channel')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { createHash } = require('node:crypto')
const { WebSocketServer } = require('ws')
const { WebSocket, WebSocketStream } = require('../..')
const { ping } = require('../../lib/web/websocket/websocket')
const { opcodes, uid } = require('../../lib/web/websocket/constants')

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

test('diagnostics channel - frameSent and frameReceived for text, binary, queued blob, large, and control frames', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: isBinary })
    })
    ws.on('ping', (data) => {
      ws.pong(data)
    })
  })

  const sentFrames = []
  const receivedFrames = []

  const onFrameSent = (message) => {
    sentFrames.push(message)
  }
  const onFrameReceived = (message) => {
    receivedFrames.push(message)
  }

  dc.channel('undici:websocket:frameSent').subscribe(onFrameSent)
  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameSent').unsubscribe(onFrameSent)
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  ws.binaryType = 'arraybuffer'
  await once(ws, 'open')

  const mediumPayload = 'm'.repeat(200)
  const largePayload = Buffer.alloc(70000, 0x61)

  const expectedCount = 6
  let receivedCount = 0
  const allMessagesReceived = new Promise((resolve) => {
    ws.addEventListener('message', () => {
      receivedCount++
      if (receivedCount === expectedCount) {
        resolve()
      }
    })
  })

  // Direct fast-path text + binary
  ws.send('hello')
  ws.send(new Uint8Array([1, 2, 3, 4]))
  // Queued Blob followed by queued text and queued large binary to exercise SendQueue.#run()
  ws.send(new Blob([new Uint8Array([5, 6, 7])]))
  ws.send(mediumPayload)
  ws.send(largePayload)
  ws.send(new ArrayBuffer(3))

  await allMessagesReceived

  // Ping / Pong control frames
  const pongPromise = new Promise((resolve) => {
    const onPong = () => {
      dc.channel('undici:websocket:pong').unsubscribe(onPong)
      resolve()
    }
    dc.channel('undici:websocket:pong').subscribe(onPong)
  })
  ping(ws, Buffer.from('ping-body'))
  await pongPromise

  ws.close(1000, 'bye')
  await once(ws, 'close')

  const dataSent = sentFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.BINARY)
  t.assert.strictEqual(dataSent.length, 6)
  for (const frame of dataSent) {
    t.assert.strictEqual(frame.websocket, ws)
    t.assert.ok(Buffer.isBuffer(frame.payloadData))
  }

  t.assert.strictEqual(dataSent[0].opcode, opcodes.TEXT)
  t.assert.strictEqual(dataSent[0].payloadData.toString('utf8'), 'hello')

  t.assert.strictEqual(dataSent[1].opcode, opcodes.BINARY)
  t.assert.deepStrictEqual(dataSent[1].payloadData, Buffer.from([1, 2, 3, 4]))

  // Verify strict send order across queued Blob + queued text + queued >65535B binary
  t.assert.strictEqual(dataSent[2].opcode, opcodes.BINARY)
  t.assert.deepStrictEqual(dataSent[2].payloadData, Buffer.from([5, 6, 7]))

  t.assert.strictEqual(dataSent[3].opcode, opcodes.TEXT)
  t.assert.strictEqual(dataSent[3].payloadData.toString('utf8'), mediumPayload)

  t.assert.strictEqual(dataSent[4].opcode, opcodes.BINARY)
  t.assert.deepStrictEqual(dataSent[4].payloadData, largePayload)

  t.assert.strictEqual(dataSent[5].opcode, opcodes.BINARY)
  t.assert.strictEqual(dataSent[5].payloadData.length, 3)

  const sentPing = sentFrames.find((f) => f.opcode === opcodes.PING)
  t.assert.ok(sentPing)
  t.assert.strictEqual(sentPing.payloadData.toString('utf8'), 'ping-body')

  const sentClose = sentFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(sentClose)
  t.assert.strictEqual(sentClose.websocket, ws)
  t.assert.deepStrictEqual(
    sentClose.payloadData,
    Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('bye')])
  )

  const dataReceived = receivedFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.BINARY)
  t.assert.strictEqual(dataReceived.length, 6)
  t.assert.strictEqual(dataReceived[0].payloadData.toString('utf8'), 'hello')
  t.assert.deepStrictEqual(dataReceived[1].payloadData, Buffer.from([1, 2, 3, 4]))
  t.assert.deepStrictEqual(dataReceived[2].payloadData, Buffer.from([5, 6, 7]))
  t.assert.strictEqual(dataReceived[3].payloadData.toString('utf8'), mediumPayload)
  t.assert.deepStrictEqual(dataReceived[4].payloadData, largePayload)
  t.assert.strictEqual(dataReceived[5].payloadData.length, 3)

  const receivedPong = receivedFrames.find((f) => f.opcode === opcodes.PONG)
  t.assert.ok(receivedPong)
  t.assert.strictEqual(receivedPong.payloadData.toString('utf8'), 'ping-body')

  const receivedClose = receivedFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(receivedClose)
  t.assert.strictEqual(receivedClose.websocket, ws)
  t.assert.strictEqual(receivedClose.payloadData.readUInt16BE(0), 1000)
})

test('diagnostics channel - frameReceived decompresses permessage-deflate payload', async (t) => {
  const server = new WebSocketServer({
    port: 0,
    perMessageDeflate: true
  })
  const { port } = server.address()

  const payload = 'compressed-message-'.repeat(20)
  server.on('connection', (ws) => {
    ws.send(payload, { compress: true })
  })

  const receivedFrames = []
  const onFrameReceived = (message) => {
    receivedFrames.push(message)
  }

  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  const [msgEvent] = await once(ws, 'message')
  t.assert.strictEqual(msgEvent.data, payload)

  ws.close()
  await once(ws, 'close')

  const textFrame = receivedFrames.find((f) => f.opcode === opcodes.TEXT)
  t.assert.ok(textFrame)
  t.assert.strictEqual(textFrame.websocket, ws)
  t.assert.strictEqual(textFrame.payloadData.toString('utf8'), payload)
})

test('diagnostics channel - server-initiated ping and close publish frameReceived and frameSent', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    let pongCount = 0
    ws.on('pong', () => {
      pongCount++
      if (pongCount === 1) {
        ws.ping()
      } else if (pongCount === 2) {
        ws.close(1000, 'server-bye')
      }
    })
    ws.ping('server-ping')
  })

  const sentFrames = []
  const receivedFrames = []
  const onFrameSent = (message) => sentFrames.push(message)
  const onFrameReceived = (message) => receivedFrames.push(message)

  dc.channel('undici:websocket:frameSent').subscribe(onFrameSent)
  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameSent').unsubscribe(onFrameSent)
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  await once(ws, 'close')

  const receivedPings = receivedFrames.filter((f) => f.opcode === opcodes.PING)
  t.assert.strictEqual(receivedPings.length, 2)
  t.assert.strictEqual(receivedPings[0].websocket, ws)
  t.assert.strictEqual(receivedPings[0].payloadData.toString('utf8'), 'server-ping')
  t.assert.strictEqual(receivedPings[1].websocket, ws)
  t.assert.strictEqual(receivedPings[1].payloadData.length, 0)

  const sentPongs = sentFrames.filter((f) => f.opcode === opcodes.PONG)
  t.assert.strictEqual(sentPongs.length, 2)
  t.assert.strictEqual(sentPongs[0].websocket, ws)
  t.assert.strictEqual(sentPongs[0].payloadData.toString('utf8'), 'server-ping')
  t.assert.strictEqual(sentPongs[1].websocket, ws)
  t.assert.strictEqual(sentPongs[1].payloadData.length, 0)

  const receivedClose = receivedFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(receivedClose)
  t.assert.strictEqual(receivedClose.websocket, ws)
  t.assert.deepStrictEqual(
    receivedClose.payloadData,
    Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('server-bye')])
  )

  const sentClose = sentFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(sentClose)
  t.assert.strictEqual(sentClose.websocket, ws)
  t.assert.deepStrictEqual(sentClose.payloadData, Buffer.from([0x03, 0xe8]))
})

test('diagnostics channel - server-initiated empty close frame echoes empty close frameSent', async (t) => {
  const server = createRawUpgradeServer((socket) => {
    // FIN=1, opcode=CLOSE (0x8), length=0
    socket.end(Buffer.from([0x88, 0x00]))
  })

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const sentFrames = []
  const receivedFrames = []
  const onFrameSent = (message) => sentFrames.push(message)
  const onFrameReceived = (message) => receivedFrames.push(message)

  dc.channel('undici:websocket:frameSent').subscribe(onFrameSent)
  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameSent').unsubscribe(onFrameSent)
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  await once(ws, 'close')

  const receivedClose = receivedFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(receivedClose)
  t.assert.strictEqual(receivedClose.websocket, ws)
  t.assert.strictEqual(receivedClose.payloadData.length, 0)

  const sentClose = sentFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(sentClose)
  t.assert.strictEqual(sentClose.websocket, ws)
  t.assert.strictEqual(sentClose.payloadData.length, 0)
})

test('diagnostics channel - empty payloads for text, binary, blob, ping, and close', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: isBinary })
    })
    ws.on('ping', (data) => {
      ws.pong(data)
    })
  })

  const sentFrames = []
  const onFrameSent = (message) => sentFrames.push(message)

  dc.channel('undici:websocket:frameSent').subscribe(onFrameSent)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameSent').unsubscribe(onFrameSent)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  await once(ws, 'open')

  let receivedCount = 0
  const allEchoed = new Promise((resolve) => {
    ws.addEventListener('message', () => {
      if (++receivedCount === 3) resolve()
    })
  })

  ws.send('')
  ws.send(new Uint8Array(0))
  ws.send(new Blob([]))

  await allEchoed

  const pongPromise = new Promise((resolve) => {
    const onPong = () => {
      dc.channel('undici:websocket:pong').unsubscribe(onPong)
      resolve()
    }
    dc.channel('undici:websocket:pong').subscribe(onPong)
  })
  ping(ws)
  await pongPromise

  ws.close()
  await once(ws, 'close')

  const dataSent = sentFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.BINARY)
  t.assert.strictEqual(dataSent.length, 3)
  t.assert.strictEqual(dataSent[0].opcode, opcodes.TEXT)
  t.assert.strictEqual(dataSent[1].opcode, opcodes.BINARY)
  t.assert.strictEqual(dataSent[2].opcode, opcodes.BINARY)

  const sentPing = sentFrames.find((f) => f.opcode === opcodes.PING)
  const sentClose = sentFrames.find((f) => f.opcode === opcodes.CLOSE)
  t.assert.ok(sentPing)
  t.assert.ok(sentClose)

  for (const frame of [...dataSent, sentPing, sentClose]) {
    t.assert.strictEqual(frame.websocket, ws)
    t.assert.ok(Buffer.isBuffer(frame.payloadData))
    t.assert.strictEqual(frame.payloadData.length, 0)
  }
})

test('diagnostics channel - fragmented uncompressed frames publish per-frame frameReceived', async (t) => {
  const server = createRawUpgradeServer((socket) => {
    // Fragment 1: FIN=0, opcode=TEXT, "Hel"
    socket.write(Buffer.from([0x01, 0x03, 0x48, 0x65, 0x6c]))
    // Fragment 2: FIN=0, opcode=CONTINUATION, "lo "
    socket.write(Buffer.from([0x00, 0x03, 0x6c, 0x6f, 0x20]))
    // Fragment 3: FIN=1, opcode=CONTINUATION, "World"
    socket.write(Buffer.from([0x80, 0x05, 0x57, 0x6f, 0x72, 0x6c, 0x64]))
    socket.once('data', () => {
      socket.end(Buffer.from([0x88, 0x00]))
    })
  })

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const receivedFrames = []
  const onFrameReceived = (message) => receivedFrames.push(message)

  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  const [msgEvent] = await once(ws, 'message')
  t.assert.strictEqual(msgEvent.data, 'Hello World')

  ws.close()
  await once(ws, 'close')

  const dataFrames = receivedFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.CONTINUATION)
  t.assert.strictEqual(dataFrames.length, 3)
  t.assert.deepStrictEqual(
    dataFrames.map((f) => f.opcode),
    [opcodes.TEXT, opcodes.CONTINUATION, opcodes.CONTINUATION]
  )
  t.assert.deepStrictEqual(
    dataFrames.map((f) => f.payloadData.toString('utf8')),
    ['Hel', 'lo ', 'World']
  )
  for (const frame of dataFrames) {
    t.assert.strictEqual(frame.websocket, ws)
  }
})

test('diagnostics channel - fragmented permessage-deflate frames publish decompressed frameReceived', async (t) => {
  const server = new WebSocketServer({
    port: 0,
    perMessageDeflate: { threshold: 0 }
  })
  const { port } = server.address()

  const part1 = 'compressed-part-one-'.repeat(5)
  const part2 = 'compressed-part-two-'.repeat(5)
  server.on('connection', (ws) => {
    ws.send(part1, { fin: false, compress: true })
    ws.send(part2, { fin: true, compress: true })
  })

  const receivedFrames = []
  const onFrameReceived = (message) => receivedFrames.push(message)

  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  const [msgEvent] = await once(ws, 'message')
  t.assert.strictEqual(msgEvent.data, part1 + part2)

  ws.close()
  await once(ws, 'close')

  const dataFrames = receivedFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.CONTINUATION)
  t.assert.strictEqual(dataFrames.length, 2)
  t.assert.deepStrictEqual(
    dataFrames.map((f) => f.opcode),
    [opcodes.TEXT, opcodes.CONTINUATION]
  )
  t.assert.strictEqual(
    Buffer.concat(dataFrames.map((f) => f.payloadData)).toString('utf8'),
    part1 + part2
  )
})

test('diagnostics channel - frameSent preserves unmasked text payload and handles typed array slices and DataView', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  const serverReceived = []
  server.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      serverReceived.push({ data: Buffer.from(data), isBinary })
      ws.send(data, { binary: isBinary })
    })
  })

  const sentFrames = []
  const receivedFrames = []
  const onFrameSent = (message) => {
    sentFrames.push(message)
  }
  const onFrameReceived = (message) => {
    receivedFrames.push(message)
  }

  dc.channel('undici:websocket:frameSent').subscribe(onFrameSent)
  dc.channel('undici:websocket:frameReceived').subscribe(onFrameReceived)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:frameSent').unsubscribe(onFrameSent)
    dc.channel('undici:websocket:frameReceived').unsubscribe(onFrameReceived)
  })

  const ws = new WebSocket(`ws://localhost:${port}`)
  ws.binaryType = 'arraybuffer'
  await once(ws, 'open')

  const clientReceived = []
  const done = new Promise((resolve) => {
    ws.addEventListener('message', (event) => {
      clientReceived.push(event.data)
      if (clientReceived.length === 5) resolve()
    })
  })

  const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])
  const slice = backing.subarray(2, 6)
  const view = new DataView(backing.buffer, 3, 4)
  const directBuffer = Buffer.from([9, 8, 7])
  const directArrayBuffer = new Uint8Array([10, 11, 12]).buffer

  ws.send('unmasked-text')
  ws.send(slice)
  ws.send(view)
  ws.send(directBuffer)
  ws.send(directArrayBuffer)

  await done
  ws.close()
  await once(ws, 'close')

  const dataSent = sentFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.BINARY)
  const dataReceived = receivedFrames.filter((f) => f.opcode === opcodes.TEXT || f.opcode === opcodes.BINARY)

  t.assert.strictEqual(dataSent.length, 5)
  t.assert.strictEqual(dataReceived.length, 5)

  // Verify stored payloadData references remain unmasked after sending completes
  t.assert.strictEqual(dataSent[0].payloadData.toString('utf8'), 'unmasked-text')
  t.assert.deepStrictEqual(dataSent[1].payloadData, Buffer.from([2, 3, 4, 5]))
  t.assert.deepStrictEqual(dataSent[2].payloadData, Buffer.from([3, 4, 5, 6]))
  t.assert.strictEqual(dataSent[3].payloadData, directBuffer)
  t.assert.deepStrictEqual(dataSent[4].payloadData, Buffer.from([10, 11, 12]))
  t.assert.strictEqual(dataSent[4].payloadData.buffer, directArrayBuffer)

  t.assert.strictEqual(serverReceived[0].data.toString('utf8'), 'unmasked-text')
  t.assert.deepStrictEqual(serverReceived[1].data, Buffer.from([2, 3, 4, 5]))
  t.assert.deepStrictEqual(serverReceived[2].data, Buffer.from([3, 4, 5, 6]))
  t.assert.deepStrictEqual(serverReceived[3].data, Buffer.from([9, 8, 7]))
  t.assert.deepStrictEqual(serverReceived[4].data, Buffer.from([10, 11, 12]))

  t.assert.strictEqual(clientReceived[0], 'unmasked-text')
  t.assert.deepStrictEqual(Buffer.from(clientReceived[1]), Buffer.from([2, 3, 4, 5]))
  t.assert.deepStrictEqual(Buffer.from(clientReceived[2]), Buffer.from([3, 4, 5, 6]))
  t.assert.deepStrictEqual(Buffer.from(clientReceived[3]), Buffer.from([9, 8, 7]))
  t.assert.deepStrictEqual(Buffer.from(clientReceived[4]), Buffer.from([10, 11, 12]))
})

test('diagnostics channel - WebSocketStream does not publish WebSocket diagnostics events', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.on('message', (data, isBinary) => {
      ws.send(data, { binary: isBinary })
    })
    ws.ping('wss-ping')
    ws.send('from-server')
  })

  const rawErrorServer = createRawUpgradeServer((socket) => {
    // FIN=1, opcode=0x3 (invalid opcode)
    socket.write(Buffer.from([0x83, 0x00]))
  })
  await new Promise((resolve) => rawErrorServer.listen(0, resolve))
  const errorPort = rawErrorServer.address().port

  const events = []
  const record = (msg) => {
    events.push(msg)
  }

  dc.channel('undici:websocket:created').subscribe(record)
  dc.channel('undici:websocket:handshakeRequest').subscribe(record)
  dc.channel('undici:websocket:frameSent').subscribe(record)
  dc.channel('undici:websocket:frameReceived').subscribe(record)
  dc.channel('undici:websocket:frameError').subscribe(record)

  t.after(() => {
    server.close()
    rawErrorServer.close()
    dc.channel('undici:websocket:created').unsubscribe(record)
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(record)
    dc.channel('undici:websocket:frameSent').unsubscribe(record)
    dc.channel('undici:websocket:frameReceived').unsubscribe(record)
    dc.channel('undici:websocket:frameError').unsubscribe(record)
  })

  const wss = new WebSocketStream(`ws://localhost:${port}`)
  const { readable, writable } = await wss.opened
  const reader = readable.getReader()
  const writer = writable.getWriter()

  await writer.write('from-client')
  await writer.write(new Uint8Array([9, 8, 7]))
  await reader.read()
  await reader.read()
  await reader.read()
  wss.close()
  await wss.closed

  const wssError = new WebSocketStream(`ws://127.0.0.1:${errorPort}`)
  await wssError.opened
  await wssError.closed.catch(() => {})

  t.assert.strictEqual(events.length, 0)
})

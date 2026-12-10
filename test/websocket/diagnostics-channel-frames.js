'use strict'

const { test } = require('node:test')
const dc = require('node:diagnostics_channel')
const { once } = require('node:events')
const { WebSocketServer } = require('ws')
const { WebSocket, WebSocketStream } = require('../..')
const { ping } = require('../../lib/web/websocket/websocket')
const { opcodes } = require('../../lib/web/websocket/constants')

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

test('diagnostics channel - WebSocketStream does not publish undefined websocket events', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send('from-server')
  })

  const badEvents = []
  const check = (msg) => {
    if (msg.websocket === undefined) {
      badEvents.push(msg)
    }
  }

  dc.channel('undici:websocket:handshakeRequest').subscribe(check)
  dc.channel('undici:websocket:frameSent').subscribe(check)
  dc.channel('undici:websocket:frameReceived').subscribe(check)
  dc.channel('undici:websocket:frameError').subscribe(check)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(check)
    dc.channel('undici:websocket:frameSent').unsubscribe(check)
    dc.channel('undici:websocket:frameReceived').unsubscribe(check)
    dc.channel('undici:websocket:frameError').unsubscribe(check)
  })

  const wss = new WebSocketStream(`ws://localhost:${port}`)
  const { readable } = await wss.opened
  const reader = readable.getReader()
  await reader.read()
  wss.close()
  await wss.closed

  t.assert.strictEqual(badEvents.length, 0)
})

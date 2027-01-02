'use strict'

const { test } = require('node:test')
const dc = require('node:diagnostics_channel')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

test('diagnostics channel - undici:websocket:created and handshakeRequest', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.close(1000, 'done')
  })

  const events = []
  let createdEvent = null
  let handshakeRequestEvent = null

  const onCreated = (message) => {
    events.push('created')
    createdEvent = message
  }
  const onHandshakeRequest = (message) => {
    events.push('handshakeRequest')
    handshakeRequestEvent = message
  }
  const onOpen = () => {
    events.push('open')
  }
  const onClose = () => {
    events.push('close')
  }

  dc.channel('undici:websocket:created').subscribe(onCreated)
  dc.channel('undici:websocket:handshakeRequest').subscribe(onHandshakeRequest)
  dc.channel('undici:websocket:open').subscribe(onOpen)
  dc.channel('undici:websocket:close').subscribe(onClose)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:created').unsubscribe(onCreated)
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(onHandshakeRequest)
    dc.channel('undici:websocket:open').unsubscribe(onOpen)
    dc.channel('undici:websocket:close').unsubscribe(onClose)
  })

  const ws = new WebSocket(`ws://localhost:${port}/chat`, {
    protocols: ['chat'],
    headers: {
      'x-custom-test': 'hello'
    }
  })

  await once(ws, 'close')

  t.assert.deepStrictEqual(events, ['created', 'handshakeRequest', 'open', 'close'])
  t.assert.strictEqual(createdEvent.websocket, ws)
  t.assert.strictEqual(createdEvent.url, `ws://localhost:${port}/chat`)

  t.assert.strictEqual(handshakeRequestEvent.websocket, ws)
  t.assert.strictEqual(handshakeRequestEvent.request.headers['x-custom-test'], 'hello')
  t.assert.strictEqual(handshakeRequestEvent.request.headers['sec-websocket-version'], '13')
  t.assert.strictEqual(handshakeRequestEvent.request.headers['sec-websocket-protocol'], 'chat')
  t.assert.ok(handshakeRequestEvent.request.headers['sec-websocket-key'])
})

test('diagnostics channel - created, handshakeRequest, and close on failed handshake', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(403, { 'content-type': 'text/plain' })
    res.end('Forbidden')
  })

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const events = []
  const onCreated = () => events.push('created')
  const onHandshakeRequest = () => events.push('handshakeRequest')
  const onOpen = () => events.push('open')
  const onClose = () => events.push('close')

  dc.channel('undici:websocket:created').subscribe(onCreated)
  dc.channel('undici:websocket:handshakeRequest').subscribe(onHandshakeRequest)
  dc.channel('undici:websocket:open').subscribe(onOpen)
  dc.channel('undici:websocket:close').subscribe(onClose)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:created').unsubscribe(onCreated)
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(onHandshakeRequest)
    dc.channel('undici:websocket:open').unsubscribe(onOpen)
    dc.channel('undici:websocket:close').unsubscribe(onClose)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`)
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.deepStrictEqual(events, ['created', 'handshakeRequest', 'close'])
})

test('diagnostics channel - created fires synchronously with constructor stack, CONNECTING state, normalized URL, and multiple protocols', async (t) => {
  const server = new WebSocketServer({
    port: 0,
    handleProtocols: (protocols) => protocols.has('chat') ? 'chat' : false
  })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.close(1000, 'done')
  })

  let createdSync = false
  let createdReadyState = null
  let createdStack = ''
  let createdEvent = null
  let handshakeRequestEvent = null

  const onCreated = (message) => {
    createdSync = true
    createdReadyState = message.websocket.readyState
    createdStack = new Error('capture stack').stack
    createdEvent = message
  }
  const onHandshakeRequest = (message) => {
    handshakeRequestEvent = message
  }

  dc.channel('undici:websocket:created').subscribe(onCreated)
  dc.channel('undici:websocket:handshakeRequest').subscribe(onHandshakeRequest)

  t.after(() => {
    server.close()
    dc.channel('undici:websocket:created').unsubscribe(onCreated)
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(onHandshakeRequest)
  })

  function openTrackedWebSocket () {
    const socket = new WebSocket(`http://localhost:${port}`, ['chat', 'superchat'])
    t.assert.strictEqual(createdSync, true)
    return socket
  }

  const ws = openTrackedWebSocket()
  await once(ws, 'close')

  t.assert.strictEqual(createdEvent.websocket, ws)
  t.assert.strictEqual(createdReadyState, WebSocket.CONNECTING)
  t.assert.strictEqual(createdEvent.url, `ws://localhost:${port}/`)
  t.assert.match(createdStack, /openTrackedWebSocket/)

  t.assert.strictEqual(handshakeRequestEvent.websocket, ws)
  t.assert.strictEqual(
    handshakeRequestEvent.request.headers['sec-websocket-protocol'],
    'chat, superchat'
  )
})

test('diagnostics channel - invalid constructor arguments do not publish created or handshakeRequest', (t) => {
  const published = []
  const onCreated = (message) => published.push({ channel: 'created', message })
  const onHandshakeRequest = (message) => published.push({ channel: 'handshakeRequest', message })

  dc.channel('undici:websocket:created').subscribe(onCreated)
  dc.channel('undici:websocket:handshakeRequest').subscribe(onHandshakeRequest)

  t.after(() => {
    dc.channel('undici:websocket:created').unsubscribe(onCreated)
    dc.channel('undici:websocket:handshakeRequest').unsubscribe(onHandshakeRequest)
  })

  const invalidCalls = [
    () => new WebSocket('not-a-valid-url'),
    () => new WebSocket('ftp://localhost:1234'),
    () => new WebSocket('ws://localhost:1234/#fragment'),
    () => new WebSocket('ws://localhost:1234', ['chat', 'chat']),
    () => new WebSocket('ws://localhost:1234', ['invalid protocol'])
  ]

  for (const call of invalidCalls) {
    t.assert.throws(call)
  }

  t.assert.strictEqual(published.length, 0)
})

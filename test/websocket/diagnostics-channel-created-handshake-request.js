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

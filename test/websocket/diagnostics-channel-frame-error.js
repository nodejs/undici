'use strict'

const { test } = require('node:test')
const dc = require('node:diagnostics_channel')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { createHash } = require('node:crypto')
const { WebSocketServer } = require('ws')
const { Agent, WebSocket } = require('../..')
const { uid } = require('../../lib/web/websocket/constants')
const { ByteParser } = require('../../lib/web/websocket/receiver')
const { MessageSizeExceededError } = require('../../lib/core/errors')

function createRawUpgradeServer (onSocket, extraHeaders = '') {
  const server = createServer()
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key']
    const accept = createHash('sha1').update(key + uid).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n` +
      extraHeaders +
      '\r\n'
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

const protocolErrorCases = [
  {
    name: 'masked frame from server',
    frame: Buffer.from([0x81, 0x80, 0x00, 0x00, 0x00, 0x00]),
    expectedMessage: /Frame cannot be masked/
  },
  {
    name: 'RSV1 set without permessage-deflate',
    frame: Buffer.from([0xc1, 0x00]),
    expectedMessage: /Expected RSV1 to be clear/
  },
  {
    name: 'RSV2 set',
    frame: Buffer.from([0xa1, 0x00]),
    expectedMessage: /RSV1, RSV2, RSV3 must be clear/
  },
  {
    name: 'RSV3 set',
    frame: Buffer.from([0x91, 0x00]),
    expectedMessage: /RSV1, RSV2, RSV3 must be clear/
  },
  {
    name: 'fragmented control frame',
    frame: Buffer.from([0x09, 0x00]),
    expectedMessage: /Invalid frame type was fragmented/
  },
  {
    name: 'new data frame when continuation expected',
    frame: Buffer.from([0x01, 0x01, 0x41, 0x81, 0x01, 0x42]),
    expectedMessage: /Expected continuation frame/
  },
  {
    name: 'control frame payload exceeding 125 bytes',
    frame: Buffer.concat([Buffer.from([0x89, 0x7e, 0x00, 0x7e]), Buffer.alloc(126)]),
    expectedMessage: /Control frame either too large or fragmented/
  },
  {
    name: 'unexpected continuation frame',
    frame: Buffer.from([0x80, 0x00]),
    expectedMessage: /Unexpected continuation frame/
  },
  {
    name: 'payload length exceeding 2^31-1 bytes',
    frame: Buffer.from([0x82, 0x7f, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]),
    expectedMessage: /Received payload length > 2\^31 bytes/
  },
  {
    name: '1-byte close frame',
    frame: Buffer.from([0x88, 0x01, 0x00]),
    expectedMessage: /Received close frame with a 1-byte body/
  },
  {
    name: 'invalid close status code',
    frame: Buffer.from([0x88, 0x02, 0x03, 0xed]),
    expectedMessage: /Invalid status code/
  },
  {
    name: 'invalid UTF-8 in close reason',
    frame: Buffer.from([0x88, 0x04, 0x03, 0xe8, 0xff, 0xfe]),
    expectedMessage: /Invalid UTF-8/
  }
]

for (const { name, frame, expectedMessage } of protocolErrorCases) {
  test(`diagnostics channel - undici:websocket:frameError on ${name}`, async (t) => {
    const server = createRawUpgradeServer((socket) => {
      socket.write(frame)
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
    t.assert.match(errors[0].error.message, expectedMessage)
  })
}

test('diagnostics channel - undici:websocket:frameError on payload exceeding maxPayloadSize', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send(Buffer.alloc(20, 0x41))
  })

  const agent = new Agent({
    webSocket: {
      maxPayloadSize: 10
    }
  })

  const errors = []
  const onFrameError = (message) => errors.push(message)

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    agent.close()
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { dispatcher: agent })
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof Error)
  t.assert.match(errors[0].error.message, /Payload size exceeds maximum allowed size/)
})

test('diagnostics channel - undici:websocket:frameError on too many fragments', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send('a', { fin: false })
    ws.send('b', { fin: false })
    ws.send('c', { fin: false })
  })

  const agent = new Agent({
    webSocket: {
      maxFragments: 2
    }
  })

  const errors = []
  const onFrameError = (message) => errors.push(message)

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    agent.close()
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { dispatcher: agent })
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof Error)
  t.assert.match(errors[0].error.message, /Too many message fragments/)
})

test('diagnostics channel - undici:websocket:frameError on corrupt permessage-deflate payload', async (t) => {
  const server = createRawUpgradeServer((socket) => {
    // FIN=1, RSV1=1 (compressed), opcode=TEXT, length=4, corrupt deflate stream
    socket.write(Buffer.from([0xc1, 0x04, 0xff, 0xff, 0xff, 0xff]))
  }, 'Sec-WebSocket-Extensions: permessage-deflate\r\n')

  await new Promise((resolve) => server.listen(0, resolve))
  const { port } = server.address()

  const errors = []
  const onFrameError = (message) => errors.push(message)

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

test('diagnostics channel - undici:websocket:frameError on permessage-deflate exceeding maxPayloadSize', async (t) => {
  const server = new WebSocketServer({
    port: 0,
    perMessageDeflate: true
  })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send(Buffer.alloc(4096, 0x41), { binary: true, compress: true })
  })

  const agent = new Agent({
    webSocket: {
      maxPayloadSize: 1024
    }
  })

  const errors = []
  const onFrameError = (message) => errors.push(message)

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    agent.close()
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { dispatcher: agent })
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof MessageSizeExceededError)
})

test('diagnostics channel - undici:websocket:frameError on fragmented permessage-deflate exceeding maxPayloadSize', async (t) => {
  const server = new WebSocketServer({
    port: 0,
    perMessageDeflate: { threshold: 0 }
  })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send(Buffer.alloc(700, 0x41), { fin: false, binary: true, compress: true })
    ws.send(Buffer.alloc(700, 0x42), { fin: true, binary: true, compress: true })
  })

  const agent = new Agent({
    webSocket: {
      maxPayloadSize: 1024
    }
  })

  const errors = []
  const onFrameError = (message) => errors.push(message)

  dc.channel('undici:websocket:frameError').subscribe(onFrameError)

  t.after(() => {
    agent.close()
    server.close()
    dc.channel('undici:websocket:frameError').unsubscribe(onFrameError)
  })

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { dispatcher: agent })
  ws.addEventListener('error', () => {})
  await once(ws, 'close')

  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(errors[0].websocket, ws)
  t.assert.ok(errors[0].error instanceof MessageSizeExceededError)
})

test('diagnostics channel - undici:websocket:frameError on parser stream error', async (t) => {
  const server = new WebSocketServer({ port: 0 })
  const { port } = server.address()

  server.on('connection', (ws) => {
    ws.send('trigger-parser')
  })

  const parserError = new Error('simulated parser error')
  t.mock.method(ByteParser.prototype, '_write', function (_chunk, _encoding, callback) {
    callback(parserError)
  })

  const errors = []
  const onFrameError = (message) => errors.push(message)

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
  t.assert.strictEqual(errors[0].error, parserError)
})

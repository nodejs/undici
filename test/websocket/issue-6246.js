'use strict'

// https://github.com/nodejs/undici/issues/6246
// Multiple frames in one chunk must not dispatch every message event in the
// same turn. WHATWG queues a task per message, so microtasks queued by a
// listener run before the next message.

const { test } = require('node:test')
const { createHash } = require('node:crypto')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { WebSocket } = require('../..')
const { ByteParser } = require('../../lib/web/websocket/receiver')
const { states } = require('../../lib/web/websocket/constants')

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

async function startWebSocketServer (t, frames, { end = false } = {}) {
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

    // One write, so the frames arrive in a single chunk.
    setTimeout(() => {
      if (socket.destroyed) {
        return
      }
      const chunk = Buffer.concat(frames)
      if (end) {
        socket.end(chunk)
      } else {
        socket.write(chunk)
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

test('messages followed by a close frame in the same chunk close cleanly', { timeout: 60000 }, async (t) => {
  t.plan(1)

  const closeFrame = Buffer.from([0x88, 0x02, 0x03, 0xE8])
  const url = await startWebSocketServer(t, [
    textFrame('m1'),
    textFrame('m2'),
    closeFrame
  ], { end: true })
  const ws = new WebSocket(url)

  const messages = []
  ws.addEventListener('message', (event) => {
    messages.push(event.data)
  })

  const [{ code, wasClean }] = await once(ws, 'close')

  t.assert.deepStrictEqual({ code, wasClean, messages }, {
    code: 1000,
    wasClean: true,
    messages: ['m1', 'm2']
  })
})

// Drive the parser directly so the second chunk is written after the first
// message's microtask and before the paused parse resumes.
function createRecordingParser (log) {
  const socket = {
    writableNeedDrain: false,
    write () {
      return true
    },
    once () {}
  }
  const handler = {
    readyState: states.OPEN,
    closeState: new Set(),
    socket,
    onMessage (_opcode, data) {
      const text = data.toString()
      log.push(text)
      queueMicrotask(() => log.push(`microtask(${text})`))
    },
    onPing () {},
    onPong () {}
  }
  return new ByteParser(handler)
}

test('a subsequent message chunk stays behind messages already waiting', async (t) => {
  t.plan(1)

  const log = []
  const parser = createRecordingParser(log)
  t.after(() => parser.destroy())

  parser.write(Buffer.concat([textFrame('m1'), textFrame('m2')]))
  queueMicrotask(() => {
    parser.write(textFrame('m3'))
  })

  await new Promise((resolve) => {
    let turns = 0
    const check = () => {
      if (log.filter((entry) => !entry.startsWith('microtask')).length >= 3 || ++turns === 8) {
        resolve()
        return
      }
      setImmediate(check)
    }
    setImmediate(check)
  })

  // m3 must not overtake m2. Yielding between m1 and m2 still lets m1's
  // microtask run first; m3 only starts after the first chunk finishes.
  t.assert.deepStrictEqual({
    messages: log.filter((entry) => !entry.startsWith('microtask')),
    m1BeforeMicrotask: log.indexOf('m1') < log.indexOf('microtask(m1)'),
    microtaskBeforeM2: log.indexOf('microtask(m1)') < log.indexOf('m2')
  }, {
    messages: ['m1', 'm2', 'm3'],
    m1BeforeMicrotask: true,
    microtaskBeforeM2: true
  })
})

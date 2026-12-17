'use strict'

const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { tspl } = require('@matteo.collina/tspl')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

function registerServerCleanup (t, server) {
  t.after(async () => {
    for (const client of server.clients) {
      client.terminate()
    }
    await new Promise((resolve) => server.close(resolve))
  })
}

test('ws.send(unreadableBlob) fails the connection without unhandledRejection or deadlocking SendQueue', async (t) => {
  const plan = tspl(t, { plan: 6 })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-blob-6364-'))
  const file = path.join(dir, 'payload.bin')
  fs.writeFileSync(file, 'hello-blob')

  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  const received = []
  const server = new WebSocketServer({ port: 0 })
  server.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => {
      received.push(`${isBinary ? 'bin' : 'text'}:${data.toString('utf8')}`)
    })
  })
  registerServerCleanup(t, server)
  t.after(() => {
    process.off('unhandledRejection', onUnhandled)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await once(server, 'listening')

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const events = []
  ws.addEventListener('error', (err) => events.push(['error', err.error]))
  ws.addEventListener('close', (e) => events.push(['close', e.code, e.wasClean]))
  await once(ws, 'open')

  const blob = await fs.openAsBlob(file)
  fs.appendFileSync(file, '-modified')

  ws.send('before')
  ws.send(blob)
  ws.send('after')

  await once(ws, 'close')
  // Give another tick for ws.send('after') / any deferred rejection to surface
  ws.send('much-later')
  await new Promise((resolve) => setTimeout(resolve, 50))

  plan.strictEqual(unhandled.length, 0)
  plan.strictEqual(ws.readyState, WebSocket.CLOSED)
  plan.strictEqual(events.length, 2)
  plan.strictEqual(events[0][0], 'error')
  plan.deepStrictEqual(events[1], ['close', 1006, false])
  plan.deepStrictEqual(received, ['text:before'])

  await plan.completed
})

test('queued unreadable Blob behind an in-flight Blob emits no unhandledRejection and discards later queued frames', async (t) => {
  const plan = tspl(t, { plan: 6 })
  const unhandled = []
  const onUnhandled = (reason) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  const received = []
  const server = new WebSocketServer({ port: 0 })
  server.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => {
      received.push(`${isBinary ? 'bin' : 'text'}:${data.toString('utf8')}`)
    })
  })
  registerServerCleanup(t, server)
  t.after(() => {
    process.off('unhandledRejection', onUnhandled)
  })

  await once(server, 'listening')

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const events = []
  ws.addEventListener('error', () => events.push('error'))
  ws.addEventListener('close', (e) => events.push(`close:${e.code}:${e.wasClean}`))
  await once(ws, 'open')

  // First blob resolves after a short delay while a second blob rejects immediately.
  const slowGoodBlob = new Blob(['good-blob'])
  const payloadBytes = new TextEncoder().encode('good-blob')
  slowGoodBlob.arrayBuffer = () =>
    new Promise((resolve) => setTimeout(() => resolve(payloadBytes.buffer.slice(payloadBytes.byteOffset, payloadBytes.byteOffset + payloadBytes.byteLength)), 30))

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-blob-6364-q-'))
  const file = path.join(dir, 'payload.bin')
  fs.writeFileSync(file, 'queued-blob')
  const queuedBadBlob = await fs.openAsBlob(file)
  fs.appendFileSync(file, '-stale')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  ws.send('msg-1')
  ws.send(slowGoodBlob)
  ws.send(queuedBadBlob)
  ws.send('msg-after-bad-blob')
  ws.send(new Uint8Array([88, 89, 90]))

  await once(ws, 'close')
  await new Promise((resolve) => setTimeout(resolve, 50))

  plan.strictEqual(unhandled.length, 0)
  plan.strictEqual(ws.readyState, WebSocket.CLOSED)
  plan.deepStrictEqual(events, ['error', 'close:1006:false'])
  plan.strictEqual(received.includes('text:msg-1'), true)
  plan.strictEqual(received.includes('bin:good-blob'), true)
  plan.strictEqual(received.some((m) => m.includes('after-bad-blob') || m.includes('XYZ')), false)

  await plan.completed
})

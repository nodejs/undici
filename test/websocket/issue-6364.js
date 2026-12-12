'use strict'

// Regression test for https://github.com/nodejs/undici/issues/6364

const { test } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')
const { SendQueue } = require('../../lib/web/websocket/sender')
const { sendHints } = require('../../lib/web/websocket/constants')

test('ws.send(blob) with an unreadable Blob fails the connection without unhandledRejection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-6364-'))
  const file = path.join(dir, 'payload.bin')
  fs.writeFileSync(file, 'hello-blob')

  const server = new WebSocketServer({ port: 0 })
  const received = []
  let serverClosedResolve
  const serverClosed = new Promise((resolve) => {
    serverClosedResolve = resolve
  })
  server.on('connection', (socket) => {
    socket.on('message', (data) => {
      received.push(data.toString('utf8'))
    })
    socket.on('close', (code) => {
      serverClosedResolve(code)
    })
  })

  t.after(async () => {
    for (const client of server.clients) {
      client.terminate()
    }
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const events = []
  ws.addEventListener('error', () => events.push('error'))
  const closed = new Promise((resolve) => {
    ws.addEventListener('close', (e) => {
      events.push(`close:${e.code}:${e.wasClean}`)
      resolve(e)
    })
  })

  await once(ws, 'open')

  const blob = await fs.openAsBlob(file)
  // Mutating the file invalidates the file-backed Blob so blob.arrayBuffer() rejects with NotReadableError
  fs.appendFileSync(file, '-modified')

  ws.send(blob)
  ws.send('after-errored-blob')

  const [closeEvent, serverCloseCode] = await Promise.all([closed, serverClosed])
  t.assert.strictEqual(closeEvent.code, 1006)
  t.assert.strictEqual(closeEvent.wasClean, false)
  t.assert.strictEqual(ws.readyState, WebSocket.CLOSED)
  t.assert.deepStrictEqual(events, ['error', 'close:1006:false'])
  t.assert.strictEqual(serverCloseCode, 1011)
  t.assert.deepStrictEqual(received, [])
})

test('errored Blob queued behind a valid Blob does not trigger unhandledRejection', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-6364-'))
  const okFile = path.join(dir, 'ok.bin')
  const badFile = path.join(dir, 'bad.bin')
  fs.writeFileSync(okFile, 'ok-blob')
  fs.writeFileSync(badFile, 'bad-blob')

  const server = new WebSocketServer({ port: 0 })
  const received = []
  server.on('connection', (socket) => {
    socket.on('message', (data) => {
      received.push(data.toString('utf8'))
    })
  })

  t.after(async () => {
    for (const client of server.clients) {
      client.terminate()
    }
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  const events = []
  ws.addEventListener('error', () => events.push('error'))
  const closed = new Promise((resolve) => {
    ws.addEventListener('close', (e) => {
      events.push(`close:${e.code}:${e.wasClean}`)
      resolve(e)
    })
  })

  await once(ws, 'open')

  const okBlob = await fs.openAsBlob(okFile)
  const badBlob = await fs.openAsBlob(badFile)
  fs.unlinkSync(badFile)

  ws.send(okBlob)
  ws.send(badBlob)
  ws.send('after-queued-bad-blob')

  const closeEvent = await closed
  t.assert.strictEqual(closeEvent.code, 1006)
  t.assert.strictEqual(closeEvent.wasClean, false)
  t.assert.strictEqual(ws.readyState, WebSocket.CLOSED)
  t.assert.deepStrictEqual(events, ['error', 'close:1006:false'])
  t.assert.ok(!received.includes('after-queued-bad-blob'))
})

test('SendQueue resets #running after a Blob read failure', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'undici-ws-6364-'))
  const file = path.join(dir, 'bad.bin')
  fs.writeFileSync(file, 'bad-blob')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const badBlob = await fs.openAsBlob(file)
  fs.unlinkSync(file)

  const writes = []
  const errors = []
  const fakeSocket = {
    destroyed: false,
    cork () {},
    uncork () {},
    write (chunk, cb) {
      writes.push(chunk)
      cb?.()
    }
  }

  let onErrorCalled
  const errorPromise = new Promise((resolve) => {
    onErrorCalled = resolve
  })

  const queue = new SendQueue(fakeSocket, (err) => {
    errors.push(err)
    onErrorCalled(err)
  })

  queue.add(badBlob, () => {}, sendHints.blob)
  queue.add(Buffer.from('dropped'), () => {}, sendHints.text)

  const err = await errorPromise
  t.assert.strictEqual(err.name, 'NotReadableError')
  t.assert.strictEqual(errors.length, 1)
  t.assert.strictEqual(writes.length, 0)

  // Queue is no longer wedged (#running was reset in finally)
  queue.add(Buffer.from('recovered'), () => {}, sendHints.text)
  t.assert.strictEqual(writes.length, 2)
})

'use strict'

const { test } = require('node:test')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

function failingBlob (message = 'blob read failed') {
  const blob = new Blob(['payload'])
  blob.arrayBuffer = () => Promise.reject(new DOMException(message, 'NotReadableError'))
  return blob
}

function delayedBlob (data, ms = 25) {
  const blob = new Blob([data])
  blob.arrayBuffer = () => new Promise((resolve) => {
    setTimeout(() => resolve(new TextEncoder().encode(data).buffer), ms)
  })
  return blob
}

function openSocket (t) {
  const server = new WebSocketServer({ port: 0 })
  const received = []
  server.on('connection', (socket) => {
    socket.on('message', (data) => received.push(data.toString()))
  })
  t.after(() => server.close())
  const ws = new WebSocket(`ws://localhost:${server.address().port}`)
  t.after(() => ws.close())
  return new Promise((resolve) => {
    ws.addEventListener('open', () => resolve({ ws, received }))
  })
}

test('send with an unreadable Blob fails the connection instead of deadlocking', async (t) => {
  const { ws, received } = await openSocket(t)
  const events = []

  const closed = new Promise((resolve) => {
    ws.addEventListener('error', () => events.push('error'))
    ws.addEventListener('close', (event) => {
      events.push(`close:${event.code}`)
      resolve()
    })
  })

  ws.send(failingBlob())
  ws.send('after')
  await closed

  t.assert.deepStrictEqual(events, ['error', 'close:1006'])
  t.assert.deepStrictEqual(received, [])
  t.assert.strictEqual(ws.bufferedAmount, 0)
})

test('unreadable Blob queued behind an in-flight Blob fails cleanly', async (t) => {
  const { ws, received } = await openSocket(t)
  const events = []

  const closed = new Promise((resolve) => {
    ws.addEventListener('error', () => events.push('error'))
    ws.addEventListener('close', (event) => {
      events.push(`close:${event.code}`)
      resolve()
    })
  })

  ws.send(delayedBlob('first'))
  ws.send(failingBlob())
  await closed

  t.assert.deepStrictEqual(events, ['error', 'close:1006'])
  t.assert.deepStrictEqual(received, [])
  t.assert.strictEqual(ws.bufferedAmount, 0)
})

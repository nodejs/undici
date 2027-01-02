'use strict'

const assert = require('node:assert')
const { test, after } = require('node:test')
const { constants, createSecureServer } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')

const { Client, fetch } = require('..')

// Aborting a request resets its stream with RST_STREAM(CANCEL), the code for a
// stream that is no longer needed. With the default NO_ERROR, Node defers the
// RST_STREAM until a still-queued request body has been written, and the
// synchronous destroy() in abort() means that never happens: the peer is never
// told the stream is gone.

test('aborting a request with a queued body resets the stream with CANCEL', async () => {
  // A zero initial window keeps the request body queued on the client.
  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { initialWindowSize: 0 }
  })

  const controller = new AbortController()
  const reset = new Promise((resolve) => {
    server.on('stream', (stream) => {
      stream.on('error', () => {})
      stream.on('close', () => resolve(stream.rstCode))
      controller.abort()
    })
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  after(() => client.destroy())

  const request = client.request({
    path: '/',
    method: 'POST',
    body: Buffer.alloc(32 * 1024),
    signal: controller.signal
  }).then(() => 'resolved', (err) => err.name)

  let timer
  const rstCode = await Promise.race([
    reset,
    new Promise((resolve) => { timer = setTimeout(() => resolve('no RST_STREAM'), 5000) })
  ]).finally(() => clearTimeout(timer))

  assert.strictEqual(rstCode, constants.NGHTTP2_CANCEL)
  assert.strictEqual(await request, 'AbortError')
})

test('aborting a queued fetch upload resets the stream and keeps the session usable', async () => {
  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { initialWindowSize: 0 }
  })
  const controller = new AbortController()
  let uploadSession
  let getSession
  const reset = new Promise((resolve) => {
    server.on('stream', (stream, headers) => {
      stream.on('error', () => {})
      if (headers[':method'] === 'GET') {
        getSession = stream.session
        stream.respond({ ':status': 200 })
        stream.end('ok')
      } else {
        uploadSession = stream.session
        stream.on('close', () => resolve(stream.rstCode))
        controller.abort()
      }
    })
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  after(() => client.destroy())

  const url = `https://localhost:${server.address().port}/`
  const request = fetch(url, {
    method: 'PUT',
    body: Buffer.alloc(64 * 1024),
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    dispatcher: client
  }).then(() => 'resolved', (err) => err.name)

  let timer
  const rstCode = await Promise.race([
    reset,
    new Promise((resolve) => { timer = setTimeout(() => resolve('no RST_STREAM'), 5000) })
  ]).finally(() => clearTimeout(timer))

  assert.strictEqual(rstCode, constants.NGHTTP2_CANCEL)
  assert.strictEqual(await request, 'AbortError')

  const response = await fetch(url, { dispatcher: client })
  assert.strictEqual(await response.text(), 'ok')
  assert.strictEqual(getSession, uploadSession)
})

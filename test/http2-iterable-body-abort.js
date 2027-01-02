'use strict'

const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { createSecureServer, constants } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')

const { Client } = require('..')

test('aborting a request stops and closes an iterable body waiting for flow control', { timeout: 30_000 }, async () => {
  // A zero initial window keeps the first chunk queued on the client, so the
  // body writer is waiting for 'drain' when the request is aborted.
  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { initialWindowSize: 0 }
  })
  server.on('stream', (stream) => {
    stream.on('error', () => {})
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  after(() => client.destroy())

  const firstChunk = Promise.withResolvers()
  const cleanedUp = Promise.withResolvers()
  let yielded = 0

  async function * body () {
    try {
      while (true) {
        yielded++
        firstChunk.resolve()
        yield Buffer.alloc(1024 * 1024)
      }
    } finally {
      cleanedUp.resolve()
    }
  }

  const controller = new AbortController()
  const request = client.request({
    path: '/',
    method: 'POST',
    body: body(),
    signal: controller.signal
  }).then(() => 'resolved', (err) => err.name)

  await Promise.all([once(server, 'stream'), firstChunk.promise])
  controller.abort()

  assert.equal(await request, 'AbortError')
  await cleanedUp.promise
  assert.equal(yielded, 1)
})

test('a stream reset by the server stops and closes an iterable body waiting for flow control', { timeout: 30_000 }, async () => {
  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { initialWindowSize: 0 }
  })

  const firstChunk = Promise.withResolvers()
  server.on('stream', async (stream) => {
    stream.on('error', () => {})
    await firstChunk.promise
    stream.close(constants.NGHTTP2_CANCEL)
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  after(() => client.destroy())

  const cleanedUp = Promise.withResolvers()
  let yielded = 0

  async function * body () {
    try {
      while (true) {
        yielded++
        firstChunk.resolve()
        yield Buffer.alloc(1024 * 1024)
      }
    } finally {
      cleanedUp.resolve()
    }
  }

  await assert.rejects(client.request({ path: '/', method: 'POST', body: body() }))
  await cleanedUp.promise
  assert.equal(yielded, 1)
})

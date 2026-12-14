'use strict'

const assert = require('node:assert')
const { test, after } = require('node:test')
const { constants, createSecureServer } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')
const { Client } = require('..')

// v6 destroys aborted streams synchronously. Send CANCEL before destroying:
// a NO_ERROR close can defer the reset while the body is blocked by flow control.
test('aborting a flow-controlled HTTP/2 upload sends RST_STREAM(CANCEL)', async () => {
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
    method: 'PUT',
    body: Buffer.alloc(64 * 1024),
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

'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { createServer: createNetServer } = require('node:net')
const { createSecureServer } = require('node:http2')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')

const pem = require('@metcoder95/https-pem')

const { Client, errors } = require('..')
const { kMaxConcurrentStreams } = require('../lib/core/symbols')

async function listen (t, server) {
  t.after(() => {
    server.closeAllConnections?.()
    server.close()
  })
  await once(server.listen(0), 'listening')
  return server.address().port
}

test('HeadersTimeoutError exposes the elapsed timeout (h1)', async (t) => {
  const port = await listen(t, createServer(() => {}))
  const client = new Client(`http://localhost:${port}`, { headersTimeout: 300 })
  t.after(() => client.destroy())

  await t.assert.rejects(client.request({ path: '/', method: 'GET' }), (err) => {
    t.assert.ok(err instanceof errors.HeadersTimeoutError)
    t.assert.strictEqual(err.code, 'UND_ERR_HEADERS_TIMEOUT')
    t.assert.strictEqual(err.message, 'Headers Timeout Error')
    t.assert.strictEqual(err.timeout, 300)
    return true
  })
})

test('HeadersTimeoutError exposes the per-request timeout, not the client default (h1)', async (t) => {
  const port = await listen(t, createServer(() => {}))
  const client = new Client(`http://localhost:${port}`, { headersTimeout: 5000 })
  t.after(() => client.destroy())

  await t.assert.rejects(client.request({ path: '/', method: 'GET', headersTimeout: 200 }), (err) => {
    t.assert.strictEqual(err.code, 'UND_ERR_HEADERS_TIMEOUT')
    t.assert.strictEqual(err.timeout, 200)
    return true
  })
})

test('BodyTimeoutError exposes the elapsed timeout (h1)', async (t) => {
  const sockets = new Set()
  const server = createNetServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.write('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc')
  })
  t.after(() => {
    for (const socket of sockets) socket.destroy()
  })
  const port = await listen(t, server)
  const client = new Client(`http://localhost:${port}`, { bodyTimeout: 300 })
  t.after(() => client.destroy())

  const { body } = await client.request({ path: '/', method: 'GET' })

  await t.assert.rejects(body.text(), (err) => {
    t.assert.ok(err instanceof errors.BodyTimeoutError)
    t.assert.strictEqual(err.code, 'UND_ERR_BODY_TIMEOUT')
    t.assert.strictEqual(err.message, 'Body Timeout Error')
    t.assert.strictEqual(err.timeout, 300)
    return true
  })
})

test('HeadersTimeoutError exposes the elapsed timeout (h2)', async (t) => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  server.on('stream', (stream) => {
    stream.on('error', () => {})
  })
  const port = await listen(t, server)
  const client = new Client(`https://localhost:${port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true,
    headersTimeout: 200
  })
  t.after(() => client.destroy())

  await t.assert.rejects(client.request({ path: '/', method: 'GET' }), (err) => {
    t.assert.strictEqual(err.code, 'UND_ERR_HEADERS_TIMEOUT')
    t.assert.strictEqual(err.timeout, 200)
    return true
  })
})

test('BodyTimeoutError exposes the elapsed timeout (h2)', async (t) => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  server.on('stream', (stream) => {
    stream.on('error', () => {})
    stream.respond({ ':status': 200 })
    stream.write('abc')
  })
  const port = await listen(t, server)
  const client = new Client(`https://localhost:${port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true,
    bodyTimeout: 200
  })
  t.after(() => client.destroy())

  const { body } = await client.request({ path: '/', method: 'GET' })

  await t.assert.rejects(body.text(), (err) => {
    t.assert.strictEqual(err.code, 'UND_ERR_BODY_TIMEOUT')
    t.assert.strictEqual(err.timeout, 200)
    return true
  })
})

test('HeadersTimeoutError exposes the elapsed timeout when no stream is accepted (h2)', async (t) => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const sessions = new Set()
  server.on('session', (session) => {
    sessions.add(session)
    session.on('close', () => sessions.delete(session))
    // Refuse new streams once the first request has been served.
    session.once('stream', () => {
      setTimeout(() => {
        try {
          session.settings({ maxConcurrentStreams: 0 })
        } catch {}
      }, 50)
    })
  })
  server.on('stream', (stream) => {
    stream.on('error', () => {})
    stream.respond({ ':status': 200 })
    stream.end('ok')
  })
  t.after(() => {
    for (const session of sessions) session.destroy()
  })
  const port = await listen(t, server)
  const client = new Client(`https://localhost:${port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true,
    headersTimeout: 300
  })
  t.after(() => client.destroy())

  const warm = await client.request({ path: '/', method: 'GET' })
  await warm.body.dump()

  // Wait for the SETTINGS frame that refuses new streams to be applied.
  while (client[kMaxConcurrentStreams] !== 0) {
    await sleep(10)
  }

  await t.assert.rejects(client.request({ path: '/', method: 'GET' }), (err) => {
    t.assert.strictEqual(err.code, 'UND_ERR_HEADERS_TIMEOUT')
    t.assert.strictEqual(err.timeout, 300)
    return true
  })
})

for (const name of ['ConnectTimeoutError', 'HeadersTimeoutError', 'BodyTimeoutError']) {
  test(`${name} takes the timeout as a constructor option`, (t) => {
    const withTimeout = new errors[name]('custom message', { timeout: 1234 })
    t.assert.strictEqual(withTimeout.message, 'custom message')
    t.assert.strictEqual(withTimeout.timeout, 1234)

    t.assert.strictEqual('timeout' in new errors[name](), false)
    t.assert.strictEqual('timeout' in new errors[name]('custom message', { timeout: '1234' }), false)
    t.assert.strictEqual('timeout' in new errors[name]('custom message'), false)
  })
}

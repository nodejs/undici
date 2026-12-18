'use strict'

const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { createServer } = require('node:http2')
const { test } = require('node:test')

const { Client } = require('..')
const { kHTTP2Session } = require('../lib/core/symbols.js')

// GHSA-837C-CJ94-PR84: a late HTTP/2 response after an abort can create an
// orphan stream that Node's client session emits via the 'stream' event. That
// stream is not bound to a request, so the per-request error sinks (see
// #5936) do not cover it. If the idle reaper (#5406) later tears the session
// down with an error, Node fans that error out to the stream and, with no
// 'error' listener, the process crashes. connectH2 must register a session
// 'stream' handler that attaches a noop error sink to every orphan stream.

test('connectH2 registers a session "stream" handler that sinks orphan stream errors', async (t) => {
  const server = createServer()
  server.on('session', (session) => {
    session.on('error', () => {})
  })
  server.on('stream', (stream) => {
    stream.on('error', () => {})
    stream.respond({ ':status': 200 })
    stream.end('ok')
  })
  server.on('error', () => {})

  t.after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`http://localhost:${server.address().port}`, {
    allowH2: true,
    useH2c: true
  })
  t.after(() => client.close())

  // Warm the connection so connectH2 runs and registers the session handlers.
  const response = await client.request({ path: '/', method: 'GET' })
  await response.body.dump()

  const session = client[kHTTP2Session]

  // Node only emits 'stream' on a client session for streams it did not create
  // via session.request(). Those are the orphans left behind by a late
  // response; connectH2 must listen for them.
  assert.ok(session.listenerCount('stream') >= 1, 'session must register a "stream" handler')

  // Simulate an orphan stream — one that is not bound to a request (no
  // kRequestStreamState). It must be given a noop error sink.
  const orphan = new EventEmitter()
  session.emit('stream', orphan)

  assert.ok(orphan.listenerCount('error') >= 1, 'orphan stream must have an error sink')
  assert.strictEqual(orphan.listenerCount('error'), 1, 'the orphan must keep a single persistent sink')

  // The sink must be persistent (not one-shot) so a session-level error is
  // always handled, even after a prior late error has already been delivered.
  orphan.emit('error', new Error('late stream error'))
  assert.strictEqual(orphan.listenerCount('error'), 1)
  orphan.emit('error', new Error('socket idle timeout'))

  // Tear the session down with an error, exactly like onHttp2SessionIdleTimeout
  // does. With the persistent sink the process survives; without it the second
  // error above would have been unhandled.
  session.destroy(new Error('socket idle timeout'))
  await sleep(30)
})

test('aborting a streaming request whose server still responds does not crash the idle reaper', async (t) => {
  let serverReceivedResolve
  const serverReceived = new Promise((resolve) => { serverReceivedResolve = resolve })
  let serverStream = null

  const server = createServer()
  server.on('session', (session) => {
    session.on('error', () => {})
  })
  server.on('stream', (stream, headers) => {
    stream.on('error', () => {})
    if (headers[':method'] === 'GET') {
      stream.respond({ ':status': 200 })
      stream.end('ok')
      return
    }
    serverStream = stream
    stream.resume()
    stream.on('end', () => serverReceivedResolve())
  })
  server.on('error', () => {})

  t.after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`http://localhost:${server.address().port}`, {
    allowH2: true,
    useH2c: true,
    // Shortened keep-alive so the idle reaper fires within the test window.
    keepAliveTimeout: 60
  })
  t.after(() => client.close())

  // Warm the h2c connection.
  const warm = await client.request({ path: '/', method: 'GET' })
  await warm.body.dump()

  const ac = new AbortController()
  const request = client.request({
    path: '/',
    method: 'POST',
    signal: ac.signal,
    body: (async function * () {
      yield 'payload'
    })()
  })

  // Wait for the request to reach the server, then abort.
  await serverReceived
  ac.abort()

  await assert.rejects(request, /abort/i)

  // The server sends a delayed response on the aborted stream, racing the
  // client's RST_STREAM. Whether or not Node delivers it as an orphan stream,
  // the idle reaper must not crash the process.
  try {
    serverStream.respond({ ':status': 200 })
    serverStream.end('late response')
  } catch {
    // The server stream may already be destroyed by the client's RST_STREAM.
  }

  // Let the idle reaper tear the session down.
  await sleep(200)

  // Reaching here without an uncaught exception is the assertion.
  assert.ok(true)
})

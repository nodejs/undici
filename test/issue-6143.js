'use strict'

const assert = require('node:assert')
const { once } = require('node:events')
const { constants, createServer } = require('node:http2')
const { Readable } = require('node:stream')
const { setTimeout: sleep } = require('node:timers/promises')
const { test } = require('node:test')

const { Client } = require('..')
const { kHTTP2Session } = require('../lib/core/symbols.js')

// When a request's JS ClientHttp2Stream wrapper is destroyed while the native
// nghttp2 stream is still open (for example when a streaming POST request is
// aborted or its body stream errors via pipeline()), late response HEADERS from
// the peer cause Node's ClientHttp2Session to create a fresh, untracked
// ClientHttp2Stream and emit 'stream'. Without a session 'stream' handler, that
// orphan stream has no 'error' listener and stays tracked on the session, so
// any subsequent session error teardown (including the idle keep-alive timeout)
// fans out an unhandled 'error' and crashes the process (#6143).

function sessionStreams (session) {
  if (session == null) {
    return []
  }

  for (const sym of Object.getOwnPropertySymbols(session)) {
    const state = session[sym]
    if (state && typeof state === 'object' && state.streams) {
      return [...state.streams.values()]
    }
  }

  return []
}

async function waitFor (predicate, timeout = 1000) {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    if (predicate()) {
      return true
    }

    await sleep(5)
  }

  return predicate()
}

async function makeServer (t, onStream) {
  const sessions = new Set()
  const server = createServer()
  server.on('error', () => {})
  server.on('session', (session) => {
    sessions.add(session)
    session.on('close', () => sessions.delete(session))
    session.on('error', () => {})
  })
  server.on('stream', onStream)

  t.after(() => {
    for (const session of sessions) {
      session.destroy()
    }
    server.close()
  })

  await once(server.listen(0, '127.0.0.1'), 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

test('Issue #6143 - aborting a streaming POST on an established H2 session does not crash on idle timeout or leak the orphan stream', async (t) => {
  let markServerReceived
  const serverReceived = new Promise((resolve) => { markServerReceived = resolve })
  let releaseServerResponse
  const allowServerResponse = new Promise((resolve) => { releaseServerResponse = resolve })

  const origin = await makeServer(t, async (stream, headers) => {
    stream.on('error', () => {})

    if (headers[':path'] === '/abort') {
      markServerReceived()
      await allowServerResponse
      if (!stream.destroyed && !stream.closed) {
        stream.respond({ ':status': 200 })
        stream.end('late-response')
      }
      return
    }

    stream.respond({ ':status': 200 })
    stream.end('ok')
  })

  const client = new Client(origin, {
    useH2c: true,
    keepAliveTimeout: 100
  })
  t.after(() => client.destroy())

  // Establish the HTTP/2 session.
  const warmup = await client.request({ path: '/', method: 'GET' })
  assert.strictEqual(warmup.statusCode, 200)
  assert.strictEqual(await warmup.body.text(), 'ok')

  const session = client[kHTTP2Session]
  assert.ok(session != null)

  let orphanCount = 0
  const orphanSeen = new Promise((resolve) => {
    session.on('stream', () => {
      orphanCount++
      resolve()
    })
  })

  const controller = new AbortController()
  const body = new Readable({ read () {} })
  body.push('hello')

  const abortedReq = client.request({
    path: '/abort',
    method: 'POST',
    body,
    signal: controller.signal
  })

  await serverReceived
  controller.abort()
  await assert.rejects(abortedReq, { name: 'AbortError' })

  // Deliver the server's late response after the client wrapper is gone.
  releaseServerResponse()
  await orphanSeen
  assert.strictEqual(orphanCount, 1)

  // The orphan stream must be drained and released rather than staying pinned
  // on the session for its lifetime.
  assert.strictEqual(await waitFor(() => sessionStreams(session).length === 0), true)

  // The established session stays healthy for subsequent requests.
  const followUp = await client.request({ path: '/', method: 'GET' })
  assert.strictEqual(followUp.statusCode, 200)
  assert.strictEqual(await followUp.body.text(), 'ok')
  assert.strictEqual(client[kHTTP2Session], session)

  // Wait for the idle keep-alive reaper to destroy the session with
  // InformationalError('socket idle timeout') without crashing the process.
  await once(client, 'disconnect')
  await sleep(20)
})

test('Issue #6143 - orphan stream from an open streaming response is cancelled with RST_STREAM(CANCEL) and survives session error teardown', async (t) => {
  let markServerReceived
  const serverReceived = new Promise((resolve) => { markServerReceived = resolve })
  let releaseServerResponse
  const allowServerResponse = new Promise((resolve) => { releaseServerResponse = resolve })
  let resolveServerRst
  const serverRst = new Promise((resolve) => { resolveServerRst = resolve })

  const origin = await makeServer(t, async (stream, headers) => {
    stream.on('error', () => {})

    if (headers[':path'] === '/body-error') {
      stream.on('close', () => resolveServerRst(stream.rstCode))
      markServerReceived()
      await allowServerResponse
      if (!stream.destroyed && !stream.closed) {
        stream.respond({ ':status': 200 })
        stream.write('streaming-chunk')
      }
      return
    }

    stream.respond({ ':status': 200 })
    stream.end('ok')
  })

  const client = new Client(origin, {
    useH2c: true,
    keepAliveTimeout: 5000
  })
  t.after(() => client.destroy())

  const warmup = await client.request({ path: '/', method: 'GET' })
  await warmup.body.dump()

  const session = client[kHTTP2Session]
  assert.ok(session != null)

  const orphanSeen = new Promise((resolve) => {
    session.on('stream', () => resolve())
  })

  const body = new Readable({ read () {} })
  body.push('hello')

  const failedReq = client.request({
    path: '/body-error',
    method: 'POST',
    body
  })

  await serverReceived
  body.destroy(new Error('body boom'))
  await assert.rejects(failedReq, { message: 'body boom' })

  releaseServerResponse()
  await orphanSeen

  assert.strictEqual(await serverRst, constants.NGHTTP2_CANCEL)
  assert.strictEqual(await waitFor(() => sessionStreams(session).length === 0), true)

  session.destroy(new Error('forced session error'))
  await sleep(20)
})

test('Issue #6143 - orphan stream has a synchronous error sink before async close completes', async (t) => {
  let markServerReceived
  const serverReceived = new Promise((resolve) => { markServerReceived = resolve })
  let releaseServerResponse
  const allowServerResponse = new Promise((resolve) => { releaseServerResponse = resolve })

  const origin = await makeServer(t, async (stream, headers) => {
    stream.on('error', () => {})

    if (headers[':path'] === '/immediate-destroy') {
      markServerReceived()
      await allowServerResponse
      if (!stream.destroyed && !stream.closed) {
        stream.respond({ ':status': 200 })
        stream.end('late-response')
      }
      return
    }

    stream.respond({ ':status': 200 })
    stream.end('ok')
  })

  const client = new Client(origin, {
    useH2c: true,
    keepAliveTimeout: 5000
  })
  t.after(() => client.destroy())

  const warmup = await client.request({ path: '/', method: 'GET' })
  await warmup.body.dump()

  const session = client[kHTTP2Session]
  assert.ok(session != null)

  let errorListenersAtEmit = -1
  const orphanHandled = new Promise((resolve) => {
    session.on('stream', (stream) => {
      errorListenersAtEmit = stream.listenerCount('error')
      // Tear down the session immediately before the orphan stream can finish
      // draining asynchronously.
      session.destroy(new Error('socket idle timeout'))
      resolve()
    })
  })

  const controller = new AbortController()
  const body = new Readable({ read () {} })
  body.push('hello')

  const abortedReq = client.request({
    path: '/immediate-destroy',
    method: 'POST',
    body,
    signal: controller.signal
  })

  await serverReceived
  controller.abort()
  await assert.rejects(abortedReq, { name: 'AbortError' })

  releaseServerResponse()
  await orphanHandled

  assert.ok(errorListenersAtEmit >= 1, `expected orphan stream to have an error listener, got ${errorListenersAtEmit}`)
  await sleep(20)
})

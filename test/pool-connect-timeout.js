'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const net = require('node:net')
const { once } = require('node:events')
const { fetch, Agent } = require('..')

// A server that accepts the TCP connection but never answers the TLS
// handshake keeps every request in its connect phase, where only the connect
// timeout can end it.
test('queued requests share the connect timeout of the failed protocol probe', { timeout: 20000 }, async (t) => {
  const sockets = []
  const server = net.createServer((socket) => { sockets.push(socket) })
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const connectTimeout = 1000
  const dispatcher = new Agent({ connect: { timeout: connectTimeout } })
  t.after(() => dispatcher.destroy())

  const url = `https://127.0.0.1:${server.address().port}/`
  const started = performance.now()

  const elapsed = await Promise.all([1, 2, 3, 4, 5, 6].map(async () => {
    await assert.rejects(fetch(url, { dispatcher }), (err) => err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT')
    return performance.now() - started
  }))

  // One connect timeout for all of them: they were queued behind a single
  // protocol probe, so none of them started a connect of its own.
  assert.ok(Math.max(...elapsed) < 2 * connectTimeout, `timeouts ran one after another: ${elapsed.map((ms) => `${ms.toFixed(0)}ms`).join(', ')}`)
})

// kFailQueue takes the number of queued requests before it fails any of them,
// because an error handler is free to dispatch another request synchronously.
// That request has to queue behind a fresh client instead of inheriting the
// error of the probe that failed before it existed - and the way to tell the
// two apart is the error object itself: every request the fail loop takes gets
// the very same instance.
test('a request dispatched from an error handler queues again instead of inheriting the probe error', { timeout: 20000 }, async (t) => {
  const sockets = []
  const server = net.createServer((socket) => { sockets.push(socket) })
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const dispatcher = new Agent({ connect: { timeout: 500 } })
  t.after(() => dispatcher.destroy())

  const url = `https://127.0.0.1:${server.address().port}/`

  const handler = (onResponseError) => ({
    onRequestStart () {},
    onConnect () {},
    onResponseData () {},
    onResponseEnd () {},
    onResponseStart () {},
    onResponseError (controller, err) { onResponseError(err) }
  })

  const errors = await new Promise((resolve) => {
    let probeError = null
    let queuedError = null
    let redispatchedError = null
    const done = () => {
      if (probeError && queuedError && redispatchedError) {
        resolve({ probeError, queuedError, redispatchedError })
      }
    }

    const redispatch = () => {
      dispatcher.dispatch({ origin: url, path: '/redispatched', method: 'GET' }, handler((err) => {
        redispatchedError = err
        done()
      }))
    }

    dispatcher.dispatch({ origin: url, path: '/probe', method: 'GET' }, handler((err) => {
      probeError = err
      done()
    }))

    // Queued behind the probe, so it is the request the fail loop takes - and
    // its error handler is where the synchronous dispatch comes from.
    dispatcher.dispatch({ origin: url, path: '/queued', method: 'GET' }, handler((err) => {
      queuedError = err
      redispatch()
      done()
    }))
  })

  assert.strictEqual(errors.probeError.code, 'UND_ERR_CONNECT_TIMEOUT')
  assert.strictEqual(errors.queuedError, errors.probeError,
    'the queued request should have been failed with the probe error')
  assert.notStrictEqual(errors.redispatchedError, errors.probeError,
    'the request dispatched from the error handler inherited the probe error')
})

'use strict'

const { getEventListeners, once } = require('node:events')
const { createServer } = require('node:http')
const { setImmediate } = require('node:timers/promises')
const { test } = require('node:test')

const { fetch, Request } = require('../..')
const { closeServerAsPromise } = require('../utils/node-http')

// This test requires --expose-gc flag
const hasGC = typeof global.gc === 'function'

/**
 * @param {string} url
 * @param {AbortSignal} signal
 * @param {'constructor' | 'clone' | 'mixed'} operation
 */
function createRequest (url, signal, operation) {
  let request = new Request(url, { signal })

  for (let i = 0; i < 3; i++) {
    request = operation === 'constructor' || (operation === 'mixed' && i % 2 === 0)
      ? new Request(request)
      : request.clone()
  }

  return request
}

async function collectGarbage () {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc()
  }
}

/**
 * Creates a request whose source signal can reach it, or its signal.
 * Kept out of the test function so neither stays on its stack.
 * @param {(request: Request) => object} getTarget
 */
function createReachableTarget (getTarget) {
  const controller = new AbortController()
  const target = getTarget(new Request('http://localhost', { signal: controller.signal }))
  controller.signal.addEventListener('abort', () => target)
  return new WeakRef(target)
}

/**
 * Aborts a request and returns its signal with a reference to the source signal.
 * Kept out of the test function so the source signal does not stay on its stack.
 * @param {'constructor' | 'clone' | 'mixed'} operation
 */
function createAbortedRequest (operation) {
  const controller = new AbortController()
  const { signal } = createRequest('http://localhost', controller.signal, operation)
  controller.abort('cancel request')
  return { signal, source: new WeakRef(controller.signal) }
}

test('request signals follow their source after garbage collection', { skip: !hasGC }, async (t) => {
  for (const operation of ['constructor', 'clone', 'mixed']) {
    await t.test(operation, async (t) => {
      const controller = new AbortController()
      const { signal } = createRequest('http://localhost', controller.signal, operation)

      await collectGarbage()

      const reason = new Error('cancel request')
      controller.abort(reason)

      t.assert.strictEqual(signal.aborted, true)
      t.assert.strictEqual(signal.reason, reason)
    })
  }
})

// https://github.com/nodejs/undici/issues/4068
test('a clone follows a timeout signal after garbage collection', { skip: !hasGC, timeout: 3000 }, async (t) => {
  const { signal } = createRequest('http://localhost', AbortSignal.timeout(100), 'clone')
  const aborted = once(signal, 'abort')

  await collectGarbage()

  // AbortSignal.timeout() does not keep the process alive.
  const keepAlive = setTimeout(() => {}, 3000)
  t.after(() => clearTimeout(keepAlive))
  await aborted

  t.assert.strictEqual(signal.reason.name, 'TimeoutError')
})

test('fetch follows copied request signals after garbage collection', { skip: !hasGC, timeout: 30000 }, async (t) => {
  for (const operation of ['constructor', 'clone', 'mixed']) {
    for (const phase of ['headers', 'body']) {
      await t.test(`${operation}: ${phase}`, async (t) => {
        const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
          if (phase === 'body') res.write('chunk')
        })
        t.after(() => {
          server.closeAllConnections()
          return closeServerAsPromise(server)()
        })
        await once(server.listen(0), 'listening')

        const controller = new AbortController()
        const url = `http://localhost:${server.address().port}`
        const received = once(server, 'request')
        const response = fetch(createRequest(url, controller.signal, operation))
        let pending

        if (phase === 'body') {
          const reader = (await response).body.getReader()
          await reader.read()
          pending = reader.read()
        } else {
          await received
          pending = response
        }

        const reason = new Error('cancel request')
        const rejection = t.assert.rejects(pending, reason)

        await collectGarbage()
        controller.abort(reason)

        await rejection
      })
    }
  }
})

test('a request reachable from a listener on its source signal is collected', { skip: !hasGC }, async (t) => {
  const request = createReachableTarget((request) => request)
  const signal = createReachableTarget((request) => request.signal)

  await collectGarbage()

  t.assert.strictEqual(request.deref(), undefined)
  t.assert.strictEqual(signal.deref(), undefined)
})

test('an aborted request releases its source signal', { skip: !hasGC }, async (t) => {
  for (const operation of ['constructor', 'clone', 'mixed']) {
    const { signal, source } = createAbortedRequest(operation)

    await collectGarbage()

    t.assert.strictEqual(signal.aborted, true)
    t.assert.strictEqual(source.deref(), undefined)
  }
})

test('the abort listener is removed when the request is collected', { skip: !hasGC }, async (t) => {
  const controller = new AbortController()
  createRequest('http://localhost', controller.signal, 'constructor')
  t.assert.strictEqual(getEventListeners(controller.signal, 'abort').length, 1)

  await collectGarbage()

  t.assert.strictEqual(getEventListeners(controller.signal, 'abort').length, 0)
})

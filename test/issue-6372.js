'use strict'

const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { gzipSync } = require('node:zlib')
const { Agent, fetch } = require('..')

// https://github.com/nodejs/undici/issues/6372
//
// onResponseStart resolves the fetch dispatch promise, but the response
// stream is only created after that promise settles. If the fetch is
// terminated in between, the stream used to stay pending.

async function serve (t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${server.address().port}`
}

// Buffers each response and delivers it in one turn, so the failure always
// lands before fetch creates the response stream.
function failingDispatcher (t, { mode = 'sync', error, failOn = () => true }) {
  let count = 0
  const dispatcher = new Agent().compose((dispatch) => (opts, handler) => {
    const index = count++
    if (!failOn(opts, index)) {
      return dispatch(opts, handler)
    }

    let start
    const chunks = []
    return dispatch(opts, {
      onRequestStart: (...args) => handler.onRequestStart(...args),
      onResponseStart: (...args) => {
        start = args
      },
      onResponseData: (...args) => {
        chunks.push(args)
      },
      onResponseError: (...args) => handler.onResponseError(...args),
      onResponseEnd: (controller) => {
        handler.onResponseStart(...start)
        for (const chunk of chunks) {
          handler.onResponseData(...chunk)
        }

        if (mode === 'throw') {
          throw error
        }

        const fail = () => handler.onResponseError(controller, error)
        if (mode === 'defer') {
          setImmediate(fail)
        } else {
          fail()
        }
      }
    })
  })
  t.after(() => dispatcher.destroy())
  return dispatcher
}

async function settle (promise) {
  let timer
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ hung: true }), 2000)
  })
  const outcome = promise.then((value) => ({ value }), (error) => ({ error }))
  try {
    const result = await Promise.race([outcome, timeout])
    assert.ok(!result.hung, 'did not settle')
    return result
  } finally {
    clearTimeout(timer)
  }
}

async function assertTerminated (promise, cause) {
  const { error } = await settle(promise)
  assert.ok(error instanceof TypeError, `expected TypeError, got ${error}`)
  assert.equal(error.message, 'terminated')
  assert.equal(error.cause, cause)
}

async function drain (stream) {
  const reader = stream.getReader()
  while (!(await reader.read()).done) {
    // Keep reading until the stream fails.
  }
}

const consumers = {
  text: (res) => res.text(),
  json: (res) => res.json(),
  reader: (res) => drain(res.body)
}

for (const [mode, consumer] of [
  ['sync', 'text'],
  ['sync', 'json'],
  ['sync', 'reader'],
  ['throw', 'text'],
  ['defer', 'text']
]) {
  test(`${consumer} rejects when the response fails (${mode})`, async (t) => {
    const origin = await serve(t, (req, res) => res.end('{"ok":true}'))
    const error = new Error('failed at end')
    const dispatcher = failingDispatcher(t, { mode, error })

    const res = await fetch(origin, { dispatcher })
    await assertTerminated(consumers[consumer](res), error)
  })
}

for (const mode of ['sync', 'defer']) {
  test(`body rejects when a redirected response fails (${mode})`, async (t) => {
    const origin = await serve(t, (req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { location: '/next' }).end()
      } else {
        res.end('hello')
      }
    })
    const error = new Error('failed after redirect')
    const dispatcher = failingDispatcher(t, {
      mode,
      error,
      failOn: (opts) => opts.path === '/next'
    })

    const res = await fetch(origin, { dispatcher })
    assert.equal(res.redirected, true)
    await assertTerminated(res.text(), error)
  })
}

test('body rejects when a retried 421 response fails', async (t) => {
  let requests = 0
  const origin = await serve(t, (req, res) => {
    if (requests++ === 0) {
      res.writeHead(421).end()
    } else {
      res.end('hello')
    }
  })
  const error = new Error('failed after retry')
  const dispatcher = failingDispatcher(t, {
    error,
    failOn: (opts, index) => index === 1
  })

  const res = await fetch(origin, { dispatcher })
  assert.equal(res.status, 200)
  await assertTerminated(res.text(), error)
})

test('compressed body rejects when the response fails', async (t) => {
  const origin = await serve(t, (req, res) => {
    res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync('hello'))
  })
  const error = new Error('failed compressed response')
  const dispatcher = failingDispatcher(t, { error })

  const res = await fetch(origin, { dispatcher })
  await assertTerminated(res.text(), error)
})

test('integrity check rejects when the response fails', async (t) => {
  const origin = await serve(t, (req, res) => res.end('hello'))
  const error = new Error('failed before integrity check')
  const dispatcher = failingDispatcher(t, { error })

  const { error: rejection } = await settle(fetch(origin, {
    dispatcher,
    integrity: 'sha256-LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ='
  }))
  assert.ok(rejection instanceof TypeError)
  assert.equal(rejection.message, 'fetch failed')
  assert.equal(rejection.cause.message, 'terminated')
  assert.equal(rejection.cause.cause, error)
})

test('fetch rejects when the request body aborts before the response stream exists', async (t) => {
  const origin = await serve(t, (req, res) => res.end('hello'))
  let bodyController
  const body = new ReadableStream({
    start (controller) {
      bodyController = controller
      controller.enqueue(new Uint8Array([1]))
    }
  })

  const dispatcher = new Agent().compose((dispatch) => (opts, handler) => dispatch(opts, {
    onRequestStart: (...args) => handler.onRequestStart(...args),
    onResponseStart: (...args) => {
      bodyController.error(new DOMException('upload aborted', 'AbortError'))
      queueMicrotask(() => handler.onResponseStart(...args))
    },
    onResponseData: (...args) => queueMicrotask(() => handler.onResponseData(...args)),
    onResponseError: (...args) => handler.onResponseError(...args),
    onResponseEnd: (...args) => queueMicrotask(() => handler.onResponseEnd(...args))
  }))
  t.after(() => dispatcher.destroy())

  const { error } = await settle(fetch(origin, {
    dispatcher,
    method: 'POST',
    body,
    duplex: 'half'
  }).then((res) => res.text()))
  assert.equal(error?.name, 'AbortError')
})

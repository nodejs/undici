'use strict'

const { once } = require('node:events')
const { createServer } = require('node:net')
const { test } = require('node:test')
const { Agent, fetch } = require('..')

// https://github.com/nodejs/undici/issues/6372
//
// onResponseStart resolves the fetch dispatch promise. httpNetworkFetch
// attaches the listener that errors the response stream only after that
// promise settles. If onResponseError runs in the same turn, the stream
// used to stay pending.

function failingDispatcher (mode, error) {
  return new Agent().compose((dispatch) => (opts, handler) => dispatch(opts, {
    onRequestStart: (...args) => handler.onRequestStart?.(...args),
    onResponseStart: (...args) => handler.onResponseStart?.(...args),
    onResponseData: (...args) => handler.onResponseData?.(...args),
    onResponseError: (...args) => handler.onResponseError?.(...args),
    onResponseEnd: (controller) => {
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
  }))
}

async function withResponse (t, mode, read) {
  const sockets = new Set()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.once('data', () => {
      socket.write('HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 11\r\n\r\n{"ok":true}')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const error = new Error('failed at end')
  const dispatcher = failingDispatcher(mode, error)

  t.after(async () => {
    for (const socket of sockets) {
      socket.destroy()
    }
    await dispatcher.close()
    server.close()
  })

  const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { dispatcher })
  await read(t, res, error)
}

function assertTerminated (t, error) {
  return (err) => {
    t.assert.strictEqual(err instanceof TypeError && err.message === 'terminated', true)
    t.assert.strictEqual(err.cause, error)
    return true
  }
}

// Fail the assertion instead of leaving the body read pending forever.
function within (promise, ms = 1000) {
  promise.catch(() => {})
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('body did not settle')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

for (const mode of ['sync', 'defer', 'throw']) {
  test(`res.text() rejects when the response fails (${mode})`, { timeout: 5000 }, async (t) => {
    t.plan(3)
    await withResponse(t, mode, async (t, res, error) => {
      await t.assert.rejects(within(res.text()), assertTerminated(t, error))
    })
  })

  test(`res.json() rejects when the response fails (${mode})`, { timeout: 5000 }, async (t) => {
    t.plan(3)
    await withResponse(t, mode, async (t, res, error) => {
      await t.assert.rejects(within(res.json()), assertTerminated(t, error))
    })
  })

  test(`reader.read() rejects when the response fails (${mode})`, { timeout: 5000 }, async (t) => {
    t.plan(3)
    await withResponse(t, mode, async (t, res, error) => {
      const reader = res.body.getReader()
      await t.assert.rejects(within((async () => {
        let result = await reader.read()
        while (!result.done) {
          result = await reader.read()
        }
      })()), assertTerminated(t, error))
    })
  })
}

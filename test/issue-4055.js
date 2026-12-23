'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { setTimeout: sleep } = require('node:timers/promises')
const { Worker } = require('node:worker_threads')
const { Client, errors } = require('..')
const { eventLoopBlocker } = require('./utils/event-loop-blocker')

// https://github.com/nodejs/undici/issues/4055
// A FastTimer needs at least 499ms, so it always misses a response after 450ms.

async function setup (t, listener) {
  const server = createServer({ joinDuplicateHeaders: true }, listener)
  server.listen(0)
  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`)
  t.after(async () => {
    await client.destroy()
    server.closeAllConnections()
    server.close()
  })
  return client
}

test('headersTimeout below one second is honored', { timeout: 60000 }, async (t) => {
  const client = await setup(t, (req, res) => {
    setTimeout(() => res.end('late'), 450)
  })

  await t.assert.rejects(
    client.request({ path: '/', method: 'GET', headersTimeout: 200 }),
    errors.HeadersTimeoutError
  )
})

test('bodyTimeout below one second is honored', { timeout: 60000 }, async (t) => {
  const client = await setup(t, (req, res) => {
    res.write('a')
    setTimeout(() => res.end('late'), 450)
  })

  const { body } = await client.request({ path: '/', method: 'GET', bodyTimeout: 200 })
  await t.assert.rejects(body.text(), errors.BodyTimeoutError)
})

test('every chunk restarts a bodyTimeout below one second', { timeout: 60000 }, async (t) => {
  const client = await setup(t, async (req, res) => {
    for (let i = 0; i < 8; i++) {
      res.write('a')
      await sleep(100)
    }
    res.end()
  })

  const { body } = await client.request({ path: '/', method: 'GET', bodyTimeout: 500 })
  t.assert.strictEqual(await body.text(), 'a'.repeat(8))
})

test('data that arrived while the event loop was blocked prevents a timeout', { timeout: 60000 }, async (t) => {
  // The server needs its own thread to answer while this one is blocked.
  const worker = new Worker(`
    const { parentPort } = require('node:worker_threads')
    const server = require('node:http').createServer((req, res) => {
      res.write('a')
      setTimeout(() => res.end('b'), 50)
    })
    server.listen(0, () => parentPort.postMessage(server.address().port))
  `, { eval: true })
  t.after(() => worker.terminate())
  const [port] = await once(worker, 'message')

  const client = new Client(`http://localhost:${port}`)
  t.after(() => client.destroy())

  const { body } = await client.request({ path: '/', method: 'GET', bodyTimeout: 300 })
  eventLoopBlocker(600)
  t.assert.strictEqual(await body.text(), 'ab')
})

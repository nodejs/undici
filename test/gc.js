'use strict'
/* global WeakRef, FinalizationRegistry */

const { test, after } = require('node:test')
const { createServer } = require('node:net')
const { Client, Pool } = require('..')

const hasGC = typeof global.gc !== 'undefined'

if (hasGC) {
  setInterval(() => {
    global.gc()
  }, 100).unref()
}

test('gc should collect the client if, and only if, there are no active sockets', async t => {
  if (!hasGC) {
    throw new Error('gc is not available. Run with \'--expose-gc\'.')
  }
  t.plan(4, { wait: true })

  const server = createServer((socket) => {
    socket.write('HTTP/1.1 200 OK\r\n')
    socket.write('Content-Length: 0\r\n')
    socket.write('Keep-Alive: timeout=1s\r\n')
    socket.write('Connection: keep-alive\r\n')
    socket.write('\r\n\r\n')
  })
  after(() => server.close())

  let weakRef
  let disconnected = false

  const registry = new FinalizationRegistry((data) => {
    t.assert.strictEqual(data, 'test')
    t.assert.strictEqual(disconnected, true)
    t.assert.strictEqual(weakRef.deref(), undefined)
  })

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      keepAliveTimeoutThreshold: 100
    })
    client.once('disconnect', () => {
      disconnected = true
    })

    weakRef = new WeakRef(client)
    registry.register(client, 'test')

    client.request({
      path: '/',
      method: 'GET'
    }, (err, { body }) => {
      t.assert.ifError(err)
      body.resume()
    })
  })
})

test('gc should collect the pool if, and only if, there are no active sockets', async t => {
  if (!hasGC) {
    throw new Error('gc is not available. Run with \'--expose-gc\'.')
  }
  t.plan(4, { wait: true })

  const server = createServer((socket) => {
    socket.write('HTTP/1.1 200 OK\r\n')
    socket.write('Content-Length: 0\r\n')
    socket.write('Keep-Alive: timeout=1s\r\n')
    socket.write('Connection: keep-alive\r\n')
    socket.write('\r\n\r\n')
  })
  after(() => server.close())

  let weakRef
  let disconnected = false

  const registry = new FinalizationRegistry((data) => {
    t.assert.strictEqual(data, 'test')
    t.assert.strictEqual(disconnected, true)
    t.assert.strictEqual(weakRef.deref(), undefined)
  })

  server.listen(0, () => {
    const pool = new Pool(`http://localhost:${server.address().port}`, {
      connections: 1,
      keepAliveTimeoutThreshold: 500
    })

    pool.once('disconnect', () => {
      disconnected = true
    })

    weakRef = new WeakRef(pool)
    registry.register(pool, 'test')

    pool.request({
      path: '/',
      method: 'GET'
    }, (err, { body }) => {
      t.assert.ifError(err)
      body.resume()
    })
  })
})

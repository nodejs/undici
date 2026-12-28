'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const http = require('node:http')
const { Duplex } = require('node:stream')
const { once } = require('node:events')
const { Client } = require('..')
const { kBusy, kConnect, kNeedDrain } = require('../lib/core/symbols')

const flush = () => new Promise(setImmediate)

async function setupClient (t, clientOpts = {}) {
  let release = false
  const pending = []
  const server = http.createServer((_req, res) => {
    if (release) {
      res.end('ok')
    } else {
      pending.push(res)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`http://127.0.0.1:${server.address().port}`, clientOpts)
  t.after(async () => {
    for (const res of pending) res.destroy()
    await client.destroy()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  await new Promise((resolve) => client[kConnect](resolve))

  return {
    client,
    releaseAll () {
      release = true
      while (pending.length > 0) pending.shift().end('ok')
    }
  }
}

test('no spurious queued drain while busy, while valid drain still fires', async (t) => {
  const { client, releaseAll } = await setupClient(t, { pipelining: 2 })
  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })
  const drainBusyStates = []
  client.on('drain', () => drainBusyStates.push(client[kBusy]))

  const p1 = client.request({ path: '/1', method: 'GET', blocking: false })
  const p2 = client.request({ path: '/2', method: 'GET', blocking: false })
  assert.strictEqual(client[kNeedDrain], 2)

  // Queue emitDrainAsync microtask, then immediately fill the new slots before it runs.
  client.pipelining = 4
  assert.strictEqual(client[kNeedDrain], 1)
  const p3 = client.request({ path: '/3', method: 'GET', blocking: false })
  const p4 = client.request({ path: '/4', method: 'GET', blocking: false })
  assert.strictEqual(client[kNeedDrain], 2)

  await flush()
  assert.deepStrictEqual(drainBusyStates, [])

  const drainPromise = once(client, 'drain')
  releaseAll()
  for (const res of await Promise.all([p1, p2, p3, p4])) {
    await res.body.text()
  }

  await drainPromise
  assert.ok(drainBusyStates.length >= 1)
  assert.ok(drainBusyStates.every((busy) => busy === false))
})

test('queued drain re-checks kBusy when socket resets before microtask runs', async (t) => {
  let socket = null
  const client = new Client('http://localhost:1', {
    pipelining: 1,
    connect (_opts, cb) {
      socket = new Duplex({ read () {}, write (_c, _e, writeCb) { writeCb() } })
      process.nextTick(() => cb(null, socket))
    }
  })
  t.after(() => client.destroy())

  await new Promise((resolve) => client[kConnect](resolve))

  const drainBusyStates = []
  client.on('drain', () => drainBusyStates.push(client[kBusy]))

  const p1 = client.request({ path: '/1', method: 'GET', blocking: false })
  client.pipelining = 2
  assert.strictEqual(client[kNeedDrain], 1)

  // Connection: close sets socket[kReset] = true (kBusy === true) without calling _resume().
  socket.push(Buffer.from('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 4\r\n\r\n'))
  socket.emit('readable')
  assert.strictEqual(client[kNeedDrain], 1)
  assert.strictEqual(client[kBusy], true)

  await flush()
  assert.deepStrictEqual(drainBusyStates, [])
  assert.strictEqual(client[kNeedDrain], 2)

  const drainPromise = once(client, 'drain')
  socket.push(Buffer.from('done'))
  assert.strictEqual(await (await p1).body.text(), 'done')

  await drainPromise
  assert.deepStrictEqual(drainBusyStates, [false])
})

for (const method of ['close', 'destroy']) {
  test(`no spurious queued drain emitted after ${method}()`, async (t) => {
    const { client, releaseAll } = await setupClient(t, { pipelining: 1 })
    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })
    let drains = 0
    client.on('drain', () => { drains++ })

    const p1 = client.request({ path: '/1', method: 'GET', blocking: false }).catch(() => null)
    client.pipelining = 2
    assert.strictEqual(client[kNeedDrain], 1)

    const done = client[method]()
    await flush()
    assert.strictEqual(drains, 0)
    assert.strictEqual(client[kNeedDrain], 0)

    if (method === 'close') releaseAll()
    const res = await p1
    if (res) await res.body.text()
    await done

    assert.strictEqual(drains, 0)
  })
}

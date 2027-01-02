'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const { createServer } = require('node:http')
const net = require('node:net')
const { Readable } = require('node:stream')
const { Client, Pool, request } = require('..')

function trackUncaught (t) {
  const errors = []
  const onUncaught = (err) => { errors.push(err) }
  process.on('uncaughtException', onUncaught)
  t.after(() => process.removeListener('uncaughtException', onUncaught))
  return errors
}

// A connector that never completes, e.g. a TLS handshake that hangs.
function hangingConnector () {
  const sockets = []
  const connect = (opts, callback) => {
    const socket = new net.Socket()
    sockets.push(socket)
  }
  connect.destroy = () => { for (const s of sockets) s.destroy() }
  return connect
}

test('request() rejects when a Readable body errors while queued in a Pool', async (t) => {
  const uncaught = trackUncaught(t)

  let heldResolve
  const held = new Promise((resolve) => { heldResolve = resolve })
  let uploads = 0

  const server = createServer((req, res) => {
    if (req.url === '/hold') {
      req.resume()
      heldResolve(res)
    } else {
      if (req.url === '/upload') {
        uploads++
      }
      req.resume()
      res.end('ok')
    }
  })
  server.listen(0)
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections?.()
    server.close()
  })

  const pool = new Pool(`http://localhost:${server.address().port}`, { connections: 1 })
  t.after(() => pool.destroy())

  const first = pool.request({ path: '/hold', method: 'GET' })
  const heldRes = await held

  const uploadError = new Error('upload source failed')
  const body = new Readable({ read () {} })
  const queued = request(`http://localhost:${server.address().port}/upload`, {
    dispatcher: pool,
    method: 'POST',
    body
  })
  assert.strictEqual(pool.stats.queued, 1)

  body.destroy(uploadError)

  const err = await queued.then(() => null, (err) => err)
  assert.strictEqual(err, uploadError)
  assert.strictEqual(pool.stats.queued, 0)
  assert.strictEqual(body.destroyed, true)

  heldRes.end('released')
  const res = await first
  await res.body.dump()
  await pool.close()

  assert.strictEqual(uploads, 0)
  assert.deepStrictEqual(uncaught, [])
})

test('client.request() rejects when a Readable body errors while connecting', async (t) => {
  const uncaught = trackUncaught(t)

  const connect = hangingConnector()
  const client = new Client('http://localhost:1', { connect })
  t.after(() => {
    connect.destroy()
    return client.destroy()
  })

  const uploadError = new Error('upload source failed')
  const body = new Readable({ read () {} })
  const promise = client.request({ path: '/', method: 'POST', body })
  assert.strictEqual(client.stats.pending, 1)

  body.destroy(uploadError)

  const err = await promise.then(() => null, (err) => err)
  assert.strictEqual(err, uploadError)
  assert.strictEqual(client.stats.pending, 0)
  assert.strictEqual(body.destroyed, true)
  assert.deepStrictEqual(uncaught, [])
})

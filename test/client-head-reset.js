'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { Client } = require('..')

// Covers HEAD responses from servers that send a body anyway, with and
// without `reset: false`, see https://github.com/nodejs/undici/issues/6271.

const useMilo = ['1', 'true'].includes(process.env.UNDICI_USE_MILO)

const resets = [
  ['default', undefined],
  ['reset: true', true],
  ['reset: false', false]
]

// A complete response that a stray body may contain.
const injected = 'HTTP/1.1 200 OK\r\nX-Injected: 1\r\nContent-Length: 0\r\n\r\n'

// A raw server that calls respond(socket, index) for each request it reads,
// with the index of the request on its connection.
async function rawServer (t, respond) {
  const stats = { connections: 0 }
  const sockets = new Set()
  const server = createServer((socket) => {
    stats.connections++
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let pending = ''
    let requests = 0
    socket.on('data', (chunk) => {
      pending += chunk.toString()
      while (pending.includes('\r\n\r\n')) {
        pending = pending.slice(pending.indexOf('\r\n\r\n') + 4)
        respond(socket, requests++)
      }
    })
  })
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  server.listen(0)
  await once(server, 'listening')
  return { url: `http://localhost:${server.address().port}`, stats }
}

async function head (client, path, reset) {
  const opts = { path, method: 'HEAD' }
  if (reset !== undefined) opts.reset = reset
  const { statusCode, headers, body } = await client.request(opts)
  await body.dump()
  return { statusCode, injected: headers['x-injected'] === '1' }
}

test('HEAD with a well-behaved server', async (t) => {
  for (const [name, reset] of resets) {
    await t.test(name, async (t) => {
      const { url, stats } = await rawServer(t, (socket) => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n')
      })
      const client = new Client(url)
      t.after(() => client.destroy())

      for (let i = 0; i < 3; i++) {
        assert.deepEqual(await head(client, `/${i}`, reset), { statusCode: 200, injected: false })
      }
      assert.equal(stats.connections, reset === false ? 1 : 3)
    })
  }
})

test('HEAD with a body sent right after the headers drops the connection before reuse', { skip: useMilo && 'Milo does not validate idle sockets yet, see https://github.com/nodejs/undici/pull/6205' }, async (t) => {
  for (const [name, reset] of resets) {
    await t.test(name, async (t) => {
      const { url, stats } = await rawServer(t, (socket) => {
        socket.write('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello')
      })
      const client = new Client(url)
      t.after(() => client.destroy())

      for (let i = 0; i < 3; i++) {
        assert.deepEqual(await head(client, `/${i}`, reset), { statusCode: 200, injected: false })
      }
      assert.equal(stats.connections, 3)
    })
  }
})

test('HEAD with a body sent after the next request was written', async (t) => {
  for (const [name, reset] of resets) {
    await t.test(name, async (t) => {
      const { url, stats } = await rawServer(t, (socket, index) => {
        // The stray body of the first response on a connection arrives only
        // once the client has written the second request, so no idle check
        // can see it.
        socket.write((index === 1 ? injected : '') + 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n')
      })
      const client = new Client(url)
      t.after(() => client.destroy())

      assert.deepEqual(await head(client, '/0', reset), { statusCode: 200, injected: false })
      const second = await head(client, '/1', reset)
      if (reset === false) {
        // Reusing the connection hands the stray bytes to the next request.
        assert.deepEqual(second, { statusCode: 200, injected: true })
        assert.equal(stats.connections, 1)
      } else {
        assert.deepEqual(second, { statusCode: 200, injected: false })
        assert.equal(stats.connections, 2)
      }
    })
  }
})

test('pipelined HEAD with a body', async (t) => {
  for (const [name, reset] of resets) {
    await t.test(name, async (t) => {
      const { url, stats } = await rawServer(t, (socket) => {
        socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${injected.length}\r\n\r\n${injected}`)
      })
      const client = new Client(url, { pipelining: 10 })
      t.after(() => client.destroy())

      const results = await Promise.all([0, 1, 2].map((i) => head(client, `/${i}`, reset)))
      if (reset === false) {
        // The second request is written before the first response arrives, so
        // the first response's body is parsed as the second response.
        assert.deepEqual(results.map((result) => result.injected), [false, true, false])
        assert.equal(stats.connections, 1)
      } else {
        // HEAD blocks pipelining on its connection, so each request gets its own.
        assert.deepEqual(results.map((result) => result.injected), [false, false, false])
        assert.equal(stats.connections, 3)
      }
    })
  }
})

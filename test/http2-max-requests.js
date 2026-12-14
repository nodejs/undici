'use strict'

const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer, createSecureServer } = require('node:http2')
const { test } = require('node:test')
const pem = require('@metcoder95/https-pem')
const { H2CClient, Pool } = require('..')

async function get (client, path) {
  const { statusCode, body } = await client.request({ path, method: 'GET' })
  assert.equal(statusCode, 200)
  return body.text()
}

for (const secure of [false, true]) {
  test(`${secure ? 'HTTP/2' : 'h2c'} drains active streams and rotates at maxRequestsPerClient`, async (t) => {
    const server = secure
      ? createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
      : createServer()
    const sessions = new Map()
    server.on('session', (session) => sessions.set(session, sessions.size + 1))
    server.on('stream', (stream, headers) => {
      stream.respond({ ':status': 200 })
      if (headers[':path'] !== '/slow') {
        stream.end(String(sessions.get(stream.session)))
      }
    })
    await once(server.listen(0), 'listening')

    const client = secure
      ? new Pool(`https://localhost:${server.address().port}`, {
        allowH2: true,
        connections: 1,
        connect: { rejectUnauthorized: false },
        maxRequestsPerClient: 2
      })
      : new H2CClient(`http://localhost:${server.address().port}`, { maxRequestsPerClient: 2 })
    t.after(async () => {
      await client.destroy()
      await new Promise(resolve => server.close(resolve))
    })

    const firstStream = once(server, 'stream')
    const slow = get(client, '/slow')
    const [stream] = await firstStream
    // The second request can finish on the same session while the first is
    // still open. Requests beyond the limit must wait for that session to drain.
    const fast = get(client, '/0').then((session) => {
      assert.equal(session, '1')
      stream.end(String(sessions.get(stream.session)))
      return session
    })
    const responses = await Promise.all([
      slow,
      fast,
      ...Array.from({ length: 5 }, (_, i) => get(client, `/${i + 1}`))
    ])

    assert.deepEqual(responses, ['1', '1', '2', '2', '3', '3', '4'])
    assert.equal(sessions.size, 4)
  })
}

test('h2c retires a session at the limit even when there is no queued request', async (t) => {
  const server = createServer()
  let sessions = 0
  server.on('session', () => { sessions++ })
  server.on('stream', (stream) => {
    stream.respond({ ':status': 200 })
    stream.end(String(sessions))
  })
  await once(server.listen(0), 'listening')

  const client = new H2CClient(`http://localhost:${server.address().port}`, { maxRequestsPerClient: 1 })
  t.after(async () => {
    await client.destroy()
    await new Promise(resolve => server.close(resolve))
  })

  const disconnected = once(client, 'disconnect')
  assert.equal(await get(client, '/'), '1')
  const [, , err] = await disconnected
  assert.equal(err.message, 'max requests per client reached')
  assert.equal(sessions, 1)
  assert.equal(await get(client, '/'), '2')
})

test('h2c keeps reusing the session when maxRequestsPerClient is zero', async (t) => {
  const server = createServer()
  let sessions = 0
  server.on('session', () => { sessions++ })
  server.on('stream', (stream) => {
    stream.respond({ ':status': 200 })
    stream.end(String(sessions))
  })
  await once(server.listen(0), 'listening')

  const client = new H2CClient(`http://localhost:${server.address().port}`, { maxRequestsPerClient: 0 })
  t.after(async () => {
    await client.destroy()
    await new Promise(resolve => server.close(resolve))
  })

  for (let i = 0; i < 3; i++) {
    assert.equal(await get(client, '/'), '1')
  }
  assert.equal(sessions, 1)
})

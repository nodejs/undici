'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { fetch } = require('../..')

async function startServer (handler) {
  const server = createServer(handler)
  server.listen(0)
  await once(server, 'listening')
  return server
}

test('fetch failure carries the method and the url without query or hash', async (t) => {
  const error = await fetch('http://127.0.0.1:34567/a/b?q=1#frag', { method: 'POST' })
    .catch((err) => err)

  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'fetch failed')
  t.assert.strictEqual(error.method, 'POST')
  t.assert.strictEqual(error.url, 'http://127.0.0.1:34567/a/b')
  t.assert.ok(error.cause)
  t.assert.ok(Object.hasOwn(error, 'method'))
  t.assert.ok(Object.hasOwn(error, 'url'))
  t.assert.strictEqual({ ...error }.url, 'http://127.0.0.1:34567/a/b')
})

test('a network error raised before dispatch still carries the request context', async (t) => {
  const error = await fetch('http://127.0.0.1:1/blocked-port').catch((err) => err)

  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'fetch failed')
  t.assert.strictEqual(error.method, 'GET')
  t.assert.strictEqual(error.url, 'http://127.0.0.1:1/blocked-port')
})

test('a failing data: URL reports the scheme, not the payload', async (t) => {
  const error = await fetch('data:image/png;base64,!!!!').catch((err) => err)

  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'fetch failed')
  t.assert.strictEqual(error.method, 'GET')
  t.assert.strictEqual(error.url, 'data:')
})

test('the url is the hop that failed when a redirect is followed', async (t) => {
  const seen = []
  const server = await startServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)

    if (req.url.startsWith('/start')) {
      res.writeHead(302, { location: '/final?secret=1' })
      res.end()
      return
    }

    res.writeHead(200)
    res.write('12345')
    setTimeout(() => res.socket.destroy(), 10)
  })
  t.after(() => server.close())

  const { port } = server.address()

  const response = await fetch(`http://127.0.0.1:${port}/start?token=1`, { method: 'PUT' })
  const error = await response.text().catch((err) => err)

  t.assert.deepStrictEqual(seen, ['PUT /start?token=1', 'PUT /final?secret=1'])
  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'terminated')
  t.assert.strictEqual(error.method, 'PUT')
  t.assert.strictEqual(error.url, `http://127.0.0.1:${port}/final`)
})

test('a redirect to a port that refuses the connection reports that hop', async (t) => {
  const dead = createServer()
  dead.listen(0)
  await once(dead, 'listening')
  const deadPort = dead.address().port
  await new Promise((resolve) => dead.close(resolve))

  const server = await startServer((req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${deadPort}/final?secret=1` })
    res.end()
  })
  t.after(() => server.close())

  const { port } = server.address()

  const error = await fetch(`http://127.0.0.1:${port}/start?token=1`, { method: 'PUT' })
    .catch((err) => err)

  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'fetch failed')
  t.assert.strictEqual(error.cause.code, 'ECONNREFUSED')
  t.assert.strictEqual(error.method, 'PUT')
  t.assert.strictEqual(error.url, `http://127.0.0.1:${deadPort}/final`)
})

test('the body-phase terminated error carries the same context', async (t) => {
  const server = await startServer((req, res) => {
    res.writeHead(200)
    res.write('12345')
    setTimeout(() => res.socket.destroy(), 10)
  })
  t.after(() => server.close())

  const { port } = server.address()

  const response = await fetch(`http://127.0.0.1:${port}/body?token=1`, { method: 'DELETE' })
  const error = await response.text().catch((err) => err)

  t.assert.ok(error instanceof TypeError)
  t.assert.strictEqual(error.message, 'terminated')
  t.assert.strictEqual(error.method, 'DELETE')
  t.assert.strictEqual(error.url, `http://127.0.0.1:${port}/body`)
})

test('an aborted fetch keeps its AbortError and does not get the properties', async (t) => {
  const server = await startServer((req, res) => {
    setTimeout(() => res.end('late'), 50)
  })
  t.after(() => server.close())

  const { port } = server.address()
  const controller = new AbortController()
  const promise = fetch(`http://127.0.0.1:${port}/slow`, { signal: controller.signal })
  controller.abort()

  const error = await promise.catch((err) => err)

  t.assert.strictEqual(error.name, 'AbortError')
})

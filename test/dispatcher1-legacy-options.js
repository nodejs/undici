'use strict'

const assert = require('node:assert')
const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { Agent, Dispatcher1Wrapper } = require('..')

async function startServer (t) {
  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/final' }).end()
    } else if (req.url === '/missing') {
      res.writeHead(404).end('missing')
    } else {
      res.end(`ok ${req.method}`)
    }
  })
  server.listen(0)
  await once(server, 'listening')
  t.after(() => server.close())
  return `http://localhost:${server.address().port}`
}

function legacyRequest (dispatcher, opts) {
  return new Promise((resolve, reject) => {
    let statusCode
    const chunks = []
    dispatcher.dispatch(opts, {
      onConnect () {},
      onHeaders (status) {
        statusCode = status
        return true
      },
      onData (chunk) {
        chunks.push(chunk)
        return true
      },
      onComplete () {
        resolve({ statusCode, body: Buffer.concat(chunks).toString() })
      },
      onError: reject
    })
  })
}

test('Dispatcher1Wrapper follows redirects for legacy maxRedirections', async t => {
  const origin = await startServer(t)
  const dispatcher = new Dispatcher1Wrapper(new Agent())
  t.after(() => dispatcher.close())

  const get = await legacyRequest(dispatcher, { origin, path: '/redirect', method: 'GET', maxRedirections: 1 })
  assert.deepStrictEqual(get, { statusCode: 200, body: 'ok GET' })

  const post = await legacyRequest(dispatcher, { origin, path: '/redirect', method: 'POST', body: 'hello', maxRedirections: 1 })
  assert.deepStrictEqual(post, { statusCode: 200, body: 'ok GET' })
})

test('Dispatcher1Wrapper leaves legacy throwOnError to the caller', async t => {
  const origin = await startServer(t)
  const dispatcher = new Dispatcher1Wrapper(new Agent())
  t.after(() => dispatcher.close())

  const result = await legacyRequest(dispatcher, { origin, path: '/missing', method: 'GET', throwOnError: true })
  assert.deepStrictEqual(result, { statusCode: 404, body: 'missing' })
})

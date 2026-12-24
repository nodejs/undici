'use strict'

const { AsyncLocalStorage } = require('node:async_hooks')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { Client, interceptors, request } = require('../..')

test('redirects preserve the request context on a reused connection', async (t) => {
  const sockets = new Set()
  const server = createServer((req, res) => {
    sockets.add(req.socket)
    if (req.url === '/start') {
      res.writeHead(302, { location: '/end' })
    }
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  // Observe each hop before await restores the caller's context.
  const storage = new AsyncLocalStorage()
  const contexts = []
  const recordContext = dispatch => (opts, handler) => {
    contexts.push([opts.path, storage.getStore()])
    return dispatch(opts, handler)
  }

  const origin = `http://127.0.0.1:${server.address().port}`
  const dispatcher = new Client(origin).compose(recordContext, interceptors.redirect({ maxRedirections: 1 }))
  t.after(() => dispatcher.close())

  async function get (path) {
    const { body } = await request(origin + path, { dispatcher })
    await body.dump()
  }

  await storage.run('A', get, '/warmup')
  await storage.run('B', get, '/start')

  t.assert.strictEqual(sockets.size, 1)
  t.assert.deepStrictEqual(contexts, [['/warmup', 'A'], ['/start', 'B'], ['/end', 'B']])
})

'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { tspl } = require('@matteo.collina/tspl')
const { Agent, Client, Pool, interceptors: { redirect, dns } } = require('../..')

async function startServer () {
  const server = createServer((req, res) => {
    server.requests++
    if (req.method === 'POST') {
      res.writeHead(303, { location: '/todos' }).end()
    } else if (req.url === '/self') {
      res.writeHead(302, { location: '/self' }).end()
    } else if (req.url === '/canon?utm=1') {
      res.writeHead(301, { location: '/canon' }).end()
    } else {
      res.end(req.url)
    }
  })
  server.requests = 0
  server.listen(0)
  after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  return server
}

const dispatchers = {
  Agent: () => new Agent(),
  Client: (origin) => new Client(origin),
  Pool: (origin) => new Pool(origin)
}

for (const [name, create] of Object.entries(dispatchers)) {
  test(`${name} follows a redirect back to an already requested URL`, async (t) => {
    t = tspl(t, { plan: 4 })

    const server = await startServer()
    const origin = `http://localhost:${server.address().port}`
    const dispatcher = create(origin).compose(redirect({ maxRedirections: 3 }))
    after(() => dispatcher.close())

    const posted = await dispatcher.request({ origin, method: 'POST', path: '/todos', body: 'a=1' })
    t.strictEqual(posted.statusCode, 200)
    t.strictEqual(await posted.body.text(), '/todos')

    const canonical = await dispatcher.request({ origin, method: 'GET', path: '/canon', query: { utm: 1 } })
    t.strictEqual(canonical.statusCode, 200)
    t.strictEqual(await canonical.body.text(), '/canon')

    await t.completed
  })

  test(`${name} stops a same-origin loop at maxRedirections`, async (t) => {
    t = tspl(t, { plan: 3 })

    const server = await startServer()
    const origin = `http://localhost:${server.address().port}`
    const dispatcher = create(origin).compose(redirect({ maxRedirections: 3 }))
    after(() => dispatcher.close())

    const response = await dispatcher.request({ origin, method: 'GET', path: '/self' })
    await response.body.dump()
    t.strictEqual(response.statusCode, 302)
    t.strictEqual(server.requests, 4)

    await t.rejects(
      dispatcher.request({ origin, method: 'GET', path: '/self', throwOnMaxRedirect: true }),
      { code: 'UND_ERR_REDIRECT_MAX' }
    )

    await t.completed
  })
}

test('follows a redirect to the same URL when dns rewrites the origin', async (t) => {
  t = tspl(t, { plan: 2 })

  const server = await startServer()
  const agent = new Agent().compose(redirect({ maxRedirections: 3 }), dns())
  after(() => agent.close())

  const response = await agent.request({
    origin: `http://localhost:${server.address().port}`,
    method: 'POST',
    path: '/todos',
    body: 'a=1'
  })

  t.strictEqual(response.statusCode, 200)
  t.strictEqual(await response.body.text(), '/todos')

  await t.completed
})

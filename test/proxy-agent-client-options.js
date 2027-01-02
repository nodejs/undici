'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { ProxyAgent, EnvHttpProxyAgent, Socks5ProxyAgent, request } = require('..')
const { TestSocks5Server } = require('./fixtures/socks5-test-server')

// The options that configure a client (timeouts, connection limit, ...) must
// reach the client that carries the request on every proxy route, not only on
// a CONNECT tunnel.

const options = { headersTimeout: 200, bodyTimeout: 200, connections: 2 }

async function listen (t, handler) {
  const server = createServer(handler)
  let open = 0
  const stats = { peak: 0 }
  server.on('connection', (socket) => {
    stats.peak = Math.max(stats.peak, ++open)
    socket.on('close', () => open--)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  return { url: `http://127.0.0.1:${server.address().port}`, stats }
}

function handler (req, res) {
  if (req.url.endsWith('/stall')) {
    res.write('x')
  } else if (req.url.endsWith('/ok')) {
    setTimeout(() => res.end('ok'), 50)
  }
}

const routes = {
  'ProxyAgent forwarding': (http) => new ProxyAgent({ uri: http, ...options }),
  'EnvHttpProxyAgent forwarding': (http) => new EnvHttpProxyAgent({ httpProxy: http, noProxy: '', ...options }),
  'ProxyAgent over SOCKS5': (_http, socks) => new ProxyAgent({ uri: socks, ...options }),
  Socks5ProxyAgent: (_http, socks) => new Socks5ProxyAgent(socks, options)
}

for (const [name, create] of Object.entries(routes)) {
  test(`${name} applies client options`, { timeout: 30000 }, async (t) => {
    // Answers absolute-form requests itself, so it is both proxy and target.
    const { url, stats } = await listen(t, handler)
    const socksServer = new TestSocks5Server()
    const { port } = await socksServer.listen(0, '127.0.0.1')
    t.after(() => socksServer.close())

    const dispatcher = create(url, `socks5://127.0.0.1:${port}`)
    t.after(() => dispatcher.destroy())

    const bodies = await Promise.all(Array.from({ length: 6 }, async () => {
      const { body } = await request(`${url}/ok`, { dispatcher })
      return body.text()
    }))
    t.assert.deepStrictEqual(bodies, Array(6).fill('ok'))
    t.assert.strictEqual(stats.peak, 2)

    await t.assert.rejects(request(`${url}/slow`, { dispatcher }), { code: 'UND_ERR_HEADERS_TIMEOUT' })

    const { body } = await request(`${url}/stall`, { dispatcher })
    await t.assert.rejects(body.text(), { code: 'UND_ERR_BODY_TIMEOUT' })
  })
}

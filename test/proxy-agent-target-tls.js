'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { once } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { createServer } = require('node:https')
const { createServer: createHttpServer } = require('node:http')
const { createProxy } = require('proxy')
const { ProxyAgent, request, buildConnector } = require('..')
const { TestSocks5Server } = require('./fixtures/socks5-test-server')

const ca = readFileSync(join(__dirname, 'fixtures', 'ca.pem'), 'utf8')
const key = readFileSync(join(__dirname, 'fixtures', 'key.pem'), 'utf8')
const cert = readFileSync(join(__dirname, 'fixtures', 'cert.pem'), 'utf8')

function pinned () {
  return new Error('pinned')
}

function accepted () {}

async function startServer (t) {
  const server = createServer({ key, cert }, (req, res) => {
    res.end('ok')
  })
  // The SOCKS5 test server does not close its upstream socket when the client
  // goes away, which would leave a TLS handshake pending on the target.
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.listen(0)
  await once(server, 'listening')
  t.after(() => {
    server.close()
    for (const socket of sockets) {
      socket.destroy()
    }
  })
  return `https://localhost:${server.address().port}`
}

async function startProxy (t) {
  const proxy = createProxy(createHttpServer())
  proxy.listen(0)
  await once(proxy, 'listening')
  t.after(() => proxy.close())
  return proxy
}

async function startTlsProxy (t) {
  const proxy = createProxy(createServer({ key, cert }))
  proxy.listen(0)
  await once(proxy, 'listening')
  t.after(() => proxy.close())
  return proxy
}

// Each proxy returns the ProxyAgent options that select it and the number of
// tunnels it has opened so far.
const proxies = {
  async 'http:// proxy' (t) {
    const proxy = await startProxy(t)
    let tunnels = 0
    proxy.on('connect', () => tunnels++)
    return { opts: { uri: `http://localhost:${proxy.address().port}` }, tunnels: () => tunnels }
  },
  async 'https:// proxy' (t) {
    const proxy = await startTlsProxy(t)
    let tunnels = 0
    proxy.on('connect', () => tunnels++)
    return {
      opts: { uri: `https://localhost:${proxy.address().port}`, proxyTls: { ca, servername: 'agent1' } },
      tunnels: () => tunnels
    }
  },
  async 'socks5:// proxy' (t) {
    const proxy = new TestSocks5Server()
    const { port } = await proxy.listen(0, '127.0.0.1')
    t.after(() => proxy.close())
    let tunnels = 0
    proxy.server.on('connection', () => tunnels++)
    return { opts: { uri: `socks5://127.0.0.1:${port}` }, tunnels: () => tunnels }
  }
}

const precedenceCases = [
  {
    name: 'connect over requestTls',
    opts: {
      requestTls: { ca, servername: 'agent1', checkServerIdentity: accepted },
      connect: { checkServerIdentity: pinned }
    },
    rejects: true
  },
  {
    name: 'connect over requestTls (reversed)',
    opts: {
      requestTls: { ca, servername: 'agent1', checkServerIdentity: pinned },
      connect: { checkServerIdentity: accepted }
    },
    rejects: false
  },
  {
    name: 'requestTls over tls',
    opts: {
      tls: { ca, servername: 'agent1', checkServerIdentity: accepted },
      requestTls: { checkServerIdentity: pinned }
    },
    rejects: true
  },
  {
    name: 'requestTls over tls (reversed)',
    opts: {
      tls: { ca, servername: 'agent1', checkServerIdentity: pinned },
      requestTls: { checkServerIdentity: accepted }
    },
    rejects: false
  },
  {
    name: 'connect over tls',
    opts: {
      tls: { ca, servername: 'agent1', checkServerIdentity: accepted },
      connect: { checkServerIdentity: pinned }
    },
    rejects: true
  },
  {
    name: 'connect over tls (reversed)',
    opts: {
      tls: { ca, servername: 'agent1', checkServerIdentity: pinned },
      connect: { checkServerIdentity: accepted }
    },
    rejects: false
  }
]

for (const [proxyName, startProxyRoute] of Object.entries(proxies)) {
  test(`connect TLS options are applied to the target through the ${proxyName}`, async (t) => {
    const origin = await startServer(t)
    const route = await startProxyRoute(t)

    const pinnedDispatcher = new ProxyAgent({
      ...route.opts,
      connect: { ca, servername: 'agent1', checkServerIdentity: pinned }
    })
    t.after(() => pinnedDispatcher.close())

    await assert.rejects(request(origin, { dispatcher: pinnedDispatcher }), { message: 'pinned' })
    assert.ok(route.tunnels() > 0)

    const dispatcher = new ProxyAgent({
      ...route.opts,
      connect: { ca, servername: 'agent1' }
    })
    t.after(() => dispatcher.close())

    const { statusCode, body } = await request(origin, { dispatcher })
    assert.strictEqual(statusCode, 200)
    assert.strictEqual(await body.text(), 'ok')
  })

  test(`top-level tls options are applied to the target through the ${proxyName}`, async (t) => {
    const origin = await startServer(t)
    const route = await startProxyRoute(t)

    const pinnedDispatcher = new ProxyAgent({
      ...route.opts,
      tls: { ca, servername: 'agent1', checkServerIdentity: pinned }
    })
    t.after(() => pinnedDispatcher.close())

    await assert.rejects(request(origin, { dispatcher: pinnedDispatcher }), { message: 'pinned' })
    assert.ok(route.tunnels() > 0)

    const dispatcher = new ProxyAgent({
      ...route.opts,
      tls: { ca, servername: 'agent1' }
    })
    t.after(() => dispatcher.close())

    const { statusCode, body } = await request(origin, { dispatcher })
    assert.strictEqual(statusCode, 200)
    assert.strictEqual(await body.text(), 'ok')
  })

  test(`tls, connect and requestTls combine like EnvHttpProxyAgent through the ${proxyName}`, async (t) => {
    const origin = await startServer(t)
    const route = await startProxyRoute(t)

    for (const { name, opts, rejects } of precedenceCases) {
      const dispatcher = new ProxyAgent({ ...route.opts, ...opts })
      t.after(() => dispatcher.close())

      if (rejects) {
        await assert.rejects(request(origin, { dispatcher }), { message: 'pinned' }, name)
      } else {
        const { statusCode, body } = await request(origin, { dispatcher })
        assert.strictEqual(statusCode, 200, name)
        assert.strictEqual(await body.text(), 'ok', name)
      }
    }

    assert.ok(route.tunnels() >= precedenceCases.length)
  })
}

test('the caller\'s requestTls, connect and tls objects are not modified', async (t) => {
  const origin = await startServer(t)
  const proxy = await startProxy(t)

  const requestTls = { servername: 'agent1' }
  const connect = { checkServerIdentity: accepted }
  const tls = { ca }
  const dispatcher = new ProxyAgent({ uri: `http://localhost:${proxy.address().port}`, requestTls, connect, tls })
  t.after(() => dispatcher.close())

  const { statusCode, body } = await request(origin, { dispatcher })
  assert.strictEqual(statusCode, 200)
  assert.strictEqual(await body.text(), 'ok')
  assert.deepStrictEqual(requestTls, { servername: 'agent1' })
  assert.deepStrictEqual(connect, { checkServerIdentity: accepted })
  assert.deepStrictEqual(tls, { ca })
})

test('a connect function is not used, and requestTls still applies', async (t) => {
  const origin = await startServer(t)
  const proxy = await startProxy(t)
  let tunnels = 0
  proxy.on('connect', () => tunnels++)

  const connector = buildConnector({ ca, servername: 'agent1' })
  let calls = 0
  const dispatcher = new ProxyAgent({
    uri: `http://localhost:${proxy.address().port}`,
    requestTls: { ca, servername: 'agent1', checkServerIdentity: pinned },
    connect (opts, cb) {
      calls++
      return connector(opts, cb)
    }
  })
  t.after(() => dispatcher.close())

  await assert.rejects(request(origin, { dispatcher }), { message: 'pinned' })
  assert.strictEqual(calls, 0)
  assert.strictEqual(tunnels, 1)
})

test('proxyTls and connect each apply only to their own connection', async (t) => {
  const origin = await startServer(t)
  const proxy = await startTlsProxy(t)
  let tunnels = 0
  proxy.on('connect', () => tunnels++)
  const uri = `https://localhost:${proxy.address().port}`

  const checked = []
  const dispatcher = new ProxyAgent({
    uri,
    proxyTls: { ca, servername: 'agent1', checkServerIdentity: () => { checked.push('proxy') } },
    connect: { ca, servername: 'agent1', checkServerIdentity: () => { checked.push('target') } }
  })
  t.after(() => dispatcher.close())

  const { statusCode, body } = await request(origin, { dispatcher })
  assert.strictEqual(statusCode, 200)
  assert.strictEqual(await body.text(), 'ok')
  assert.deepStrictEqual(checked, ['proxy', 'target'])
  assert.strictEqual(tunnels, 1)

  // The CA trusted for the proxy is not trusted for the target...
  const proxyOnly = new ProxyAgent({ uri, proxyTls: { ca, servername: 'agent1' } })
  t.after(() => proxyOnly.close())
  await assert.rejects(request(origin, { dispatcher: proxyOnly }), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })
  assert.strictEqual(tunnels, 2)

  // ...and the CA trusted for the target is not trusted for the proxy.
  const targetOnly = new ProxyAgent({ uri, connect: { ca, servername: 'agent1' } })
  t.after(() => targetOnly.close())
  await assert.rejects(request(origin, { dispatcher: targetOnly }), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })
  assert.strictEqual(tunnels, 2)
})

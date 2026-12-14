'use strict'

const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { once } = require('node:events')
const { createServer } = require('node:https')
const { createServer: createHttpServer } = require('node:http')
const { Agent, interceptors } = require('../../')
const { makeDeduplicationKey } = require('../../lib/util/cache')

const fixture = (name) => readFileSync(join(__dirname, '..', 'fixtures', name))

// The certificate is only valid for `agent1`: accept it for any name, since
// these tests are about which responses are shared, not about TLS.
const connect = { ca: fixture('ca.pem'), checkServerIdentity: () => undefined }

async function setup (t, interceptorsToCompose, { delay = 0 } = {}) {
  const requests = []
  const server = createServer({ key: fixture('key.pem'), cert: fixture('cert.pem') }, (req, res) => {
    const sni = req.socket.servername || 'none'
    requests.push({ method: req.method, sni })
    res.setHeader('cache-control', 'public, max-age=60')
    setTimeout(() => res.end(`sni=${sni}`), delay)
  })

  server.listen(0)
  await once(server, 'listening')

  const agent = new Agent({ connect }).compose(...interceptorsToCompose)

  t.after(async () => {
    server.close()
    await agent.close()
  })

  const origin = `https://localhost:${server.address().port}`

  async function get (servername, { method = 'GET', headers } = {}) {
    const res = await agent.request({ origin, path: '/p', method, servername, headers })
    return { statusCode: res.statusCode, body: await res.body.text() }
  }

  return { requests, get }
}

for (const type of ['shared', 'private']) {
  test(`cache ${type}: different servernames do not share an entry`, async (t) => {
    const { requests, get } = await setup(t, [interceptors.cache({ type })])

    t.assert.strictEqual((await get('a.example')).body, 'sni=a.example')
    t.assert.strictEqual((await get('b.example')).body, 'sni=b.example')
    t.assert.strictEqual(requests.length, 2)

    // The servername overrides are not cached either.
    t.assert.strictEqual((await get('a.example')).body, 'sni=a.example')
    t.assert.strictEqual(requests.length, 3)
  })

  test(`cache ${type}: a mismatched servername neither reads nor writes the origin's entry`, async (t) => {
    const { requests, get } = await setup(t, [interceptors.cache({ type })])

    t.assert.strictEqual((await get('b.example')).body, 'sni=b.example')

    // Nothing was stored for the origin.
    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual(requests.length, 2)

    // The origin's entry is not served to a mismatched servername.
    t.assert.strictEqual((await get('b.example')).body, 'sni=b.example')
    t.assert.strictEqual(requests.length, 3)

    // The origin's entry is still cached.
    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual(requests.length, 3)
  })

  test(`cache ${type}: a servername equal to the origin's host name is cached`, async (t) => {
    const { requests, get } = await setup(t, [interceptors.cache({ type })])

    t.assert.strictEqual((await get('localhost')).body, 'sni=localhost')
    t.assert.strictEqual((await get('LocalHost')).body, 'sni=localhost')
    t.assert.strictEqual((await get('')).body, 'sni=localhost')
    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual(requests.length, 1)
  })

  test(`cache ${type}: only-if-cached with a mismatched servername returns 504`, async (t) => {
    const { requests, get } = await setup(t, [interceptors.cache({ type })])

    t.assert.strictEqual((await get()).body, 'sni=localhost')

    const res = await get('b.example', { headers: { 'cache-control': 'only-if-cached' } })
    t.assert.strictEqual(res.statusCode, 504)
    t.assert.strictEqual(requests.length, 1)
  })

  test(`cache ${type}: an unsafe method with a mismatched servername does not invalidate the origin's entry`, async (t) => {
    const { requests, get } = await setup(t, [interceptors.cache({ type })])

    t.assert.strictEqual((await get()).body, 'sni=localhost')
    await get('b.example', { method: 'DELETE' })
    t.assert.strictEqual(requests.length, 2)

    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual(requests.length, 2)
  })
}

test('cache: the servername set by the dns interceptor is cached in either order', async (t) => {
  for (const order of [
    [interceptors.cache(), interceptors.dns()],
    [interceptors.dns(), interceptors.cache()]
  ]) {
    const { requests, get } = await setup(t, order)

    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual((await get()).body, 'sni=localhost')
    t.assert.strictEqual(requests.length, 1)
  }
})

test('cache: a servername on an http: origin is cached', async (t) => {
  let requests = 0
  const server = createHttpServer((req, res) => {
    requests++
    res.setHeader('cache-control', 'public, max-age=60')
    res.end('ok')
  })
  server.listen(0)
  await once(server, 'listening')

  const agent = new Agent().compose(interceptors.cache())
  t.after(async () => {
    server.close()
    await agent.close()
  })

  const origin = `http://localhost:${server.address().port}`
  for (const servername of ['a.example', 'b.example']) {
    const res = await agent.request({ origin, path: '/p', method: 'GET', servername })
    t.assert.strictEqual(await res.body.text(), 'ok')
  }
  t.assert.strictEqual(requests, 1)
})

test('deduplicate: concurrent requests with different servernames are sent separately', async (t) => {
  const { requests, get } = await setup(t, [interceptors.deduplicate()], { delay: 50 })

  const [a, b] = await Promise.all([get('a.example'), get('b.example')])
  t.assert.strictEqual(a.body, 'sni=a.example')
  t.assert.strictEqual(b.body, 'sni=b.example')
  t.assert.strictEqual(requests.length, 2)
})

test('deduplicate: concurrent requests with the same servername are deduplicated', async (t) => {
  const { requests, get } = await setup(t, [interceptors.deduplicate()], { delay: 50 })

  const [a, b] = await Promise.all([get('a.example'), get('a.example')])
  t.assert.strictEqual(a.body, 'sni=a.example')
  t.assert.strictEqual(b.body, 'sni=a.example')
  t.assert.strictEqual(requests.length, 1)

  const [c, d] = await Promise.all([get(), get()])
  t.assert.strictEqual(c.body, 'sni=localhost')
  t.assert.strictEqual(d.body, 'sni=localhost')
  t.assert.strictEqual(requests.length, 2)
})

test('makeDeduplicationKey includes the servername only when set', (t) => {
  const cacheKey = { origin: 'https://localhost', method: 'GET', path: '/', headers: { accept: '*/*' } }

  const plain = makeDeduplicationKey(cacheKey)
  t.assert.strictEqual(plain, JSON.stringify(['https://localhost', 'GET', '/', { accept: '*/*' }]))
  t.assert.strictEqual(makeDeduplicationKey(cacheKey, undefined, ''), plain)
  t.assert.notStrictEqual(makeDeduplicationKey(cacheKey, undefined, 'a.example'), plain)
  t.assert.notStrictEqual(
    makeDeduplicationKey(cacheKey, undefined, 'a.example'),
    makeDeduplicationKey(cacheKey, undefined, 'b.example')
  )
})

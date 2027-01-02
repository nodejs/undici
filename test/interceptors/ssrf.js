'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { createServer: createSecureServer } = require('node:https')
const { once } = require('node:events')

const { tspl } = require('@matteo.collina/tspl')
const pem = require('@metcoder95/https-pem')

const { interceptors, Agent, errors, fetch } = require('../..')
const { ssrf, redirect } = interceptors

const { classifyAddress } = ssrf

const isSSRFError = (err) => err instanceof errors.SSRFError && err.code === 'UND_ERR_SSRF'

// A local server used as the observable side effect: when SSRF protection
// works, the server must never see a request it should not have received.
async function createCountingServer () {
  const server = createServer((req, res) => {
    server.requests = (server.requests ?? 0) + 1
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('ok')
  })
  server.requests = 0
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

test('Should validate options', t => {
  t = tspl(t, { plan: 7 })

  t.throws(() => ssrf({ allowProtocols: 'https:' }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ allowProtocols: ['https'] }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ denyProtocols: [42] }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ allowHosts: 'example.com' }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ denyHosts: [''] }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ allowAddresses: ['not-an-ip'] }), { code: 'UND_ERR_INVALID_ARG' })
  t.throws(() => ssrf({ lookup: 'dns' }), { code: 'UND_ERR_INVALID_ARG' })

  t.end()
})

test('classifyAddress blocks internal and special ranges (IPv4)', t => {
  t = tspl(t, { plan: 16 })

  const blocked = [
    '0.0.0.0',
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254', // cloud metadata endpoint
    '100.64.0.1', // CGNAT
    '192.0.0.1',
    '192.0.2.1', // TEST-NET-1
    '198.51.100.7', // TEST-NET-2
    '203.0.113.9', // TEST-NET-3
    '198.18.0.1', // benchmarking
    '224.0.0.1', // multicast
    '255.255.255.255' // broadcast
  ]
  for (const address of blocked) {
    t.equal(classifyAddress(address), 'blocked', `${address} must be blocked`)
  }

  t.end()
})

test('classifyAddress blocks internal and special ranges (IPv6)', t => {
  t = tspl(t, { plan: 10 })

  const blocked = [
    '::',
    '::1',
    'fc00::1', // unique local
    'fd12:3456:789a::1', // unique local
    'fe80::1', // link-local
    'ff02::1', // multicast
    '::ffff:127.0.0.1', // IPv4-mapped loopback
    '::ffff:169.254.169.254', // IPv4-mapped metadata
    '2001:db8::1', // documentation
    '64:ff9b::7f00:1' // NAT64-embedded loopback
  ]
  for (const address of blocked) {
    t.equal(classifyAddress(address), 'blocked', `${address} must be blocked`)
  }

  t.end()
})

test('classifyAddress accepts public addresses', t => {
  t = tspl(t, { plan: 5 })

  t.equal(classifyAddress('93.184.216.34'), 'public')
  t.equal(classifyAddress('8.8.8.8'), 'public')
  t.equal(classifyAddress('2606:4700:4700::1111'), 'public')
  t.equal(classifyAddress('::ffff:8.8.8.8'), 'public') // IPv4-mapped public
  t.equal(classifyAddress('2001:4860:4860::8888'), 'public')

  t.end()
})

test('classifyAddress honors explicitly allowed addresses', t => {
  t = tspl(t, { plan: 3 })

  const allowed = new Set(['169.254.169.254', '127.0.0.1'])
  t.equal(classifyAddress('169.254.169.254', allowed), 'allowed')
  t.equal(classifyAddress('127.0.0.1', allowed), 'allowed')
  t.equal(classifyAddress('10.0.0.1', allowed), 'blocked')

  t.end()
})

test('Should block literal internal IP origins before connecting', async (context) => {
  const t = tspl(context, { plan: 7 })
  // cleanup registered below

  const server = await createCountingServer()
  const port = server.address().port
  const agent = new Agent().compose(ssrf())
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  const origins = [
    `http://127.0.0.1:${port}`,
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]:9',
    'http://[::ffff:127.0.0.1]:9',
    'http://192.168.1.1:9',
    'http://10.0.0.1:9'
  ]

  for (const origin of origins) {
    await t.rejects(
      agent.request({ origin, path: '/', method: 'GET' }),
      isSSRFError,
      `${origin} must be rejected with SSRFError`
    )
  }

  t.equal(server.requests, 0, 'no request must reach the local server')

  await t.completed
})

test('Should block dangerous protocols', async (context) => {
  const t = tspl(context, { plan: 3 })
  // cleanup registered below

  const agent = new Agent().compose(ssrf())
  context.after(() => agent.close())

  const origins = ['ftp://example.com', 'file:///etc/passwd', 'gopher://example.com']
  for (const origin of origins) {
    await t.rejects(
      agent.request({ origin, path: '/', method: 'GET' }),
      isSSRFError,
      `${origin} must be rejected with SSRFError`
    )
  }

  await t.completed
})

test('Should block hostnames that resolve to internal addresses', async (context) => {
  const t = tspl(context, { plan: 2 })
  // cleanup registered below

  const server = await createCountingServer()
  const agent = new Agent().compose(ssrf({
    lookup (hostname, opts, cb) {
      // The DNS answer an attacker would return for a public-looking name.
      cb(null, [{ address: '127.0.0.1', family: 4 }])
    }
  }))
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  await t.rejects(
    agent.request({
      origin: `http://evil.attacker.test:${server.address().port}`,
      path: '/',
      method: 'GET'
    }),
    isSSRFError
  )

  t.equal(server.requests, 0, 'no request must reach the local server')

  await t.completed
})

test('Should filter every DNS answer (mixed public/internal record)', async (context) => {
  const t = tspl(context, { plan: 2 })
  // cleanup registered below

  const server = await createCountingServer()
  const port = server.address().port
  const agent = new Agent({ connect: { timeout: 2000 } }).compose(ssrf({
    lookup (hostname, opts, cb) {
      // Round-robin style: an internal address first, a public one second.
      cb(null, [
        { address: '127.0.0.1', family: 4 },
        { address: '8.8.8.8', family: 4 }
      ])
    }
  }))
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  // The internal answer is filtered out; the connection is attempted to the
  // remaining public address instead, so the request fails with a connection
  // error — not with SSRFError, and never against the internal server.
  await t.rejects(
    agent.request({ origin: `http://mixed.attacker.test:${port}`, path: '/', method: 'GET' }),
    (err) => !isSSRFError(err),
    'the failure must be a connection error to the public address, not an SSRF rejection'
  )

  t.equal(server.requests, 0, 'no request must reach the internal server')

  await t.completed
})

test('Should allow an explicitly allowed internal address', async (context) => {
  const t = tspl(context, { plan: 3 })
  // cleanup registered below

  const server = await createCountingServer()
  const agent = new Agent().compose(ssrf({ allowAddresses: ['127.0.0.1'] }))
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  const response = await agent.request({
    origin: `http://127.0.0.1:${server.address().port}`,
    path: '/',
    method: 'GET'
  })

  t.equal(response.statusCode, 200)
  t.equal(await response.body.text(), 'ok')
  t.equal(server.requests, 1)

  await t.completed
})

test('Should allow an explicitly allowed hostname resolving to an allowed address', async (context) => {
  const t = tspl(context, { plan: 2 })
  // cleanup registered below

  const server = await createCountingServer()
  const agent = new Agent().compose(ssrf({
    allowAddresses: ['127.0.0.1'],
    lookup (hostname, opts, cb) {
      cb(null, [{ address: '127.0.0.1', family: 4 }])
    }
  }))
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  const response = await agent.request({
    origin: `http://internal.service.test:${server.address().port}`,
    path: '/',
    method: 'GET'
  })

  t.equal(response.statusCode, 200)
  t.equal(server.requests, 1)

  await t.completed
})

test('Should enforce denyHosts and allowHosts on hostname origins', async (context) => {
  const t = tspl(context, { plan: 4 })
  // cleanup registered below

  const denied = new Agent().compose(ssrf({ denyHosts: ['.internal', 'blocked.example.com'] }))
  const allowed = new Agent().compose(ssrf({ allowHosts: ['api.example.com', '.allowed.org'] }))
  context.after(() => Promise.all([denied.close(), allowed.close()]))

  await t.rejects(
    denied.request({ origin: 'http://db.internal', path: '/', method: 'GET' }),
    isSSRFError
  )
  await t.rejects(
    denied.request({ origin: 'http://blocked.example.com', path: '/', method: 'GET' }),
    isSSRFError
  )
  await t.rejects(
    allowed.request({ origin: 'http://evil.example.net', path: '/', method: 'GET' }),
    isSSRFError
  )
  // The allowlisted host passes the policy: it proceeds to DNS/connection
  // (which fails later with a network error, not SSRFError).
  await t.rejects(
    allowed.request({ origin: 'http://api.example.com', path: '/', method: 'GET' }),
    (err) => !isSSRFError(err)
  )

  await t.completed
})

test('Should block a redirect hop to an internal address', async (context) => {
  const t = tspl(context, { plan: 2 })
  // cleanup registered below

  const server = createServer((req, res) => {
    server.requests = (server.requests ?? 0) + 1
    res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
    res.end()
  })
  server.requests = 0
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const agent = new Agent().compose([
    ssrf({ allowAddresses: ['127.0.0.1'] }),
    redirect({ maxRedirections: 5 })
  ])
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  await t.rejects(
    agent.request({
      origin: `http://127.0.0.1:${server.address().port}`,
      path: '/',
      method: 'GET'
    }),
    isSSRFError,
    'the redirect to the metadata endpoint must be rejected with SSRFError'
  )
  t.equal(server.requests, 1, 'only the first hop may have been served')

  await t.completed
})

test('Should require ssrf to be composed before redirect', t => {
  t = tspl(t, { plan: 1 })

  t.throws(
    () => new Agent().compose([redirect({ maxRedirections: 1 }), ssrf()]),
    { code: 'UND_ERR_INVALID_ARG' }
  )

  t.end()
})

test('Should preserve Host header and TLS servername when pinning a resolved address', async (context) => {
  const t = tspl(context, { plan: 3 })
  // cleanup registered below

  const { key, cert } = await pem.generate({ opts: { keySize: 2048 } })
  const server = createSecureServer({ key, cert }, (req, res) => {
    server.hostHeader = req.headers.host
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('secure-ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port

  const agent = new Agent({ connect: { rejectUnauthorized: false } }).compose(ssrf({
    allowAddresses: ['127.0.0.1'],
    lookup (hostname, opts, cb) {
      cb(null, [{ address: '127.0.0.1', family: 4 }])
    }
  }))
  context.after(async () => {
    await agent.close()
    await new Promise(resolve => server.close(resolve))
  })

  const response = await agent.request({
    origin: `https://localhost:${port}`,
    path: '/',
    method: 'GET'
  })

  t.equal(response.statusCode, 200)
  t.equal(await response.body.text(), 'secure-ok')
  // The connection went to 127.0.0.1 (pinned, validated) while the request
  // still speaks to `localhost` (Host header/SNI), so the handshake and the
  // Host header both carry the original hostname.
  t.equal(server.hostHeader, `localhost:${port}`)

  await t.completed
})

test('Should surface SSRF rejections through fetch as well', async (context) => {
  const t = tspl(context, { plan: 1 })
  // cleanup registered below

  const agent = new Agent().compose(ssrf())
  context.after(() => agent.close())

  await t.rejects(
    fetch('http://169.254.169.254/latest/meta-data/', { dispatcher: agent }),
    (err) => isSSRFError(err) || isSSRFError(err.cause)
  )

  await t.completed
})

'use strict'

// A request's own TLS server name (the `servername` dispatch option or the
// hostname of its `host` header) must be verified on proxied connections too,
// as it is on a direct connection, unless `requestTls.servername` pins one.

const { test } = require('node:test')
const assert = require('node:assert')
const https = require('node:https')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { createProxy } = require('proxy')
const { request, Client, ProxyAgent, EnvHttpProxyAgent, interceptors } = require('..')
const Socks5ProxyAgent = require('../lib/dispatcher/socks5-proxy-agent')
const { TestSocks5Server } = require('./fixtures/socks5-test-server')

const certs = (() => {
  const forge = require('node-forge')
  const createCert = (cn, altNames, issuer) => {
    const keys = forge.pki.rsa.generateKeyPair(2048)
    const cert = forge.pki.createCertificate()
    cert.publicKey = keys.publicKey
    cert.serialNumber = '01' + Date.now()
    cert.validity.notBefore = new Date()
    cert.validity.notAfter = new Date()
    cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 10)
    const attrs = [{ name: 'commonName', value: cn }]
    cert.setSubject(attrs)
    const extensions = [{ name: 'basicConstraints', cA: issuer === undefined }]
    if (altNames) {
      extensions.push({ name: 'subjectAltName', altNames })
    }
    cert.setExtensions(extensions)
    const alg = forge.md.sha256.create()
    if (issuer !== undefined) {
      cert.setIssuer(issuer.certificate.subject.attributes)
      cert.sign(issuer.privateKey, alg)
    } else {
      cert.setIssuer(attrs)
      cert.sign(keys.privateKey, alg)
    }
    return { privateKey: keys.privateKey, certificate: cert }
  }
  const toPem = ({ privateKey, certificate }) => ({
    key: forge.pki.privateKeyToPem(privateKey),
    cert: forge.pki.certificateToPem(certificate)
  })
  const root = createCert('servername-test-ca')
  return {
    ca: forge.pki.certificateToPem(root.certificate),
    // Valid for the origin host name only.
    localhost: toPem(createCert('localhost', [{ type: 2, value: 'localhost' }], root)),
    // Valid for an IP address only.
    ip: toPem(createCert('127.0.0.1', [{ type: 7, ip: '127.0.0.1' }], root))
  }
})()

const ca = [certs.ca]
const lookup = (origin, opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4, ttl: 10000 }])

// Destroys the sockets still open on `server`, then closes it, after the test.
function closeAfter (t, server) {
  const sockets = new Set()
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy()
    }
    server.close()
  })
}

async function buildServer (t, cert) {
  const server = https.createServer(cert, (req, res) => {
    server.requests.push({ host: req.headers.host, sni: req.socket.servername })
    res.end('ok')
  })
  server.requests = []
  closeAfter(t, server)
  server.listen(0)
  await once(server, 'listening')
  return server
}

async function buildProxy (t) {
  const proxy = createProxy(createServer())
  closeAfter(t, proxy)
  proxy.listen(0)
  await once(proxy, 'listening')
  return `http://localhost:${proxy.address().port}`
}

async function buildSocks5Proxy (t) {
  const socks = new TestSocks5Server()
  const { port } = await socks.listen()
  t.after(() => socks.close())
  return `socks5://localhost:${port}`
}

function destroyAfter (t, dispatcher) {
  t.after(() => dispatcher.destroy())
  return dispatcher
}

async function assertRefused (server, origin, opts) {
  await assert.rejects(request(origin, opts), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })
  assert.deepStrictEqual(server.requests, [], 'the request must not reach the server')
}

async function assertAccepted (server, origin, opts) {
  const { statusCode, body } = await request(origin, opts)
  assert.strictEqual(statusCode, 200)
  assert.strictEqual(await body.text(), 'ok')
  assert.strictEqual(server.requests.length, 1)
}

const dispatchers = {
  'ProxyAgent (HTTP CONNECT) with requestTls': async (t) =>
    new ProxyAgent({ uri: await buildProxy(t), requestTls: { ca } }),
  'EnvHttpProxyAgent (HTTP CONNECT) with connect TLS options': async (t) =>
    new EnvHttpProxyAgent({ httpsProxy: await buildProxy(t), noProxy: '', connect: { ca } }),
  'Socks5ProxyAgent with requestTls': async (t) =>
    new Socks5ProxyAgent(await buildSocks5Proxy(t), { requestTls: { ca } }),
  'ProxyAgent (socks5) with requestTls': async (t) =>
    new ProxyAgent({ uri: await buildSocks5Proxy(t), requestTls: { ca } })
}

test('a direct Client refuses a host header the certificate does not cover', async (t) => {
  const server = await buildServer(t, certs.localhost)
  const origin = `https://localhost:${server.address().port}`
  const dispatcher = destroyAfter(t, new Client(origin, { connect: { ca } }))
  await assertRefused(server, origin, { dispatcher, headers: { host: 'b.test' } })
})

for (const [name, build] of Object.entries(dispatchers)) {
  test(`${name}: refuses a host header the certificate does not cover`, async (t) => {
    const server = await buildServer(t, certs.localhost)
    const origin = `https://localhost:${server.address().port}`
    const dispatcher = destroyAfter(t, await build(t))
    await assertRefused(server, origin, {
      dispatcher,
      headers: { host: 'b.test', authorization: 'Bearer for-b-test' }
    })
  })

  test(`${name}: refuses a servername the certificate does not cover`, async (t) => {
    const server = await buildServer(t, certs.localhost)
    const origin = `https://localhost:${server.address().port}`
    const dispatcher = destroyAfter(t, await build(t))
    await assertRefused(server, origin, { dispatcher, servername: 'b.test' })
  })

  test(`${name}: accepts a servername the certificate covers`, async (t) => {
    const server = await buildServer(t, certs.localhost)
    const origin = `https://localhost:${server.address().port}`
    const dispatcher = destroyAfter(t, await build(t))
    await assertAccepted(server, origin, { dispatcher, servername: 'localhost' })
    assert.strictEqual(server.requests[0].sni, 'localhost')
  })

  test(`${name}: with interceptors.dns(), verifies the host name, not the resolved IP`, async (t) => {
    // The DNS answer points victim.test at a server whose certificate is
    // valid for that IP address only.
    const server = await buildServer(t, certs.ip)
    const origin = `https://victim.test:${server.address().port}`
    const dispatcher = destroyAfter(t, await build(t)).compose(interceptors.dns({ lookup }))
    await assertRefused(server, origin, {
      dispatcher,
      headers: { authorization: 'Bearer for-victim-test' }
    })
  })

  test(`${name}: with interceptors.dns(), accepts a certificate for the host name`, async (t) => {
    const server = await buildServer(t, certs.localhost)
    const origin = `https://localhost:${server.address().port}`
    const dispatcher = destroyAfter(t, await build(t)).compose(interceptors.dns({ lookup }))
    await assertAccepted(server, origin, { dispatcher })
    assert.strictEqual(server.requests[0].sni, 'localhost')
  })
}

test('ProxyAgent: requestTls.servername still pins the name for every request', async (t) => {
  const server = await buildServer(t, certs.localhost)
  const origin = `https://localhost:${server.address().port}`
  const dispatcher = destroyAfter(t, new ProxyAgent({
    uri: await buildProxy(t),
    requestTls: { ca, servername: 'other.test' }
  }))
  await assertRefused(server, origin, { dispatcher, servername: 'localhost' })
})

test('Socks5ProxyAgent: requestTls.servername still pins the name for every request', async (t) => {
  const server = await buildServer(t, certs.localhost)
  const origin = `https://localhost:${server.address().port}`
  const dispatcher = destroyAfter(t, new Socks5ProxyAgent(await buildSocks5Proxy(t), {
    requestTls: { ca, servername: 'other.test' }
  }))
  await assertRefused(server, origin, { dispatcher, servername: 'localhost' })
})

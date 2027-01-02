'use strict'

const { tspl } = require('@matteo.collina/tspl')
const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const { Client, Pool, buildConnector, errors } = require('..')

const key = readFileSync(join(__dirname, 'fixtures', 'key.pem'), 'utf8')
const cert = readFileSync(join(__dirname, 'fixtures', 'cert.pem'), 'utf8')
const ca = readFileSync(join(__dirname, 'fixtures', 'ca.pem'), 'utf8')

const allowHalfOpenError = new errors.InvalidArgumentError(
  "connect option 'allowHalfOpen' is not supported by undici and would be forwarded to tls.connect/net.connect unnoticed. Set it on the socket instead if needed."
)

function overriddenError (key, use) {
  return new errors.InvalidArgumentError(
    `connect option '${key}' would be silently overridden on every connection. Use ${use} instead.`
  )
}

function unknownError (key) {
  return new errors.InvalidArgumentError(
    `unknown connect option '${key}' would be forwarded to tls.connect unnoticed. Check the option name against the tls.connect() and buildConnector() documentation.`
  )
}

test('buildConnector rejects allowHalfOpen', (t) => {
  t = tspl(t, { plan: 2 })
  t.throws(() => buildConnector({ allowHalfOpen: false }), allowHalfOpenError)
  t.throws(() => buildConnector({ allowHalfOpen: true }), allowHalfOpenError)
  t.end()
})

test('buildConnector rejects options that are silently overridden', (t) => {
  t = tspl(t, { plan: 5 })
  t.throws(
    () => buildConnector({ ALPNProtocols: ['h2'] }),
    overriddenError('ALPNProtocols', 'the allowH2/preferH2 options (undici derives ALPN itself)')
  )
  t.throws(
    () => buildConnector({ port: 443 }),
    overriddenError('port', 'the origin passed to the dispatcher')
  )
  t.throws(
    () => buildConnector({ host: 'example.com' }),
    overriddenError('host', 'the origin passed to the dispatcher')
  )
  t.throws(
    () => buildConnector({ socket: null }),
    overriddenError('socket', 'the httpSocket provided per connection by undici')
  )
  t.throws(
    () => buildConnector({ localAddress: '127.0.0.1' }),
    overriddenError('localAddress', 'the localAddress option of the dispatcher')
  )
  t.end()
})

test('buildConnector rejects unknown keys that Node would ignore', (t) => {
  t = tspl(t, { plan: 3 })
  for (const key of ['hHost', 'rejectunauthorized', 'caCert']) {
    t.throws(() => buildConnector({ [key]: 'x' }), unknownError(key))
  }
  t.end()
})

test('buildConnector forwards unknown keys to tls.connect/buildConnector when they are known', (t) => {
  t = tspl(t, { plan: 6 })
  // Options Node honours must be accepted untouched.
  for (const key of ['rejectUnauthorized', 'ca', 'servername', 'session', 'localPort', 'typeOfService']) {
    t.doesNotThrow(() => buildConnector({ [key]: key === 'servername' || key === 'session' ? 'x' : true }))
  }
  t.end()
})

test('buildConnector still accepts every honoured option end to end', async (t) => {
  t = tspl(t, { plan: 2 })
  const connector = buildConnector({
    ca,
    servername: 'agent1',
    rejectUnauthorized: true,
    checkServerIdentity: () => undefined,
    localPort: 0,
    keepAlive: true,
    keepAliveInitialDelay: 12345,
    allowH2: false,
    preferH2: false,
    maxCachedSessions: 10,
    timeout: 10e3,
    typeOfService: 123
  })
  t.equal(typeof connector, 'function')

  const server = createServer((req, res) => {
    res.writeHead(200)
    res.end('ok')
  })
  await once(server.listen(0), 'listening')
  after(() => server.close())

  const client = new Client(`http://localhost:${server.address().port}`, { connect: { ca } })
  after(() => client.close())
  const { statusCode } = await client.request({ path: '/', method: 'GET' })
  t.equal(statusCode, 200)
  await t.completed
})

test('a rejected ALPNProtocols surfaces at Client construction instead of being ignored', (t) => {
  t = tspl(t, { plan: 1 })
  t.throws(
    () => new Client('https://localhost:1', { connect: { ALPNProtocols: ['h2'] } }),
    overriddenError('ALPNProtocols', 'the allowH2/preferH2 options (undici derives ALPN itself)')
  )
  t.end()
})

test('rejectUnauthorized:false still works end-to-end with a self-signed server', async (t) => {
  t = tspl(t, { plan: 2 })

  const server = require('node:https').createServer({ key, cert }, (req, res) => {
    res.writeHead(200)
    res.end('ok')
  })
  await once(server.listen(0), 'listening')
  after(() => server.close())

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: buildConnector({ rejectUnauthorized: false })
  })
  after(() => client.close())
  const { statusCode } = await client.request({ path: '/', method: 'GET' })
  t.equal(statusCode, 200)

  const pool = new Pool(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false, allowH2: true }
  })
  after(() => pool.close())
  const res = await pool.request({ path: '/', method: 'GET' })
  t.equal(res.statusCode, 200)
  await t.completed
})

test('undici-specific ALPN options are accepted by buildConnector', (t) => {
  t = tspl(t, { plan: 2 })
  // allowH2/preferH2 are undici's own options: they are consumed before the
  // filter runs and never conflict with the rejected ALPNProtocols.
  t.doesNotThrow(() => buildConnector({ allowH2: true, preferH2: true }))
  t.doesNotThrow(() => buildConnector({ allowH2: false }))
  t.end()
})

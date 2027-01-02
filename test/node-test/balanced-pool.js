'use strict'

const { describe, test } = require('node:test')
const assert = require('node:assert/strict')
const { BalancedPool, Pool, Client, errors } = require('../..')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const { createServer } = require('node:http')
const https = require('node:https')
const path = require('node:path')
const { promisify } = require('node:util')
const { kUrl } = require('../../lib/core/symbols')
const { kGetDispatcher } = require('../../lib/dispatcher/pool-base')

test('throws when factory is not a function', (t) => {
  t.plan(2)

  try {
    new BalancedPool(null, { factory: '' }) // eslint-disable-line
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'factory must be a function.')
  }
})

test('add/remove upstreams', (t) => {
  t.plan(7)

  const upstream01 = 'http://localhost:1'
  const upstream02 = 'http://localhost:2'

  const pool = new BalancedPool()
  t.assert.deepStrictEqual(pool.upstreams, [])

  // try to remove non-existent upstream
  pool.removeUpstream(upstream01)
  t.assert.deepStrictEqual(pool.upstreams, [])

  pool.addUpstream(upstream01)
  t.assert.deepStrictEqual(pool.upstreams, [upstream01])

  // try to add the same upstream
  pool.addUpstream(upstream01)
  t.assert.deepStrictEqual(pool.upstreams, [upstream01])

  pool.addUpstream(upstream02)
  t.assert.deepStrictEqual(pool.upstreams, [upstream01, upstream02])

  pool.removeUpstream(upstream02)
  t.assert.deepStrictEqual(pool.upstreams, [upstream01])

  pool.removeUpstream(upstream01)
  t.assert.deepStrictEqual(pool.upstreams, [])
})

test('does not select dispatcher twice when selected dispatcher backpressures', (t) => {
  class FakeDispatcher extends EventEmitter {
    constructor (origin) {
      super()
      this[kUrl] = new URL(origin)
    }

    dispatch () {
      return false
    }

    close () {
      this.closed = true
      return Promise.resolve()
    }

    destroy () {
      this.destroyed = true
      return Promise.resolve()
    }
  }

  class CountingBalancedPool extends BalancedPool {
    constructor (...args) {
      super(...args)
      this.calls = 0
    }

    [kGetDispatcher] () {
      this.calls++
      return super[kGetDispatcher]()
    }
  }

  const pool = new CountingBalancedPool([
    'http://localhost:1',
    'http://localhost:2'
  ], {
    factory: (origin) => new FakeDispatcher(origin)
  })
  t.after(() => pool.close())

  const ret = pool.dispatch({}, {
    onResponseError () {}
  })

  assert.strictEqual(ret, true)
  assert.strictEqual(pool.calls, 1)
})

test('basic get', async (t) => {
  t.plan(16)

  let server1Called = 0
  const server1 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    server1Called++
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server1.close.bind(server1))

  await promisify(server1.listen).call(server1, 0)

  let server2Called = 0
  const server2 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    server2Called++
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server2.close.bind(server2))

  await promisify(server2.listen).call(server2, 0)

  const client = new BalancedPool()
  client.addUpstream(`http://localhost:${server1.address().port}`)
  client.addUpstream(`http://localhost:${server2.address().port}`)
  t.after(client.destroy.bind(client))

  {
    const { statusCode, headers, body } = await client.request({ path: '/', method: 'GET' })
    t.assert.strictEqual(statusCode, 200)
    t.assert.strictEqual(headers['content-type'], 'text/plain')
    t.assert.strictEqual('hello', await body.text())
  }

  {
    const { statusCode, headers, body } = await client.request({ path: '/', method: 'GET' })
    t.assert.strictEqual(statusCode, 200)
    t.assert.strictEqual(headers['content-type'], 'text/plain')
    t.assert.strictEqual('hello', await body.text())
  }

  t.assert.strictEqual(server1Called, 1)
  t.assert.strictEqual(server2Called, 1)

  t.assert.strictEqual(client.destroyed, false)
  t.assert.strictEqual(client.closed, false)
  await client.close()
  t.assert.strictEqual(client.destroyed, true)
  t.assert.strictEqual(client.closed, true)
})

test('connect/disconnect event(s)', async (t) => {
  const clients = 2

  t.plan(clients * 5, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeHead(200, {
      Connection: 'keep-alive',
      'Keep-Alive': 'timeout=1s'
    })
    res.end('ok')
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const pool = new BalancedPool(`http://localhost:${server.address().port}`, {
      connections: clients,
      keepAliveTimeoutThreshold: 100
    })
    t.after(() => pool.close.bind(pool)())

    pool.on('connect', (origin, [pool, pool2, client]) => {
      t.assert.ok(client instanceof Client)
    })
    pool.on('disconnect', (origin, [pool, pool2, client], error) => {
      t.assert.ok(client instanceof Client)
      t.assert.ok(error instanceof errors.InformationalError)
      t.assert.strictEqual(error.code, 'UND_ERR_INFO')
    })

    for (let i = 0; i < clients; i++) {
      pool.request({
        path: '/',
        method: 'GET'
      }, (err, { headers, body }) => {
        t.assert.ifError(err)
        body.resume()
      })
    }
  })
})

test('busy', async (t) => {
  t.plan(8 * 6 + 2 + 1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server.close.bind(server))

  server.listen(0, async () => {
    const client = new BalancedPool(`http://localhost:${server.address().port}`, {
      connections: 2,
      pipelining: 2
    })
    client.on('drain', () => {
      t.assert.ok(1)
    })
    client.on('connect', () => {
      t.assert.ok(1)
    })
    t.after(client.destroy.bind(client))

    for (let n = 1; n <= 8; ++n) {
      client.request({ path: '/', method: 'GET' }, (err, { statusCode, headers, body }) => {
        t.assert.ifError(err)
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['content-type'], 'text/plain')
        const bufs = []
        body.on('data', (buf) => {
          bufs.push(buf)
        })
        body.on('end', () => {
          t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
        })
      })
    }
  })
})

test('factory option with basic get request', async (t) => {
  t.plan(12)

  let factoryCalled = 0
  const opts = {
    factory: (origin, opts) => {
      factoryCalled++
      return new Pool(origin, opts)
    }
  }

  const client = new BalancedPool([], opts)

  let serverCalled = 0
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    serverCalled++
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server.close.bind(server))

  await promisify(server.listen).call(server, 0)

  client.addUpstream(`http://localhost:${server.address().port}`)

  t.assert.deepStrictEqual(client.upstreams, [`http://localhost:${server.address().port}`])

  t.after(client.destroy.bind(client))

  {
    const { statusCode, headers, body } = await client.request({ path: '/', method: 'GET' })
    t.assert.strictEqual(statusCode, 200)
    t.assert.strictEqual(headers['content-type'], 'text/plain')
    t.assert.strictEqual('hello', await body.text())
  }

  t.assert.strictEqual(serverCalled, 1)
  t.assert.strictEqual(factoryCalled, 1)

  t.assert.strictEqual(client.destroyed, false)
  t.assert.strictEqual(client.closed, false)
  await client.close()
  t.assert.strictEqual(client.destroyed, true)
  t.assert.strictEqual(client.closed, true)
})

test('throws when upstream is missing', async (t) => {
  t.plan(2)

  const pool = new BalancedPool()

  try {
    await pool.request({ path: '/', method: 'GET' })
  } catch (e) {
    t.assert.ok(e instanceof errors.BalancedPoolMissingUpstreamError)
    t.assert.strictEqual(e.message, 'No upstream has been added to the BalancedPool')
  }
})

test('getUpstream returns the correct Pool for given upstream', (t) => {
  t.plan(4)

  const upstream1 = 'http://localhost:3001'
  const upstream2 = 'http://localhost:3002'

  const pool = new BalancedPool()
  pool.addUpstream(upstream1)
  pool.addUpstream(upstream2)

  const pool1 = pool.getUpstream(upstream1)
  const pool2 = pool.getUpstream(upstream2)

  t.assert.ok(pool1 instanceof Pool)
  t.assert.ok(pool2 instanceof Pool)
  const { kUrl } = require('../../lib/core/symbols')
  t.assert.strictEqual(pool1[kUrl].origin, upstream1)
  t.assert.strictEqual(pool2[kUrl].origin, upstream2)
})

test('getUpstream returns undefined for non-existent upstream', (t) => {
  t.plan(1)

  const pool = new BalancedPool()
  pool.addUpstream('http://localhost:3001')

  const result = pool.getUpstream('http://localhost:9999')
  t.assert.strictEqual(result, undefined)
})

test('getUpstream returns undefined for closed/destroyed upstream', (t) => {
  t.plan(2)

  const upstream = 'http://localhost:3001'
  const pool = new BalancedPool()
  pool.addUpstream(upstream)

  const upstreamPool = pool.getUpstream(upstream)
  t.assert.ok(upstreamPool instanceof Pool)

  upstreamPool.destroy()

  const result = pool.getUpstream(upstream)
  t.assert.strictEqual(result, undefined)
})

function getErrorPort (err) {
  if (err?.socket?.remotePort !== undefined) {
    return err.socket.remotePort
  }

  if (err?.port !== undefined) {
    return err.port
  }

  // The upstreams below are built on `localhost`, which resolves to both ::1 and
  // 127.0.0.1, so a connection failure arrives as an AggregateError from the
  // happy eyeballs attempt. The port is only on the individual causes.
  if (Array.isArray(err?.errors)) {
    for (const cause of err.errors) {
      const port = getErrorPort(cause)
      if (port !== undefined) {
        return port
      }
    }
  }

  return undefined
}

test('getErrorPort resolves the port of an aggregated connection error', async (t) => {
  t.plan(2, { wait: true })

  // Nothing listens on port 1. Because the upstream is `localhost`, both ::1 and
  // 127.0.0.1 are attempted and the refusals arrive wrapped in an AggregateError
  // that carries no port of its own.
  const pool = new BalancedPool('http://localhost:1')
  t.after(() => pool.close())

  try {
    await pool.request({ path: '/', method: 'GET' })
    t.assert.fail('request should have been refused')
  } catch (err) {
    t.assert.strictEqual(err.code, 'ECONNREFUSED')
    t.assert.strictEqual(getErrorPort(err), 1)
  }
})

class TestServer {
  constructor ({ config: { server, socketHangup, downOnRequests, socketHangupOnRequests }, onRequest }) {
    this.config = {
      downOnRequests: downOnRequests || [],
      socketHangupOnRequests: socketHangupOnRequests || [],
      socketHangup
    }
    this.name = server
    // start a server listening to any port available on the host
    this.port = 0
    this.iteration = 0
    this.requestsCount = 0
    this.onRequest = onRequest
    this.server = null
  }

  _shouldHangupOnClient () {
    if (this.config.socketHangup) {
      return true
    }
    if (this.config.socketHangupOnRequests.includes(this.requestsCount)) {
      return true
    }

    return false
  }

  _shouldStopServer () {
    if (this.config.upstreamDown === true || this.config.downOnRequests.includes(this.requestsCount)) {
      return true
    }
    return false
  }

  async prepareForIteration (iteration) {
    // set current iteration
    this.iteration = iteration

    if (this._shouldStopServer()) {
      await this.stop()
    } else if (!this.isRunning()) {
      await this.start()
    }
  }

  start () {
    this.server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
      if (this._shouldHangupOnClient()) {
        req.destroy(new Error('(ツ)'))
        return
      }
      this.requestsCount++
      res.end('server is running!')

      this.onRequest(this)
    }).listen(this.port)

    this.server.keepAliveTimeout = 2000

    return new Promise((resolve) => {
      this.server.on('listening', () => {
      // store the used port to use it again if the server was stopped as part of test and then started again
        this.port = this.server.address().port

        return resolve()
      })
    })
  }

  isRunning () {
    return !!this.server.address()
  }

  stop () {
    if (!this.isRunning()) {
      return
    }

    return new Promise(resolve => {
      this.server.close(() => resolve())
    })
  }
}

const cases = [

  // 0

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 7,
    config: [{ server: 'A' }, { server: 'B' }, { server: 'C' }],
    expected: ['A', 'B', 'C', 'A', 'B', 'C', 'A', 'B', 'C', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 0,
    expectedSocketErrors: 0,
    expectedRatios: [0.34, 0.33, 0.33]
  },

  // 1

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', downOnRequests: [0] }, { server: 'B' }, { server: 'C' }],
    expected: ['A/connectionRefused', 'B', 'C', 'B', 'C', 'B', 'C', 'A', 'B', 'C', 'A'],
    expectedConnectionRefusedErrors: 1,
    expectedSocketErrors: 0,
    expectedRatios: [0.32, 0.34, 0.34]
  },

  // 2

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A' }, { server: 'B', downOnRequests: [0] }, { server: 'C' }],
    expected: ['A', 'B/connectionRefused', 'C', 'A', 'C', 'A', 'C', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 1,
    expectedSocketErrors: 0,
    expectedRatios: [0.34, 0.32, 0.34]
  },

  // 3

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A' }, { server: 'B', downOnRequests: [0] }, { server: 'C', downOnRequests: [0] }],
    expected: ['A', 'B/connectionRefused', 'C/connectionRefused', 'A', 'A', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 2,
    expectedSocketErrors: 0,
    expectedRatios: [0.35, 0.33, 0.32]
  },

  // 4

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', downOnRequests: [0] }, { server: 'B', downOnRequests: [0] }, { server: 'C', downOnRequests: [0] }],
    expected: ['A/connectionRefused', 'B/connectionRefused', 'C/connectionRefused', 'A', 'B', 'C', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 3,
    expectedSocketErrors: 0,
    expectedRatios: [0.34, 0.33, 0.33]
  },

  // 5

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', downOnRequests: [0, 1, 2] }, { server: 'B', downOnRequests: [0, 1, 2] }, { server: 'C', downOnRequests: [0, 1, 2] }],
    expected: ['A/connectionRefused', 'B/connectionRefused', 'C/connectionRefused', 'A/connectionRefused', 'B/connectionRefused', 'C/connectionRefused', 'A/connectionRefused', 'B/connectionRefused', 'C/connectionRefused', 'A', 'B', 'C', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 9,
    expectedSocketErrors: 0,
    expectedRatios: [0.34, 0.33, 0.33]
  },

  // 6

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', downOnRequests: [0] }, { server: 'B', downOnRequests: [0, 1] }, { server: 'C', downOnRequests: [0] }],
    expected: ['A/connectionRefused', 'B/connectionRefused', 'C/connectionRefused', 'A', 'B/connectionRefused', 'C', 'A', 'B', 'C', 'A', 'B', 'C', 'A', 'C', 'A', 'C', 'A', 'C', 'A', 'B'],
    expectedConnectionRefusedErrors: 4,
    expectedSocketErrors: 0,
    expectedRatios: [0.36, 0.29, 0.35]
  },

  // 7

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', socketHangupOnRequests: [1] }, { server: 'B' }, { server: 'C' }],
    expected: ['A', 'B', 'C', 'A/socketError', 'B', 'C', 'B', 'C', 'B', 'C', 'A'],
    expectedConnectionRefusedErrors: 0,
    expectedSocketErrors: 1,
    expectedRatios: [0.32, 0.34, 0.34]
  },

  // 8

  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 7,
    config: [{ server: 'A' }, { server: 'B' }, { server: 'C' }, { server: 'D' }, { server: 'E' }],
    expected: ['A', 'B', 'C', 'D', 'E', 'A', 'B', 'C', 'D', 'E'],
    expectedConnectionRefusedErrors: 0,
    expectedSocketErrors: 0,
    expectedRatios: [0.2, 0.2, 0.2, 0.2, 0.2]
  },

  // 9
  {
    iterations: 100,
    maxWeightPerServer: 100,
    errorPenalty: 15,
    config: [{ server: 'A', downOnRequests: [0, 1, 2, 3] }, { server: 'B' }, { server: 'C' }],
    expected: ['A/connectionRefused', 'B', 'C', 'B', 'C', 'B', 'C', 'A/connectionRefused', 'B', 'C', 'B', 'C', 'A/connectionRefused', 'B', 'C', 'B', 'C', 'A/connectionRefused', 'B', 'C', 'A', 'B', 'C', 'A', 'B', 'C'],
    expectedConnectionRefusedErrors: 4,
    expectedSocketErrors: 0,
    expectedRatios: [0.18, 0.41, 0.41]
  }

]

describe('weighted round robin', () => {
  for (const [index, { config, expected, expectedRatios, iterations = 9, expectedConnectionRefusedErrors = 0, expectedSocketErrors = 0, maxWeightPerServer, errorPenalty = 10, skip = false }] of cases.entries()) {
    test(`case ${index}`, { skip }, async (t) => {
    // create an array to store successful requests
      const requestLog = []

      // create instances of the test servers according to the config
      const servers = config.map((serverConfig) => new TestServer({
        config: serverConfig,
        onRequest: (server) => {
          requestLog.push(server.name)
        }
      }))
      t.after(() => servers.map(server => server.stop()))

      // start all servers to get a port so that we can build the upstream urls to supply them to undici
      await Promise.all(servers.map(server => server.start()))

      // build upstream urls
      const urls = servers.map(server => `http://localhost:${server.port}`)

      // add upstreams
      const client = new BalancedPool(urls[0], { maxWeightPerServer, errorPenalty, keepAliveTimeoutThreshold: 100 })
      urls.slice(1).map(url => client.addUpstream(url))

      let connectionRefusedErrors = 0
      let socketErrors = 0
      for (let i = 0; i < iterations; i++) {
      // setup test servers for the next iteration

        await Promise.all(servers.map(server => server.prepareForIteration(i)))

        // send a request using undici
        try {
          await client.request({ path: '/', method: 'GET' })
        } catch (e) {
          const serverWithError = servers.find(server => {
            if (server.port === getErrorPort(e)) {
              return true
            }

            if (typeof AggregateError === 'function' && e instanceof AggregateError) {
              return e.errors.some(err => server.port === getErrorPort(err))
            }

            return false
          })

          if (serverWithError === undefined) {
            throw e
          }

          serverWithError.requestsCount++

          if (e.code === 'ECONNREFUSED') {
            requestLog.push(`${serverWithError.name}/connectionRefused`)
            connectionRefusedErrors++
          }
          if (e.code === 'UND_ERR_SOCKET') {
            requestLog.push(`${serverWithError.name}/socketError`)

            socketErrors++
          }
        }
      }
      const totalRequests = servers.reduce((acc, server) => {
        return acc + server.requestsCount
      }, 0)

      assert.strictEqual(totalRequests, iterations)

      assert.strictEqual(connectionRefusedErrors, expectedConnectionRefusedErrors)
      assert.strictEqual(socketErrors, expectedSocketErrors)

      if (expectedRatios) {
        const ratios = servers.reduce((acc, el) => {
          acc[el.name] = 0
          return acc
        }, {})
        requestLog.map(el => ratios[el[0]]++)

        assert.deepStrictEqual(Object.keys(ratios).map(k => ratios[k] / iterations), expectedRatios)
      }

      if (expected) {
        assert.deepStrictEqual(requestLog.slice(0, expected.length), expected)
      }

      await client.close()
    })
  }
})

test('forwards TLS certificate validation callbacks', async (t) => {
  const server = https.createServer({
    key: fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'key.pem')),
    cert: fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'cert.pem'))
  }, (req, res) => {
    res.end('ok')
  })
  t.after(server.close.bind(server))
  await promisify(server.listen).call(server, 0)

  const expectedError = new Error('rejected by custom checkServerIdentity')
  let identityChecks = 0
  const pool = new BalancedPool(`https://localhost:${server.address().port}`, {
    connect: {
      ca: fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ca.pem'), 'utf8'),
      servername: 'agent1',
      checkServerIdentity () {
        identityChecks++
        return expectedError
      }
    }
  })
  t.after(() => pool.close())

  await assert.rejects(
    pool.request({ path: '/', method: 'GET' }),
    /rejected by custom checkServerIdentity/
  )
  assert.strictEqual(identityChecks, 1)
})

test('copies connect and tls options before storing them', (t) => {
  const connect = { timeout: 100 }
  const tls = { servername: 'agent1' }
  let capturedOptions
  const pool = new BalancedPool([], {
    connect,
    tls,
    factory (origin, options) {
      capturedOptions = options
      return new Pool(origin, options)
    }
  })
  t.after(() => pool.close())

  connect.timeout = 200
  tls.servername = 'agent2'
  pool.addUpstream('https://localhost:3000')

  assert.notStrictEqual(capturedOptions.connect, connect)
  assert.notStrictEqual(capturedOptions.tls, tls)
  assert.deepStrictEqual(capturedOptions.connect, { timeout: 100 })
  assert.deepStrictEqual(capturedOptions.tls, { servername: 'agent1' })
})

test('should not be vulnerable to __proto__ pollution via options', async (t) => {
  const { EventEmitter } = require('node:events')

  let capturedOpts

  // Simulate attacker-controlled options with __proto__ property
  const attackerOptions = JSON.parse(`
    {
      "__proto__": {
        "polluted": "YES",
        "connections": 1
      }
    }
  `)

  attackerOptions.factory = (origin, opts) => {
    capturedOpts = opts

    const stub = new EventEmitter()
    stub.dispatch = () => true
    stub.close = () => Promise.resolve()
    stub.destroy = () => Promise.resolve()
    stub.destroyed = false
    stub.closed = false

    return stub
  }

  new BalancedPool(['http://localhost/'], attackerOptions) // eslint-disable-line no-new

  // Verify that the captured options do not have polluted prototype
  assert.strictEqual(capturedOpts.polluted, undefined, 'polluted property should not exist on options')
  assert.strictEqual(Object.getPrototypeOf(capturedOpts).polluted, undefined, 'prototype should not be polluted')
  assert.strictEqual({}.polluted, undefined, 'global Object.prototype should not be polluted')
})

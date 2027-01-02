'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { promisify } = require('node:util')
const {
  RoundRobinPool,
  Client,
  errors
} = require('..')

test('throws when connection is infinite', async (t) => {
  t.plan(2)

  try {
    new RoundRobinPool(null, { connections: 0 / 0 }) // eslint-disable-line
  } catch (e) {
    t.assert.ok(e instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(e.message, 'invalid connections')
  }
})

test('throws when connections is negative', async (t) => {
  t.plan(2)

  try {
    new RoundRobinPool(null, { connections: -1 }) // eslint-disable-line
  } catch (e) {
    t.assert.ok(e instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(e.message, 'invalid connections')
  }
})

test('throws when factory is not a function', (t) => {
  t.plan(2)

  try {
    new RoundRobinPool('http://localhost', { factory: '' }) // eslint-disable-line
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'factory must be a function.')
  }
})

test('passes socketPath to custom connect function', async (t) => {
  t.plan(2, { wait: true })

  const connectError = new Error('custom connect error')
  const socketPath = '/var/run/test.sock'
  const pool = new RoundRobinPool('http://localhost', {
    socketPath,
    connect (opts, cb) {
      t.assert.strictEqual(opts.socketPath, socketPath)
      cb(connectError, null)
    }
  })
  t.after(() => pool.close())

  pool.request({
    path: '/',
    method: 'GET'
  }, (err) => {
    t.assert.strictEqual(err, connectError)
  })
})

test('basic get', async (t) => {
  t.plan(4, { wait: true })

  const server = createServer((req, res) => {
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })

  after(() => server.close())

  await new Promise(resolve => server.listen(0, resolve))

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
    connections: 1
  })

  after(() => pool.close())

  const { statusCode, body } = await pool.request({ path: '/', method: 'GET' })
  t.assert.strictEqual(statusCode, 200)

  const text = await body.text()
  t.assert.strictEqual(text, 'hello')
})

test('replaces stale client when connections limit is reached', async (t) => {
  t.plan(2)

  const server = createServer((req, res) => {
    res.end('ok')
  })
  after(() => server.close())

  await new Promise(resolve => server.listen(0, resolve))

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
    connections: 1,
    clientTtl: 1
  })
  after(() => pool.destroy())

  async function request () {
    const { statusCode, body } = await pool.request({
      path: '/',
      method: 'GET'
    })
    await body.text()
    return statusCode
  }

  t.assert.strictEqual(await request(), 200)
  await new Promise(resolve => setTimeout(resolve, 20))

  const statusCode = await Promise.race([
    request(),
    new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error('second request hung')), 1000)
    })
  ])
  t.assert.strictEqual(statusCode, 200)
})

test('connect/disconnect event(s)', async (t) => {
  const clients = 2

  t.plan(clients * 5, { wait: true })

  const server = createServer((req, res) => {
    res.writeHead(200, {
      Connection: 'keep-alive',
      'Keep-Alive': 'timeout=1s'
    })
    res.end('ok')
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
      connections: clients,
      keepAliveTimeoutThreshold: 100
    })
    t.after(() => pool.close())

    pool.on('connect', (origin, [pool, client]) => {
      t.assert.ok(client instanceof Client)
    })
    pool.on('disconnect', (origin, [pool, client], error) => {
      t.assert.ok(client instanceof Client)
      t.assert.ok(error instanceof errors.InformationalError)
      t.assert.strictEqual(error.code, 'UND_ERR_INFO')
    })

    for (let i = 0; i < clients; i++) {
      pool.request({
        path: '/',
        method: 'GET'
      }, (err, { body }) => {
        t.assert.ifError(err)
        body.resume()
      })
    }
  })
})

test('busy', async (t) => {
  t.plan(8 * 6 + 2 + 1, { wait: true })

  const server = createServer((req, res) => {
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server.close.bind(server))

  server.listen(0, async () => {
    const client = new RoundRobinPool(`http://localhost:${server.address().port}`, {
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
  t.plan(8)

  let factoryCalled = 0
  const opts = {
    connections: 1,
    factory: (origin, opts) => {
      factoryCalled++
      return new Client(origin, opts)
    }
  }

  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/plain')
    res.end('hello')
  })
  t.after(server.close.bind(server))

  await promisify(server.listen).call(server, 0)

  const client = new RoundRobinPool(`http://localhost:${server.address().port}`, opts)

  t.after(client.destroy.bind(client))

  const { statusCode, headers, body } = await client.request({ path: '/', method: 'GET' })
  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(headers['content-type'], 'text/plain')
  t.assert.strictEqual('hello', await body.text())

  t.assert.ok(factoryCalled >= 1) // May create one or more clients

  t.assert.strictEqual(client.destroyed, false)
  t.assert.strictEqual(client.closed, false)
  await client.close()
  t.assert.strictEqual(client.destroyed, true)
  t.assert.strictEqual(client.closed, true)
})

test('round-robin distribution with multiple requests', async (t) => {
  t.plan(2, { wait: true })

  let totalRequests = 0
  const clientRequests = new Map() // Track requests per client connection

  const server = createServer((req, res) => {
    totalRequests++
    // Track which connection this request came from via socket remote port
    const clientKey = `${req.socket.remoteAddress}:${req.socket.remotePort}`
    clientRequests.set(clientKey, (clientRequests.get(clientKey) || 0) + 1)

    // Add delay to make clients busy and force creation of multiple connections
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok')
    }, 50)
  })

  after(() => server.close())

  await new Promise(resolve => server.listen(0, resolve))

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
    connections: 3
  })

  after(() => pool.close())

  // This forces creation of multiple connections
  const requests = []
  for (let i = 0; i < 30; i++) {
    requests.push(pool.request({ path: '/', method: 'GET' }).then(({ body }) => body.text()))
  }
  await Promise.all(requests)

  t.assert.strictEqual(totalRequests, 30)

  // Check that multiple connections were used (not all requests on one connection)
  // With round-robin, we should have close to equal distribution
  const requestCounts = Array.from(clientRequests.values())
  const max = Math.max(...requestCounts)
  const min = Math.min(...requestCounts)
  const ratio = max / min

  // With round-robin and concurrent requests forcing multiple connections:
  // should see relatively even distribution (ratio < 2.5)
  t.assert.ok(ratio < 2.5, `Distribution ratio ${ratio.toFixed(2)}x should be < 2.5 (counts: ${requestCounts.join(', ')})`)
})

test('round-robin wraps around correctly', async (t) => {
  t.plan(2, { wait: true })

  let requestCount = 0
  const server = createServer((req, res) => {
    requestCount++
    res.writeHead(200)
    res.end('ok')
  })

  after(() => server.close())
  await new Promise(resolve => server.listen(0, resolve))

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
    connections: 2
  })

  after(() => pool.close())

  // Make more requests than connections to ensure wrapping
  for (let i = 0; i < 5; i++) {
    const { body } = await pool.request({ path: '/', method: 'GET' })
    await body.text()
  }

  t.assert.strictEqual(requestCount, 5)
  t.assert.ok(pool.stats.connected <= 2)
})

test('close/destroy behavior', async (t) => {
  t.plan(4, { wait: true })

  const server = createServer((req, res) => {
    res.end('ok')
  })

  after(() => server.close())
  await new Promise(resolve => server.listen(0, resolve))

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`)

  t.assert.strictEqual(pool.destroyed, false)
  t.assert.strictEqual(pool.closed, false)

  await pool.close()

  t.assert.strictEqual(pool.destroyed, true)
  t.assert.strictEqual(pool.closed, true)
})

test('verifies round-robin kGetDispatcher cycling algorithm', async (t) => {
  t.plan(4, { wait: true })

  const server = createServer((req, res) => {
    res.end('ok')
  })

  after(() => server.close())
  await new Promise(resolve => server.listen(0, resolve))

  const clientOrder = []
  let clientIdCounter = 0

  const pool = new RoundRobinPool(`http://localhost:${server.address().port}`, {
    connections: 3,
    factory: (origin, opts) => {
      const client = new Client(origin, opts)
      const id = clientIdCounter++

      // Intercept dispatch to track which client handles each request
      const originalDispatch = client.dispatch.bind(client)
      client.dispatch = function (opts, handler) {
        clientOrder.push(id)
        return originalDispatch(opts, handler)
      }

      return client
    }
  })

  after(() => pool.close())

  // Make 6 requests concurrently
  const responses = await Promise.all([
    pool.request({ path: '/', method: 'GET' }),
    pool.request({ path: '/', method: 'GET' }),
    pool.request({ path: '/', method: 'GET' }),
    pool.request({ path: '/', method: 'GET' }),
    pool.request({ path: '/', method: 'GET' }),
    pool.request({ path: '/', method: 'GET' })
  ])

  await Promise.all(responses.map(({ body }) => body.text()))

  // Verify core round-robin behavior
  t.assert.strictEqual(clientIdCounter, 3, 'Should create exactly 3 clients')
  t.assert.deepStrictEqual(clientOrder.slice(0, 3), [0, 1, 2], 'First 3 dispatches create clients 0,1,2 in order')
  t.assert.ok(clientOrder.every(id => id < 3), 'All dispatches use one of the 3 clients')

  // Verify all clients were used (proves cycling)
  const uniqueClients = new Set(clientOrder)
  t.assert.strictEqual(uniqueClients.size, 3, 'All 3 clients used (cycling verified)')
})

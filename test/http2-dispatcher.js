'use strict'

const { test, after } = require('node:test')
const { createSecureServer } = require('node:http2')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { Writable, pipeline, PassThrough, Readable } = require('node:stream')

const pem = require('@metcoder95/https-pem')

const { Client, errors } = require('..')
const { kQueue, kRunningIdx } = require('../lib/core/symbols')

test('Dispatcher#Stream', async t => {
  t.plan(4, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = 'hello from client!'
  const bufs = []
  let requestBody = ''

  server.on('stream', (stream, headers) => {
    stream.setEncoding('utf-8')
    stream.on('data', chunk => {
      requestBody += chunk
    })
    stream.on('error', err => {
      t.assert.fail(err)
    })

    stream.respond({ ':status': 200, 'x-custom': 'custom-header' })
    stream.end('hello h2!')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  await client.stream(
    { path: '/', opaque: { bufs }, method: 'POST', body: expectedBody },
    ({ statusCode, headers, opaque: { bufs } }) => {
      t.assert.strictEqual(statusCode, 200)
      t.assert.strictEqual(headers['x-custom'], 'custom-header')

      return new Writable({
        write (chunk, _encoding, cb) {
          bufs.push(chunk)
          cb()
        }
      })
    }
  )

  t.assert.strictEqual(Buffer.concat(bufs).toString('utf-8'), 'hello h2!')
  t.assert.strictEqual(requestBody, expectedBody)
})

test('Dispatcher#Pipeline', async t => {
  t.plan(5, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = 'hello from client!'
  const bufs = []
  let requestBody = ''

  server.on('stream', (stream, headers) => {
    stream.setEncoding('utf-8')
    stream.on('data', chunk => {
      requestBody += chunk
    })

    stream.on('error', err => {
      t.assert.fail(err)
    })

    stream.respond({ ':status': 200, 'x-custom': 'custom-header' })
    stream.end('hello h2!')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  pipeline(
    new Readable({
      read () {
        this.push(Buffer.from(expectedBody))
        this.push(null)
      }
    }),
    client.pipeline(
      { path: '/', method: 'POST', body: expectedBody },
      ({ statusCode, headers, body }) => {
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['x-custom'], 'custom-header')

        return pipeline(body, new PassThrough(), () => {})
      }
    ),
    new Writable({
      write (chunk, _, cb) {
        bufs.push(chunk)
        cb()
      }
    }),
    err => {
      t.assert.ifError(err)
      t.assert.strictEqual(Buffer.concat(bufs).toString('utf-8'), 'hello h2!')
      t.assert.strictEqual(requestBody, expectedBody)
    }
  )
})

test('Dispatcher#Connect', async t => {
  t.plan(5, { wait: true })

  const proxy = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  const expectedBody = 'hello from client!'
  let responseBody = ''
  let requestBody = ''

  proxy.on('stream', async (stream, headers) => {
    if (headers[':method'] !== 'CONNECT') {
      t.assert.fail('Unexpected CONNECT method')
      return
    }

    stream.on('error', err => {
      t.assert.fail(err)
    })

    const forward = new Client(`https://localhost:${server.address().port}`, {
      connect: {
        rejectUnauthorized: false
      },
      allowH2: true
    })
    after(() => forward.close())

    forward.on('disconnect', () => {
      if (!forward.closed && !forward.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    try {
      const response = await forward.request({
        path: '/',
        method: 'POST',
        body: stream,
        headers: {
          'x-my-header': headers['x-my-header']
        }
      })

      stream.respond({ ':status': 200, 'x-my-header': response.headers['x-my-header'] })
      response.body.pipe(stream)
    } catch (err) {
      stream.destroy(err)
    }
  })

  server.on('stream', (stream, headers) => {
    stream.setEncoding('utf-8')
    stream.on('data', chunk => {
      requestBody += chunk
    })
    stream.once('end', () => {
      t.assert.strictEqual(requestBody, expectedBody)
    })

    stream.on('error', err => {
      t.assert.fail(err)
    })

    stream.respond({ ':status': 200, 'x-my-header': headers['x-my-header'] })
    stream.end('helloworld')
  })

  await once(proxy.listen(0), 'listening')
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${proxy.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())
  after(() => proxy.close())
  after(() => server.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  const { statusCode, headers, socket } = await client.connect({ path: '/', headers: { 'x-my-header': 'foo' } })
  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(headers['x-my-header'], 'foo')
  t.assert.strictEqual(socket.closed, false)

  socket.on('data', chunk => { responseBody += chunk })
  socket.once('end', () => {
    t.assert.strictEqual(responseBody, 'helloworld')
  })
  socket.setEncoding('utf-8')
  socket.write(expectedBody)
  socket.end()
})

test('Dispatcher#Upgrade - Should throw on non-websocket upgrade', async t => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', async (stream, headers) => {
    stream.end()
  })

  t.plan(1, { wait: true })

  server.listen(0, async () => {
    const client = new Client(`https://localhost:${server.address().port}`, {
      connect: {
        rejectUnauthorized: false
      },
      allowH2: true
    })

    after(() => client.close())
    after(() => server.close())

    try {
      await client.upgrade({ path: '/', protocol: 'any' })
    } catch (error) {
      t.assert.strictEqual(error.message, 'Custom upgrade "any" not supported over HTTP/2')
    }
  })
})

test('Dispatcher#Upgrade', async t => {
  t.plan(3)

  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { enableConnectProtocol: true }
  })

  server.on('stream', (stream, headers) => {
    stream.on('error', err => {
      t.assert.fail(err)
    })

    stream.respond({ ':status': 200 }, { endStream: false })
    stream.resume()
    stream.once('end', () => {
      stream.end()
    })
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })

  const { socket } = await client.upgrade({ path: '/', protocol: 'websocket' })
  socket.on('error', () => {})

  t.assert.ok(socket.readable)
  t.assert.ok(socket.writable)
  t.assert.strictEqual(socket.closed, false)

  socket.end()
  await once(socket, 'close')
  await client.close()
  await new Promise((resolve) => server.close(resolve))
})

test('Dispatcher#Upgrade resumes queued requests after successful WebSocket upgrade', async t => {
  t.plan(3, { wait: true })

  let postReachedServer = false

  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { enableConnectProtocol: true }
  })

  server.on('stream', (stream, headers) => {
    stream.on('error', err => {
      t.assert.fail(err)
    })

    if (headers[':method'] === 'CONNECT' && headers[':protocol'] === 'websocket') {
      stream.respond({ ':status': 200 }, { endStream: false })
      stream.resume()
      stream.once('end', () => {
        stream.end()
      })
      return
    }

    if (headers[':method'] === 'POST') {
      postReachedServer = true
      stream.resume()
      stream.respond({ ':status': 200 })
      stream.end('ok')
      return
    }

    stream.close()
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())
  after(() => server.close())

  const upgrade = client.upgrade({ path: '/', protocol: 'websocket' })
  const post = client.request({ method: 'POST', path: '/', body: 'hello' })

  const { socket } = await upgrade
  socket.on('error', () => {})
  t.assert.strictEqual(socket.closed, false)

  const response = await Promise.race([
    post,
    sleep(1_000).then(() => null)
  ])

  t.assert.ok(postReachedServer)
  t.assert.strictEqual(response?.statusCode, 200)

  socket.end()
})

test('Dispatcher#Upgrade rejects if stream closes before response headers', async t => {
  t.plan(2, { wait: true })

  const server = createSecureServer({ ...(await pem.generate({ opts: { keySize: 2048 } })), settings: { enableConnectProtocol: true } })

  server.on('stream', (stream) => {
    stream.close()
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close().then(() => { server.close() }))

  const err = await Promise.race([
    client.upgrade({ path: '/', protocol: 'websocket' }).then(
      () => new Error('upgrade unexpectedly resolved'),
      err => err
    ),
    sleep(1_000).then(() => new Error('upgrade hung waiting for response headers'))
  ])

  t.assert.ok(err instanceof errors.InformationalError, err.message)
  t.assert.match(err.message, /HTTP\/2:/)
})

test('Dispatcher#Connect rejects if stream closes before response headers', async t => {
  t.plan(2, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream) => {
    stream.close()
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close().then(() => { server.close() }))

  const err = await Promise.race([
    client.connect({ path: '/' }).then(
      () => new Error('connect unexpectedly resolved'),
      err => err
    ),
    sleep(1_000).then(() => new Error('connect hung waiting for response headers'))
  ])

  t.assert.ok(err instanceof errors.InformationalError, err.message)
  t.assert.match(err.message, /HTTP\/2:/)
})

test('Dispatcher#Upgrade rejects websocket upgrade on non-200 HTTP/2 response', async t => {
  t.plan(3, { wait: true })

  const server = createSecureServer({
    ...(await pem.generate({ opts: { keySize: 2048 } })),
    settings: { enableConnectProtocol: true }
  })

  server.on('stream', (stream, headers) => {
    stream.on('error', () => {})

    if (headers[':method'] === 'CONNECT' && headers[':protocol'] === 'websocket') {
      stream.respond({ ':status': 404 })
      stream.end('not found')
      return
    }

    stream.respond({ ':status': 200 })
    stream.end()
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close().then(() => { server.close() }))

  try {
    await client.upgrade({ path: '/', protocol: 'websocket' })
    t.assert.fail('client.upgrade() should reject')
  } catch (err) {
    t.assert.ok(err instanceof errors.SocketError)
    t.assert.strictEqual(err.code, 'UND_ERR_SOCKET')
    t.assert.strictEqual(err.message, 'bad upgrade')
  }
})

test('Dispatcher#destroy', async t => {
  t.plan(4, { wait: true })

  const promises = []
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream, headers) => {
    stream.on('error', err => {
      t.assert.fail(err)
    })
    stream.resume()
    setTimeout(stream.end.bind(stream), 1500)
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  // we don't want to close the client gracefully in an after hook

  promises.push(
    client.request({
      path: '/',
      method: 'GET',
      headers: {
        'x-my-header': 'foo'
      }
    })
  )

  promises.push(
    client.request({
      path: '/',
      method: 'GET',
      headers: {
        'x-my-header': 'foo'
      }
    })
  )

  promises.push(
    client.request({
      path: '/',
      method: 'GET',
      headers: {
        'x-my-header': 'foo'
      }
    })
  )

  promises.push(
    client.request({
      path: '/',
      method: 'GET',
      headers: {
        'x-my-header': 'foo'
      }
    })
  )

  await client.destroy()

  const results = await Promise.allSettled(promises)

  t.assert.strictEqual(results[0].status, 'rejected')
  t.assert.strictEqual(results[1].status, 'rejected')
  t.assert.strictEqual(results[2].status, 'rejected')
  t.assert.strictEqual(results[3].status, 'rejected')
})

test('Should handle h2 request without body', async t => {
  t.plan(9, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = ''
  const requestChunks = []
  const responseBody = []

  server.on('stream', async (stream, headers) => {
    t.assert.strictEqual(headers[':method'], 'POST')
    t.assert.strictEqual(headers[':path'], '/')
    t.assert.strictEqual(headers[':scheme'], 'https')

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
    })

    stream.on('error', err => {
      t.assert.fail(err)
    })

    for await (const chunk of stream) {
      requestChunks.push(chunk)
    }

    stream.end('hello h2!')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  const response = await client.request({
    path: '/',
    method: 'POST',
    headers: {
      'x-my-header': 'foo'
    }
  })

  for await (const chunk of response.body) {
    responseBody.push(chunk)
  }

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
  t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
  t.assert.strictEqual(requestChunks.length, 0)
  t.assert.strictEqual(Buffer.concat(requestChunks).toString('utf-8'), expectedBody)
})

test('Should clear h2 request stream references before completing a response', async t => {
  t.plan(4, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream) => {
    stream.respond({ ':status': 200 }, { waitForTrailers: true })
    stream.on('wantTrailers', () => {
      stream.sendTrailers({ 'x-trailer': 'done' })
    })
    stream.end('hello h2!')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  let requestStreamSymbol = null
  let requestStreamCleanupSymbol = null

  client.dispatch({
    path: '/',
    method: 'GET'
  }, {
    onRequestStart () {},
    onResponseStart () {
      const request = client[kQueue][client[kRunningIdx]]
      const symbols = Object.getOwnPropertySymbols(request)
      requestStreamSymbol = symbols.find((symbol) => symbol.description === 'request stream')
      requestStreamCleanupSymbol = symbols.find((symbol) => symbol.description === 'request stream cleanup')

      t.assert.ok(requestStreamSymbol)
      t.assert.ok(requestStreamCleanupSymbol)
    },
    onResponseData () {
      return true
    },
    onResponseEnd () {
      const request = client[kQueue][client[kRunningIdx]]

      t.assert.strictEqual(request[requestStreamSymbol], null)
      t.assert.strictEqual(request[requestStreamCleanupSymbol], null)
    },
    onResponseError (_controller, err) {
      t.assert.ifError(err)
    }
  })
})

test('Should clear h2 request stream references after abort before response', async t => {
  t.plan(4, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream) => {
    stream.on('error', () => {})
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  const abortReason = new Error('abort after h2 stream assigned')
  let abortRequest = null

  const waitFor = async (fn) => {
    for (let i = 0; i < 100; i++) {
      const value = fn()
      if (value != null) {
        return value
      }
      await sleep(10)
    }
    throw new Error('timed out waiting for h2 request stream')
  }

  const responseError = new Promise(resolve => {
    client.dispatch({
      path: '/',
      method: 'GET'
    }, {
      onRequestStart (controller) {
        abortRequest = controller.abort.bind(controller)
      },
      onResponseStart () {
        t.assert.fail('unexpected response')
      },
      onResponseData () {
        return true
      },
      onResponseEnd () {
        t.assert.fail('unexpected response end')
      },
      onResponseError (_controller, err) {
        resolve(err)
      }
    })
  })

  const {
    request,
    requestStreamSymbol,
    requestStreamCleanupSymbol
  } = await waitFor(() => {
    const request = client[kQueue][client[kRunningIdx]]
    if (request == null) {
      return null
    }

    const symbols = Object.getOwnPropertySymbols(request)
    const requestStreamSymbol = symbols.find((symbol) => symbol.description === 'request stream')
    const requestStreamCleanupSymbol = symbols.find((symbol) => symbol.description === 'request stream cleanup')

    if (requestStreamSymbol == null || requestStreamCleanupSymbol == null) {
      return null
    }

    return {
      request,
      requestStreamSymbol,
      requestStreamCleanupSymbol
    }
  })

  t.assert.ok(await waitFor(() => request[requestStreamSymbol]))

  abortRequest = await waitFor(() => abortRequest)
  abortRequest(abortReason)

  const err = await responseError
  t.assert.strictEqual(err, abortReason)
  t.assert.strictEqual(request[requestStreamSymbol], null)
  t.assert.strictEqual(request[requestStreamCleanupSymbol], null)
})

test('Should destroy the h2 stream on abort', async t => {
  t.plan(2, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  // Never respond, so the stream stays in-flight when we abort it.
  server.on('stream', (stream) => {
    stream.on('error', () => {})
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  after(() => client.close())

  const abortReason = new Error('abort after h2 stream assigned')
  let abortRequest = null

  const waitFor = async (fn) => {
    for (let i = 0; i < 100; i++) {
      const value = fn()
      if (value != null) return value
      await sleep(10)
    }
    throw new Error('timed out waiting for h2 request stream')
  }

  const responseError = new Promise(resolve => {
    client.dispatch({ path: '/', method: 'GET' }, {
      onRequestStart (controller) {
        abortRequest = controller.abort.bind(controller)
      },
      onResponseStart () {
        t.assert.fail('unexpected response')
      },
      onResponseData () {
        return true
      },
      onResponseEnd () {
        t.assert.fail('unexpected response end')
      },
      onResponseError (_controller, err) {
        resolve(err)
      }
    })
  })

  const requestStreamSymbol = await waitFor(() => {
    const request = client[kQueue][client[kRunningIdx]]
    if (request == null) return null
    return Object.getOwnPropertySymbols(request).find(
      (s) => s.description === 'request stream'
    )
  })
  const stream = await waitFor(
    () => client[kQueue][client[kRunningIdx]]?.[requestStreamSymbol]
  )

  abortRequest = await waitFor(() => abortRequest)
  abortRequest(abortReason)

  // The abort path must destroy the stream synchronously, not just close() it
  // or defer the destroy: relying on the async 'close' event (or a setImmediate
  // that never runs while the event loop is stalled) leaks the native
  // Http2Stream on a busy, long-lived multiplexed session (#5558).
  t.assert.strictEqual(stream.destroyed, true)
  t.assert.strictEqual(await responseError, abortReason)
})

test('Should only accept valid ping interval values', async t => {
  t.plan(3, { wait: true })

  t.assert.throws(() => new Client('https://localhost', {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: -1
  }))

  t.assert.throws(() => new Client('https://localhost', {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: 'foo'
  }))

  t.assert.throws(() => new Client('https://localhost', {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: 1.1
  }))
})

test('Should send http2 PING frames', async t => {
  const server = createSecureServer(pem)
  let session = null
  let pingCounter = 0

  server.on('stream', async (stream, headers) => {
    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
    },
    {
      waitForTrailers: true
    })

    stream.on('wantTrailers', () => {
      stream.sendTrailers({
        'x-trailer': 'hello'
      })
    })

    stream.end('hello h2!')
  })

  server.on('session', (s) => {
    session = s
    session.on('ping', (payload) => {
      pingCounter++
    })
  })

  t.plan(2, { wait: true })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`https://${server.address().address}:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: 100
  })

  after(async () => {
    server.close()
  })

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.dispatch({
    path: '/',
    method: 'PUT',
    body: 'hello'
  }, {
    onRequestStart () {},
    onResponseStart () {},
    onResponseData () {},
    onResponseEnd (_controller, trailers) {
      t.assert.strictEqual(trailers['x-trailer'], 'hello')
    },
    onResponseError (_controller, err) {
      t.assert.ifError(err)
    }
  })

  await sleep(600)
  await client.close()
  t.assert.equal(pingCounter, 5, 'Expected 5 PING frames to be sent')
})

test('Should not send http2 PING frames if interval === 0', async t => {
  const server = createSecureServer(pem)
  let session = null
  let pingCounter = 0

  server.on('stream', async (stream, headers) => {
    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
    },
    {
      waitForTrailers: true
    })

    stream.on('wantTrailers', () => {
      stream.sendTrailers({
        'x-trailer': 'hello'
      })
    })

    stream.end('hello h2!')
  })

  server.on('session', (s) => {
    session = s
    session.on('ping', (payload) => {
      pingCounter++
    })
  })

  t.plan(2, { wait: true })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`https://${server.address().address}:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: 0
  })

  after(async () => {
    server.close()
  })

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.dispatch({
    path: '/',
    method: 'PUT',
    body: 'hello'
  }, {
    onRequestStart () {},
    onResponseStart () {},
    onResponseData () {},
    onResponseEnd (_controller, trailers) {
      t.assert.strictEqual(trailers['x-trailer'], 'hello')
    },
    onResponseError (_controller, err) {
      t.assert.ifError(err)
    }
  })

  await sleep(500)
  await client.close()
  t.assert.equal(pingCounter, 0, 'Expected 0 PING frames to be sent')
})

test('Should not send http2 PING frames after connection is closed', async t => {
  const server = createSecureServer(pem)
  let session = null
  let pingCounter = 0

  server.on('stream', async (stream, headers) => {
    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
    },
    {
      waitForTrailers: true
    })

    stream.on('wantTrailers', () => {
      stream.sendTrailers({
        'x-trailer': 'hello'
      })
    })

    stream.end('hello h2!')
  })

  server.on('session', (s) => {
    session = s
    session.on('ping', (payload) => {
      pingCounter++
    })
  })

  t.plan(2, { wait: true })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const client = new Client(`https://${server.address().address}:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true,
    pingInterval: 0
  })

  after(async () => {
    session.close()
    server.close()
  })

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.dispatch({
    path: '/',
    method: 'PUT',
    body: 'hello'
  }, {
    onRequestStart () {},
    onResponseStart () {},
    onResponseData () {},
    onResponseEnd (_controller, trailers) {
      t.assert.strictEqual(trailers['x-trailer'], 'hello')
    },
    onResponseError (_controller, err) {
      t.assert.ifError(err)
    }
  })

  await client.close()
  await sleep(500)
  t.assert.equal(pingCounter, 0, 'Expected 0 PING frames to be sent')
})

test('Should not emit uncaughtException when socket closes after abort', async t => {
  t.plan(2, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  // Never respond, keeping the stream in-flight.
  server.on('stream', (stream) => {
    stream.on('error', () => {})
  })

  t.after(() => {
    server.close()
  })
  await once(server.listen(0), 'listening')

  // Capture any uncaughtException that fires during the test
  let uncaughtErr = null
  const originalHandler = process.listeners('uncaughtException').length > 0
    ? process.listeners('uncaughtException')[0]
    : null
  process.removeAllListeners('uncaughtException')
  const uncaughtHandler = (err) => {
    uncaughtErr = err
  }
  process.on('uncaughtException', uncaughtHandler)
  t.after(() => {
    process.removeListener('uncaughtException', uncaughtHandler)
    if (originalHandler) {
      process.on('uncaughtException', originalHandler)
    }
  })

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false },
    allowH2: true
  })
  t.after(() => client.close())

  const controller = new AbortController()

  const requestPromise = client.request({
    path: '/',
    method: 'GET',
    signal: controller.signal
  })

  // Abort the request to trigger the abort path
  controller.abort()

  // Wait for the request to reject
  try {
    await requestPromise
    t.assert.fail('request should have rejected')
  } catch (err) {
    t.assert.ok(err, 'request rejected')
  }

  // Now close the server to trigger socket 'end' event,
  // simulating the CDN closing the connection after abort.
  // This used to trigger an uncaughtException via onHttp2SocketError.
  server.close()

  // Wait for any pending async error handling
  await sleep(500)

  t.assert.equal(uncaughtErr, null, 'No uncaughtException should have been emitted')
})

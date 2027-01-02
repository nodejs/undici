'use strict'

const assert = require('node:assert')
const { test, after } = require('node:test')
const { createSecureServer, constants } = require('node:http2')
const { createReadStream, readFileSync } = require('node:fs')
const { once } = require('node:events')
const { Readable } = require('node:stream')

const pem = require('@metcoder95/https-pem')

const { Client, FormData, Response } = require('..')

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

test('Should send content-length: 0 for empty h2 requests with payload-expecting methods', async t => {
  t.plan(18, { wait: true })
  const methods = ['PUT', 'POST', 'PATCH', 'QUERY', 'PROPFIND', 'PROPPATCH']

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream, headers) => {
    t.assert.strictEqual(headers['content-length'], '0')
    t.assert.ok(methods.includes(headers[':method']))

    stream.respond({ ':status': 200 })
    stream.end('ok')
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })

  t.after(async () => {
    server.close()
    await client.close()
  })

  for (const method of methods) {
    const response = await client.request({
      path: '/',
      method,
      body: ''
    })

    t.assert.strictEqual(response.statusCode, 200)

    response.body.resume()
    await once(response.body, 'end')
  }
})

test('Should end h2 zero-length request bodies with headers', async t => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const requests = new Map()

  server.on('stream', (stream, headers, flags) => {
    requests.set(headers[':path'], { headers, flags })
    stream.respond({ ':status': 200 })
    stream.end()
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: { rejectUnauthorized: false }
  })
  after(() => client.close())

  const cases = [
    {
      path: '/buffer',
      body: Buffer.alloc(0),
      headers: { 'content-length': '0' }
    },
    {
      path: '/blob',
      body: new Blob([])
    },
    {
      path: '/stream',
      body: Readable.from([]),
      headers: { 'content-length': '0' }
    }
  ]

  for (const { path, body, headers } of cases) {
    const response = await client.request({
      path,
      method: 'POST',
      headers,
      body
    })

    await response.body.text()
  }

  for (const { path } of cases) {
    const request = requests.get(path)
    assert.ok(request, `received ${path}`)
    assert.strictEqual(request.headers['content-length'], '0')
    assert.ok(request.flags & constants.NGHTTP2_FLAG_END_STREAM)
  }
})

test('Should handle h2 request with body (string or buffer) - dispatch', async t => {
  t.plan(7, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = 'hello from client!'
  const response = []
  const requestBody = []

  server.on('stream', (stream, headers) => {
    stream.on('data', chunk => requestBody.push(chunk))

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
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

  client.dispatch(
    {
      path: '/',
      method: 'POST',
      headers: {
        'x-my-header': 'foo',
        'content-type': 'text/plain'
      },
      body: expectedBody
    },
    {
      onRequestStart () {
        t.assert.ok(true, 'pass')
      },
      onResponseError (_controller, err) {
        t.assert.ifError(err)
      },
      onResponseStart (controller, statusCode) {
        const rawHeaders = controller.rawHeaders
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(rawHeaders['content-type'], 'text/plain; charset=utf-8')
        t.assert.strictEqual(rawHeaders['x-custom-h2'], 'foo')
      },
      onResponseData (_controller, chunk) {
        response.push(chunk)
      },
      onBodySent (body) {
        t.assert.strictEqual(body.toString('utf-8'), expectedBody)
      },
      onResponseEnd () {
        t.assert.strictEqual(Buffer.concat(response).toString('utf-8'), 'hello h2!')
        t.assert.strictEqual(
          Buffer.concat(requestBody).toString('utf-8'),
          'hello from client!'
        )
      }
    }
  )
})

test('Should handle h2 request raw response headers', async t => {
  t.plan(4, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))

  server.on('stream', (stream, headers) => {
    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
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

  const { statusCode, headers, body } = await client.request({
    path: '/',
    method: 'GET',
    headers: {
      'x-my-header': 'foo'
    },
    responseHeaders: 'raw'
  })

  await body.dump()

  const rawHeaders = Object.create(null)
  for (let i = 0; i < headers.length; i += 2) {
    rawHeaders[headers[i]] = headers[i + 1]
  }

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(Array.isArray(headers), true)
  t.assert.strictEqual(rawHeaders['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(rawHeaders['x-custom-h2'], 'foo')
})

test('Should handle h2 request with body (stream)', async t => {
  t.plan(8, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = readFileSync(__filename, 'utf-8')
  const stream = createReadStream(__filename)
  const requestChunks = []
  const responseBody = []

  server.on('stream', async (stream, headers) => {
    t.assert.strictEqual(headers[':method'], 'PUT')
    t.assert.strictEqual(headers[':path'], '/')
    t.assert.strictEqual(headers[':scheme'], 'https')

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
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
    method: 'PUT',
    headers: {
      'x-my-header': 'foo'
    },
    body: stream
  })

  for await (const chunk of response.body) {
    responseBody.push(chunk)
  }

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
  t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
  t.assert.strictEqual(Buffer.concat(requestChunks).toString('utf-8'), expectedBody)
})

test('Should handle h2 GET and HEAD requests with body', async () => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBodies = {
    GET: 'hello from get',
    HEAD: 'hello from head'
  }
  const requestBodies = new Map()

  server.on('stream', async (stream, headers) => {
    const method = headers[':method']
    const chunks = []

    assert.ok(method === 'GET' || method === 'HEAD')

    for await (const chunk of stream) {
      chunks.push(chunk)
    }

    requestBodies.set(method, Buffer.concat(chunks).toString('utf-8'))

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': method,
      ':status': 200
    })

    if (method === 'HEAD') {
      stream.end()
    } else {
      stream.end('hello h2!')
    }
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

  const getResponse = await client.request({
    path: '/',
    method: 'GET',
    headers: {
      'content-type': 'text/plain'
    },
    body: expectedBodies.GET
  })

  assert.strictEqual(getResponse.statusCode, 200)
  assert.strictEqual(getResponse.headers['content-type'], 'text/plain; charset=utf-8')
  assert.strictEqual(getResponse.headers['x-custom-h2'], 'GET')
  assert.strictEqual(await getResponse.body.text(), 'hello h2!')

  const headResponse = await client.request({
    path: '/',
    method: 'HEAD',
    headers: {
      'content-type': 'text/plain'
    },
    body: expectedBodies.HEAD
  })

  assert.strictEqual(headResponse.statusCode, 200)
  assert.strictEqual(headResponse.headers['content-type'], 'text/plain; charset=utf-8')
  assert.strictEqual(headResponse.headers['x-custom-h2'], 'HEAD')
  assert.strictEqual(await headResponse.body.text(), '')
  assert.strictEqual(requestBodies.get('GET'), expectedBodies.GET)
  assert.strictEqual(requestBodies.get('HEAD'), expectedBodies.HEAD)
})

test('Should handle h2 request with body (iterable)', async t => {
  t.plan(8, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = 'hello'
  const requestChunks = []
  const responseBody = []
  const iterableBody = {
    [Symbol.iterator]: function * () {
      const end = expectedBody.length - 1
      for (let i = 0; i < end + 1; i++) {
        yield expectedBody[i]
      }

      return expectedBody[end]
    }
  }

  server.on('stream', (stream, headers) => {
    t.assert.strictEqual(headers[':method'], 'POST')
    t.assert.strictEqual(headers[':path'], '/')
    t.assert.strictEqual(headers[':scheme'], 'https')

    stream.on('data', chunk => requestChunks.push(chunk))

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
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

  const response = await client.request({
    path: '/',
    method: 'POST',
    headers: {
      'x-my-header': 'foo'
    },
    body: iterableBody
  })

  response.body.on('data', chunk => {
    responseBody.push(chunk)
  })

  await once(response.body, 'end')

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
  t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
  t.assert.strictEqual(Buffer.concat(requestChunks).toString('utf-8'), expectedBody)
})

test('Should handle h2 request with body (Blob)', async t => {
  t.plan(8, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  const expectedBody = 'asd'
  const requestChunks = []
  const responseBody = []
  const body = new Blob(['asd'], {
    type: 'application/json'
  })

  server.on('stream', (stream, headers) => {
    t.assert.strictEqual(headers[':method'], 'POST')
    t.assert.strictEqual(headers[':path'], '/')
    t.assert.strictEqual(headers[':scheme'], 'https')

    stream.on('data', chunk => requestChunks.push(chunk))

    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': headers['x-my-header'],
      ':status': 200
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

  const response = await client.request({
    path: '/',
    method: 'POST',
    headers: {
      'x-my-header': 'foo'
    },
    body
  })

  response.body.on('data', chunk => {
    responseBody.push(chunk)
  })

  await once(response.body, 'end')

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
  t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
  t.assert.strictEqual(Buffer.concat(requestChunks).toString('utf-8'), expectedBody)
})

test('Should handle h2 request with body (Blob:ArrayBuffer)',
  async t => {
    t.plan(8, { wait: true })

    const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
    const expectedBody = 'hello'
    const requestChunks = []
    const responseBody = []
    const buf = Buffer.from(expectedBody)
    const body = new ArrayBuffer(buf.byteLength)

    buf.copy(new Uint8Array(body))

    server.on('stream', (stream, headers) => {
      t.assert.strictEqual(headers[':method'], 'POST')
      t.assert.strictEqual(headers[':path'], '/')
      t.assert.strictEqual(headers[':scheme'], 'https')

      stream.on('data', chunk => requestChunks.push(chunk))

      stream.respond({
        'content-type': 'text/plain; charset=utf-8',
        'x-custom-h2': headers['x-my-header'],
        ':status': 200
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

    const response = await client.request({
      path: '/',
      method: 'POST',
      headers: {
        'x-my-header': 'foo'
      },
      body
    })

    response.body.on('data', chunk => {
      responseBody.push(chunk)
    })

    await once(response.body, 'end')

    t.assert.strictEqual(response.statusCode, 200)
    t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
    t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
    t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
    t.assert.strictEqual(Buffer.concat(requestChunks).toString('utf-8'), expectedBody)
  }
)

test('#3803 - sending FormData bodies works', async (t) => {
  t.plan(4, { wait: true })

  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }))
  server.on('stream', async (stream, headers) => {
    const contentLength = Number(headers['content-length'])

    t.assert.ok(!Number.isNaN(contentLength))
    t.assert.ok(headers['content-type']?.startsWith('multipart/form-data; boundary='))

    stream.respond({ ':status': 200 })

    const fd = await new Response(stream, {
      headers: {
        'content-type': headers['content-type']
      }
    }).formData()

    t.assert.deepEqual(fd.get('a'), 'b')
    t.assert.deepEqual(fd.get('c').name, 'e.fgh')

    stream.end()
  })

  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })

  t.after(async () => {
    server.close()
    await client.close()
  })

  const fd = new FormData()
  fd.set('a', 'b')
  fd.set('c', new Blob(['d']), 'e.fgh')

  await client.request({
    path: '/',
    method: 'POST',
    body: fd
  })
})

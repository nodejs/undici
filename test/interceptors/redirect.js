'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const undici = require('../..')
const {
  startRedirectingServer,
  startRedirectingWithBodyServer,
  startRedirectingChainServers,
  startRedirectingWithoutLocationServer,
  startRedirectingWithAuthorization,
  startRedirectingWithCookie,
  startRedirectingWithQueryParams,
  startServer,
  startRedirectingWithRelativePath
} = require('../utils/redirecting-servers')
const { createReadable, createReadableStream } = require('../utils/stream')

const {
  interceptors: { redirect }
} = undici

for (const factory of [
  (server, opts) =>
    new undici.Agent(opts).compose(
      redirect({ maxRedirections: opts?.maxRedirections })
    ),
  (server, opts) =>
    new undici.Pool(`http://${server}`, opts).compose(
      redirect({ maxRedirections: opts?.maxRedirections })
    ),
  (server, opts) =>
    new undici.Client(`http://${server}`, opts).compose(
      redirect({ maxRedirections: opts?.maxRedirections })
    )
]) {
  const request = (t, server, opts, ...args) => {
    const dispatcher = factory(server, opts)
    after(() => dispatcher.close())
    return undici.request(args[0], { ...args[1], dispatcher }, args[2])
  }

  test('should always have a history with the final URL even if no redirections were followed', async t => {
    t.plan(4, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream,
      context: { history }
    } = await request(t, server, undefined, `http://${server}/200?key=value`, {
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [`http://${server}/200?key=value`]
    )
    t.assert.strictEqual(
      body,
      `GET /5 key=value :: host@${server} connection@keep-alive`
    )
  })

  test('should not follow redirection by default if not using RedirectAgent', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}`)
    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 302)
    t.assert.strictEqual(headers.location, `http://${server}/302/1`)
    t.assert.strictEqual(body.length, 0)
  })

  test('should follow redirection after a HTTP 300', async t => {
    t.plan(4, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream,
      context: { history }
    } = await request(t, server, undefined, `http://${server}/300?key=value`, {
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [
        `http://${server}/300?key=value`,
        `http://${server}/300/1?key=value`,
        `http://${server}/300/2?key=value`,
        `http://${server}/300/3?key=value`,
        `http://${server}/300/4?key=value`,
        `http://${server}/300/5?key=value`
      ]
    )
    t.assert.strictEqual(
      body,
      `GET /5 key=value :: host@${server} connection@keep-alive`
    )
  })

  test('should follow redirection after a HTTP 300 default', async t => {
    t.plan(4, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream,
      context: { history }
    } = await request(
      t,
      server,
      { maxRedirections: 10 },
      `http://${server}/300?key=value`
    )
    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [
        `http://${server}/300?key=value`,
        `http://${server}/300/1?key=value`,
        `http://${server}/300/2?key=value`,
        `http://${server}/300/3?key=value`,
        `http://${server}/300/4?key=value`,
        `http://${server}/300/5?key=value`
      ]
    )
    t.assert.strictEqual(
      body,
      `GET /5 key=value :: host@${server} connection@keep-alive`
    )
  })

  test('should follow redirection after a HTTP 301 changing method to GET', async t => {
    t.plan(3)

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/301`, {
      method: 'POST',
      body: 'REQUEST',
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(
      body,
      `GET /5 :: host@${server} connection@keep-alive`
    )
  })

  test('should follow redirection after a HTTP 302', async t => {
    t.plan(3)
    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/302`, {
      method: 'PUT',
      body: Buffer.from('REQUEST'),
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(
      body,
      `PUT /5 :: host@${server} connection@keep-alive content-length@7 :: REQUEST`
    )
  })

  test('should follow redirection after a HTTP 303 changing method to GET', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/303`, {
      method: 'PATCH',
      body: 'REQUEST',
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(body, `GET /5 :: host@${server} connection@keep-alive`)
  })

  test('should remove Host and request body related headers when following HTTP 303 (array)', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/303`, {
      method: 'PATCH',
      headers: [
        'Content-Encoding',
        'gzip',
        'X-Foo1',
        '1',
        'X-Foo2',
        '2',
        'Content-Type',
        'application/json',
        'X-Foo3',
        '3',
        'Host',
        'localhost',
        'X-Bar',
        '4'
      ],
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(
      body,
      `GET /5 :: host@${server} connection@keep-alive x-foo1@1 x-foo2@2 x-foo3@3 x-bar@4`
    )
  })

  test('should remove Host and request body related headers when following HTTP 303 (object)', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/303`, {
      method: 'PATCH',
      headers: {
        'Content-Encoding': 'gzip',
        'X-Foo1': '1',
        'X-Foo2': '2',
        'Content-Type': 'application/json',
        'X-Foo3': '3',
        Host: 'localhost',
        'X-Bar': '4'
      },
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(
      body,
      `GET /5 :: host@${server} connection@keep-alive x-foo1@1 x-foo2@2 x-foo3@3 x-bar@4`
    )
  })

  test('should follow redirection after a HTTP 307', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/307`, {
      method: 'DELETE',
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(body, `DELETE /5 :: host@${server} connection@keep-alive`)
  })

  test('should follow redirection after a HTTP 308', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/308`, {
      method: 'OPTIONS',
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.strictEqual(body, `OPTIONS /5 :: host@${server} connection@keep-alive`)
  })

  test('should ignore HTTP 3xx response bodies', async t => {
    t.plan(4, { wait: true })

    const server = await startRedirectingWithBodyServer()

    const {
      statusCode,
      headers,
      body: bodyStream,
      context: { history }
    } = await request(t, server, undefined, `http://${server}/`, {
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [`http://${server}/`, `http://${server}/end`]
    )
    t.assert.strictEqual(body, 'FINAL')
  })

  test('should ignore query after redirection', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingWithQueryParams()

    const {
      statusCode,
      headers,
      context: { history }
    } = await request(t, server, undefined, `http://${server}/`, {
      maxRedirections: 10,
      query: { param1: 'first' }
    })

    t.assert.strictEqual(statusCode, 200)
    t.assert.ok(!headers.location)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [`http://${server}/`, `http://${server}/?param2=second`]
    )
  })

  test('should follow a redirect chain up to the allowed number of times', async t => {
    t.plan(4, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream,
      context: { history }
    } = await request(t, server, undefined, `http://${server}/300`, {
      maxRedirections: 2
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 300)
    t.assert.strictEqual(headers.location, `http://${server}/300/3`)
    t.assert.deepStrictEqual(
      history.map(x => x.toString()),
      [
        `http://${server}/300`,
        `http://${server}/300/1`,
        `http://${server}/300/2`
      ]
    )
    t.assert.strictEqual(body.length, 0)
  })

  test('should throw when max redirections is reached and throwOnMaxRedirect is enabled', async t => {
    t.plan(1, { wait: true })

    const server = await startRedirectingServer()

    try {
      await request(t, server, undefined, `http://${server}/300`, {
        maxRedirections: 2,
        throwOnMaxRedirect: true
      })
    } catch (error) {
      if (error.message.startsWith('max redirects')) {
        t.assert.ok(true, 'Max redirects handled correctly')
      } else {
        t.assert.fail(`Unexpected error: ${error.message}`)
      }
    }
  })

  test('should throw when max redirections is reached and throwOnMaxRedirect is set as interceptor default', async t => {
    t.plan(2, { wait: true })

    const server = await startRedirectingServer()

    const dispatcher = new undici.Agent().compose(
      redirect({ maxRedirections: 2, throwOnMaxRedirect: true })
    )
    after(() => dispatcher.close())

    try {
      await undici.request(`http://${server}/300`, { dispatcher })
      t.assert.fail('Did not throw')
    } catch (error) {
      t.assert.strictEqual(error.message, 'max redirects')
      t.assert.strictEqual(error.code, 'UND_ERR_REDIRECT_MAX')
    }
  })

  for (const [finalStatus, finalBody] of [[200, 'final'], [404, 'missing'], [304, ''], [300, 'choices']]) {
    test(`should not throw on a final ${finalStatus} after exactly maxRedirections redirects with throwOnMaxRedirect`, async t => {
      // /<redirects left> redirects until 0, then answers with finalStatus
      // (without a Location header).
      const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
        const left = Number(req.url.slice(1))
        if (left > 0) {
          res.writeHead(302, { location: `/${left - 1}` })
          res.end()
          return
        }
        res.writeHead(finalStatus)
        res.end(finalBody)
      }).listen(0)
      after(() => server.close())
      await once(server, 'listening')

      const origin = `http://localhost:${server.address().port}`
      const dispatcher = new undici.Agent().compose(
        redirect({ maxRedirections: 2, throwOnMaxRedirect: true })
      )
      after(() => dispatcher.close())

      const response = await undici.request(`${origin}/2`, { dispatcher })

      t.assert.strictEqual(response.statusCode, finalStatus)
      t.assert.strictEqual(await response.body.text(), finalBody)
      t.assert.deepStrictEqual(response.context.history, [
        new URL(`${origin}/2`),
        new URL(`${origin}/1`),
        new URL(`${origin}/0`)
      ])

      await t.assert.rejects(
        undici.request(`${origin}/3`, { dispatcher }),
        { message: 'max redirects', code: 'UND_ERR_REDIRECT_MAX' }
      )
    })
  }

  test('should not allow invalid throwOnMaxRedirect arguments', async t => {
    t.plan(1, { wait: true })

    try {
      await request(t, 'localhost', undefined, 'http://localhost', {
        method: 'GET',
        maxRedirections: 1,
        throwOnMaxRedirect: 'INVALID'
      })
      t.assert.fail('Did not throw')
    } catch (err) {
      t.assert.strictEqual(err.message, 'throwOnMaxRedirect must be a boolean')
    }
  })

  test('when a Location response header is NOT present', async t => {
    t.plan(6 * 3, { wait: true })

    const redirectCodes = [300, 301, 302, 303, 307, 308]
    const server = await startRedirectingWithoutLocationServer()

    for (const code of redirectCodes) {
      const {
        statusCode,
        headers,
        body: bodyStream
      } = await request(t, server, undefined, `http://${server}/${code}`, {
        maxRedirections: 10
      })

      const body = await bodyStream.text()

      t.assert.strictEqual(statusCode, code)
      t.assert.ok(!headers.location)
      t.assert.strictEqual(body.length, 0)
    }
  })

  test('should not allow invalid maxRedirections arguments', async t => {
    t.plan(1, { wait: true })

    try {
      await request(t, 'localhost', undefined, 'http://localhost', {
        method: 'GET',
        maxRedirections: 'INVALID'
      })

      t.assert.fail('Did not throw')
    } catch (err) {
      t.assert.strictEqual(err.message, 'maxRedirections must be a positive number')
    }
  })

  test('should not allow invalid maxRedirections arguments default', async t => {
    t.plan(1, { wait: true })

    try {
      await request(
        t,
        'localhost',
        {
          maxRedirections: 'INVALID'
        },
        'http://localhost',
        {
          method: 'GET'
        }
      )

      t.assert.fail('Did not throw')
    } catch (err) {
      t.assert.strictEqual(err.message, 'maxRedirections must be a positive number')
    }
  })

  test('should not follow redirects when using ReadableStream request bodies', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/301`, {
      method: 'PUT',
      body: createReadableStream('REQUEST'),
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 301)
    t.assert.strictEqual(headers.location, `http://${server}/301/1`)
    t.assert.strictEqual(body.length, 0)
  })

  test('should not follow redirects when using async iterable request bodies', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/301`, {
      method: 'PUT',
      body: (async function * () {
        yield 'REQUEST'
      })(),
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 301)
    t.assert.strictEqual(headers.location, `http://${server}/301/1`)
    t.assert.strictEqual(body.length, 0)
  })

  test('should not follow redirects when using Readable request bodies', async t => {
    t.plan(3, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      headers,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/301`, {
      method: 'PUT',
      body: createReadable('REQUEST'),
      maxRedirections: 10
    })

    const body = await bodyStream.text()

    t.assert.strictEqual(statusCode, 301)
    t.assert.strictEqual(headers.location, `http://${server}/301/1`)
    t.assert.strictEqual(body.length, 0)
  })

  test('should follow redirects when using Readable request bodies w/ POST 101', async t => {
    t.plan(1, { wait: true })

    const server = await startRedirectingServer()

    const {
      statusCode,
      body: bodyStream
    } = await request(t, server, undefined, `http://${server}/301`, {
      method: 'POST',
      body: createReadable('REQUEST'),
      maxRedirections: 10
    })

    await bodyStream.text()

    t.assert.strictEqual(statusCode, 200)
  })
}

test('should follow redirections when going cross origin', async t => {
  t.plan(4, { wait: true })

  const [server1, server2, server3] = await startRedirectingChainServers()

  const {
    statusCode,
    headers,
    body: bodyStream,
    context: { history }
  } = await undici.request(`http://${server1}`, {
    method: 'POST',
    dispatcher: new undici.Agent({}).compose(redirect({ maxRedirections: 10 }))
  })

  const body = await bodyStream.text()

  t.assert.strictEqual(statusCode, 200)
  t.assert.ok(!headers.location)
  t.assert.deepStrictEqual(
    history.map(x => x.toString()),
    [
      `http://${server1}/`,
      `http://${server2}/`,
      `http://${server3}/`,
      `http://${server2}/end`,
      `http://${server3}/end`,
      `http://${server1}/end`
    ]
  )
  t.assert.strictEqual(body, 'GET')
})

test('should handle errors (callback)', async t => {
  t.plan(1, { wait: true })

  undici.request(
    'http://localhost:0',
    {
      dispatcher: new undici.Agent({}).compose(
        redirect({ maxRedirections: 10 })
      )
    },
    error => {
      t.assert.match(error.code, /EADDRNOTAVAIL|ECONNREFUSED/)
    }
  )
})

test('should handle errors (promise)', async t => {
  t.plan(1, { wait: true })

  try {
    await undici.request('http://localhost:0', {
      dispatcher: new undici.Agent({}).compose(
        redirect({ maxRedirections: 10 })
      )
    })
    t.assert.fail('Did not throw')
  } catch (error) {
    t.assert.match(error.code, /EADDRNOTAVAIL|ECONNREFUSED/)
  }
})

test('removes authorization header on third party origin', async t => {
  t.plan(1, { wait: true })

  const [server1] = await startRedirectingWithAuthorization('secret')
  const { body: bodyStream } = await undici.request(`http://${server1}`, {
    dispatcher: new undici.Agent({}).compose(redirect({ maxRedirections: 10 })),
    headers: {
      authorization: 'secret'
    }
  })

  const body = await bodyStream.text()

  t.assert.strictEqual(body, '')
})

test('removes cookie header on third party origin', async t => {
  t.plan(1, { wait: true })
  const [server1] = await startRedirectingWithCookie('a=b')
  const { body: bodyStream } = await undici.request(`http://${server1}`, {
    dispatcher: new undici.Agent({}).compose(redirect({ maxRedirections: 10 })),
    headers: {
      cookie: 'a=b'
    }
  })

  const body = await bodyStream.text()

  t.assert.strictEqual(body, '')
})

test('should upgrade the connection when no redirects are present', async t => {
  t.plan(2, { wait: true })

  const server = await startServer((req, res) => {
    if (req.url === '/') {
      res.statusCode = 301
      res.setHeader('Location', `http://${server}/end`)
      res.end('REDIRECT')
      return
    }

    res.statusCode = 101
    res.setHeader('Connection', 'upgrade')
    res.setHeader('Upgrade', req.headers.upgrade)
    res.end('')
  })

  const { headers, socket } = await undici.upgrade(`http://${server}/`, {
    method: 'GET',
    protocol: 'foo/1',
    dispatcher: new undici.Client(`http://${server}/`).compose(redirect({ maxRedirections: 10 }))
  })

  socket.end()

  t.assert.strictEqual(headers.connection, 'upgrade')
  t.assert.strictEqual(headers.upgrade, 'foo/1')
})

test('should redirect to relative URL according to RFC 7231', async t => {
  t.plan(2)

  const server = await startRedirectingWithRelativePath()

  const { statusCode, body } = await undici.request(`http://${server}`, {
    dispatcher: new undici.Client(`http://${server}/`).compose(redirect({ maxRedirections: 3 }))
  })

  const finalPath = await body.text()

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(finalPath, '/absolute/b')
})

test('informational responses are not added to redirect history', async t => {
  t.plan(4)

  const server = createServer((_req, res) => {
    for (let i = 0; i < 20; i++) {
      res.writeProcessing()
    }
    res.end('hello world!')
  }).listen(0)

  after(() => server.close())
  await once(server, 'listening')

  const dispatcher = new undici.Client(`http://localhost:${server.address().port}`)
    .compose(redirect({ maxRedirections: 1, throwOnMaxRedirect: true }))
  after(() => dispatcher.close())

  const infos = []
  const response = await dispatcher.request({
    method: 'GET',
    path: '/',
    onInfo: info => infos.push(info)
  })

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(await response.body.text(), 'hello world!')
  t.assert.strictEqual(infos.length, 20)
  t.assert.deepStrictEqual(response.context.history, [
    new URL(`http://localhost:${server.address().port}/`)
  ])
})

test('same-origin redirect preserves plain object headers with polluted Object.prototype[Symbol.iterator]', async (t) => {
  t.plan(2)

  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, {
        Location: '/final'
      })
      res.end()
      return
    }

    t.assert.strictEqual(req.headers['x-custom'], 'ok')
    res.end('redirected')
  }).listen(0)

  after(() => server.close())

  const originalIterator = Object.prototype[Symbol.iterator]
  // eslint-disable-next-line no-extend-native
  Object.prototype[Symbol.iterator] = function * () {}

  try {
    await once(server, 'listening')

    const res = await undici.request(`http://localhost:${server.address().port}/redirect`, {
      dispatcher: new undici.Agent({}).compose(redirect({ maxRedirections: 1 })),
      headers: {
        'X-Custom': 'ok'
      }
    })

    const text = await res.body.text()
    t.assert.strictEqual(text, 'redirected')
  } finally {
    if (originalIterator === undefined) {
      delete Object.prototype[Symbol.iterator]
    } else {
      // eslint-disable-next-line no-extend-native
      Object.prototype[Symbol.iterator] = originalIterator
    }
  }
})

test('same-origin redirects strip configured headers', async (t) => {
  t.plan(5)

  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      t.assert.strictEqual(req.headers['x-custom'], 'secret')
      t.assert.strictEqual(req.headers['x-keep'], 'present')

      res.writeHead(302, {
        Location: '/final'
      })
      res.end()
      return
    }

    t.assert.strictEqual(req.headers['x-custom'], undefined)
    t.assert.strictEqual(req.headers['x-keep'], 'present')
    res.end('redirected')
  }).listen(0)

  after(() => server.close())

  await once(server, 'listening')

  const dispatcher = new undici.Agent({}).compose(redirect({
    maxRedirections: 1,
    stripHeadersOnRedirect: ['X-Custom']
  }))
  after(() => dispatcher.close())

  const res = await undici.request(`http://localhost:${server.address().port}/redirect`, {
    dispatcher,
    headers: {
      'X-Custom': 'secret',
      'X-Keep': 'present'
    }
  })

  const text = await res.body.text()
  t.assert.strictEqual(text, 'redirected')
})

test('cross-origin redirects strip configured headers only across origins', async (t) => {
  t.plan(7)

  const server1 = createServer((req, res) => {
    t.assert.strictEqual(req.headers['x-custom'], undefined)
    t.assert.strictEqual(req.headers['x-keep'], 'present')
    res.end('redirected')
  }).listen(0)

  const server2 = createServer((req, res) => {
    if (req.url === '/redirect') {
      t.assert.strictEqual(req.headers['x-custom'], 'secret')
      t.assert.strictEqual(req.headers['x-keep'], 'present')

      res.writeHead(302, {
        Location: '/same-origin'
      })
      res.end()
      return
    }

    t.assert.strictEqual(req.headers['x-custom'], 'secret')
    t.assert.strictEqual(req.headers['x-keep'], 'present')

    res.writeHead(302, {
      Location: `http://localhost:${server1.address().port}`
    })
    res.end()
  }).listen(0)

  t.after(() => {
    server1.close()
    server2.close()
  })

  await Promise.all([
    once(server1, 'listening'),
    once(server2, 'listening')
  ])

  const dispatcher = new undici.Agent({}).compose(redirect({
    maxRedirections: 2,
    stripHeadersOnCrossOriginRedirect: ['X-Custom']
  }))
  after(() => dispatcher.close())

  const res = await undici.request(`http://localhost:${server2.address().port}/redirect`, {
    dispatcher,
    headers: {
      'X-Custom': 'secret',
      'X-Keep': 'present'
    }
  })

  const text = await res.body.text()
  t.assert.strictEqual(text, 'redirected')
})

test('Cross-origin redirects clear forbidden headers', async (t) => {
  t.plan(6)

  const server1 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.cookie, undefined)
    t.assert.strictEqual(req.headers.authorization, undefined)
    t.assert.strictEqual(req.headers['proxy-authorization'], undefined)

    res.end('redirected')
  }).listen(0)

  const server2 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.authorization, 'test')
    t.assert.strictEqual(req.headers.cookie, 'ddd=dddd')

    res.writeHead(302, {
      ...req.headers,
      Location: `http://localhost:${server1.address().port}`
    })
    res.end()
  }).listen(0)

  t.after(() => {
    server1.close()
    server2.close()
  })

  await Promise.all([
    once(server1, 'listening'),
    once(server2, 'listening')
  ])

  const res = await undici.request(`http://localhost:${server2.address().port}`, {
    dispatcher: new undici.Agent({}).compose(redirect({ maxRedirections: 1 })),
    headers: {
      Authorization: 'test',
      Cookie: 'ddd=dddd',
      'Proxy-Authorization': 'test'
    }
  })

  const text = await res.body.text()
  t.assert.strictEqual(text, 'redirected')
})

test('Cross-origin redirects strip credentials from array-of-tuples headers', async (t) => {
  t.plan(6)

  // With a built-in header-normalizing interceptor (deduplicate) outside
  // redirect(), the redirect interceptor must still strip cross-origin
  // credentials from the iterable-of-pairs representation. Treating every Array
  // as a flat [name, value, ...] list misreads each tuple and leaks them.
  //
  // Note: the `cache` interceptor used to be exercised here too, but composing
  // `cache` outside `redirect` is now rejected (the cache must be composed
  // after redirect for its cross-origin / credential guards to work).
  const server1 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.cookie, undefined)
    t.assert.strictEqual(req.headers.authorization, undefined)
    t.assert.strictEqual(req.headers['proxy-authorization'], undefined)
    t.assert.strictEqual(req.headers['x-api-key'], undefined)
    t.assert.strictEqual(req.headers['x-keep'], 'present')

    res.end('redirected')
  }).listen(0)

  const server2 = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeHead(302, {
      ...req.headers,
      Location: `http://localhost:${server1.address().port}`
    })
    res.end()
  }).listen(0)

  t.after(() => {
    server1.close()
    server2.close()
  })

  await Promise.all([
    once(server1, 'listening'),
    once(server2, 'listening')
  ])

  const headers = [
    ['Authorization', 'tuple-secret'],
    ['Cookie', 'ddd=dddd'],
    ['Proxy-Authorization', 'tuple-secret'],
    ['X-Api-Key', 'tuple-secret'],
    ['X-Keep', 'present']
  ]

  for (const interceptor of [
    undici.interceptors.deduplicate()
  ]) {
    const res = await undici.request(`http://localhost:${server2.address().port}`, {
      dispatcher: new undici.Agent({}).compose([
        interceptor,
        undici.interceptors.redirect({ maxRedirections: 1, stripHeadersOnCrossOriginRedirect: ['X-Api-Key'] })
      ]),
      headers
    })

    const text = await res.body.text()
    t.assert.strictEqual(text, 'redirected')
  }
})

// Answers the first request with a 307 to /next and every later one with 200,
// recording the exact request body bytes received on each hop.
async function startRecording307Server (t) {
  const received = []
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      received.push(`${req.url} ${Buffer.concat(chunks)}`)
      if (req.url === '/') {
        res.writeHead(307, { location: '/next' }).end()
      } else {
        res.writeHead(200).end('ok')
      }
    })
  }).listen(0)

  t.after(() => {
    server.closeAllConnections()
    server.close()
  })

  await once(server, 'listening')
  return { received, origin: `http://localhost:${server.address().port}` }
}

test('does not re-send a consumed async iterable request body as empty on a 307', async t => {
  const payload = 'hello-upload-payload-'.repeat(50)
  const { received, origin } = await startRecording307Server(t)

  const dispatcher = new undici.Agent().compose(redirect({ maxRedirections: 2 }))
  t.after(() => dispatcher.close())

  const { statusCode, headers, body } = await undici.request(origin, {
    method: 'PUT',
    dispatcher,
    body: (async function * () {
      yield payload.slice(0, 500)
      yield payload.slice(500)
    })()
  })
  await body.dump()

  t.assert.strictEqual(statusCode, 307)
  t.assert.strictEqual(headers.location, '/next')
  t.assert.deepStrictEqual(received, [`/ ${payload}`])
})

test('RedirectHandler.buildDispatch does not re-send a consumed async iterable request body as empty', async t => {
  const payload = 'hello-upload-payload-'.repeat(50)
  const { received, origin } = await startRecording307Server(t)

  const client = new undici.Client(origin)
  t.after(() => client.close())

  const dispatch = undici.RedirectHandler.buildDispatch(client, 2)
  const statusCode = await new Promise((resolve, reject) => {
    let status
    dispatch({
      origin,
      method: 'PUT',
      path: '/',
      body: (async function * () {
        yield payload.slice(0, 500)
        yield payload.slice(500)
      })()
    }, {
      onRequestStart () {},
      onResponseStart (controller, statusCode) { status = statusCode },
      onResponseData () {},
      onResponseEnd () { resolve(status) },
      onResponseError (controller, err) { reject(err) }
    })
  })

  t.assert.strictEqual(statusCode, 307)
  t.assert.deepStrictEqual(received, [`/ ${payload}`])
})

test('replays Buffer and array request bodies intact on a 307', async t => {
  const payload = 'hello-upload-payload-'.repeat(50)

  for (const requestBody of [Buffer.from(payload), [payload.slice(0, 500), payload.slice(500)]]) {
    const { received, origin } = await startRecording307Server(t)

    const dispatcher = new undici.Agent().compose(redirect({ maxRedirections: 2 }))
    t.after(() => dispatcher.close())

    const { statusCode, body } = await undici.request(origin, {
      method: 'PUT',
      dispatcher,
      body: requestBody
    })

    t.assert.strictEqual(statusCode, 200)
    t.assert.strictEqual(await body.text(), 'ok')
    t.assert.deepStrictEqual(received, [`/ ${payload}`, `/next ${payload}`])
  }
})

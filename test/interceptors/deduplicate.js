'use strict'

const { createServer } = require('node:http')
const { describe, test, after } = require('node:test')
const { once } = require('node:events')
const { strictEqual, notStrictEqual, deepStrictEqual, ok } = require('node:assert')
const { setTimeout: sleep } = require('node:timers/promises')
const diagnosticsChannel = require('node:diagnostics_channel')
const { Client, Pool, interceptors } = require('../../index')
const { makeDeduplicationKey } = require('../../lib/util/cache')

describe('Deduplicate Interceptor', () => {
  test('deduplicates concurrent requests for the same resource', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      // Simulate slow response to ensure requests overlap
      await sleep(100)
      res.end('response-body')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Send multiple concurrent requests
    const [res1, res2, res3] = await Promise.all([
      client.request(request),
      client.request(request),
      client.request(request)
    ])

    // Only one request should have reached the origin
    strictEqual(requestsToOrigin, 1)

    // All responses should have the same body
    const [body1, body2, body3] = await Promise.all([
      res1.body.text(),
      res2.body.text(),
      res3.body.text()
    ])

    strictEqual(body1, 'response-body')
    strictEqual(body2, 'response-body')
    strictEqual(body3, 'response-body')
  })

  test('deduplicates concurrent requests with same headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers['accept-encoding']}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/',
      headers: {
        'accept-encoding': 'gzip'
      }
    }

    // Send concurrent requests with same header values
    const [res1, res2] = await Promise.all([
      client.request(request),
      client.request(request)
    ])

    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for gzip')
    strictEqual(body2, 'response for gzip')
  })

  test('does not deduplicate requests with different header values', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers['accept-encoding']}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const requestGzip = {
      origin: 'localhost',
      method: 'GET',
      path: '/',
      headers: {
        'accept-encoding': 'gzip'
      }
    }

    const requestBr = {
      origin: 'localhost',
      method: 'GET',
      path: '/',
      headers: {
        'accept-encoding': 'br'
      }
    }

    // Send concurrent requests with different header values
    const [res1, res2] = await Promise.all([
      client.request(requestGzip),
      client.request(requestBr)
    ])

    // Both should reach origin since they have different header values
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for gzip')
    strictEqual(body2, 'response for br')
  })

  test('does not deduplicate requests with different paths', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.url}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests to different paths
    const [res1, res2] = await Promise.all([
      client.request({ origin: 'localhost', method: 'GET', path: '/a' }),
      client.request({ origin: 'localhost', method: 'GET', path: '/b' })
    ])

    // Both should reach origin
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for /a')
    strictEqual(body2, 'response for /b')
  })

  test('propagates errors to all waiting handlers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(50)
      // Destroy the connection to simulate an error
      res.destroy()
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Send concurrent requests that will all fail
    const results = await Promise.allSettled([
      client.request(request),
      client.request(request),
      client.request(request)
    ])

    // Only one request should have reached the origin
    strictEqual(requestsToOrigin, 1)

    // All should have failed
    strictEqual(results[0].status, 'rejected')
    strictEqual(results[1].status, 'rejected')
    strictEqual(results[2].status, 'rejected')
  })

  test('works with cache interceptor for cacheable responses', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.setHeader('cache-control', 's-maxage=10')
      res.end('cached-response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())
      .compose(interceptors.cache())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // First batch of concurrent requests
    await Promise.all([
      client.request(request),
      client.request(request)
    ])
    strictEqual(requestsToOrigin, 1)

    // Subsequent request should be from cache
    const res = await client.request(request)
    strictEqual(requestsToOrigin, 1)
    strictEqual(await res.body.text(), 'cached-response')
  })

  test('deduplication works with non-cacheable responses', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.setHeader('cache-control', 'no-store')
      res.end('non-cached-response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())
      .compose(interceptors.cache())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Concurrent requests for non-cacheable response should still be deduplicated
    const [res1, res2] = await Promise.all([
      client.request(request),
      client.request(request)
    ])

    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'non-cached-response')
    strictEqual(body2, 'non-cached-response')

    // But subsequent requests should NOT be cached
    const res3 = await client.request(request)
    strictEqual(requestsToOrigin, 2)
    strictEqual(await res3.body.text(), 'non-cached-response')
  })

  test('deduplication cleans up pending requests after completion', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(50)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // First batch
    await Promise.all([
      client.request(request),
      client.request(request)
    ])
    strictEqual(requestsToOrigin, 1)

    // Second batch - should create new request since first batch is complete
    await Promise.all([
      client.request(request),
      client.request(request)
    ])
    strictEqual(requestsToOrigin, 2)
  })

  test('deduplication works with chunked response bodies', async () => {
    let requestsToOrigin = 0
    const bodyPart = 'chunk-data-'

    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      res.setHeader('transfer-encoding', 'chunked')
      // Send multiple chunks
      for (let i = 0; i < 5; i++) {
        res.write(bodyPart + i)
        await sleep(10)
      }
      res.end()
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Send concurrent requests
    const [res1, res2] = await Promise.all([
      client.request(request),
      client.request(request)
    ])

    strictEqual(requestsToOrigin, 1)

    const expectedBody = 'chunk-data-0chunk-data-1chunk-data-2chunk-data-3chunk-data-4'
    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, expectedBody)
    strictEqual(body2, expectedBody)
  })

  test('all response properties are available to deduplicated handlers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.setHeader('x-custom-header', 'custom-value')
      res.statusCode = 201
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    const [res1, res2] = await Promise.all([
      client.request(request),
      client.request(request)
    ])

    strictEqual(requestsToOrigin, 1)

    // Both responses should have the same status code and headers
    strictEqual(res1.statusCode, 201)
    strictEqual(res2.statusCode, 201)
    strictEqual(res1.headers['x-custom-header'], 'custom-value')
    strictEqual(res2.headers['x-custom-header'], 'custom-value')

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response')
    strictEqual(body2, 'response')
  })

  test('diagnostic channel tracks pending requests correctly', async () => {
    const events = []
    const channel = diagnosticsChannel.channel('undici:request:pending-requests')

    const onMessage = (message) => {
      events.push(message)
    }
    channel.subscribe(onMessage)

    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      await sleep(100)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      channel.unsubscribe(onMessage)
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Send concurrent requests
    await Promise.all([
      client.request(request),
      client.request(request)
    ])

    // Should have seen: added (size=1), removed (size=0)
    strictEqual(events.length, 2)
    strictEqual(events[0].type, 'added')
    strictEqual(events[0].size, 1)
    strictEqual(events[1].type, 'removed')
    strictEqual(events[1].size, 0)
  })

  test('diagnostic channel shows cleanup after error', async () => {
    const events = []
    const channel = diagnosticsChannel.channel('undici:request:pending-requests')

    const onMessage = (message) => {
      events.push(message)
    }
    channel.subscribe(onMessage)

    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      await sleep(50)
      res.destroy() // Simulate error
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      channel.unsubscribe(onMessage)
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    // Send concurrent requests that will error
    await Promise.allSettled([
      client.request(request),
      client.request(request)
    ])

    // Should have seen: added (size=1), removed (size=0)
    strictEqual(events.length, 2)
    strictEqual(events[0].type, 'added')
    strictEqual(events[0].size, 1)
    strictEqual(events[1].type, 'removed')
    strictEqual(events[1].size, 0)
  })

  test('diagnostic channel tracks multiple pending requests separately', async () => {
    const events = []
    const channel = diagnosticsChannel.channel('undici:request:pending-requests')

    const onMessage = (message) => {
      events.push(message)
    }
    channel.subscribe(onMessage)

    let requestsToOrigin = 0

    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.url}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      channel.unsubscribe(onMessage)
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send requests to two different paths concurrently
    await Promise.all([
      client.request({ origin: 'localhost', method: 'GET', path: '/a' }),
      client.request({ origin: 'localhost', method: 'GET', path: '/b' }),
      client.request({ origin: 'localhost', method: 'GET', path: '/a' }), // Deduplicated with first
      client.request({ origin: 'localhost', method: 'GET', path: '/b' })  // Deduplicated with second
    ])

    // Should have 2 origin requests (one for /a, one for /b)
    strictEqual(requestsToOrigin, 2)

    // Should have 4 events: 2 added, 2 removed
    strictEqual(events.length, 4)

    // First two should be 'added' events with sizes 1 and 2
    const addedEvents = events.filter(e => e.type === 'added')
    const removedEvents = events.filter(e => e.type === 'removed')

    strictEqual(addedEvents.length, 2)
    strictEqual(removedEvents.length, 2)
    strictEqual(addedEvents[0].size, 1)
    strictEqual(addedEvents[1].size, 2)
    strictEqual(removedEvents[removedEvents.length - 1].size, 0) // All cleaned up
  })

  test('does not deduplicate requests with different Authorization headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers.authorization}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different Authorization headers
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { authorization: 'Bearer token-user-1' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { authorization: 'Bearer token-user-2' }
      })
    ])

    // Both requests should reach origin since they have different Authorization headers
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for Bearer token-user-1')
    strictEqual(body2, 'response for Bearer token-user-2')
  })

  test('does not deduplicate requests with different Cookie headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers.cookie}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different Cookie headers
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { cookie: 'session=user1-session-id' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { cookie: 'session=user2-session-id' }
      })
    ])

    // Both requests should reach origin since they have different Cookie headers
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for session=user1-session-id')
    strictEqual(body2, 'response for session=user2-session-id')
  })

  test('does not deduplicate requests with a body', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      let body = ''
      for await (const chunk of req) {
        body += chunk
      }
      await sleep(100)
      res.end(`response for ${body}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent GET requests that only differ in their body
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        body: 'query-user-1'
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        body: 'query-user-2'
      })
    ])

    // Both requests should reach origin since the body is not part of the key
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for query-user-1')
    strictEqual(body2, 'response for query-user-2')
  })

  test('deduplicates requests with same Authorization header', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers.authorization}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with the same Authorization header
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { authorization: 'Bearer same-token' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { authorization: 'Bearer same-token' }
      })
    ])

    // Only one request should reach origin since they have the same Authorization header
    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for Bearer same-token')
    strictEqual(body2, 'response for Bearer same-token')
  })

  test('skipHeaderNames skips deduplication for requests with specified headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response ${requestsToOrigin}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ skipHeaderNames: ['x-no-dedupe'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with the skip header
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-no-dedupe': 'true' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-no-dedupe': 'true' }
      })
    ])

    // Both requests should reach origin since they have the skip header
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response 1')
    strictEqual(body2, 'response 2')
  })

  test('skipHeaderNames is case-insensitive', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response ${requestsToOrigin}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ skipHeaderNames: ['X-No-Dedupe'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with lowercase header (should still match)
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-no-dedupe': 'true' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-no-dedupe': 'true' }
      })
    ])

    // Both requests should reach origin since header matching is case-insensitive
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response 1')
    strictEqual(body2, 'response 2')
  })

  test('skipHeaderNames allows deduplication for requests without specified headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ skipHeaderNames: ['x-no-dedupe'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests without the skip header
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/'
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/'
      })
    ])

    // Only one request should reach origin since they don't have the skip header
    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response')
    strictEqual(body2, 'response')
  })

  test('skipHeaderNames with multiple headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response ${requestsToOrigin}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ skipHeaderNames: ['x-skip-1', 'x-skip-2'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different skip headers
    const [res1, res2, res3] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-skip-1': 'true' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-skip-2': 'true' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/'
      })
    ])

    // First two should not be deduplicated (they have skip headers)
    // Third request starts a new pending request (no skip header)
    // If third request arrives after first two start, it won't be deduplicated with them
    // but could be deduplicated with other requests without skip headers
    strictEqual(requestsToOrigin, 3)

    const [body1, body2, body3] = await Promise.all([
      res1.body.text(),
      res2.body.text(),
      res3.body.text()
    ])

    strictEqual(body1, 'response 1')
    strictEqual(body2, 'response 2')
    strictEqual(body3, 'response 3')
  })

  test('throws TypeError if skipHeaderNames is not an array', () => {
    const { throws } = require('node:assert')
    throws(() => {
      interceptors.deduplicate({ skipHeaderNames: 'not-an-array' })
    }, {
      name: 'TypeError',
      message: 'expected opts.skipHeaderNames to be an array, got string'
    })
  })

  test('excludeHeaderNames deduplicates requests with different excluded header values', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ excludeHeaderNames: ['x-request-id'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different x-request-id values
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-1' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-2' }
      })
    ])

    // Only one request should reach origin since x-request-id is excluded from the key
    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response')
    strictEqual(body2, 'response')
  })

  test('excludeHeaderNames is case-insensitive', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ excludeHeaderNames: ['X-Request-ID'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with lowercase header (should still be excluded)
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-1' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-2' }
      })
    ])

    // Should be deduplicated since header matching is case-insensitive
    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response')
    strictEqual(body2, 'response')
  })

  test('excludeHeaderNames does not affect other headers in deduplication key', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response for ${req.headers['accept-encoding']}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ excludeHeaderNames: ['x-request-id'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different accept-encoding (not excluded)
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-1', 'accept-encoding': 'gzip' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-2', 'accept-encoding': 'br' }
      })
    ])

    // Both should reach origin since accept-encoding differs and is not excluded
    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response for gzip')
    strictEqual(body2, 'response for br')
  })

  test('excludeHeaderNames with multiple headers', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end('response')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ excludeHeaderNames: ['x-request-id', 'x-correlation-id'] }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    // Send concurrent requests with different values for both excluded headers
    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-1', 'x-correlation-id': 'corr-1' }
      }),
      client.request({
        origin: 'localhost',
        method: 'GET',
        path: '/',
        headers: { 'x-request-id': 'req-2', 'x-correlation-id': 'corr-2' }
      })
    ])

    // Should be deduplicated since both varying headers are excluded
    strictEqual(requestsToOrigin, 1)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response')
    strictEqual(body2, 'response')
  })

  test('does not deduplicate non-safe methods when methods option uses defaults', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      await sleep(100)
      res.end(`response ${requestsToOrigin}`)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const [res1, res2] = await Promise.all([
      client.request({
        origin: 'localhost',
        method: 'POST',
        path: '/',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'a' })
      }),
      client.request({
        origin: 'localhost',
        method: 'POST',
        path: '/',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'b' })
      })
    ])

    strictEqual(requestsToOrigin, 2)

    const [body1, body2] = await Promise.all([
      res1.body.text(),
      res2.body.text()
    ])

    strictEqual(body1, 'response 1')
    strictEqual(body2, 'response 2')
  })

  test('does not deduplicate upgrade requests', () => {
    let dispatchCount = 0
    const dispatchedHandlers = []
    const dispatch = (_opts, handler) => {
      dispatchCount++
      dispatchedHandlers.push(handler)
      return true
    }
    const deduplicate = interceptors.deduplicate()(dispatch)
    const opts = {
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: {}
    }
    const handler = {}

    try {
      deduplicate(opts, handler)
      deduplicate({ ...opts, upgrade: 'websocket' }, handler)

      strictEqual(dispatchCount, 2)
    } finally {
      dispatchedHandlers[0]?.onResponseEnd?.(null, {})
    }
  })

  test('does not deduplicate requests that arrive after body streaming starts', async () => {
    let requestsToOrigin = 0
    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++
      res.write('chunk-1')
      await sleep(100)
      res.end('chunk-2')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    const res1 = await client.request(request)

    // Wait for the first chunk of body data to actually arrive on the client side
    // so that responseDataStarted is guaranteed to be true.
    await once(res1.body, 'readable')

    // Now send the second request — deduplication must be skipped because
    // body streaming has already started on the primary handler.
    const res2 = await client.request(request)

    const body1 = await res1.body.text()
    const body2 = await res2.body.text()

    strictEqual(requestsToOrigin, 2)
    strictEqual(body1, 'chunk-1chunk-2')
    strictEqual(body2, 'chunk-1chunk-2')
  })

  test('errors paused waiting handlers when buffered data exceeds maxBufferSize', async () => {
    let requestsToOrigin = 0
    const chunk = Buffer.alloc(8 * 1024, 'a')
    const totalChunks = 6

    const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
      requestsToOrigin++

      for (let i = 0; i < totalChunks; i++) {
        res.write(chunk)
        await sleep(10)
      }

      res.end()
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate({ maxBufferSize: 16 * 1024 }))

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const request = {
      origin: 'localhost',
      method: 'GET',
      path: '/'
    }

    const primaryResponsePromise = client.request(request)

    const slowWaitingHandlerErrorPromise = new Promise((resolve, reject) => {
      client.dispatch(request, {
        onRequestStart () {},
        onResponseStart () {},
        onResponseData (controller) {
          // Pause the waiting handler immediately and never resume it.
          controller.pause()
        },
        onResponseEnd () {
          reject(new Error('Expected paused waiting handler to fail'))
        },
        onResponseError (_controller, err) {
          resolve(err)
        }
      })
    })

    const primaryResponse = await primaryResponsePromise
    const primaryBody = await primaryResponse.body.arrayBuffer()
    const waitingHandlerErr = await slowWaitingHandlerErrorPromise

    strictEqual(requestsToOrigin, 1)
    strictEqual(primaryBody.byteLength, chunk.length * totalChunks)
    strictEqual(waitingHandlerErr.code, 'UND_ERR_ABORTED')
  })

  test('throws TypeError if maxBufferSize is not a positive finite number', () => {
    const { throws } = require('node:assert')
    throws(() => {
      interceptors.deduplicate({ maxBufferSize: 0 })
    }, {
      name: 'TypeError',
      message: 'expected opts.maxBufferSize to be a positive finite number, got 0'
    })
  })

  test('throws TypeError if excludeHeaderNames is not an array', () => {
    const { throws } = require('node:assert')
    throws(() => {
      interceptors.deduplicate({ excludeHeaderNames: 'not-an-array' })
    }, {
      name: 'TypeError',
      message: 'expected opts.excludeHeaderNames to be an array, got string'
    })
  })

  test('makeDeduplicationKey does not collide when header values contain delimiters', () => {
    // Regression test for https://github.com/nodejs/undici/issues/5012
    // Previously, headers {a:"x:b=y"} and {a:"x", b:"y"} produced the same key
    const key1 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { a: 'x:b=y' }
    })

    const key2 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { a: 'x', b: 'y' }
    })

    notStrictEqual(key1, key2)
  })

  test('makeDeduplicationKey does not collide on a header named __proto__', () => {
    const withProto = JSON.parse('{"__proto__":"a","x-real":"same"}')

    const key1 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: withProto
    })

    const key2 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { 'x-real': 'same' }
    })

    notStrictEqual(key1, key2)
  })

  test('makeDeduplicationKey produces same key for identical headers', () => {
    const key1 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { b: '2', a: '1' }
    })

    const key2 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { a: '1', b: '2' }
    })

    strictEqual(key1, key2)
  })

  test('makeDeduplicationKey respects excludeHeaders', () => {
    const excludeHeaders = new Set(['x-request-id'])

    const key1 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { accept: 'text/html', 'x-request-id': '111' }
    }, excludeHeaders)

    const key2 = makeDeduplicationKey({
      origin: 'https://example.com',
      method: 'GET',
      path: '/',
      headers: { accept: 'text/html', 'x-request-id': '222' }
    }, excludeHeaders)

    strictEqual(key1, key2)
  })

  test('aborting a deduplicated request settles it with an AbortError', async () => {
    const server = createServer(async (req, res) => {
      await sleep(100)
      res.end('response-body')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const abortController = new AbortController()

    const primary = client.request({ origin: 'localhost', method: 'GET', path: '/' })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: abortController.signal })

    abortController.abort()

    // The deduplicated request must settle; without a fix it never does
    const outcome = await Promise.race([
      deduplicated.then(() => 'resolved', err => err),
      sleep(1000).then(() => 'timed-out')
    ])
    strictEqual(outcome?.name, 'AbortError')

    // The primary request is unaffected
    const res = await primary
    strictEqual(await res.body.text(), 'response-body')
  })

  test('a deduplicated request with an already aborted signal rejects with an AbortError', async () => {
    const server = createServer(async (req, res) => {
      await sleep(100)
      res.end('response-body')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const abortController = new AbortController()
    abortController.abort()

    const primary = client.request({ origin: 'localhost', method: 'GET', path: '/' })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: abortController.signal })

    // The deduplicated request must settle; without a fix it never does
    const outcome = await Promise.race([
      deduplicated.then(() => 'resolved', err => err),
      sleep(1000).then(() => 'timed-out')
    ])
    strictEqual(outcome?.name, 'AbortError')

    // The primary request is unaffected
    const res = await primary
    strictEqual(await res.body.text(), 'response-body')
  })

  // https://github.com/nodejs/undici/issues/5711
  test('aborting the primary request leaves the deduplicated requests running', async () => {
    let requestsToOrigin = 0
    const reachedOrigin = Promise.withResolvers()
    const release = Promise.withResolvers()
    const server = createServer(async (req, res) => {
      requestsToOrigin++
      reachedOrigin.resolve()
      await release.promise
      res.end('response-body')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      release.resolve()
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const abortController = new AbortController()

    const primary = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: abortController.signal })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/' })
    const primaryOutcome = primary.then(() => 'resolved', err => err)

    await reachedOrigin.promise
    abortController.abort()
    strictEqual((await primaryOutcome)?.name, 'AbortError')

    release.resolve()
    const res = await deduplicated
    strictEqual(res.statusCode, 200)
    strictEqual(await res.body.text(), 'response-body')
    strictEqual(requestsToOrigin, 1)
  })

  test('a primary request that stops reading and aborts does not stall the deduplicated requests', async () => {
    const payload = 'a'.repeat(1024 * 1024)
    const server = createServer((req, res) => {
      res.end(payload)
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const paused = Promise.withResolvers()
    let primaryController
    client.dispatch({ origin: 'localhost', method: 'GET', path: '/' }, {
      onRequestStart (controller) {
        primaryController = controller
      },
      onResponseData (controller) {
        controller.pause()
        paused.resolve()
      },
      onResponseError () {}
    })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/' })

    await paused.promise
    primaryController.abort(new Error('primary gave up'))
    strictEqual(primaryController.aborted, true)

    const res = await deduplicated
    strictEqual((await res.body.text()).length, payload.length)
  })

  test('aborting every request of a deduplicated group aborts the request to the origin', async () => {
    const reachedOrigin = Promise.withResolvers()
    const originClosed = Promise.withResolvers()
    const server = createServer((req, res) => {
      res.on('close', originClosed.resolve)
      reachedOrigin.resolve()
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    const events = []
    const onPendingRequests = (message) => events.push(message.type)
    diagnosticsChannel.subscribe('undici:request:pending-requests', onPendingRequests)

    after(async () => {
      diagnosticsChannel.unsubscribe('undici:request:pending-requests', onPendingRequests)
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const primaryAbort = new AbortController()
    const deduplicatedAbort = new AbortController()

    const primary = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: primaryAbort.signal })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: deduplicatedAbort.signal })
    const primaryOutcome = primary.then(() => 'resolved', err => err)
    const deduplicatedOutcome = deduplicated.then(() => 'resolved', err => err)

    await reachedOrigin.promise

    primaryAbort.abort()
    strictEqual((await primaryOutcome)?.name, 'AbortError')
    deepStrictEqual(events, ['added'])

    deduplicatedAbort.abort()
    strictEqual((await deduplicatedOutcome)?.name, 'AbortError')
    await originClosed.promise
    deepStrictEqual(events, ['added', 'removed'])
  })

  test('aborting the primary request before it starts leaves the deduplicated requests running', async () => {
    let requestsToOrigin = 0
    const server = createServer((req, res) => {
      requestsToOrigin++
      res.end('response-body')
    }).listen(0)

    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())

    after(async () => {
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const abortController = new AbortController()

    const primary = client.request({ origin: 'localhost', method: 'GET', path: '/', signal: abortController.signal })
    const deduplicated = client.request({ origin: 'localhost', method: 'GET', path: '/' })
    const primaryOutcome = primary.then(() => 'resolved', err => err)

    // The client has not connected yet.
    abortController.abort()
    strictEqual((await primaryOutcome)?.name, 'AbortError')

    const res = await deduplicated
    strictEqual(await res.body.text(), 'response-body')
    strictEqual(requestsToOrigin, 1)
  })

  test('aborting the primary request in a pool queue leaves the deduplicated requests running', async () => {
    const reachedOrigin = Promise.withResolvers()
    const release = Promise.withResolvers()
    const server = createServer(async (req, res) => {
      if (req.url === '/busy') {
        reachedOrigin.resolve()
        await release.promise
      }
      res.end('response-body')
    }).listen(0)

    const pool = new Pool(`http://localhost:${server.address().port}`, { connections: 1, pipelining: 1 })
      .compose(interceptors.deduplicate())

    after(async () => {
      release.resolve()
      server.close()
      await pool.close()
    })

    await once(server, 'listening')

    const busy = pool.request({ origin: 'localhost', method: 'GET', path: '/busy' })
    await reachedOrigin.promise

    const abortController = new AbortController()

    const primary = pool.request({ origin: 'localhost', method: 'GET', path: '/', signal: abortController.signal })
    const deduplicated = pool.request({ origin: 'localhost', method: 'GET', path: '/' })
    const primaryOutcome = primary.then(() => 'resolved', err => err)

    abortController.abort()
    strictEqual((await primaryOutcome)?.name, 'AbortError')

    release.resolve()
    await (await busy).body.dump()
    const res = await deduplicated
    strictEqual(await res.body.text(), 'response-body')
  })

  test('aborting every caller while the shared request is queued settles them all', async () => {
    const reachedOrigin = Promise.withResolvers()
    const release = Promise.withResolvers()
    const server = createServer(async (req, res) => {
      if (req.url === '/busy') {
        reachedOrigin.resolve()
        await release.promise
      }
      res.end('response-body')
    }).listen(0)

    const pool = new Pool(`http://localhost:${server.address().port}`, { connections: 1, pipelining: 1 })
      .compose(interceptors.deduplicate())

    after(async () => {
      release.resolve()
      server.close()
      await pool.close()
    })

    await once(server, 'listening')

    pool.request({ origin: 'localhost', method: 'GET', path: '/busy' })
    await reachedOrigin.promise

    const events = []
    const onPendingRequests = (message) => events.push(message.type)
    diagnosticsChannel.subscribe('undici:request:pending-requests', onPendingRequests)
    after(() => diagnosticsChannel.unsubscribe('undici:request:pending-requests', onPendingRequests))

    const primaryAbort = new AbortController()
    const deduplicatedAbort = new AbortController()
    const primary = pool.request({ origin: 'localhost', method: 'GET', path: '/', signal: primaryAbort.signal })
    const deduplicated = pool.request({ origin: 'localhost', method: 'GET', path: '/', signal: deduplicatedAbort.signal })

    const outcomes = Promise.all([primary, deduplicated].map(request =>
      request.then(() => 'resolved', err => err)
    ))

    primaryAbort.abort()
    deduplicatedAbort.abort()

    const settled = await Promise.race([
      outcomes.then(outcomes => outcomes.map(outcome => outcome?.name)),
      sleep(1000).then(() => null)
    ])
    deepStrictEqual(settled, ['AbortError', 'AbortError'])
    ok(events.includes('removed'))
  })

  test('aborting the primary request does not cancel a redirect that the deduplicated requests follow', async () => {
    const reachedOrigin = Promise.withResolvers()
    const release = Promise.withResolvers()
    const server = createServer(async (req, res) => {
      if (req.url === '/') {
        reachedOrigin.resolve()
        await release.promise
        res.writeHead(302, { location: '/target' })
        res.end()
        return
      }
      res.end('response-body')
    }).listen(0)

    const origin = `http://localhost:${server.address().port}`
    const client = new Client(origin)
      .compose(interceptors.redirect({ maxRedirections: 1 }), interceptors.deduplicate())

    after(async () => {
      release.resolve()
      server.close()
      await client.close()
    })

    await once(server, 'listening')

    const abortController = new AbortController()

    const primary = client.request({ origin, method: 'GET', path: '/', signal: abortController.signal })
    const deduplicated = client.request({ origin, method: 'GET', path: '/' })
    const primaryOutcome = primary.then(() => 'resolved', err => err)

    await reachedOrigin.promise
    abortController.abort()
    strictEqual((await primaryOutcome)?.name, 'AbortError')

    release.resolve()
    const res = await deduplicated
    strictEqual(res.statusCode, 200)
    strictEqual(await res.body.text(), 'response-body')
  })
})

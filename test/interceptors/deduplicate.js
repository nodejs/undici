'use strict'

const { createServer } = require('node:http')
const { describe, test, after } = require('node:test')
const { once } = require('node:events')
const { strictEqual, notStrictEqual, deepStrictEqual } = require('node:assert')
const { setTimeout: sleep } = require('node:timers/promises')
const diagnosticsChannel = require('node:diagnostics_channel')
const { Client, interceptors } = require('../../index')
const { makeDeduplicationKey } = require('../../lib/util/cache')
const DeduplicationHandler = require('../../lib/handler/deduplication-handler')
const { kQueuedAbort } = require('../../lib/core/symbols')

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

  test('detached primary releases its pause and follows redirects for remaining waiters', async () => {
    let primaryController
    let waitingController
    let primaryStarts = 0
    let primaryErrors = 0
    let responses = 0
    const handler = new DeduplicationHandler({
      onRequestStart (controller) { primaryController = controller; primaryStarts++ },
      onResponseError () { primaryErrors++ },
      onResponseData () { throw new Error('detached primary received data') }
    }, () => {})
    const first = {
      paused: false,
      pause () { this.paused = true },
      resume () { this.paused = false },
      abort () { throw new Error('transport aborted with a waiter') }
    }
    handler.onRequestStart(first, {})
    handler.addWaitingHandler({
      onRequestStart (controller) { waitingController = controller },
      onResponseData () { responses++ }
    })
    primaryController.pause()
    primaryController.abort()
    await Promise.resolve()
    strictEqual(first.paused, false)
    strictEqual(primaryErrors, 1)
    const second = { ...first, rawHeaders: ['header'], rawTrailers: ['trailer'] }
    handler.onRequestStart(second, {})
    strictEqual(primaryStarts, 1)
    strictEqual(primaryController.rawHeaders, second.rawHeaders)
    strictEqual(primaryController.rawTrailers, second.rawTrailers)
    primaryController.pause()
    strictEqual(second.paused, false)
    handler.onResponseData(second, Buffer.from('ok'))
    strictEqual(responses, 1)
    strictEqual(waitingController.aborted, false)
  })

  test('primary abort during data fanout does not reorder waiter data', async () => {
    let primaryController
    const chunks = []
    const handler = new DeduplicationHandler({
      onRequestStart (controller) { primaryController = controller },
      onResponseData () { primaryController.pause(); primaryController.abort() },
      onResponseError () { throw new Error('consumer error') }
    }, () => {})
    const controller = {
      paused: false,
      pause () { this.paused = true },
      resume () { this.paused = false; handler.onResponseData(this, Buffer.from('second')) },
      abort () { throw new Error('transport aborted') }
    }
    handler.onRequestStart(controller, {})
    handler.addWaitingHandler({ onResponseData (controller, chunk) { chunks.push(chunk.toString()) } })
    handler.onResponseData(controller, Buffer.from('first'))
    await Promise.resolve()
    strictEqual(chunks.join(','), 'first,second')
  })

  test('a waiter joining during its start callback keeps the dispatch alive', () => {
    let primaryController
    let aborted = false
    const handler = new DeduplicationHandler({
      onRequestStart (controller) { primaryController = controller },
      onResponseError () {}
    }, () => {})
    const controller = {
      paused: false,
      pause () {},
      resume () {},
      abort () { aborted = true }
    }
    handler.onRequestStart(controller, {})
    handler.addWaitingHandler({ onRequestStart () { primaryController.abort() } })
    strictEqual(aborted, false)
  })

  test('a reentrant response during waiter attachment is delivered only once', () => {
    const events = []
    const handler = new DeduplicationHandler({}, () => {})
    const controller = { aborted: false }
    handler.onRequestStart(controller, {})
    handler.addWaitingHandler({
      onRequestStart () {
        handler.onResponseStart(controller, 200, {}, 'OK')
        handler.onResponseEnd(controller, {})
      },
      onResponseStart () { events.push('start') },
      onResponseEnd () { events.push('end') }
    })
    strictEqual(events.join(','), 'start,end')
  })

  test('a waiter added during response start receives headers once', () => {
    let starts = 0
    const handler = new DeduplicationHandler({
      onResponseStart () {
        handler.addWaitingHandler({ onResponseStart () { starts++ } })
      }
    }, () => {})
    const controller = { aborted: false }
    handler.onRequestStart(controller, {})
    handler.onResponseStart(controller, 200, {}, 'OK')
    strictEqual(starts, 1)
  })

  test('last consumer abort cleans up before callbacks can dispatch again', () => {
    let primaryController
    let waitingController
    const events = []
    const handler = new DeduplicationHandler({
      onRequestStart (controller) { primaryController = controller },
      onResponseError () { events.push('primary error') }
    }, () => { events.push('cleanup') })
    const controller = {
      paused: false,
      abort () { events.push('transport abort') },
      pause () {},
      resume () {}
    }
    handler.onRequestStart(controller, {})
    handler.addWaitingHandler({
      onRequestStart (controller) { waitingController = controller },
      onResponseError () { events.push('waiter error') }
    })
    primaryController.abort()
    waitingController.abort()
    strictEqual(events.join(','), 'primary error,cleanup,transport abort,waiter error')
    strictEqual(handler.addWaitingHandler({}), false)
  })

  test('a request after all consumers abort starts a fresh dispatch', async () => {
    let requests = 0
    const server = createServer((req, res) => {
      if (++requests === 2) res.end('fresh')
    }).listen(0)
    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())
    after(async () => {
      server.closeAllConnections()
      server.close()
      await client.close()
    })
    await once(server, 'listening')
    const primaryAbort = new AbortController()
    const waiterAbort = new AbortController()
    const primary = client.request({ method: 'GET', path: '/', signal: primaryAbort.signal }).catch(err => err)
    const waiter = client.request({ method: 'GET', path: '/', signal: waiterAbort.signal }).catch(err => err)
    await once(server, 'request')
    primaryAbort.abort()
    waiterAbort.abort()
    strictEqual((await primary).name, 'AbortError')
    strictEqual((await waiter).name, 'AbortError')
    const fresh = await client.request({ method: 'GET', path: '/' })
    strictEqual(await fresh.body.text(), 'fresh')
    strictEqual(requests, 2)
  })

  test('aborting a queued primary leaves a deduplicated request active', { timeout: 5000 }, async t => {
    let requests = 0
    const server = createServer((req, res) => { requests++; res.end('response-body') }).listen(0)
    const client = new Client(`http://localhost:${server.address().port}`).compose(interceptors.deduplicate())
    t.after(async () => { server.close(); await client.destroy() })
    await once(server, 'listening')

    const abortController = new AbortController()
    const primary = client.request({ method: 'GET', path: '/', signal: abortController.signal }).catch(err => err)
    const waiter = client.request({ method: 'GET', path: '/' })
    abortController.abort()
    strictEqual((await primary).name, 'AbortError')
    strictEqual(await (await waiter).body.text(), 'response-body')
    strictEqual(requests, 1)
  })

  test('cancels a queued dispatch when its last consumer aborts', () => {
    const reason = new Error('cancelled')
    let abortPrimary
    let queuedReason
    let startedReason
    let cleaned = 0
    const handler = new DeduplicationHandler({ onResponseError () {} }, () => { cleaned++ })
    handler.onQueued(err => { queuedReason = err }, abort => { abortPrimary = abort })
    abortPrimary(reason)
    strictEqual(queuedReason, reason)
    strictEqual(cleaned, 1)
    // Queue cancellation can be best effort; abort if the request still starts.
    handler.onRequestStart({ abort (err) { startedReason = err } }, {})
    strictEqual(startedReason, reason)
  })

  test('aborting a queued waiter settles it before the shared request starts', { timeout: 5000 }, async t => {
    let release
    const paths = []
    const server = createServer((req, res) => {
      paths.push(req.url)
      if (req.url === '/hold') release = () => res.end('held')
      else res.end('ok')
    }).listen(0)
    const client = new Client(`http://localhost:${server.address().port}`).compose(interceptors.deduplicate())
    t.after(async () => { await client.destroy(); server.closeAllConnections(); server.close() })
    await once(server, 'listening')
    const hold = client.request({ method: 'GET', path: '/hold' })
    await once(server, 'request')
    const primaryAbort = new AbortController()
    const waiterAbort = new AbortController()
    const primaryReason = new Error('primary left')
    const waiterReason = new Error('waiter left')
    const primary = client.request({ method: 'GET', path: '/shared', signal: primaryAbort.signal }).catch(err => err)
    const waiter = client.request({ method: 'GET', path: '/shared', signal: waiterAbort.signal }).catch(err => err)
    primaryAbort.abort(primaryReason)
    waiterAbort.abort(waiterReason)
    strictEqual(await primary, primaryReason)
    strictEqual(await waiter, waiterReason)
    release()
    await (await hold).body.dump()
    await client.close()
    deepStrictEqual(paths, ['/hold'])
  })

  test('errors a deferred waiter that throws and cancels a request with no consumers', () => {
    const thrown = new Error('waiter failed')
    const errors = []
    let abortPrimary
    let cancelled
    const handler = new DeduplicationHandler({}, () => {})
    handler.onQueued(() => {}, abort => { abortPrimary = abort })
    handler.addWaitingHandler({
      onRequestStart () { throw thrown },
      onResponseError (_controller, err) { errors.push(err) }
    })
    abortPrimary(new Error('primary left'))
    handler.onRequestStart({ abort (err) { cancelled = err } }, {})
    deepStrictEqual(errors, [thrown])
    strictEqual(cancelled, thrown)
  })

  test('errors a waiter that throws while joining a started request', () => {
    const thrown = new Error('waiter failed')
    const errors = []
    const handler = new DeduplicationHandler({}, () => {})
    handler.onRequestStart({ abort () {} }, {})
    handler.addWaitingHandler({
      onRequestStart () { throw thrown },
      onResponseError (_controller, err) { errors.push(err) }
    })
    deepStrictEqual(errors, [thrown])
  })

  test('aborting a queued waiter leaves the primary active', { timeout: 5000 }, async t => {
    let release
    const server = createServer((req, res) => {
      if (req.url === '/hold') release = () => res.end('held')
      else res.end('shared')
    }).listen(0)
    const client = new Client(`http://localhost:${server.address().port}`).compose(interceptors.deduplicate())
    t.after(async () => { await client.destroy(); server.closeAllConnections(); server.close() })
    await once(server, 'listening')
    const hold = client.request({ method: 'GET', path: '/hold' })
    await once(server, 'request')
    const abort = new AbortController()
    const primary = client.request({ method: 'GET', path: '/shared' })
    const waiter = client.request({ method: 'GET', path: '/shared', signal: abort.signal }).catch(err => err)
    abort.abort()
    strictEqual((await waiter).name, 'AbortError')
    release()
    await (await hold).body.dump()
    strictEqual(await (await primary).body.text(), 'shared')
  })

  for (const kind of ['redirect', 'retry']) {
    test(`detached primary does not cancel a queued ${kind}`, { timeout: 5000 }, async t => {
      let hits = 0
      let queued = 0
      let finishFirst
      const server = createServer((req, res) => {
        hits++
        if (hits === 1) {
          finishFirst = () => kind === 'redirect'
            ? res.writeHead(302, { location: '/next' }).end()
            : res.writeHead(503).end()
        } else {
          res.end('response-body')
        }
      }).listen(0)
      const next = kind === 'redirect' ? interceptors.redirect({ maxRedirections: 1 }) : interceptors.retry({ minTimeout: 1, maxRetries: 1 })
      const observeQueue = dispatch => (opts, handler) => dispatch({
        ...opts,
        [kQueuedAbort]: cancel => { queued++; opts[kQueuedAbort]?.(cancel) }
      }, handler)
      const client = new Client(`http://localhost:${server.address().port}`).compose(observeQueue, next, interceptors.deduplicate())
      t.after(async () => { server.close(); await client.destroy() })
      await once(server, 'listening')
      const abortController = new AbortController()
      const primary = client.request({ method: 'GET', path: '/', signal: abortController.signal }).catch(err => err)
      const waiter = client.request({ method: 'GET', path: '/' })
      await once(server, 'request')
      abortController.abort()
      finishFirst()
      strictEqual((await primary).name, 'AbortError')
      strictEqual(await (await waiter).body.text(), 'response-body')
      strictEqual(hits, 2)
      strictEqual(queued, 2)
    })
  }

  test('primary abort while retry policy decides preserves the waiter body', { timeout: 5000 }, async t => {
    let response
    let transport
    let decide
    let policyReady
    const ready = new Promise(resolve => { policyReady = resolve })
    const server = createServer((req, res) => {
      response = res
      res.writeHead(503)
      res.write('first')
    }).listen(0)
    const retry = interceptors.retry({
      throwOnError: false,
      retry (_err, _context, callback) { decide = callback; policyReady() }
    })
    const captureTransport = dispatch => (opts, handler) => {
      const onRequestStart = handler.onRequestStart.bind(handler)
      handler.onRequestStart = (controller, context) => {
        transport = controller
        onRequestStart(controller, context)
      }
      return dispatch(opts, handler)
    }
    const client = new Client(`http://localhost:${server.address().port}`).compose(captureTransport, retry, interceptors.deduplicate())
    t.after(async () => { server.closeAllConnections(); server.close(); await client.destroy() })
    await once(server, 'listening')
    const abort = new AbortController()
    const primary = client.request({ method: 'GET', path: '/', signal: abort.signal }).catch(err => err)
    const waiter = client.request({ method: 'GET', path: '/' })
    await ready
    abort.abort()
    strictEqual((await primary).name, 'AbortError')
    // The retry policy still owns the pause.
    strictEqual(transport.paused, true)
    response.write('second')
    decide(new Error('do not retry'))
    response.end('third')
    strictEqual(await (await waiter).body.text(), 'firstsecondthird')
  })

  test('aborting the primary leaves a deduplicated request active', async () => {
    let respond
    const server = createServer((req, res) => { respond = () => res.end('response-body') }).listen(0)
    const client = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.deduplicate())
    after(async () => {
      server.close()
      await client.close()
    })
    await once(server, 'listening')

    const abortController = new AbortController()
    const primary = client.request({ method: 'GET', path: '/', signal: abortController.signal })
    const primaryOutcome = primary.then(() => null, err => err)
    const waiter = client.request({ method: 'GET', path: '/' })
    await once(server, 'request')
    abortController.abort()
    respond()

    strictEqual((await primaryOutcome).name, 'AbortError')
    strictEqual(await (await waiter).body.text(), 'response-body')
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
})

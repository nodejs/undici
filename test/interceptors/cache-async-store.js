'use strict'

const { test, after, describe } = require('node:test')
const { strictEqual, notStrictEqual } = require('node:assert')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { Readable } = require('node:stream')
const { request, Client, interceptors } = require('../../index')
const MemoryCacheStore = require('../../lib/cache/memory-cache-store')
const FakeTimers = require('@sinonjs/fake-timers')
const { setTimeout } = require('node:timers/promises')

/**
 * Wraps a MemoryCacheStore to simulate an async remote store:
 * - get() always returns a Promise
 * - body is returned as a Readable stream instead of an array
 */
class AsyncCacheStore {
  #inner

  constructor () {
    this.#inner = new MemoryCacheStore()
  }

  async get (key) {
    const result = this.#inner.get(key)
    if (!result) return undefined

    const { body, ...rest } = result
    const readable = new Readable({ read () {} })
    if (body) {
      for (const chunk of body) {
        readable.push(chunk)
      }
    }
    readable.push(null)

    return { ...rest, body: readable }
  }

  createWriteStream (key, value) {
    return this.#inner.createWriteStream(key, value)
  }

  delete (key) {
    return this.#inner.delete(key)
  }
}

describe('cache interceptor with async store', () => {
  test('stale-while-revalidate 304 refreshes cache with async store', async () => {
    const clock = FakeTimers.install({ now: 1 })
    after(() => clock.uninstall())

    let count200 = 0
    let count304 = 0

    const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
      res.sendDate = false
      res.setHeader('Date', new Date(clock.now).toUTCString())
      res.setHeader('Cache-Control', 'public, max-age=10, stale-while-revalidate=3600')
      res.setHeader('ETag', '"test-etag"')

      if (req.headers['if-none-match']) {
        count304++
        res.statusCode = 304
        res.end()
      } else {
        res.end('hello world ' + count200++)
      }
    })

    server.listen(0)
    await once(server, 'listening')

    const store = new AsyncCacheStore()
    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ store }))

    after(async () => {
      server.close()
      await dispatcher.close()
    })

    const url = `http://localhost:${server.address().port}`

    // First request, populates cache
    {
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 0')
      strictEqual(res.statusCode, 200)
      strictEqual(res.headers.warning, undefined)
    }

    // Advance past max-age into stale-while-revalidate window
    clock.tick(12000)

    // Second request: stale, triggers background 304 revalidation
    {
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 0')
      strictEqual(res.statusCode, 200)
      strictEqual(res.headers.warning, '110 - "response is stale"')
      await setTimeout(100)
    }

    // Third request: should be fresh after 304 revalidation
    {
      clock.tick(10)
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 0')
      strictEqual(res.statusCode, 200)
      strictEqual(res.headers.warning, undefined)
    }

    strictEqual(count200, 1)
    strictEqual(count304, 1)
  })

  test('stale-while-revalidate 200 refreshes cache with async store', async () => {
    const clock = FakeTimers.install({ now: 1 })
    after(() => clock.uninstall())

    let requestCount = 0

    const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
      res.sendDate = false
      res.setHeader('Date', new Date(clock.now).toUTCString())
      res.setHeader('Cache-Control', 'public, max-age=10, stale-while-revalidate=3600')
      res.setHeader('ETag', `"etag-${requestCount}"`)
      res.end('hello world ' + requestCount++)
    })

    server.listen(0)
    await once(server, 'listening')

    const store = new AsyncCacheStore()
    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ store }))

    after(async () => {
      server.close()
      await dispatcher.close()
    })

    const url = `http://localhost:${server.address().port}`

    // First request
    {
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 0')
    }

    // Advance past max-age
    clock.tick(12000)

    // Stale response, triggers background 200 revalidation
    {
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 0')
      strictEqual(res.headers.warning, '110 - "response is stale"')
      await setTimeout(100)
    }

    // Should be fresh with new content
    {
      clock.tick(10)
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world 1')
      strictEqual(res.headers.warning, undefined)
    }
  })

  test('null vary values are not sent in revalidation headers', async () => {
    const clock = FakeTimers.install({ now: 1 })
    after(() => clock.uninstall())

    let revalidationHeaders = null

    const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
      res.sendDate = false
      res.setHeader('Date', new Date(clock.now).toUTCString())
      res.setHeader('Cache-Control', 'public, max-age=10, stale-while-revalidate=3600')
      res.setHeader('ETag', '"test-etag"')
      res.setHeader('Vary', 'X-Custom-Header, X-Another-Header')

      if (req.headers['if-none-match']) {
        revalidationHeaders = { ...req.headers }
        res.statusCode = 304
        res.end()
      } else {
        res.end('hello world')
      }
    })

    server.listen(0)
    await once(server, 'listening')

    const store = new AsyncCacheStore()
    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ store }))

    after(async () => {
      server.close()
      await dispatcher.close()
    })

    const url = `http://localhost:${server.address().port}`

    // First request without X-Custom-Header or X-Another-Header
    // These will be stored as null in the vary record
    {
      const res = await request(url, { dispatcher })
      strictEqual(await res.body.text(), 'hello world')
    }

    // Advance past max-age
    clock.tick(12000)

    // Trigger stale-while-revalidate
    {
      const res = await request(url, { dispatcher })
      strictEqual(res.headers.warning, '110 - "response is stale"')
      await setTimeout(100)
    }

    // Verify the revalidation request did NOT include null vary headers
    notStrictEqual(revalidationHeaders, null)
    strictEqual(revalidationHeaders['x-custom-header'], undefined)
    strictEqual(revalidationHeaders['x-another-header'], undefined)
    strictEqual(revalidationHeaders['if-none-match'], '"test-etag"')
  })

  test('background revalidation with an async store discards a 304 whose ETag differs from the cached representation', async () => {
    const clock = FakeTimers.install({ toFake: ['Date'] })

    let requestsToOrigin = 0
    let conditionalRequests = 0
    let unconditionalRefetches = 0
    const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
      res.sendDate = false
      res.setHeader('Date', new Date().toUTCString())

      if (req.headers['if-none-match'] || req.headers['if-modified-since']) {
        conditionalRequests++
        // The origin "changed" its representation, but returns a 304 carrying a
        // different ETag — a malformed validating response that must not
        // freshen the stored body or replay it under a foreign validator.
        res.statusCode = 304
        res.setHeader('etag', '"v2"')
        res.setHeader('cache-control', 'public, max-age=60')
        res.end()
        return
      }

      requestsToOrigin++
      if (requestsToOrigin === 1) {
        res.setHeader('cache-control', 'public, max-age=1, stale-while-revalidate=60')
        res.setHeader('etag', '"v1"')
        res.setHeader('x-account', 'alice')
        res.end('alice-body')
        return
      }

      // Unconditional refetch after the mismatched 304 was discarded.
      unconditionalRefetches++
      res.setHeader('cache-control', 'public, max-age=60')
      res.setHeader('etag', '"v2"')
      res.setHeader('x-account', 'bob')
      res.end('bob-body')
    })

    server.listen(0)
    await once(server, 'listening')

    const store = new AsyncCacheStore()

    // Detect the second cache write (the unconditional refetch) so the test
    // does not race the fire-and-forget background revalidation.
    const originalCreate = store.createWriteStream.bind(store)
    let writes = 0
    let secondWriteResolve
    const secondWrite = new Promise(resolve => { secondWriteResolve = resolve })
    store.createWriteStream = (...args) => {
      const stream = originalCreate(...args)
      writes++
      if (writes >= 2 && stream) stream.once('finish', secondWriteResolve)
      return stream
    }

    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ type: 'shared', store }))

    after(async () => {
      server.close()
      await dispatcher.close()
      clock.uninstall()
    })

    const url = `http://localhost:${server.address().port}`
    const request = user => ({
      origin: url,
      method: 'GET',
      path: '/',
      headers: { 'x-user': user }
    })

    {
      const res = await dispatcher.request(request('a'))
      strictEqual(await res.body.text(), 'alice-body')
    }

    clock.tick(1500)

    // Serves stale immediately and triggers a background revalidation.
    {
      const res = await dispatcher.request(request('b'))
      strictEqual(await res.body.text(), 'alice-body')
    }

    await Promise.race([
      secondWrite,
      setTimeout(5000).then(() => { throw new Error('background revalidation did not complete') })
    ])

    strictEqual(conditionalRequests, 1)
    strictEqual(unconditionalRefetches, 1)

    // The mismatched 304 must not be bound to the old body; the cache now holds
    // the origin's currently selected representation with the new validator.
    {
      const res = await dispatcher.request(request('b'))
      // One initial request plus the unconditional refetch: the third request
      // must be served from cache without another origin round-trip.
      strictEqual(requestsToOrigin, 2)
      strictEqual(await res.body.text(), 'bob-body')
      strictEqual(res.headers['x-account'], 'bob')
      strictEqual(res.headers.etag, '"v2"')
    }
  })

  // Builds an async store whose get() returns the body as a Readable that emits
  // on a later tick, so a stale replay is still in flight when the background
  // 304 arrives. Records every body stream handed out so leaks can be detected.
  function makeSlowAsyncStore (handedOutBodies) {
    const inner = new MemoryCacheStore()
    return {
      get (key) {
        const result = inner.get(key)
        if (!result) return undefined
        const { body, ...rest } = result
        const chunks = body ? [...body] : []
        let i = 0
        const readable = new Readable({
          read () {
            if (i >= chunks.length) {
              this.push(null)
              return
            }
            const chunk = chunks[i++]
            // global.setTimeout: this file shadows setTimeout with the
            // timers/promises version.
            global.setTimeout(() => this.push(chunk), 50)
          }
        })
        handedOutBodies.push(readable)
        return { ...rest, body: readable }
      },
      createWriteStream (key, value) {
        return inner.createWriteStream(key, value)
      },
      delete (key) {
        return inner.delete(key)
      }
    }
  }

  function makeMismatchServer (counters) {
    return createServer({ joinDuplicateHeaders: true }, (req, res) => {
      res.sendDate = false
      res.setHeader('Date', new Date().toUTCString())

      if (req.headers['if-none-match'] || req.headers['if-modified-since']) {
        counters.conditionalRequests++
        // The origin answers the background revalidation fast, with a 304
        // carrying a different ETag, before the stale body has finished
        // streaming to the caller that triggered the revalidation.
        res.statusCode = 304
        res.setHeader('etag', '"v2"')
        res.setHeader('cache-control', 'public, max-age=60')
        res.end()
        return
      }

      counters.requestsToOrigin++
      if (counters.requestsToOrigin === 1) {
        res.setHeader('cache-control', 'public, max-age=1, stale-while-revalidate=60')
        res.setHeader('etag', '"v1"')
        res.setHeader('x-account', 'alice')
        res.end('alice-body')
        return
      }

      res.setHeader('cache-control', 'public, max-age=60')
      res.setHeader('etag', '"v2"')
      res.setHeader('x-account', 'bob')
      res.end('bob-body')
    })
  }

  test('background revalidation does not truncate the in-flight stale response when the 304 ETag differs (async store)', async () => {
    const clock = FakeTimers.install({ toFake: ['Date'] })

    const counters = { requestsToOrigin: 0, conditionalRequests: 0 }
    const server = makeMismatchServer(counters)
    server.listen(0)
    await once(server, 'listening')

    const handedOutBodies = []
    const store = makeSlowAsyncStore(handedOutBodies)

    let writes = 0
    let secondWriteResolve
    const secondWrite = new Promise(resolve => { secondWriteResolve = resolve })
    const originalCreate = store.createWriteStream.bind(store)
    store.createWriteStream = (...args) => {
      const stream = originalCreate(...args)
      writes++
      if (writes >= 2 && stream) stream.once('finish', secondWriteResolve)
      return stream
    }

    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ type: 'shared', store }))

    after(async () => {
      server.close()
      await dispatcher.close()
      clock.uninstall()
    })

    const url = `http://localhost:${server.address().port}`
    const request = user => ({ origin: url, method: 'GET', path: '/', headers: { 'x-user': user } })

    {
      const res = await dispatcher.request(request('a'))
      strictEqual(await res.body.text(), 'alice-body')
    }

    clock.tick(1500)

    // Serves stale over a slow stream and triggers the background revalidation.
    // The mismatched 304 must discard the cache for later callers, but it must
    // not destroy the stream currently serving this caller's stale response.
    {
      const res = await dispatcher.request(request('b'))
      strictEqual(await res.body.text(), 'alice-body')
    }

    await Promise.race([
      secondWrite,
      setTimeout(5000).then(() => { throw new Error('background revalidation did not complete') })
    ])
  })

  test('background revalidation does not leak the cached body stream when the 304 ETag differs (async store)', async () => {
    const clock = FakeTimers.install({ toFake: ['Date'] })

    const counters = { requestsToOrigin: 0, conditionalRequests: 0 }
    const server = makeMismatchServer(counters)
    server.listen(0)
    await once(server, 'listening')

    const handedOutBodies = []
    const store = makeSlowAsyncStore(handedOutBodies)

    let writes = 0
    let secondWriteResolve
    const secondWrite = new Promise(resolve => { secondWriteResolve = resolve })
    const originalCreate = store.createWriteStream.bind(store)
    store.createWriteStream = (...args) => {
      const stream = originalCreate(...args)
      writes++
      if (writes >= 2 && stream) stream.once('finish', secondWriteResolve)
      return stream
    }

    const dispatcher = new Client(`http://localhost:${server.address().port}`)
      .compose(interceptors.cache({ type: 'shared', store }))

    after(async () => {
      server.close()
      await dispatcher.close()
      clock.uninstall()
    })

    const url = `http://localhost:${server.address().port}`
    const request = user => ({ origin: url, method: 'GET', path: '/', headers: { 'x-user': user } })

    {
      const res = await dispatcher.request(request('a'))
      strictEqual(await res.body.text(), 'alice-body')
    }

    clock.tick(1500)

    {
      const res = await dispatcher.request(request('b'))
      await res.body.text().catch(() => {})
    }

    await Promise.race([
      secondWrite,
      setTimeout(5000).then(() => { throw new Error('background revalidation did not complete') })
    ])

    // Let the mismatch branch settle its stream cleanup.
    await setTimeout(100)

    // Every body stream the store handed out must be cleaned up (ended or
    // destroyed). The mismatch branch must not abandon the cached body stream
    // it fetched from the store.
    for (const body of handedOutBodies) {
      strictEqual(
        body.destroyed || body.readableEnded,
        true,
        'a store body stream was neither consumed nor destroyed (leak)'
      )
    }
  })
})

'use strict'

const { test } = require('node:test')
const { equal, deepStrictEqual, notEqual } = require('node:assert')
const MemoryCacheStore = require('../../lib/cache/memory-cache-store')
const { cacheStoreTests } = require('./cache-store-test-utils.js')

cacheStoreTests(MemoryCacheStore)

test('default limits prevent memory leaks', async () => {
  const store = new MemoryCacheStore() // Uses new defaults

  // Test that maxCount default (1024) is enforced
  for (let i = 0; i < 1025; i++) {
    const writeStream = store.createWriteStream(
      { origin: 'test', path: `/test-${i}`, method: 'GET' },
      {
        statusCode: 200,
        statusMessage: 'OK',
        headers: {},
        cachedAt: Date.now(),
        staleAt: Date.now() + 60000,
        deleteAt: Date.now() + 120000
      }
    )
    writeStream.write('test data')
    writeStream.end()
  }

  // Should be full after exceeding maxCount default of 1024
  equal(store.isFull(), true, 'Store should be full after exceeding maxCount default')
})

test('default maxEntrySize prevents large entries', async () => {
  const store = new MemoryCacheStore() // Uses new defaults

  // Create entry larger than default maxEntrySize (5MB)
  const largeData = Buffer.allocUnsafe(5242881) // 5MB + 1 byte

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/large', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: Date.now(),
      staleAt: Date.now() + 60000,
      deleteAt: Date.now() + 120000
    }
  )

  writeStream.write(largeData)
  writeStream.end()

  // Entry should not be cached due to maxEntrySize limit
  const result = store.get({ origin: 'test', path: '/large', method: 'GET', headers: {} })
  equal(result, undefined, 'Large entry should not be cached due to maxEntrySize limit')
})

test('size getter returns correct total size', async () => {
  const store = new MemoryCacheStore()
  const testData = 'test data'

  equal(store.size, 0, 'Initial size should be 0')

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: Date.now(),
      staleAt: Date.now() + 1000,
      deleteAt: Date.now() + 2000
    }
  )

  writeStream.write(testData)
  writeStream.end()

  equal(store.size, testData.length, 'Size should match written data length')
})

test('isFull returns false when under limits', () => {
  const store = new MemoryCacheStore({
    maxSize: 1000,
    maxCount: 10
  })

  equal(store.isFull(), false, 'Should not be full when empty')
})

test('isFull returns true when maxSize reached', async () => {
  const maxSize = 10
  const store = new MemoryCacheStore({ maxSize })
  const testData = 'x'.repeat(maxSize + 1) // Exceed maxSize

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: Date.now(),
      staleAt: Date.now() + 1000,
      deleteAt: Date.now() + 2000
    }
  )

  writeStream.write(testData)
  writeStream.end()

  equal(store.isFull(), true, 'Should be full when maxSize exceeded')
})

test('isFull returns true when maxCount reached', async () => {
  const maxCount = 2
  const store = new MemoryCacheStore({ maxCount })

  // Add maxCount + 1 entries
  for (let i = 0; i <= maxCount; i++) {
    const writeStream = store.createWriteStream(
      { origin: 'test', path: `/${i}`, method: 'GET' },
      {
        statusCode: 200,
        statusMessage: 'OK',
        headers: {},
        cachedAt: Date.now(),
        staleAt: Date.now() + 1000,
        deleteAt: Date.now() + 2000
      }
    )
    writeStream.end('test')
  }

  equal(store.isFull(), true, 'Should be full when maxCount exceeded')
})

test('emits maxSizeExceeded event when limits exceeded', async () => {
  const maxSize = 10
  const store = new MemoryCacheStore({ maxSize })

  let eventFired = false
  let eventPayload = null

  store.on('maxSizeExceeded', (payload) => {
    eventFired = true
    eventPayload = payload
  })

  const testData = 'x'.repeat(maxSize + 1) // Exceed maxSize

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: Date.now(),
      staleAt: Date.now() + 1000,
      deleteAt: Date.now() + 2000
    }
  )

  writeStream.write(testData)
  writeStream.end()

  equal(eventFired, true, 'maxSizeExceeded event should fire')
  equal(typeof eventPayload, 'object', 'Event should have payload')
  equal(typeof eventPayload.size, 'number', 'Payload should have size')
  equal(typeof eventPayload.maxSize, 'number', 'Payload should have maxSize')
  equal(typeof eventPayload.count, 'number', 'Payload should have count')
  equal(typeof eventPayload.maxCount, 'number', 'Payload should have maxCount')
})

// Regression: a response body delivered as many tiny chunks (e.g. one-byte
// HTTP/1.1 chunks) must not retain one `Buffer` object per chunk. The per-chunk
// object overhead would otherwise exhaust the heap while the byte counting against
// `maxEntrySize` / `maxSize` is still satisfied.
test('coalesces tiny chunks to bound the retained chunk count', async () => {
  const store = new MemoryCacheStore()
  const now = Date.now()

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/coalesce', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: now,
      staleAt: now + 60000,
      deleteAt: now + 120000
    }
  )

  const totalChunks = 100000
  const oneByte = Buffer.from([0x78])
  for (let i = 0; i < totalChunks; i++) {
    writeStream.write(oneByte)
  }
  writeStream.end()

  const result = store.get({ origin: 'test', path: '/coalesce', method: 'GET' })
  notEqual(result, undefined)
  equal(Array.isArray(result.body), true)

  const body = result.body
  // The one-byte chunks must be coalesced into a bounded number of buffers.
  equal(body.length < totalChunks / 100, true, 'chunk count should not scale with token count')
  equal(store.size, totalChunks, 'byte accounting is unchanged by coalescing')

  let totalBytes = 0
  for (const chunk of body) {
    totalBytes += chunk.length
    for (const byte of chunk) {
      equal(byte, 0x78)
    }
  }
  equal(totalBytes, totalChunks, 'coalescing must preserve the payload bytes')
})

test('coalesces tiny chunks around larger chunks without corrupting the body', async () => {
  const store = new MemoryCacheStore()
  const now = Date.now()

  const writeStream = store.createWriteStream(
    { origin: 'test', path: '/mixed', method: 'GET' },
    {
      statusCode: 200,
      statusMessage: 'OK',
      headers: {},
      cachedAt: now,
      staleAt: now + 60000,
      deleteAt: now + 120000
    }
  )

  // Interleave a large chunk between runs of one-byte chunks, mirroring a
  // response that mixes many small frames with a few large ones.
  const written = []
  const oneByte = Buffer.from([0x78])
  const large = Buffer.alloc(100 * 1024, 0x79)
  for (let i = 0; i < 50; i++) {
    for (let j = 0; j < 1000; j++) {
      written.push(oneByte)
      writeStream.write(oneByte)
    }
    written.push(large)
    writeStream.write(large)
  }
  writeStream.end()

  const result = store.get({ origin: 'test', path: '/mixed', method: 'GET' })
  notEqual(result, undefined)

  const body = result.body
  const chunksWritten = written.length
  equal(body.length < chunksWritten / 100, true, 'chunk count should not scale with token count')

  // Content must be preserved exactly across coalescing boundaries.
  const expected = Buffer.concat(written)
  const actual = Buffer.concat(body)
  equal(actual.length, expected.length)
  deepStrictEqual(actual, expected)
  equal(store.size, expected.length, 'byte accounting is unchanged by coalescing')
})

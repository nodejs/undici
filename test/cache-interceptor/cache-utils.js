'use strict'

const { test } = require('node:test')
const { normalizeHeaders } = require('../../lib/util/cache')

test('normalizeHeaders handles plain object headers with polluted Object.prototype[Symbol.iterator]', (t) => {
  t.plan(2)

  const originalIterator = Object.prototype[Symbol.iterator]
  // eslint-disable-next-line no-extend-native
  Object.prototype[Symbol.iterator] = function * () {}

  try {
    const headers = normalizeHeaders({
      headers: {
        Authorization: 'Bearer token',
        'X-Test': 'ok'
      }
    })

    t.assert.strictEqual(headers.authorization, 'Bearer token')
    t.assert.strictEqual(headers['x-test'], 'ok')
  } finally {
    if (originalIterator === undefined) {
      delete Object.prototype[Symbol.iterator]
    } else {
      // eslint-disable-next-line no-extend-native
      Object.prototype[Symbol.iterator] = originalIterator
    }
  }
})

test('normalizeHeaders handles headers from Map', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({
    headers: new Map([
      ['X-Test', 'ok']
    ])
  })

  t.assert.strictEqual(headers['x-test'], 'ok')
})

test('normalizeHeaders preserves repeated iterable headers', (t) => {
  t.plan(4)

  const headers = normalizeHeaders({
    headers: [
      ['Cache-Control', 'no-store'],
      ['cache-control', 'max-age=60']
    ]
  })

  t.assert.ok(Array.isArray(headers['cache-control']))
  t.assert.strictEqual(headers['cache-control'][0], 'no-store')
  t.assert.strictEqual(headers['cache-control'][1], 'max-age=60')
  t.assert.strictEqual(headers['cache-control'].length, 2)
})

test('normalizeHeaders preserves repeated plain-object headers with different casing', (t) => {
  t.plan(4)

  const headers = normalizeHeaders({
    headers: {
      'Cache-Control': 'no-store',
      'cache-control': 'max-age=60'
    }
  })

  t.assert.ok(Array.isArray(headers['cache-control']))
  t.assert.strictEqual(headers['cache-control'][0], 'no-store')
  t.assert.strictEqual(headers['cache-control'][1], 'max-age=60')
  t.assert.strictEqual(headers['cache-control'].length, 2)
})

test('normalizeHeaders handles empty array', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({ headers: [] })

  t.assert.deepEqual(headers, {})
})

test('normalizeHeaders handles flat alternating array (single header)', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({
    headers: ['host', 'localhost']
  })

  t.assert.strictEqual(headers.host, 'localhost')
})

test('normalizeHeaders handles flat alternating array (multiple headers)', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({
    headers: ['host', 'localhost', 'content-type', 'application/json']
  })

  t.assert.deepEqual(headers, { host: 'localhost', 'content-type': 'application/json' })
})

test('normalizeHeaders handles flat alternating array with array values', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({
    headers: ['accept', ['application/json', 'text/plain']]
  })

  t.assert.deepEqual(headers, { accept: ['application/json', 'text/plain'] })
})

test('normalizeHeaders handles array-of-pairs (existing behavior)', (t) => {
  t.plan(1)

  const headers = normalizeHeaders({
    headers: [['host', 'localhost']]
  })

  t.assert.strictEqual(headers.host, 'localhost')
})

test('normalizeHeaders throws on odd-length flat array', (t) => {
  const { throws } = require('node:assert')

  throws(() => normalizeHeaders({ headers: ['host'] }), {
    message: 'opts.headers is not a valid header map'
  })
})

test('normalizeHeaders throws on non-string key in flat array', (t) => {
  const { throws } = require('node:assert')

  throws(() => normalizeHeaders({ headers: [42, 'value'] }), {
    message: 'opts.headers is not a valid header map'
  })
})

test('normalizeHeaders keeps a header named __proto__ without reprototyping the result', (t) => {
  t.plan(5)

  // JSON.parse is the everyday way an own `__proto__` key shows up, e.g.
  // headers read from a config file or a request body.
  const headers = normalizeHeaders({
    headers: JSON.parse('{"__proto__":"a","x-real":"same"}')
  })

  t.assert.deepStrictEqual(Object.keys(headers).sort(), ['__proto__', 'x-real'])
  t.assert.strictEqual(Object.getOwnPropertyDescriptor(headers, '__proto__').value, 'a')
  t.assert.strictEqual(headers['x-real'], 'same')
  t.assert.strictEqual(Object.getPrototypeOf(headers), Object.prototype)
  // A header named `length` must not resolve through an array prototype.
  t.assert.strictEqual(headers.length, undefined)
})

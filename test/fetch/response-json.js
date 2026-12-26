'use strict'

const { test } = require('node:test')
const { Response } = require('../../')

// https://github.com/web-platform-tests/wpt/pull/32825/

const APPLICATION_JSON = 'application/json'
const FOO_BAR = 'foo/bar'

const INIT_TESTS = [
  [undefined, 200, '', APPLICATION_JSON, {}],
  [null, 200, '', APPLICATION_JSON, {}],
  [{ status: 400 }, 400, '', APPLICATION_JSON, {}],
  [{ statusText: 'foo' }, 200, 'foo', APPLICATION_JSON, {}],
  [{ headers: {} }, 200, '', APPLICATION_JSON, {}],
  [{ headers: { 'content-type': FOO_BAR } }, 200, '', FOO_BAR, {}],
  [{ headers: { 'x-foo': 'bar' } }, 200, '', APPLICATION_JSON, { 'x-foo': 'bar' }]
]

test('Check response returned by static json() with init', async (t) => {
  for (const [init, expectedStatus, expectedStatusText, expectedContentType, expectedHeaders] of INIT_TESTS) {
    const response = Response.json('hello world', init)
    t.assert.strictEqual(response.type, 'default', "Response's type is default")
    t.assert.strictEqual(response.status, expectedStatus, "Response's status is " + expectedStatus)
    t.assert.strictEqual(response.statusText, expectedStatusText, "Response's statusText is " + JSON.stringify(expectedStatusText))
    t.assert.strictEqual(response.headers.get('content-type'), expectedContentType, "Response's content-type is " + expectedContentType)
    for (const key in expectedHeaders) {
      t.assert.strictEqual(response.headers.get(key), expectedHeaders[key], "Response's header " + key + ' is ' + JSON.stringify(expectedHeaders[key]))
    }

    const data = await response.json()
    t.assert.strictEqual(data, 'hello world', "Response's body is 'hello world'")
  }
})

test('Throws TypeError when calling static json() with an invalid status', (t) => {
  const nullBodyStatus = [204, 205, 304]

  for (const status of nullBodyStatus) {
    t.assert.throws(() => {
      Response.json('hello world', { status })
    }, TypeError, `Throws TypeError when calling static json() with a status of ${status}`)
  }
})

test('Check static json() encodes JSON objects correctly', async (t) => {
  const response = Response.json({ foo: 'bar' })
  const data = await response.json()
  t.assert.strictEqual(typeof data, 'object', "Response's json body is an object")
  t.assert.strictEqual(data.foo, 'bar', "Response's json body is { foo: 'bar' }")
})

test('Check static json() throws when data is not encodable', (t) => {
  t.assert.throws(() => {
    Response.json(Symbol('foo'))
  }, TypeError)
})

test('Check static json() throws when data is circular', (t) => {
  const a = { b: 1 }
  a.a = a

  t.assert.throws(() => {
    Response.json(a)
  }, TypeError)
})

test('Check static json() propagates JSON serializer errors', (t) => {
  class CustomError extends Error {
    name = 'CustomError'
  }

  t.assert.throws(() => {
    Response.json({ get foo () { throw new CustomError('bar') } })
  }, CustomError)
})

// note: these tests are not part of any WPTs
test('unserializable values', (t) => {
  t.assert.throws(() => {
    Response.json(Symbol('symbol'))
  }, TypeError)

  t.assert.throws(() => {
    Response.json(undefined)
  }, TypeError)

  t.assert.throws(() => {
    Response.json()
  }, TypeError)
})

test('invalid init', (t) => {
  t.assert.throws(() => {
    Response.json(null, 3)
  }, TypeError)
})

test('Response.json encodes UTF-8 and Response#json decodes 0-chunk, 1-chunk, and multi-chunk streams', async (t) => {
  const payload = { text: 'caf\u00e9 \ud83d\ude00 \u4e2d\u6587', n: 42 }
  const res = Response.json(payload)
  t.assert.deepStrictEqual(await res.json(), payload)

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8')

  // Single Uint8Array chunk preceded by an empty chunk
  const singleChunkStream = new ReadableStream({
    start (controller) {
      controller.enqueue(new Uint8Array(0))
      controller.enqueue(new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength))
      controller.close()
    }
  })
  t.assert.deepStrictEqual(await new Response(singleChunkStream).json(), payload)

  // Multi-chunk stream split mid-character
  const multiChunkStream = new ReadableStream({
    start (controller) {
      controller.enqueue(encoded.subarray(0, 12))
      controller.enqueue(new Uint8Array(0))
      controller.enqueue(encoded.subarray(12))
      controller.close()
    }
  })
  t.assert.deepStrictEqual(await new Response(multiChunkStream).json(), payload)

  // Empty 0-chunk stream
  const emptyStream = new ReadableStream({
    start (controller) {
      controller.close()
    }
  })
  t.assert.strictEqual(await new Response(emptyStream).text(), '')
})

'use strict'

const { test } = require('node:test')
const { setImmediate } = require('node:timers/promises')
const { Readable } = require('../lib/api/readable')

function makeChunks () {
  // Sizes around the small-chunk threshold and the scratch buffer size.
  const sizes = [0, 1, 1, 3, 1023, 1024, 1025, 4095, 4096, 4097, 1, 65535, 1, 65536, 65537, 2, 100000, 7]
  for (let i = 0; i < 2000; i++) sizes.push(i % 7)
  for (let i = 0; i < 40; i++) sizes.push(3000)

  let seed = 1
  return sizes.map((size) => {
    const chunk = Buffer.allocUnsafe(size)
    for (let i = 0; i < size; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      chunk[i] = seed & 0xff
    }
    return chunk
  })
}

for (const method of ['arrayBuffer', 'bytes', 'blob', 'text']) {
  test(`body.${method}() returns the exact bytes of mixed-size chunks`, async (t) => {
    const chunks = makeChunks()
    const expected = Buffer.concat(chunks)

    const r = new Readable({ resume () {}, abort () {} })
    // Some chunks are buffered before the consume starts, the rest arrive after.
    for (const chunk of chunks.slice(0, 100)) r.push(chunk)
    const result = r[method]()
    await setImmediate()
    for (const chunk of chunks.slice(100)) r.push(chunk)
    r.push(null)

    let actual = await result
    if (method === 'blob') actual = await actual.arrayBuffer()
    if (method === 'text') {
      t.assert.strictEqual(actual, expected.toString())
    } else {
      actual = Buffer.from(actual)
      t.assert.strictEqual(actual.length, expected.length)
      t.assert.ok(actual.equals(expected))
    }
  })
}

test('body.json() parses a body sent one byte at a time', async (t) => {
  const json = JSON.stringify({ hello: 'wörld', list: Array.from({ length: 500 }, (_, i) => i) })
  const bytes = Buffer.from(json)

  const r = new Readable({ resume () {}, abort () {} })
  const result = r.json()
  await setImmediate()
  for (let i = 0; i < bytes.length; i++) r.push(bytes.subarray(i, i + 1))
  r.push(null)

  t.assert.deepStrictEqual(await result, JSON.parse(json))
})

test('consumed body memory scales with bytes, not with the number of chunks', { skip: typeof global.gc !== 'function' && 'requires --expose-gc' }, async (t) => {
  const CHUNKS = 200_000

  const measure = () => {
    global.gc()
    global.gc()
    const { heapUsed, external } = process.memoryUsage()
    return heapUsed + external
  }

  const r = new Readable({ resume () {}, abort () {} })
  const result = r.arrayBuffer()
  await setImmediate()

  const before = measure()
  // Every byte of the body is its own chunk and the body has not ended yet.
  for (let i = 0; i < CHUNKS; i++) r.push(Buffer.from([i & 0xff]))
  const retained = measure() - before

  r.push(null)
  t.assert.strictEqual((await result).byteLength, CHUNKS)

  // Retaining every 1-byte chunk separately costs about 100 bytes per byte
  // (about 19 MiB here); coalescing keeps this close to the byte count.
  t.assert.ok(retained < 8 * 1024 * 1024, `retained ${retained} bytes for ${CHUNKS} bytes of body`)
})

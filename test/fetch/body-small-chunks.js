'use strict'

const { test } = require('node:test')
const { setImmediate } = require('node:timers/promises')
const { Response } = require('../../')

test('body mixin returns the exact bytes of a stream of mixed-size chunks', async (t) => {
  // Sizes around the small-chunk threshold and the scratch buffer size.
  const sizes = [0, 1, 1, 3, 1023, 1024, 1025, 4095, 4096, 4097, 1, 65535, 1, 65536, 65537, 2, 100000, 7]
  for (let i = 0; i < 2000; i++) sizes.push(i % 7)
  for (let i = 0; i < 40; i++) sizes.push(3000)

  let seed = 1
  const chunks = sizes.map((size) => {
    const chunk = new Uint8Array(size)
    for (let i = 0; i < size; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      chunk[i] = seed & 0xff
    }
    return chunk
  })
  const expected = Buffer.concat(chunks)

  let i = 0
  const stream = new ReadableStream({
    pull (controller) {
      if (i < chunks.length) {
        controller.enqueue(chunks[i++])
      } else {
        controller.close()
      }
    }
  })

  const actual = Buffer.from(await new Response(stream).arrayBuffer())
  t.assert.strictEqual(actual.length, expected.length)
  t.assert.ok(actual.equals(expected))
})

test('body mixin memory scales with bytes, not with the number of chunks', { skip: typeof global.gc !== 'function' && 'requires --expose-gc' }, async (t) => {
  const CHUNKS = 200_000

  const measure = () => {
    global.gc()
    global.gc()
    const { heapUsed, external } = process.memoryUsage()
    return heapUsed + external
  }

  let pulled = 0
  let controller
  const { promise: drained, resolve } = Promise.withResolvers()
  const stream = new ReadableStream({
    start (c) {
      controller = c
    },
    pull (c) {
      if (pulled < CHUNKS) {
        pulled++
        c.enqueue(new Uint8Array([pulled & 0xff]))
      } else {
        // Every chunk has been handed to the reader; keep the body open.
        resolve()
      }
    }
  })

  const before = measure()
  const body = new Response(stream).arrayBuffer()
  await drained
  await setImmediate()
  const retained = measure() - before

  controller.close()
  const result = await body
  t.assert.strictEqual(result.byteLength, CHUNKS)

  // Retaining every 1-byte chunk separately costs well over 100 bytes per
  // byte (tens of MiB here); coalescing keeps this close to the byte count.
  t.assert.ok(retained < 8 * 1024 * 1024, `retained ${retained} bytes for ${CHUNKS} bytes of body`)
})

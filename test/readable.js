'use strict'

const { test, describe } = require('node:test')
const { Readable } = require('../lib/api/readable')
const { RequestAbortedError } = require('../lib/core/errors')

describe('Readable', () => {
  test('consume a body whose end has already been emitted', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    // An empty body, as a 204 gives, drained before anyone asks for it. No data is
    // emitted, so the body is not disturbed and the consume is allowed to proceed -
    // it just starts after 'end'. What must not happen is a throw out of the
    // microtask consumeStart runs on, which no caller can catch.
    r.push(null)
    r.resume()
    await new Promise(resolve => r.on('end', resolve))

    t.assert.strictEqual(await r.text(), '')
  })

  test('avoid body reordering', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('hello'))

    process.nextTick(() => {
      r.push(Buffer.from('world'))
      r.push(null)
    })

    const text = await r.text()

    t.assert.strictEqual(text, 'helloworld')
  })

  test('destroy timing text', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }

    const r = new Readable({ resume, abort })
    r.destroy(new Error('kaboom'))

    await t.assert.rejects(r.text(), new Error('kaboom'))
  })

  test('destroy timing promise', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = await new Promise(resolve => {
      const r = new Readable({ resume, abort })
      r.destroy(new Error('kaboom'))
      resolve(r)
    })
    await new Promise(resolve => {
      r.on('error', err => {
        t.assert.ok(err)
        resolve(null)
      })
    })
  })

  test('.arrayBuffer()', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('hello world'))

    process.nextTick(() => {
      r.push(null)
    })

    const arrayBuffer = await r.arrayBuffer()

    const expected = new ArrayBuffer(11)
    const view = new Uint8Array(expected)
    view.set(Buffer.from('hello world'))
    t.assert.deepStrictEqual(arrayBuffer, expected)
  })

  test('.bytes()', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('hello'))
    r.push(Buffer.from(' world'))

    process.nextTick(() => {
      r.push(null)
    })

    const bytes = await r.bytes()

    t.assert.deepStrictEqual(bytes, new TextEncoder().encode('hello world'))
  })

  test('.json()', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('{"hello": "world"}'))

    process.nextTick(() => {
      r.push(null)
    })

    const obj = await r.json()

    t.assert.deepStrictEqual(obj, { hello: 'world' })
  })

  test('.json() ignores late chunks after close', async function (t) {
    t.plan(2)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })
    const jsonPromise = r.json()

    await new Promise(resolve => queueMicrotask(resolve))

    r.emit('close')
    t.assert.strictEqual(r.push(Buffer.from('late chunk')), true)

    await t.assert.rejects(jsonPromise, { name: 'AbortError' })
  })

  test('.text()', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('hello world'))

    process.nextTick(() => {
      r.push(null)
    })

    const text = await r.text()

    t.assert.strictEqual(text, 'hello world')
  })

  test('ignore BOM', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push('\uFEFF')
    r.push(Buffer.from('hello world'))

    process.nextTick(() => {
      r.push(null)
    })

    const text = await r.text()

    t.assert.strictEqual(text, 'hello world')
  })

  test('.bodyUsed', async function (t) {
    t.plan(3)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(Buffer.from('hello world'))

    process.nextTick(() => {
      r.push(null)
    })

    t.assert.strictEqual(r.bodyUsed, false)

    const text = await r.text()

    t.assert.strictEqual(r.bodyUsed, true)

    t.assert.strictEqual(text, 'hello world')
  })

  test('setEncoding() then .text() keeps chunks pushed after setEncoding()', async function (t) {
    t.plan(2)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    // '傳' is 3 bytes in UTF-8, so cutting every 2 bytes splits each of them
    // across a chunk boundary.
    const expected = 'a傳b傳c傳d'
    const buf = Buffer.from(expected)
    const chunks = []
    for (let n = 0; n < buf.length; n += 2) {
      chunks.push(buf.subarray(n, n + 2))
    }

    // Buffered when setEncoding() runs: these are replaced by a single decoded
    // string, with the tail of the split '傳' held inside the decoder.
    r.push(chunks[0])
    r.push(chunks[1])

    r.setEncoding('utf8')

    // Pushed after setEncoding() but before .text() is called: these are
    // buffered as decoded strings, not as bytes.
    r.push(chunks[2])
    r.push(chunks[3])

    const promise = r.text()

    // Pushed after .text() but before the consume actually starts.
    r.push(chunks[4])

    setImmediate(() => {
      // Pushed once the consume is running.
      r.push(chunks[5])
      r.push(chunks[6])
      r.push(null)
    })

    const text = await promise

    t.assert.strictEqual(text, expected)
    t.assert.strictEqual(Buffer.byteLength(text), buf.length)
  })

  test('setEncoding() with only a partial character buffered', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    const buf = Buffer.from('傳')

    // Decodes to the empty string, so setEncoding() leaves nothing buffered
    // and the byte stays inside the decoder.
    r.push(buf.subarray(0, 1))

    r.setEncoding('utf8')

    r.push(buf.subarray(1))

    process.nextTick(() => {
      r.push(null)
    })

    t.assert.strictEqual(await r.text(), '傳')
  })

  for (const encoding of ['utf8', 'hex', 'base64', 'latin1']) {
    test(`setEncoding('${encoding}') before any chunk arrives`, async function (t) {
      t.plan(5)

      function resume () {
      }
      function abort () {
      }

      const buf = Buffer.from('hello 傳 world')

      // Nothing is buffered when setEncoding() runs, so every chunk reaches
      // state.buffer as a decoded string.
      function body () {
        const r = new Readable({ resume, abort })
        r.setEncoding(encoding)
        r.push(buf.subarray(0, 4))
        r.push(buf.subarray(4, 8))
        process.nextTick(() => {
          r.push(buf.subarray(8))
          r.push(null)
        })
        return r
      }

      t.assert.deepStrictEqual(await body().bytes(), new Uint8Array(buf))
      t.assert.deepStrictEqual(new Uint8Array(await body().arrayBuffer()), new Uint8Array(buf))

      const blob = await body().blob()
      t.assert.strictEqual(blob.size, buf.length)
      t.assert.deepStrictEqual(Buffer.from(await blob.arrayBuffer()), buf)

      t.assert.strictEqual(await body().text(), buf.toString(encoding))
    })
  }

  test('setEncoding() then .json()', async function (t) {
    t.plan(1)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    const buf = Buffer.from(JSON.stringify({ hello: '傳' }))

    r.setEncoding('utf8')
    r.push(buf.subarray(0, 12))

    process.nextTick(() => {
      r.push(buf.subarray(12))
      r.push(null)
    })

    t.assert.deepStrictEqual(await r.json(), { hello: '傳' })
  })

  test('double .text() in the same tick: first resolves, second rejects with TypeError', async function (t) {
    t.plan(2)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push('hello world')
    r.push(null)

    const p1 = r.text()
    const p2 = r.text()

    // The first consume wins and resolves with the full body...
    t.assert.strictEqual(await p1, 'hello world')
    // ...the second observes the locked body and rejects, per the fetch spec.
    // (Used to hang the first promise forever and resolve the second with ''.)
    await t.assert.rejects(p2, { name: 'TypeError', message: 'unusable' })
  })

  test('second .text() after the first completed rejects instead of throwing synchronously', async function (t) {
    t.plan(3)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push('hello world')
    r.push(null)

    t.assert.strictEqual(await r.text(), 'hello world')

    // text() is a sync function returning a promise, so a second consume must
    // reject the returned promise rather than throw at the call site.
    // (Used to throw AssertionError synchronously.)
    let threwSync = false
    let p
    try {
      p = r.text()
    } catch {
      threwSync = true
    }
    t.assert.strictEqual(threwSync, false)
    await t.assert.rejects(p, { name: 'TypeError', message: 'unusable' })
  })

  test('mixed .json() then .text() in the same tick: first resolves, second rejects', async function (t) {
    t.plan(2)

    function resume () {
    }
    function abort () {
    }
    const r = new Readable({ resume, abort })

    r.push(JSON.stringify({ hello: 'world' }))
    r.push(null)

    const pj = r.json()
    const pt = r.text()

    t.assert.deepStrictEqual(await pj, { hello: 'world' })
    await t.assert.rejects(pt, { name: 'TypeError', message: 'unusable' })
  })

  test('destroy() without error before end does not cause unhandled error', async function (t) {
    t.plan(7)

    let aborted = 0
    let abortReason
    const r1 = new Readable({
      resume () {},
      abort (reason) {
        aborted++
        abortReason = reason
      }
    })

    r1.push(Buffer.from('hello'))
    r1.destroy()

    await new Promise(resolve => r1.on('close', resolve))

    t.assert.strictEqual(aborted, 1)
    t.assert.ok(r1.errored instanceof RequestAbortedError)
    t.assert.strictEqual(abortReason, r1.errored)
    t.assert.strictEqual(r1.listenerCount('error'), 0)
    await t.assert.rejects(r1.text(), RequestAbortedError)

    const r2 = new Readable({
      resume () {},
      abort () {}
    })
    const emitted = new Promise(resolve => r2.on('error', resolve))
    r2.push(Buffer.from('hello'))
    r2.destroy()
    t.assert.strictEqual(r2.listenerCount('error'), 1)
    t.assert.ok((await emitted) instanceof RequestAbortedError)
  })

  test('destroy() without error while reading does not cause unhandled error', async function (t) {
    t.plan(3)

    let aborted = 0
    const r = new Readable({
      resume () {},
      abort () { aborted++ }
    })

    r.on('data', () => {
      r.destroy()
    })

    r.push(Buffer.from('hello'))

    await new Promise(resolve => r.on('close', resolve))

    t.assert.strictEqual(aborted, 1)
    t.assert.ok(r.errored instanceof RequestAbortedError)
    t.assert.strictEqual(r.listenerCount('error'), 0)
  })

  test('destroy(err) with explicit error does not attach internal error listener', async function (t) {
    t.plan(2)

    const r = new Readable({
      resume () {},
      abort () {}
    })

    const boom = new Error('boom')
    r.destroy(boom)
    t.assert.strictEqual(r.listenerCount('error'), 0)

    const emitted = await new Promise(resolve => r.on('error', resolve))
    t.assert.strictEqual(emitted, boom)
  })
})

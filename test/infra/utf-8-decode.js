'use strict'

const { test } = require('node:test')

const { utf8DecodeBytes } = require('../../lib/encoding')

const BOM = [0xEF, 0xBB, 0xBF]

test('https://encoding.spec.whatwg.org/#utf-8-decode', (t) => {
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array([])), '')

  // Step 2 reads a single leading BOM and discards it.
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array(BOM)), '')
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array([...BOM, 0x61])), 'a')

  // Step 3 decodes the rest as-is, so a second BOM is kept.
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array([...BOM, ...BOM, 0x61])), '\uFEFFa')
  t.assert.strictEqual(
    utf8DecodeBytes(new Uint8Array([...BOM, ...BOM, ...BOM, 0x61])),
    '\uFEFF\uFEFFa'
  )

  // A BOM anywhere other than the start is kept.
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array([0x61, ...BOM])), 'a\uFEFF')
})

'use strict'

const { test } = require('node:test')
const { utf8DecodeBytes } = require('../../lib/encoding')
const { parseJSONFromBytes } = require('../../lib/web/infra')

test('utf8DecodeBytes handles empty, ASCII, UTF-8, BOM, and non-zero byteOffset views', (t) => {
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array(0)), '')
  t.assert.strictEqual(utf8DecodeBytes(new Uint8Array([0xEF, 0xBB, 0xBF])), '')

  const ascii = Buffer.from('hello world', 'utf8')
  t.assert.strictEqual(utf8DecodeBytes(ascii), 'hello world')

  const utf8 = Buffer.from('caf\u00e9 \ud83d\ude00 \u4e2d\u6587', 'utf8')
  t.assert.strictEqual(utf8DecodeBytes(utf8), 'caf\u00e9 \ud83d\ude00 \u4e2d\u6587')

  const withBom = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), utf8])
  t.assert.strictEqual(utf8DecodeBytes(withBom), 'caf\u00e9 \ud83d\ude00 \u4e2d\u6587')

  // Plain Uint8Array subarray with non-zero byteOffset
  const backing = new Uint8Array([0x00, 0x01, 0xEF, 0xBB, 0xBF, 0x68, 0x69, 0xFF])
  t.assert.strictEqual(utf8DecodeBytes(backing.subarray(2, 7)), 'hi')
  t.assert.strictEqual(utf8DecodeBytes(backing.subarray(5, 7)), 'hi')
  t.assert.strictEqual(utf8DecodeBytes(backing.subarray(2, 5)), '')
})

test('utf8DecodeBytes strips only a single leading UTF-8 BOM', (t) => {
  const doubleBom = new Uint8Array([0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF, 0x61])
  t.assert.strictEqual(utf8DecodeBytes(doubleBom), '\uFEFFa')

  const doubleBomOnly = new Uint8Array([0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF])
  t.assert.strictEqual(utf8DecodeBytes(doubleBomOnly), '\uFEFF')
})

test('utf8DecodeBytes matches TextDecoder replacement behavior on malformed UTF-8', (t) => {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const malformedCases = [
    [0x80],
    [0xC0, 0xAF],
    [0xE0, 0x80, 0xAF],
    [0xED, 0xA0, 0x80],
    [0xF4, 0x90, 0x80, 0x80],
    [0xC2],
    [0xE2, 0x82],
    [0xF0, 0x9F, 0x98],
    [0xEF, 0xBB, 0xBF, 0x80, 0x61]
  ]

  for (const bytes of malformedCases) {
    const u8 = new Uint8Array(bytes)
    const expected = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF
      ? decoder.decode(u8.subarray(3))
      : decoder.decode(u8)
    t.assert.strictEqual(utf8DecodeBytes(u8), expected)
  }
})

test('parseJSONFromBytes parses ASCII, UTF-8, BOM, and subarray views, and rejects double BOM', (t) => {
  t.assert.deepStrictEqual(
    parseJSONFromBytes(Buffer.from('{"a":1,"b":"caf\u00e9 \ud83d\ude00"}', 'utf8')),
    { a: 1, b: 'caf\u00e9 \ud83d\ude00' }
  )

  const bomJson = Buffer.concat([
    Buffer.from([0xEF, 0xBB, 0xBF]),
    Buffer.from('{"ok":true}', 'utf8')
  ])
  t.assert.deepStrictEqual(parseJSONFromBytes(bomJson), { ok: true })

  const padded = new Uint8Array(bomJson.length + 4)
  padded.set(bomJson, 2)
  t.assert.deepStrictEqual(parseJSONFromBytes(padded.subarray(2, 2 + bomJson.length)), { ok: true })

  const doubleBomJson = Buffer.concat([
    Buffer.from([0xEF, 0xBB, 0xBF, 0xEF, 0xBB, 0xBF]),
    Buffer.from('{"ok":true}', 'utf8')
  ])
  t.assert.throws(() => parseJSONFromBytes(doubleBomJson), SyntaxError)
})

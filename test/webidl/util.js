'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { webidl } = require('../../lib/web/webidl')

test('webidl.util.Type(V)', () => {
  const Type = webidl.util.Type
  const Types = webidl.util.Types

  assert.equal(Type(undefined), Types.UNDEFINED)
  assert.equal(Type(null), Types.NULL)
  assert.equal(Type(true), Types.BOOLEAN)
  assert.equal(Type('string'), Types.STRING)
  assert.equal(Type(Symbol('symbol')), Types.SYMBOL)
  assert.equal(Type(1.23), Types.NUMBER)
  assert.equal(Type(1n), Types.BIGINT)
  assert.equal(Type({ a: 'b' }), Types.OBJECT)
  assert.equal(Type(function () {}), Types.OBJECT)
  assert.equal(Type([1, 2, 3]), Types.OBJECT)
})

test('webidl.util.Stringify(V)', (t) => {
  const circular = {}
  circular.circular = circular

  const pairs = [
    [Object.create(null), '[Object: null prototype] {}'],
    [{ a: 'b' }, "{ a: 'b' }"],
    [[1, 2, 3], '[ 1, 2, 3 ]'],
    [Symbol('sym'), 'Symbol(sym)'],
    [Symbol.iterator, 'Symbol(Symbol.iterator)'], // well-known symbol
    [true, 'true'],
    [false, 'false'],
    [1.23, '1.23'],
    [Infinity, 'Infinity'],
    [-Infinity, '-Infinity'],
    [NaN, 'NaN'],
    [0, '0'],
    [1, '1'],
    [1.5, '1.5'],
    [1e10, '10000000000'],
    [1e-10, '1e-10'],
    [1e+10, '10000000000'],
    [1e-10, '1e-10'],
    [0, '0'],
    [-0, '0'],
    [1n, '1n'],
    ['hello', '"hello"'],
    ['', '""'],
    [function () {}, '[Function (anonymous)]'],
    [function named () {}, '[Function: named]'],
    [null, 'null'],
    [undefined, 'undefined'],
    [circular, '<ref *1> { circular: [Circular *1] }']
  ]

  for (const [value, expected] of pairs) {
    assert.deepStrictEqual(webidl.util.Stringify(value), expected)
  }
})

test('webidl.util.ConvertToInt(V)', () => {
  const ConvertToInt = webidl.util.ConvertToInt

  assert.equal(ConvertToInt(63, 64, 'signed'), 63, 'odd int')
  assert.equal(ConvertToInt(64.49, 64, 'signed'), 64)
  assert.equal(ConvertToInt(64.51, 64, 'signed'), 64)

  const max = 2 ** 53
  assert.equal(ConvertToInt(max + 1, 64, 'signed'), max, 'signed pos')
  assert.equal(ConvertToInt(-max - 1, 64, 'signed'), -max, 'signed neg')

  assert.equal(ConvertToInt(max + 1, 64, 'unsigned'), max + 1, 'unsigned pos')
  assert.equal(ConvertToInt(-max - 1, 64, 'unsigned'), -max - 1, 'unsigned neg')

  for (const signedness of ['signed', 'unsigned']) {
    assert.equal(ConvertToInt(Infinity, 64, signedness), 0)
    assert.equal(ConvertToInt(-Infinity, 64, signedness), 0)
    assert.equal(ConvertToInt(NaN, 64, signedness), 0)
  }

  for (const signedness of ['signed', 'unsigned']) {
    assert.throws(() => {
      ConvertToInt(NaN, 64, signedness, webidl.attributes.EnforceRange)
    }, TypeError)

    assert.throws(() => {
      ConvertToInt(Infinity, 64, signedness, webidl.attributes.EnforceRange)
    }, TypeError)

    assert.throws(() => {
      ConvertToInt(-Infinity, 64, signedness, webidl.attributes.EnforceRange)
    }, TypeError)

    assert.throws(() => {
      ConvertToInt(2 ** 53 + 1, 32, 'signed', webidl.attributes.EnforceRange)
    }, TypeError)

    assert.throws(() => {
      ConvertToInt(-(2 ** 53 + 1), 32, 'unsigned', webidl.attributes.EnforceRange)
    }, TypeError)

    assert.equal(
      ConvertToInt(65.5, 64, signedness, webidl.attributes.EnforceRange),
      65
    )
  }

  for (const signedness of ['signed', 'unsigned']) {
    assert.equal(
      ConvertToInt(63.49, 64, signedness, webidl.attributes.Clamp),
      63
    )

    assert.equal(
      ConvertToInt(63.51, 64, signedness, webidl.attributes.Clamp),
      64
    )

    assert.equal(
      ConvertToInt(-0, 64, signedness, webidl.attributes.Clamp),
      0
    )
  }

  assert.equal(ConvertToInt(111, 2, 'signed'), -1)

  // https://webidl.spec.whatwg.org/#abstract-opdef-converttoint
  // For N-bit signed integers, lowerBound is -2^(N-1) and the modulo wrap
  // threshold (step 11) is 2^(N-1).
  assert.equal(ConvertToInt(128, 8, 'signed'), -128, '8-bit signed wrap at 128')
  assert.equal(ConvertToInt(200, 8, 'signed'), -56, '8-bit signed wrap at 200')
  assert.equal(
    ConvertToInt(-128, 8, 'signed', webidl.attributes.EnforceRange),
    -128,
    '8-bit signed EnforceRange lower bound'
  )
  assert.throws(() => {
    ConvertToInt(-129, 8, 'signed', webidl.attributes.EnforceRange)
  }, TypeError, '8-bit signed EnforceRange below lower bound throws')
  assert.equal(
    ConvertToInt(-(2 ** 31), 32, 'signed', webidl.attributes.EnforceRange),
    -(2 ** 31),
    '32-bit signed EnforceRange lower bound'
  )
})

test('[Clamp] rounds to the nearest integer with ties to even', () => {
  const clamp = webidl.attributes.Clamp
  const unsignedShort = webidl.converters['unsigned short']
  const ConvertToInt = webidl.util.ConvertToInt

  for (const [input, expected] of [
    [1000.7, 1001],
    [1001.2, 1001],
    [1000.5, 1000],
    [1001.5, 1002],
    [-0.5, 0],
    [-0.6, 0]
  ]) {
    assert.strictEqual(unsignedShort(input, 'WebSocket', 'code', clamp), expected, `unsigned short ${input}`)
  }

  for (const [input, expected] of [
    [-0, 0],
    [-0.2, 0],
    [-0.5, 0],
    [-0.6, -1],
    [-1.5, -2],
    [-2.5, -2]
  ]) {
    assert.strictEqual(ConvertToInt(input, 32, 'signed', clamp), expected, `long ${input}`)
  }
})

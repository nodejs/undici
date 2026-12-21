'use strict'

const { describe, test } = require('node:test')
const assert = require('node:assert')
const { webidl } = require('../../lib/web/webidl')

test('sequence', () => {
  const converter = webidl.sequenceConverter(
    webidl.converters.DOMString
  )

  assert.deepStrictEqual(converter([1, 2, 3]), ['1', '2', '3'])

  assert.throws(() => {
    converter(3, 'converter', 'converter')
  }, TypeError, 'disallows non-objects')

  assert.throws(() => {
    converter(null, 'converter', 'converter')
  }, TypeError)

  assert.throws(() => {
    converter(undefined, 'converter', 'converter')
  }, TypeError)

  assert.throws(() => {
    converter({}, 'converter', 'converter')
  }, TypeError, 'no Symbol.iterator')

  assert.throws(() => {
    converter({
      [Symbol.iterator]: 42
    })
  }, TypeError, 'invalid Symbol.iterator')

  assert.throws(() => {
    converter(webidl.converters.sequence({
      [Symbol.iterator] () {
        return {
          next: 'never!'
        }
      }
    }), 'converter', 'converter')
  }, TypeError, 'invalid generator')
})

describe('webidl.dictionaryConverter', () => {
  test('arguments', () => {
    const converter = webidl.dictionaryConverter([])

    assert.throws(() => {
      converter(true, 'converter', 'converter')
    }, TypeError)

    for (const value of [{}, undefined, null]) {
      assert.doesNotThrow(() => {
        converter(value, 'converter', 'converter')
      })
    }
  })

  test('required key', () => {
    const converter = webidl.dictionaryConverter([
      {
        converter: () => true,
        key: 'Key',
        required: true
      }
    ])

    assert.throws(() => {
      converter({ wrongKey: 'key' }, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      converter({ Key: 'this key was required!' }, 'converter', 'converter')
    })
  })

  test('null and undefined still populates defaultValue(s)', () => {
    const dict = webidl.dictionaryConverter([
      {
        key: 'key',
        converter: webidl.converters.any,
        defaultValue: () => 3
      }
    ])

    assert.deepStrictEqual(dict(null), { key: 3 })
    assert.deepStrictEqual(dict(undefined), { key: 3 })
  })

  test('null and undefined throw a webidl TypeError with a required key', () => {
    const dict = webidl.dictionaryConverter([
      {
        key: 'key',
        converter: webidl.converters.any,
        required: true
      }
    ])

    assert.throws(() => dict(null, 'prefix'), new TypeError('prefix: Missing required key "key".'))
    assert.throws(() => dict(undefined, 'prefix'), new TypeError('prefix: Missing required key "key".'))
  })

  test('Object type works for functions and regex (etc.)', () => {
    const dict = webidl.dictionaryConverter([
      {
        key: 'key',
        converter: webidl.converters.any,
        required: true
      }
    ])

    function obj () {}
    obj.key = 1

    const obj2 = / /
    obj2.key = 1

    assert.deepStrictEqual(dict(obj), { key: 1 })
    assert.deepStrictEqual(dict(obj2), { key: 1 })
  })

  test('keys are accessed in lexicographical order', () => {
    const converter = webidl.dictionaryConverter([
      {
        converter: () => true,
        key: 'zyx'
      },
      {
        converter: () => true,
        key: 'abc'
      }
    ])

    const accessed = []

    converter({
      get abc () {
        return accessed.push('abc')
      },
      get zyx () {
        return accessed.push('zyx')
      }
    }, 'converter', 'converter')

    assert.deepStrictEqual(accessed, ['abc', 'zyx'])
  })
})

describe('buffer source converters', () => {
  test('ArrayBuffer', () => {
    assert.throws(() => {
      webidl.converters.ArrayBuffer(true, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.ArrayBuffer({}, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.ArrayBuffer(new ArrayBuffer(8), 'converter', 'converter')
    })

    assert.throws(() => {
      webidl.converters.ArrayBuffer(new SharedArrayBuffer(64), 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.ArrayBuffer(
        new ArrayBuffer(16, { maxByteLength: 64 }),
        'converter',
        'converter'
      )
    })

    assert.doesNotThrow(() => {
      webidl.converters.ArrayBuffer(
        new ArrayBuffer(16, { maxByteLength: 64 }),
        'converter',
        'converter',
        webidl.attributes.AllowResizable
      )
    })
  })

  test('SharedArrayBuffer', () => {
    assert.throws(() => {
      webidl.converters.SharedArrayBuffer(true, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.SharedArrayBuffer({}, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.SharedArrayBuffer(new SharedArrayBuffer(8), 'converter', 'converter')
    })

    assert.throws(() => {
      webidl.converters.SharedArrayBuffer(new ArrayBuffer(64), 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.SharedArrayBuffer(
        new SharedArrayBuffer(16, { maxByteLength: 64 }),
        'converter',
        'converter'
      )
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.SharedArrayBuffer(
        new SharedArrayBuffer(16, { maxByteLength: 64 }),
        'converter',
        'converter',
        webidl.attributes.AllowResizable
      )
    })
  })

  test('TypedArray', () => {
    assert.throws(() => {
      webidl.converters.TypedArray(3, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.TypedArray({}, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.TypedArray(new Uint8Array(), Uint8Array, 'converter', 'converter')
    })

    assert.throws(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new SharedArrayBuffer(16)),
        Uint8Array,
        'converter',
        'converter'
      )
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new SharedArrayBuffer(16)),
        Uint8Array,
        'converter',
        'converter',
        webidl.attributes.AllowShared
      )
    })

    assert.throws(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new ArrayBuffer(16, { maxByteLength: 32 })),
        Uint8Array,
        'converter',
        'converter'
      )
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new ArrayBuffer(16, { maxByteLength: 32 })),
        Uint8Array,
        'converter',
        'converter',
        webidl.attributes.AllowResizable
      )
    })

    assert.throws(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new SharedArrayBuffer(16, { maxByteLength: 32 })),
        Uint8Array,
        'converter',
        'converter',
        webidl.attributes.AllowResizable
      )
    }, TypeError)

    assert.throws(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new SharedArrayBuffer(16, { maxByteLength: 32 })),
        Uint8Array,
        'converter',
        'converter',
        webidl.attributes.AllowShared
      )
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.TypedArray(
        new Uint8Array(new SharedArrayBuffer(16, { maxByteLength: 32 })),
        Uint8Array,
        'converter',
        'converter',
        webidl.attributes.AllowResizable | webidl.attributes.AllowShared
      )
    })
  })

  test('DataView', () => {
    assert.throws(() => {
      webidl.converters.DataView(3, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.DataView({}, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.DataView(new Uint8Array(), 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.DataView(new DataView(new ArrayBuffer(8)), 'converter', 'converter')
    })

    assert.throws(() => {
      webidl.converters.DataView(
        new DataView(new SharedArrayBuffer(16)),
        'converter',
        'converter'
      )
    }, TypeError)

    assert.throws(() => {
      webidl.converters.DataView(
        new DataView(new ArrayBuffer(16, { maxByteLength: 64 })),
        'converter',
        'converter'
      )
    }, TypeError)
  })

  test('ArrayBufferView', () => {
    assert.throws(() => {
      webidl.converters.ArrayBufferView(3, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.ArrayBufferView({}, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.ArrayBufferView(new Uint8Array(), 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.ArrayBufferView(new DataView(new ArrayBuffer(8)), 'converter', 'converter')
    })

    assert.throws(() => {
      webidl.converters.ArrayBufferView(
        new Uint8Array(new SharedArrayBuffer(16)),
        'converter',
        'converter'
      )
    }, TypeError)

    assert.throws(() => {
      webidl.converters.ArrayBufferView(
        new Float32Array(new ArrayBuffer(16, { maxByteLength: 64 })),
        'converter',
        'converter'
      )
    }, TypeError)
  })

  test('BufferSource', () => {
    assert.throws(() => {
      webidl.converters.BufferSource(3, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.BufferSource({}, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.BufferSource(new SharedArrayBuffer(16), 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.BufferSource(
        new Uint8Array(new SharedArrayBuffer(16)),
        'converter',
        'converter'
      )
    }, TypeError)
  })

  test('AllowSharedBufferSource', () => {
    assert.throws(() => {
      webidl.converters.AllowSharedBufferSource(3, 'converter', 'converter')
    }, TypeError)

    assert.throws(() => {
      webidl.converters.AllowSharedBufferSource({}, 'converter', 'converter')
    }, TypeError)

    assert.doesNotThrow(() => {
      webidl.converters.AllowSharedBufferSource(new SharedArrayBuffer(16), 'converter', 'converter')
    })

    assert.doesNotThrow(() => {
      webidl.converters.AllowSharedBufferSource(
        new Uint8Array(new SharedArrayBuffer(16)),
        'converter',
        'converter'
      )
    })
  })
})

test('ByteString', () => {
  assert.doesNotThrow(() => {
    webidl.converters.ByteString('', 'converter', 'converter')
  })

  // https://github.com/nodejs/undici/issues/1590
  assert.throws(() => {
    const char = String.fromCharCode(256)
    webidl.converters.ByteString(`invalid${char}char`, 'converter', 'converter')
  }, {
    message: 'Cannot convert argument to a ByteString because the character at ' +
             'index 7 has a value of 256 which is greater than 255.'
  })
})

test('recordConverter', () => {
  const anyConverter = webidl.recordConverter(webidl.converters.any, webidl.converters.any)

  assert.throws(
    () => anyConverter(null, 'prefix', 'argument'),
    new TypeError('prefix: argument ("Null") is not an Object.')
  )
})

test('webidl.converters.boolean', () => {
  assert.strictEqual(webidl.converters.boolean(null), false)
  assert.strictEqual(webidl.converters.boolean(undefined), false)

  assert.strictEqual(webidl.converters.boolean(true), true)
  assert.strictEqual(webidl.converters.boolean(false), false)

  assert.strictEqual(webidl.converters.boolean(''), false)
  assert.strictEqual(webidl.converters.boolean('true'), true)
  assert.strictEqual(webidl.converters.boolean('false'), true)

  assert.strictEqual(webidl.converters.boolean(1), true)
  assert.strictEqual(webidl.converters.boolean(0), false)
  assert.strictEqual(webidl.converters.boolean(-0), false)
  assert.strictEqual(webidl.converters.boolean(NaN), false)
  assert.strictEqual(webidl.converters.boolean(Infinity), true)
  assert.strictEqual(webidl.converters.boolean(-Infinity), true)

  assert.strictEqual(webidl.converters.boolean(0n), false)
  assert.strictEqual(webidl.converters.boolean(1n), true)

  assert.strictEqual(webidl.converters.boolean({}), true)
  assert.strictEqual(webidl.converters.boolean([]), true)
  assert.strictEqual(webidl.converters.boolean(() => {}), true)
  assert.strictEqual(webidl.converters.boolean(/a/), true)
  assert.strictEqual(webidl.converters.boolean(new Date()), true)
  assert.strictEqual(webidl.converters.boolean(new Map()), true)
  assert.strictEqual(webidl.converters.boolean(new Set()), true)
  assert.strictEqual(webidl.converters.boolean(new Date()), true)
})

describe('sequenceConverter fast path and edge cases', () => {
  const byteStringSeq = webidl.sequenceConverter(webidl.converters.ByteString)
  const domStringSeq = webidl.sequenceConverter(webidl.converters.DOMString)

  test('converts plain arrays of ByteString and DOMString', () => {
    assert.deepStrictEqual(byteStringSeq(['a', 'b', 3], 'prefix', 'seq'), ['a', 'b', '3'])
    assert.deepStrictEqual(domStringSeq(['a', '\u0100', 3], 'prefix', 'seq'), ['a', '\u0100', '3'])
  })

  test('retains element index in error messages', () => {
    assert.throws(
      () => byteStringSeq(['ok', Symbol('s')], 'prefix', 'seq'),
      new TypeError('prefix: seq[1] is a symbol, which cannot be converted to a ByteString.')
    )

    assert.throws(
      () => domStringSeq(['ok', Symbol('s')], 'prefix', 'seq'),
      new TypeError('prefix: seq[1] is a symbol, which cannot be converted to a DOMString.')
    )

    assert.throws(
      () => byteStringSeq(['ok', 'a\u0100'], 'prefix', 'seq'),
      new TypeError(
        'Cannot convert argument to a ByteString because the character at ' +
        'index 1 has a value of 256 which is greater than 255.'
      )
    )
  })

  test('accesses custom Symbol.iterator on an Array exactly once', () => {
    let getterCalls = 0
    const arr = ['ignored']
    Object.defineProperty(arr, Symbol.iterator, {
      get () {
        getterCalls++
        return function * () {
          yield 'first'
          yield 'second'
        }
      }
    })

    assert.deepStrictEqual(byteStringSeq(arr, 'prefix', 'seq'), ['first', 'second'])
    assert.strictEqual(getterCalls, 1)
  })

  test('handles non-function Symbol.iterator on an Array', () => {
    const arrNum = ['a']
    Object.defineProperty(arrNum, Symbol.iterator, { value: 42 })
    assert.throws(() => byteStringSeq(arrNum, 'prefix', 'seq'), TypeError)

    const arrObj = ['a']
    Object.defineProperty(arrObj, Symbol.iterator, {
      value: {
        call () {
          return { next () { return { done: true } } }
        }
      }
    })
    assert.throws(() => byteStringSeq(arrObj, 'prefix', 'seq'), TypeError)

    const arrUndef = ['a']
    Object.defineProperty(arrUndef, Symbol.iterator, { value: undefined })
    assert.throws(
      () => byteStringSeq(arrUndef, 'prefix', 'seq'),
      new TypeError('prefix: seq is not iterable.')
    )
  })

  test('handles sparse arrays and dynamic length shrinking', () => {
    const sparse = new Array(2)
    sparse[1] = 'ok'
    assert.deepStrictEqual(byteStringSeq(sparse, 'prefix', 'seq'), ['undefined', 'ok'])

    const shrinking = ['keep', 'drop1', 'drop2']
    const shrinkConverter = webidl.sequenceConverter((value) => {
      if (value === 'keep') {
        shrinking.length = 1
      }
      return value
    })
    assert.deepStrictEqual(shrinkConverter(shrinking, 'prefix', 'seq'), ['keep'])
  })

  test('falls back cleanly when ArrayIterator.prototype.next is patched', () => {
    const ArrayIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]())
    const originalNext = ArrayIteratorPrototype.next
    let calls = 0

    try {
      ArrayIteratorPrototype.next = function () {
        calls++
        return originalNext.call(this)
      }

      assert.deepStrictEqual(byteStringSeq(['x', 'y'], 'prefix', 'seq'), ['x', 'y'])
      assert.strictEqual(calls, 3)
    } finally {
      ArrayIteratorPrototype.next = originalNext
    }
  })

  test('invokes custom Symbol.iterator on an Array even when .call is shadowed', () => {
    const arr = ['first', 'second']
    let receiver
    function * iter () {
      receiver = this
      yield 'a'
      yield 'b'
    }
    iter.call = null
    Object.defineProperty(arr, Symbol.iterator, { value: iter })

    assert.deepStrictEqual(byteStringSeq(arr, 'prefix', 'seq'), ['a', 'b'])
    assert.strictEqual(receiver, arr)
  })

  test('falls back cleanly when ArrayIterator.prototype.next is a receiver-sensitive getter', () => {
    const ArrayIteratorPrototype = Object.getPrototypeOf([][Symbol.iterator]())
    const originalDesc = Object.getOwnPropertyDescriptor(ArrayIteratorPrototype, 'next')
    const originalNext = originalDesc.value
    let getterCalls = 0

    try {
      Object.defineProperty(ArrayIteratorPrototype, 'next', {
        configurable: true,
        enumerable: originalDesc.enumerable,
        get () {
          getterCalls++
          if (this === ArrayIteratorPrototype) {
            throw new TypeError('getter invoked on prototype')
          }
          return originalNext
        }
      })

      assert.deepStrictEqual(byteStringSeq(['x', 'y'], 'prefix', 'seq'), ['x', 'y'])
      assert.ok(getterCalls > 0)
    } finally {
      Object.defineProperty(ArrayIteratorPrototype, 'next', originalDesc)
    }
  })
})

describe('dictionaryConverter fast path and edge cases', () => {
  test('null and undefined with no defaults return an empty object', () => {
    const conv = webidl.dictionaryConverter([
      { key: 'a', converter: webidl.converters.DOMString },
      { key: 'b', converter: webidl.converters.boolean }
    ])

    assert.deepStrictEqual(conv(null, 'prefix', 'init'), {})
    assert.deepStrictEqual(conv(undefined, 'prefix', 'init'), {})
  })

  test('null and undefined populate only defaults and validate allowedValues', () => {
    const conv = webidl.dictionaryConverter([
      { key: 'optional', converter: webidl.converters.DOMString },
      {
        key: 'mode',
        converter: webidl.converters.DOMString,
        defaultValue: () => 'cors',
        allowedValues: ['cors', 'no-cors']
      },
      {
        key: 'keepalive',
        converter: webidl.converters.boolean,
        defaultValue: () => 0
      }
    ])

    assert.deepStrictEqual(conv(null, 'prefix', 'init'), { keepalive: false, mode: 'cors' })
    assert.deepStrictEqual(conv(undefined, 'prefix', 'init'), { keepalive: false, mode: 'cors' })

    const invalidDefault = webidl.dictionaryConverter([
      {
        key: 'mode',
        converter: webidl.converters.DOMString,
        defaultValue: () => 'invalid',
        allowedValues: ['cors', 'no-cors']
      }
    ])

    assert.throws(
      () => invalidDefault(undefined, 'prefix', 'init'),
      new TypeError('prefix: invalid is not an accepted type. Expected one of cors, no-cors.')
    )
  })

  test('null and undefined preserve side-effect order before throwing Missing required key', () => {
    const sideEffects = []
    const conv = webidl.dictionaryConverter([
      { key: 'z', required: true, converter: webidl.converters.DOMString },
      {
        key: 'a',
        defaultValue: () => {
          sideEffects.push('a')
          return 'ok'
        },
        converter: webidl.converters.DOMString
      }
    ])

    assert.throws(
      () => conv(undefined, 'prefix', 'init'),
      new TypeError('prefix: Missing required key "z".')
    )
    assert.deepStrictEqual(sideEffects, ['a'])
  })

  test('does not mutate frozen option objects', () => {
    const opt1 = Object.freeze({ key: 'b', converter: webidl.converters.ByteString })
    const opt2 = Object.freeze({ key: 'a', converter: webidl.converters.boolean, defaultValue: () => true })

    const conv = webidl.dictionaryConverter([opt1, opt2])
    assert.deepStrictEqual(conv({ b: 'val' }, 'prefix', 'init'), { a: true, b: 'val' })
  })

  test('preserves argument.key in primitive fast-path fallback errors', () => {
    const conv = webidl.dictionaryConverter([
      { key: 'method', converter: webidl.converters.ByteString },
      { key: 'referrer', converter: webidl.converters.DOMString }
    ])

    assert.throws(
      () => conv({ method: Symbol('m') }, 'prefix', 'init'),
      new TypeError('prefix: init.method is a symbol, which cannot be converted to a ByteString.')
    )

    assert.throws(
      () => conv({ referrer: Symbol('r') }, 'prefix', 'init'),
      new TypeError('prefix: init.referrer is a symbol, which cannot be converted to a DOMString.')
    )

    assert.throws(
      () => conv({ method: 'G\u0100T' }, 'prefix', 'init'),
      new TypeError(
        'Cannot convert argument to a ByteString because the character at ' +
        'index 1 has a value of 256 which is greater than 255.'
      )
    )
  })
})

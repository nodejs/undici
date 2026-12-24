'use strict'

const { test, describe } = require('node:test')

const { bytesMatch } = require('../../lib/web/subresource-integrity/subresource-integrity')
const { runtimeFeatures } = require('../../lib/util/runtime-features')

const skip = runtimeFeatures.has('crypto') === false

describe('bytesMatch', () => {
  test('valid sha256 and base64', { skip }, (t) => {
    const data = Buffer.from('Hello world!')
    const hash256 = 'sha256-wFNeS+K3n/2TKRMFQ2v4iTFOSj+uwF7P/Lt98xrZ5Ro='
    t.assert.ok(bytesMatch(data, hash256))
  })

  test('ignores unknown algorithm with stronger valid prefix', { skip }, (t) => {
    const data = Buffer.from('Hello world!')
    const validSha256 = 'wFNeS+K3n/2TKRMFQ2v4iTFOSj+uwF7P/Lt98xrZ5Ro='
    const wrongSha256 = 'MWD71RGgcch4KOzmR6VMaqWh4VY7eonYmHWvemOtMno='

    t.assert.strictEqual(bytesMatch(data, `sha512_256-abc sha256-${validSha256}`), true)
    t.assert.strictEqual(bytesMatch(data, `sha512_256-abc sha256-${wrongSha256}`), false)
  })

  test('ignores malformed delimiter tokens alongside valid metadata', { skip }, (t) => {
    const data = Buffer.from('Hello world!')
    const validSha256 = 'wFNeS+K3n/2TKRMFQ2v4iTFOSj+uwF7P/Lt98xrZ5Ro='
    const wrongSha256 = 'MWD71RGgcch4KOzmR6VMaqWh4VY7eonYmHWvemOtMno='

    t.assert.strictEqual(bytesMatch(data, `sha256-${wrongSha256} sha256X${validSha256}`), false)
    t.assert.strictEqual(bytesMatch(data, `sha256-${wrongSha256} sha256_${validSha256}`), false)
  })
})

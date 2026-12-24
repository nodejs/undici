'use strict'

const { test, describe } = require('node:test')

const { parseMetadata } = require('../../lib/web/subresource-integrity/subresource-integrity')
const { runtimeFeatures } = require('../../lib/util/runtime-features')

const skip = runtimeFeatures.has('crypto') === false

describe('parseMetadata', () => {
  /* Hash values generated with for "Hello world!" */
  const hash256 = 'wFNeS+K3n/2TKRMFQ2v4iTFOSj+uwF7P/Lt98xrZ5Ro='
  const hash384 = 'hiVfosNuSzCWnq4X3DTHcsvr38WLWEA5AL6HYU6xo0uHgCY/JV615lypu7hkHMz+'
  const hash512 = '9s3ioPgZMUzd5V/CJ9jX2uPSjMVWIioKitZtkcytSq1glPUXohgjYMmqz2o9wyMWLLb9jN/+2w/gOPVehf+1tg=='

  test('should parse valid metadata with option', { skip }, (t) => {
    const validMetadata = `sha256-${hash256} !@ sha384-${hash384} !@ sha512-${hash512} !@`
    const result = parseMetadata(validMetadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 },
      { alg: 'sha384', val: hash384 },
      { alg: 'sha512', val: hash512 }
    ])
  })

  test('should parse valid metadata with non ASCII chars option', { skip }, (t) => {
    const validMetadata = `sha256-${hash256} !© sha384-${hash384} !€ sha512-${hash512} !µ`
    const result = parseMetadata(validMetadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 },
      { alg: 'sha384', val: hash384 },
      { alg: 'sha512', val: hash512 }
    ])
  })

  test('should parse valid metadata without option', { skip }, (t) => {
    const validMetadata = `sha256-${hash256} sha384-${hash384} sha512-${hash512}`
    const result = parseMetadata(validMetadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 },
      { alg: 'sha384', val: hash384 },
      { alg: 'sha512', val: hash512 }
    ])
  })

  test('should split metadata on ASCII whitespace', { skip }, (t) => {
    const validMetadata = `\tsha256-${hash256}\nsha384-${hash384}\fsha512-${hash512}\r `
    const result = parseMetadata(validMetadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 },
      { alg: 'sha384', val: hash384 },
      { alg: 'sha512', val: hash512 }
    ])
  })

  test('should not set hash as undefined when invalid base64 chars are provided', { skip }, (t) => {
    const invalidHash384 = 'zifp5hE1Xl5LQQqQz[]Bq/iaq9Wb6jVb//T7EfTmbXD2aEP5c2ZdJr9YTDfcTE1ZH+'

    const validMetadata = `sha256-${hash256} sha384-${invalidHash384} sha512-${hash512}`
    const result = parseMetadata(validMetadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 },
      { alg: 'sha384', val: invalidHash384 },
      { alg: 'sha512', val: hash512 }
    ])
  })

  test('should ignore unknown algorithms sharing a valid algorithm prefix', { skip }, (t) => {
    const metadata = `sha512_256-${hash512} SHA512_256-${hash512} sha3840-${hash384} sha256v2-${hash256} sha256-${hash256}`
    const result = parseMetadata(metadata)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: hash256 }
    ])
  })

  test('should ignore expressions without a hyphen delimiter after the algorithm', { skip }, (t) => {
    const base64UrlHash256 = 'wFNeS-K3n_2TKRMFQ2v4iTFOSj-uwF7P_Lt98xrZ5Ro'
    const metadata = `sha256_${hash256} sha256X${base64UrlHash256} sha256:${hash256} sha256foo sha512bar`
    const result = parseMetadata(metadata)

    t.assert.deepEqual(result, [])
  })

  test('should preserve hyphens inside base64url digests', { skip }, (t) => {
    const base64UrlHash256 = 'wFNeS-K3n_2TKRMFQ2v4iTFOSj-uwF7P_Lt98xrZ5Ro'
    const result = parseMetadata(`sha256-${base64UrlHash256} sha256--`)

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: base64UrlHash256 },
      { alg: 'sha256', val: '-' }
    ])
  })

  test('should handle valid algorithm tokens with empty digests', { skip }, (t) => {
    const result = parseMetadata('sha256- sha256')

    t.assert.deepEqual(result, [
      { alg: 'sha256', val: '' },
      { alg: 'sha256', val: '' }
    ])
  })
})

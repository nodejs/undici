'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { revalidationTargetMatchesCacheKey } = require('../../lib/util/cache.js')

const makeKey = (path) => ({
  origin: 'https://trusted.example',
  path,
  method: 'GET',
  headers: {}
})

test('revalidationTargetMatchesCacheKey — empty history is always true', () => {
  assert.strictEqual(revalidationTargetMatchesCacheKey(makeKey('/api/resource'), []), true)
  assert.strictEqual(revalidationTargetMatchesCacheKey(makeKey('/api/resource'), undefined), true)
})

test('revalidationTargetMatchesCacheKey — same-origin redirect matches', () => {
  assert.strictEqual(
    revalidationTargetMatchesCacheKey(makeKey('/api/resource'), [
      new URL('https://trusted.example/api/resource')
    ]),
    true
  )
})

test('revalidationTargetMatchesCacheKey — cross-origin redirect does not match', () => {
  assert.strictEqual(
    revalidationTargetMatchesCacheKey(makeKey('/api/resource'), [
      new URL('https://attacker.example/api/resource')
    ]),
    false
  )
})

test('revalidationTargetMatchesCacheKey — double-slash path does not confuse origin', () => {
  // cacheKey.path = '//attacker.example/resource'
  // new URL('//attacker.example/resource', 'https://trusted.example') resolves
  // to https://attacker.example/resource — wrong origin. The fix applies the
  // same buildRequestUrl pattern from redirect-handler.js so cachedUrl stays
  // on trusted.example.
  assert.strictEqual(
    revalidationTargetMatchesCacheKey(makeKey('//attacker.example/resource'), [
      new URL('https://attacker.example/resource')
    ]),
    false,
    'double-slash path must not match a cross-origin redirect target'
  )
})

test('revalidationTargetMatchesCacheKey — double-slash path matches same-origin redirect', () => {
  // A response that genuinely redirected to trusted.example//attacker.example/resource
  // (as a path, not a host override) should still match.
  assert.strictEqual(
    revalidationTargetMatchesCacheKey(makeKey('//attacker.example/resource'), [
      new URL('https://trusted.example//attacker.example/resource')
    ]),
    true
  )
})

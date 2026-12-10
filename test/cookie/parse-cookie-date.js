'use strict'

const { test, describe } = require('node:test')
const { strictEqual } = require('node:assert')

const { parseCookieDate } = require('../../lib/web/cookies/util')
const { parseSetCookie } = require('../../lib/web/cookies/parse')

describe('parseCookieDate', () => {
  test('parses an IMF-fixdate', () => {
    strictEqual(
      parseCookieDate('Wed, 09 Jun 2021 10:18:14 GMT').toISOString(),
      '2021-06-09T10:18:14.000Z'
    )
  })

  test('reads a date without a zone as UTC and ignores a numeric offset', () => {
    strictEqual(
      parseCookieDate('Wed, 09 Jun 2021 10:18:14').toISOString(),
      '2021-06-09T10:18:14.000Z'
    )
    strictEqual(
      parseCookieDate('Wed, 09 Jun 2021 10:18:14 +0800').toISOString(),
      '2021-06-09T10:18:14.000Z'
    )
  })

  test('reads a two-digit year the way RFC 6265 does', () => {
    strictEqual(
      parseCookieDate('Thu, 01 Jan 60 00:00:00 GMT').toISOString(),
      '2060-01-01T00:00:00.000Z'
    )
    strictEqual(
      parseCookieDate('Thu, 01 Jan 70 00:00:00 GMT').toISOString(),
      '1970-01-01T00:00:00.000Z'
    )
  })

  test('rejects values that are not a cookie-date', () => {
    for (const dateString of [
      '1',
      'Jun 9 2021',
      '2021-06-09T10:18:14Z',
      '01 Jan 1600 00:00:00 GMT',
      'Wed, 32 Jun 2021 10:18:14 GMT',
      'Wed, 09 Jun 2021 24:18:14 GMT'
    ]) {
      strictEqual(parseCookieDate(dateString), null, dateString)
    }
  })
})

describe('parseSetCookie with an Expires attribute', () => {
  test('keeps an expiry time a cookie-date can express', () => {
    const cookie = parseSetCookie('a=b; Expires=Wed, 09 Jun 2021 10:18:14 +0800')

    strictEqual(cookie.expires.toISOString(), '2021-06-09T10:18:14.000Z')
  })

  test('ignores an Expires attribute that is not a cookie-date', () => {
    for (const attributeValue of ['1', 'Jun 9 2021', '2021-06-09T10:18:14Z']) {
      const cookie = parseSetCookie(`a=b; Expires=${attributeValue}`)

      strictEqual(cookie.expires, undefined, attributeValue)
    }
  })
})

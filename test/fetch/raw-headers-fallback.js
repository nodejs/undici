'use strict'

const { test } = require('node:test')
const { strictEqual } = require('node:assert')
const { fetch } = require('../..')

test('fetch falls back to parsed headers when controller omits rawHeaders', async () => {
  const customDispatcher = {
    dispatch (_opts, handler) {
      const controller = {
        resume () {},
        pause () {},
        abort () {},
        paused: false,
        aborted: false,
        reason: null
      }
      handler.onRequestStart?.(controller, {})
      handler.onResponseStart?.(controller, 200, {
        'Content-Type': 'text/plain',
        'X-Multi': ['a', undefined, 'b'],
        'X-Undefined': undefined
      }, 'OK')
      handler.onResponseData?.(controller, Buffer.from('hello'))
      handler.onResponseEnd?.(controller, {})
      return true
    }
  }

  const res = await fetch('http://localhost/', { dispatcher: customDispatcher })
  strictEqual(res.status, 200)
  strictEqual(res.headers.get('content-type'), 'text/plain')
  strictEqual(res.headers.get('x-multi'), 'a, b')
  strictEqual(res.headers.has('x-undefined'), false)
  strictEqual(await res.text(), 'hello')
})

test('fetch ignores undefined Location header in parsed-header fallback', async () => {
  const customDispatcher = {
    dispatch (_opts, handler) {
      const controller = {
        resume () {},
        pause () {},
        abort () {},
        paused: false,
        aborted: false,
        reason: null
      }
      handler.onRequestStart?.(controller, {})
      handler.onResponseStart?.(controller, 302, {
        Location: undefined
      }, 'Found')
      handler.onResponseEnd?.(controller, {})
      return true
    }
  }

  const res = await fetch('http://localhost/a/b', { dispatcher: customDispatcher })
  strictEqual(res.status, 302)
  strictEqual(res.headers.has('location'), false)
})

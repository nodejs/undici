'use strict'

/* global jest, describe, it, beforeEach, afterEach, expect */

const { Request } = require('../..')

function microtaskGuard (turns, message) {
  return new Promise((resolve, reject) => {
    let remaining = turns
    const step = () => {
      if (remaining-- === 0) {
        reject(new Error(message))
        return
      }
      Promise.resolve().then(step)
    }
    step()
  })
}

describe('Body mixin under fake timers (issue #1251)', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('resolves Request.text() for a string body', async () => {
    const req = new Request('http://example.com', { method: 'POST', body: 'some message' })

    const text = await Promise.race([
      req.text(),
      microtaskGuard(200, 'Request.text() did not settle under fake timers')
    ])

    expect(text).toBe('some message')
  })
})

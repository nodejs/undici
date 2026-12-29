'use strict'

const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { setImmediate } = require('node:timers/promises')
const { test } = require('node:test')

const { fetch, Request } = require('../..')
const { closeServerAsPromise } = require('../utils/node-http')

/**
 * @param {string} url
 * @param {AbortSignal} signal
 * @param {'constructor' | 'clone' | 'mixed'} operation
 */
function createRequest (url, signal, operation) {
  let request = new Request(url, { signal })

  for (let i = 0; i < 3; i++) {
    request = operation === 'constructor' || (operation === 'mixed' && i % 2 === 0)
      ? new Request(request)
      : request.clone()
  }

  return request
}

async function collectGarbage () {
  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc()
  }
}

test('fetch follows copied request signals after garbage collection', {
  skip: typeof global.gc !== 'function',
  timeout: 30000
}, async (t) => {
  for (const operation of ['constructor', 'clone', 'mixed']) {
    for (const phase of ['headers', 'body']) {
      await t.test(`${operation}: ${phase}`, async (t) => {
        const server = createServer((request, response) => {
          if (phase === 'body') response.write('chunk')
        })
        t.after(() => {
          server.closeAllConnections()
          return closeServerAsPromise(server)()
        })
        await once(server.listen(0), 'listening')

        const controller = new AbortController()
        const url = `http://localhost:${server.address().port}`
        const received = once(server, 'request')
        const response = fetch(createRequest(url, controller.signal, operation))
        let pending

        if (phase === 'body') {
          const reader = (await response).body.getReader()
          await reader.read()
          pending = reader.read()
        } else {
          await received
          pending = response
        }

        const reason = new Error('cancel request')
        const rejection = assert.rejects(pending, reason)

        await collectGarbage()
        controller.abort(reason)

        await rejection
      })
    }
  }
})

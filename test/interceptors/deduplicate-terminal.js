'use strict'

const { test } = require('node:test')
const v8 = require('node:v8')
const vm = require('node:vm')
const DeduplicationHandler = require('../../lib/handler/deduplication-handler')
const RetryHandler = require('../../lib/handler/retry-handler')
const deduplicate = require('../../lib/interceptor/deduplicate')

for (const errorCallbackThrows of [false, true]) {
  test(`completion failures notify each handler and clean up (error callback throws: ${errorCallbackThrows})`, t => {
    const events = []
    const endError = new Error('completion failed')
    const callbackError = new Error('error callback failed')
    const controller = { aborted: false }
    const trailers = { checksum: 'value' }
    let primaryController
    const handler = new DeduplicationHandler({
      onRequestStart (controller) { primaryController = controller },
      onResponseEnd (receivedController, receivedTrailers) {
        events.push(['primary end', receivedController, receivedTrailers])
        throw endError
      },
      onResponseError (receivedController, err) {
        events.push(['primary error', receivedController, err])
        if (errorCallbackThrows) {
          throw callbackError
        }
      }
    }, () => events.push(['cleanup']))

    let waitingController
    handler.addWaitingHandler({
      onRequestStart (controller) {
        waitingController = controller
      },
      onResponseEnd (controller, receivedTrailers) {
        events.push(['waiting end', controller, receivedTrailers])
        throw endError
      },
      onResponseError (controller, err) {
        events.push(['waiting error', controller, err, controller.aborted])
        throw callbackError
      }
    })
    handler.addWaitingHandler({
      onResponseEnd (_controller, receivedTrailers) {
        events.push(['other end', receivedTrailers])
      }
    })
    handler.onRequestStart(controller, null)

    if (errorCallbackThrows) {
      t.assert.throws(() => handler.onResponseEnd(controller, trailers), err => err === callbackError)
    } else {
      handler.onResponseEnd(controller, trailers)
    }

    // Late transport notifications must neither repeat cleanup nor redeliver
    // terminal callbacks after a downstream callback has thrown.
    handler.onResponseError(controller, callbackError)
    handler.onResponseEnd(controller, trailers)
    t.assert.strictEqual(handler.addWaitingHandler({}), false)
    t.assert.deepStrictEqual(events, [
      ['cleanup'],
      ['primary end', primaryController, trailers],
      ['primary error', primaryController, endError],
      ['waiting end', waitingController, trailers],
      ['waiting error', waitingController, endError, false],
      ['other end', trailers]
    ])
  })
}

test('a paused waiting handler receives completion errors without being aborted', t => {
  const events = []
  const endError = new Error('completion failed')
  const trailers = { checksum: 'value' }
  const handler = new DeduplicationHandler({
    onResponseEnd () {
      events.push(['primary end'])
    }
  }, () => events.push(['cleanup']))

  let waitingController
  handler.addWaitingHandler({
    onRequestStart (controller) {
      waitingController = controller
      controller.pause()
    },
    onResponseData (_controller, chunk) {
      events.push(['data', chunk.toString()])
    },
    onResponseEnd (controller, receivedTrailers) {
      events.push(['waiting end', receivedTrailers])
      // Reentrant resume must not deliver the stored trailers twice.
      controller.resume()
      throw endError
    },
    onResponseError (controller, err) {
      events.push(['waiting error', err, controller.aborted])
    }
  })

  handler.onRequestStart({}, null)
  handler.onResponseData({}, Buffer.from('body'))
  handler.onResponseEnd({}, trailers)
  t.assert.deepStrictEqual(events, [['cleanup'], ['primary end']])

  waitingController.resume()
  waitingController.resume()
  t.assert.deepStrictEqual(events, [
    ['cleanup'],
    ['primary end'],
    ['data', 'body'],
    ['waiting end', trailers],
    ['waiting error', endError, false]
  ])
})

test('a paused waiting handler defers completion even without buffered data', t => {
  const events = []
  const trailers = { checksum: 'value' }
  const handler = new DeduplicationHandler({}, () => events.push('cleanup'))
  let waitingController
  handler.addWaitingHandler({
    onRequestStart (controller) {
      waitingController = controller
      controller.pause()
    },
    onResponseEnd (controller, receivedTrailers) {
      events.push(receivedTrailers)
      controller.resume()
    }
  })

  handler.onRequestStart({}, null)
  handler.onResponseEnd({}, trailers)
  t.assert.deepStrictEqual(events, ['cleanup'])

  waitingController.resume()
  waitingController.resume()
  t.assert.deepStrictEqual(events, ['cleanup', trailers])
})

test('a throwing primary error callback does not prevent cleanup or waiting errors', t => {
  const events = []
  const responseError = new Error('response failed')
  const callbackError = new Error('error callback failed')
  const handler = new DeduplicationHandler({
    onResponseError (_controller, err) {
      events.push(['primary error', err])
      throw callbackError
    }
  }, () => events.push(['cleanup']))

  handler.addWaitingHandler({
    onResponseError (_controller, err) {
      events.push(['waiting error', err])
      throw callbackError
    }
  })
  handler.addWaitingHandler({
    onResponseError (_controller, err) {
      events.push(['other error', err])
    }
  })

  t.assert.throws(() => handler.onResponseError({}, responseError), err => err === callbackError)
  handler.onResponseError({}, responseError)
  handler.onResponseEnd({}, {})
  t.assert.strictEqual(handler.addWaitingHandler({}), false)
  t.assert.deepStrictEqual(events, [
    ['cleanup'],
    ['primary error', responseError],
    ['waiting error', responseError],
    ['other error', responseError]
  ])
})

for (const terminalEvent of ['end', 'error', 'completion failure']) {
  test(`removes the pending entry before redispatch from ${terminalEvent}`, t => {
    const dispatched = []
    const completed = []
    const opts = { origin: 'http://example.test', method: 'GET', path: '/' }
    const dispatch = deduplicate()((_opts, handler) => {
      dispatched.push(handler)
      return true
    })
    const responseError = new Error('response failed')

    function redispatch () {
      dispatch(opts, {
        onResponseEnd () { completed.push('primary') }
      })
      dispatch(opts, {
        onResponseEnd () { completed.push('waiting') }
      })
    }

    dispatch(opts, {
      onResponseEnd () {
        if (terminalEvent === 'completion failure') {
          throw responseError
        }
        redispatch()
      },
      onResponseError () {
        redispatch()
      }
    })
    t.assert.strictEqual(dispatched.length, 1)

    if (terminalEvent === 'error') {
      dispatched[0].onResponseError({}, responseError)
    } else {
      dispatched[0].onResponseEnd({}, {})
    }

    // Both new callers must share a fresh pending entry, not bypass a stale,
    // completed entry. Finishing the old request must not remove the new one.
    t.assert.strictEqual(dispatched.length, 2)
    dispatch(opts, {
      onResponseEnd () { completed.push('late waiting') }
    })
    t.assert.strictEqual(dispatched.length, 2)
    dispatched[1].onResponseEnd({}, {})
    t.assert.deepStrictEqual(completed, ['primary', 'waiting', 'late waiting'])

    dispatch(opts, {})
    t.assert.strictEqual(dispatched.length, 3)
    dispatched[2].onResponseEnd({}, {})
  })
}

test('detaching the primary does not resume a pause owned by another interceptor', async t => {
  let primary
  let resumes = 0
  const transport = {
    paused: true,
    resume () { resumes++; this.paused = false },
    abort () {}
  }
  const handler = new DeduplicationHandler({ onRequestStart (controller) { primary = controller } }, () => {})
  handler.addWaitingHandler({})
  handler.onRequestStart(transport, null)
  primary.abort(new Error('detached'))
  await new Promise(resolve => queueMicrotask(resolve))
  t.assert.strictEqual(resumes, 0)
  t.assert.strictEqual(transport.paused, true)
})

test('primary detachment resumes only its own pause on the same controller', async t => {
  let primary
  let resumes = 0
  const transport = {
    paused: false,
    pause () { this.paused = true },
    resume () { resumes++; this.paused = false },
    abort () {}
  }
  const handler = new DeduplicationHandler({ onRequestStart (controller) { primary = controller } }, () => {})
  handler.addWaitingHandler({})
  handler.onRequestStart(transport, null)
  primary.pause()
  primary.abort(new Error('detached'))
  await new Promise(resolve => queueMicrotask(resolve))
  t.assert.strictEqual(resumes, 1)
})

test('primary detachment does not resume a replacement controller', async t => {
  let primary
  let replacementResumes = 0
  const original = { paused: false, pause () { this.paused = true }, resume () {}, abort () {} }
  const replacement = { paused: true, resume () { replacementResumes++ }, abort () {} }
  const handler = new DeduplicationHandler({ onRequestStart (controller) { primary = controller } }, () => {})
  handler.addWaitingHandler({})
  handler.onRequestStart(original, null)
  primary.pause()
  handler.onRequestStart(replacement, null)
  primary.abort(new Error('detached'))
  await new Promise(resolve => queueMicrotask(resolve))
  t.assert.strictEqual(replacementResumes, 0)
})

test('retry proxy releases a primary pause after retargeting', async t => {
  let primary
  const makeTransport = () => ({
    paused: false,
    pause () { this.paused = true },
    resume () { this.paused = false },
    abort () {}
  })
  const first = makeTransport()
  const second = makeTransport()
  const handler = new DeduplicationHandler({ onRequestStart (controller) { primary = controller } }, () => {})
  handler.addWaitingHandler({})
  const retry = new RetryHandler({ method: 'GET' }, { dispatch () {}, handler })
  retry.onRequestStart(first, {})
  primary.pause()
  t.assert.strictEqual(first.paused, true)
  // Once headers have been delivered, a retry retargets the same proxy without
  // forwarding another onRequestStart to the downstream handler.
  retry.headersSent = true
  retry.onRequestStart(second, {})
  t.assert.strictEqual(second.paused, true)
  primary.abort(new Error('detached'))
  await new Promise(resolve => queueMicrotask(resolve))
  t.assert.strictEqual(second.paused, false)
})

test('primary pause during a retry hold does not carry over to the next attempt', async t => {
  let primary
  const makeTransport = () => ({
    paused: false,
    pause () { this.paused = true },
    resume () { this.paused = false },
    abort () {}
  })
  const first = makeTransport()
  const second = makeTransport()
  const handler = new DeduplicationHandler({ onRequestStart (controller) { primary = controller } }, () => {})
  handler.addWaitingHandler({})
  const retry = new RetryHandler({ method: 'GET' }, { dispatch () {}, handler })
  retry.onRequestStart(first, {})
  // The retry policy holds the transport while it decides.
  first.pause()
  primary.pause()
  primary.abort(new Error('detached'))
  await new Promise(resolve => queueMicrotask(resolve))
  retry.headersSent = true
  retry.onRequestStart(second, {})
  t.assert.strictEqual(second.paused, false)
})

for (const joined of ['before', 'after']) {
  test(`a waiter that ends and then throws gets one terminal callback when it joins ${joined} the request starts`, t => {
    const events = []
    const handler = new DeduplicationHandler({}, () => {})
    const waiter = {
      onRequestStart () {
        handler.onResponseStart({}, 200, {}, 'OK')
        handler.onResponseEnd({}, {})
        throw new Error('waiter failed')
      },
      onResponseEnd () { events.push('end') },
      onResponseError () { events.push('error') }
    }
    if (joined === 'before') handler.addWaitingHandler(waiter)
    handler.onRequestStart({ abort () {} }, {})
    if (joined === 'after') handler.addWaitingHandler(waiter)
    t.assert.deepStrictEqual(events, ['end'])
  })
}

test('releases a waiter that aborts while the request is queued', async t => {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc')
  const handler = new DeduplicationHandler({}, () => {})
  const ref = (() => {
    let cancel
    const waiter = {}
    handler.addWaitingHandler(waiter, abort => { cancel = abort })
    cancel(new Error('cancelled'))
    return new WeakRef(waiter)
  })()
  await new Promise(resolve => setImmediate(resolve))
  gc()
  t.assert.strictEqual(ref.deref(), undefined)
})

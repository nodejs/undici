'use strict'
const EventEmitter = require('node:events')
const { InvalidArgumentError } = require('../core/errors')
const { kOriginless, kUrl, kInterceptorKind } = require('../core/symbols')
const diagnosticsChannel = require('../core/diagnostics')

const interceptorStart = diagnosticsChannel.channels.interceptorStart
const interceptorEnd = diagnosticsChannel.channels.interceptorEnd
const interceptorError = diagnosticsChannel.channels.interceptorError

function hasAnyInterceptorSubscriber () {
  return (
    interceptorStart.hasSubscribers ||
    interceptorEnd.hasSubscribers ||
    interceptorError.hasSubscribers
  )
}

// Serializable request id for a single interceptor hop. APM / tracing libs
// persist these; `${pid}-${counter.toString(36)}` is unique per Node process
// and each restart gets a fresh pid. The counter wraps at 2^31 - 1 to stay
// in V8 Smi territory (ref: fastify/lib/req-id-gen-factory.js).
const maxInt = 2147483647
let interceptorRequestCounter = 0
function nextInterceptorRequestId () {
  interceptorRequestCounter = (interceptorRequestCounter + 1) & maxInt
  return `${process.pid}-${interceptorRequestCounter.toString(36)}`
}

// Wrap the handler so we observe this interceptor's own view of
// onResponseEnd / onResponseError. All other handler methods are forwarded
// to the real target; `this` stays the target so handler classes that use
// private fields (e.g. the fetch internal handler, RetryHandler's `#target`
// / `#paused` / `#queuedCancel` state) keep working.
class InterceptorDiagnosticHandler {
  constructor (target, publishEnd, publishError) {
    this.target = target
    this.publishEnd = publishEnd
    this.publishError = publishError
  }

  onRequestStart (controller, context) {
    return this.target.onRequestStart?.(controller, context)
  }

  onRequestUpgrade (controller, statusCode, headers, socket) {
    return this.target.onRequestUpgrade?.(controller, statusCode, headers, socket)
  }

  onResponseStart (controller, statusCode, headers, statusMessage) {
    return this.target.onResponseStart?.(controller, statusCode, headers, statusMessage)
  }

  onResponseStarted () {
    return this.target.onResponseStarted?.()
  }

  onResponseData (controller, chunk) {
    return this.target.onResponseData?.(controller, chunk)
  }

  onResponseEnd (controller, trailers) {
    // Publish end AFTER the inner handler completes so the reported
    // duration includes the handler's own onResponseEnd work
    // (body-buffering, trailer parsing, user callbacks).
    try {
      if (this.target.onResponseEnd != null) {
        return this.target.onResponseEnd(controller, trailers)
      }
    } finally {
      this.publishEnd()
    }
  }

  onResponseError (controller, err) {
    this.publishError(err)
    return this.target.onResponseError?.(controller, err)
  }

  onBodySent (chunk) {
    return this.target.onBodySent?.(chunk)
  }

  onRequestSent () {
    return this.target.onRequestSent?.()
  }
}

function instrumentDispatchForInterceptor (dispatch, interceptorName) {
  return function instrumentedDispatch (opts, handler) {
    // Fast path: if nobody is listening, skip all wrapping. Mirrors the
    // zero-subscriber shape used by lib/interceptor/deduplicate.js:103.
    if (!hasAnyInterceptorSubscriber()) {
      return dispatch(opts, handler)
    }

    const requestId = nextInterceptorRequestId()
    const startTime = performance.now()
    const method = opts != null ? opts.method : undefined
    const origin = opts != null ? opts.origin : undefined
    const path = opts != null ? opts.path : undefined

    if (interceptorStart.hasSubscribers) {
      const payload = Object.create(null)
      payload.interceptor = interceptorName
      payload.requestId = requestId
      payload.method = method
      payload.origin = origin
      payload.path = path
      payload.startTime = startTime
      interceptorStart.publish(payload)
    }

    const publishEnd = () => {
      if (interceptorEnd.hasSubscribers) {
        const payload = Object.create(null)
        payload.interceptor = interceptorName
        payload.requestId = requestId
        payload.method = method
        payload.origin = origin
        payload.path = path
        payload.duration = performance.now() - startTime
        interceptorEnd.publish(payload)
      }
    }

    const publishError = (err) => {
      if (interceptorError.hasSubscribers) {
        const payload = Object.create(null)
        payload.interceptor = interceptorName
        payload.requestId = requestId
        payload.method = method
        payload.origin = origin
        payload.path = path
        payload.duration = performance.now() - startTime
        payload.error = err
        interceptorError.publish(payload)
      }
    }

    const diagnosticHandler = new InterceptorDiagnosticHandler(
      handler, publishEnd, publishError
    )

    try {
      return dispatch(opts, diagnosticHandler)
    } catch (err) {
      // Interceptor threw synchronously before reaching the handler.
      publishError(err)
      throw err
    }
  }
}

class Dispatcher extends EventEmitter {
  dispatch () {
    throw new Error('not implemented')
  }

  close () {
    throw new Error('not implemented')
  }

  destroy () {
    throw new Error('not implemented')
  }

  compose (...args) {
    // So we handle [interceptor1, interceptor2] or interceptor1, interceptor2, ...
    const interceptors = Array.isArray(args[0]) ? args[0] : args
    // null disables origin-dependent interceptors; undefined uses opts.origin.
    const interceptorOrigin = this[kOriginless] === true
      ? null
      : this[kUrl]?.origin
    let dispatch = this.dispatch.bind(this)

    const orderSensitiveKinds = []

    for (const interceptor of interceptors) {
      if (interceptor == null) {
        continue
      }

      if (typeof interceptor !== 'function') {
        throw new TypeError(`invalid interceptor, expected function received ${typeof interceptor}`)
      }

      if (interceptor[kInterceptorKind] != null) {
        orderSensitiveKinds.push(interceptor[kInterceptorKind])
      }

      dispatch = interceptor(dispatch, interceptorOrigin)

      if (dispatch == null || typeof dispatch !== 'function' || dispatch.length !== 2) {
        throw new TypeError('invalid interceptor')
      }

      // Wrap each interceptor's returned dispatch to publish per-hop
      // enter / exit / error events on the diagnostics channel. Zero-cost
      // when no subscriber is attached.
      dispatch = instrumentDispatchForInterceptor(
        dispatch,
        interceptor[kInterceptorKind] ?? (interceptor.name || 'anonymous')
      )
    }

    // Several shipped interceptors are order-sensitive: they cooperate through
    // the redirect history threaded on the request context, and the cache
    // handler only receives it when the redirect interceptor is composed before
    // the cache interceptor. Composing `cache` before `redirect` silently
    // disables the cache's redirect-origin guards (cross-origin cache
    // poisoning, credential-bearing redirect replay), so fail fast instead of
    // storing an attacker-controlled or cross-principal response under a key
    // the application trusts.
    const cacheIndex = orderSensitiveKinds.indexOf('cache')
    const redirectIndex = orderSensitiveKinds.indexOf('redirect')
    if (cacheIndex !== -1 && redirectIndex !== -1 && cacheIndex < redirectIndex) {
      throw new InvalidArgumentError('the cache interceptor must be composed after the redirect interceptor; composing the cache before the redirect disables the cache\'s cross-origin and credential redirect guards (GHSA-75VM-9G8F-99J4, GHSA-MQG3-3V4R-CM32, GHSA-4W7W-5XRC-9H26, GHSA-7XG3-FPHP-28HG)')
    }

    const originalDispatch = dispatch
    const self = this
    dispatch = function (opts, handler) {
      if (opts && typeof opts === 'object' && !opts.origin && self[kUrl]) {
        opts = Object.assign({}, opts, { origin: self[kUrl].origin })
      }
      return originalDispatch(opts, handler)
    }

    return new Proxy(this, {
      get: (target, key) => key === 'dispatch' ? dispatch : target[key]
    })
  }
}

module.exports = Dispatcher

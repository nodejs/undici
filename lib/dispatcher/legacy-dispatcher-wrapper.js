'use strict'

const Dispatcher = require('./dispatcher')
const { InvalidArgumentError } = require('../core/errors')
const { parseHeaders } = require('../core/util')

const kResume = Symbol('resume')

class LegacyController {
  #paused = false
  #reason = null
  #aborted = false
  #abort

  [kResume] = null

  rawHeaders = null
  rawTrailers = null

  constructor (abort) {
    this.#abort = abort
  }

  pause () {
    this.#paused = true
  }

  resume () {
    if (this.#paused) {
      this.#paused = false
      this[kResume]?.()
    }
  }

  abort (reason) {
    if (!this.#aborted) {
      this.#aborted = true
      this.#reason = reason
      this.#abort?.(reason)
    }
  }

  get aborted () {
    return this.#aborted
  }

  get reason () {
    return this.#reason
  }

  get paused () {
    return this.#paused
  }
}

// Presents the legacy (v1) handler interface to an older dispatcher and
// forwards every event to a handler written against the current API.
class CurrentHandlerWrapper {
  #handler
  #controller = null

  constructor (handler) {
    this.#handler = handler
  }

  onConnect (abort, context) {
    this.#controller = new LegacyController(abort)
    this.#handler.onRequestStart?.(this.#controller, context)
  }

  onUpgrade (statusCode, rawHeaders, socket) {
    this.#controller ??= new LegacyController()
    this.#controller.rawHeaders = rawHeaders
    this.#handler.onRequestUpgrade?.(this.#controller, statusCode, parseHeaders(rawHeaders), socket)
  }

  onHeaders (statusCode, rawHeaders, resume, statusMessage) {
    this.#controller ??= new LegacyController()
    this.#controller[kResume] = resume
    this.#controller.rawHeaders = rawHeaders
    this.#handler.onResponseStart?.(this.#controller, statusCode, parseHeaders(rawHeaders), statusMessage)
    return !this.#controller.paused
  }

  onData (chunk) {
    this.#handler.onResponseData?.(this.#controller, chunk)
    return !this.#controller.paused
  }

  onComplete (rawTrailers) {
    this.#controller ??= new LegacyController()
    this.#controller.rawTrailers = rawTrailers
    this.#handler.onResponseEnd?.(this.#controller, parseHeaders(rawTrailers ?? []))
  }

  onError (err) {
    if (!this.#handler.onResponseError) {
      throw err
    }

    // Older dispatchers can fail a request before it was ever started.
    this.#controller ??= new LegacyController()
    this.#handler.onResponseError(this.#controller, err)
  }

  onBodySent (chunk) {
    this.#handler.onBodySent?.(chunk)
  }

  onRequestSent () {
    this.#handler.onRequestSent?.()
  }

  onResponseStarted () {
    this.#handler.onResponseStarted?.()
  }
}

/**
 * The counterpart of Dispatcher1Wrapper: it wraps a dispatcher that only
 * understands the legacy (v1) handler interface, such as one created by
 * undici v6 or by the undici bundled in Node.js 22, so that it can be used
 * with the current handler API.
 */
class LegacyDispatcherWrapper extends Dispatcher {
  #dispatcher

  constructor (dispatcher) {
    super()

    if (!dispatcher || typeof dispatcher.dispatch !== 'function') {
      throw new InvalidArgumentError('Argument dispatcher must implement dispatch')
    }

    this.#dispatcher = dispatcher
  }

  /**
   * Returns the legacy dispatcher wrapped by `dispatcher`, or undefined when
   * it is not a LegacyDispatcherWrapper.
   */
  static unwrap (dispatcher) {
    return dispatcher != null && typeof dispatcher === 'object' && #dispatcher in dispatcher
      ? dispatcher.#dispatcher
      : undefined
  }

  static wrapHandler (handler) {
    if (!handler || typeof handler !== 'object') {
      throw new InvalidArgumentError('handler must be an object')
    }

    if (typeof handler.onRequestStart !== 'function' && typeof handler.onConnect === 'function') {
      return handler
    }

    return new CurrentHandlerWrapper(handler)
  }

  dispatch (opts, handler) {
    return this.#dispatcher.dispatch(opts, LegacyDispatcherWrapper.wrapHandler(handler))
  }

  get webSocketOptions () {
    return this.#dispatcher.webSocketOptions
  }

  get eventSourceOptions () {
    return this.#dispatcher.eventSourceOptions
  }

  close (...args) {
    return this.#dispatcher.close(...args)
  }

  destroy (...args) {
    return this.#dispatcher.destroy(...args)
  }
}

module.exports = LegacyDispatcherWrapper

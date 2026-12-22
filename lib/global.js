'use strict'

// We include a version number for the Dispatcher API. In case of breaking changes,
// this version number must be increased to avoid conflicts.
const globalDispatcher = Symbol.for('undici.globalDispatcher.2')
const legacyGlobalDispatcher = Symbol.for('undici.globalDispatcher.1')
const { InvalidArgumentError } = require('./core/errors')
const Agent = require('./dispatcher/agent')
const Dispatcher1Wrapper = require('./dispatcher/dispatcher1-wrapper')
const LegacyDispatcherWrapper = require('./dispatcher/legacy-dispatcher-wrapper')

// Fallback storage for when globalThis is not extensible (e.g. frozen)
let fallbackDispatcher

// The values this module last saw in the two global slots. They are used to
// notice when an older undici replaces the legacy dispatcher on its own.
let knownDispatcher
let knownLegacyDispatcher

if (getGlobalDispatcher() === undefined) {
  const legacyDispatcher = globalThis[legacyGlobalDispatcher]

  if (isDispatcher(legacyDispatcher)) {
    // An older undici (such as undici v6, or the one bundled in Node.js 22)
    // already configured a global dispatcher. Keep using it, so that the whole
    // process shares a single global dispatcher and its configuration.
    adoptLegacyGlobalDispatcher(legacyDispatcher)
  } else {
    setGlobalDispatcher(new Agent())
  }
} else {
  knownDispatcher = globalThis[globalDispatcher]
  knownLegacyDispatcher = globalThis[legacyGlobalDispatcher]
}

function isDispatcher (value) {
  return value != null && typeof value.dispatch === 'function'
}

// Returns false when globalThis is not extensible and the dispatcher went to fallback storage.
function defineGlobalDispatcher (agent) {
  try {
    Object.defineProperty(globalThis, globalDispatcher, {
      value: agent,
      writable: true,
      enumerable: false,
      configurable: false
    })
  } catch (err) {
    // globalThis is not extensible (e.g. Object.freeze(globalThis))
    // Use fallback storage instead
    if (err instanceof TypeError) {
      fallbackDispatcher = agent
      return false
    }
    throw err
  }

  knownDispatcher = agent
  return true
}

function adoptLegacyGlobalDispatcher (legacyDispatcher) {
  defineGlobalDispatcher(new LegacyDispatcherWrapper(legacyDispatcher))
  knownLegacyDispatcher = legacyDispatcher
}

function setGlobalDispatcher (agent) {
  if (!agent || typeof agent.dispatch !== 'function') {
    throw new InvalidArgumentError('Argument agent must implement Agent')
  }

  if (!defineGlobalDispatcher(agent)) {
    return
  }

  try {
    // A dispatcher adopted from the legacy slot goes back there unwrapped.
    const legacyAgent = LegacyDispatcherWrapper.unwrap(agent) ??
      (agent instanceof Dispatcher1Wrapper ? agent : new Dispatcher1Wrapper(agent))

    Object.defineProperty(globalThis, legacyGlobalDispatcher, {
      value: legacyAgent,
      writable: true,
      enumerable: false,
      configurable: false
    })

    knownLegacyDispatcher = legacyAgent
  } catch (err) {
    // globalThis is not extensible; fallback storage is already set
    if (!(err instanceof TypeError)) {
      throw err
    }
  }
}

function getGlobalDispatcher () {
  const dispatcher = globalThis[globalDispatcher]

  if (dispatcher === undefined) {
    return fallbackDispatcher
  }

  const legacyDispatcher = globalThis[legacyGlobalDispatcher]

  if (dispatcher !== knownDispatcher) {
    // Another copy of undici that knows about both slots set the dispatcher.
    knownDispatcher = dispatcher
    knownLegacyDispatcher = legacyDispatcher
  } else if (legacyDispatcher !== knownLegacyDispatcher) {
    // Only the legacy slot changed. Older undici versions install a default
    // dispatcher only when that slot is empty, so this is an explicit
    // setGlobalDispatcher() call made through one of them: follow it.
    if (isDispatcher(legacyDispatcher)) {
      adoptLegacyGlobalDispatcher(legacyDispatcher)
      return knownDispatcher ?? fallbackDispatcher
    }
    knownLegacyDispatcher = legacyDispatcher
  }

  return dispatcher
}

// These are the globals that can be installed by undici.install().
// Not exported by index.js to avoid use outside of this module.
const installedExports = /** @type {const} */ (
  [
    'fetch',
    'Headers',
    'Response',
    'Request',
    'FormData',
    'WebSocket',
    'CloseEvent',
    'ErrorEvent',
    'MessageEvent',
    'EventSource'
  ]
)

module.exports = {
  setGlobalDispatcher,
  getGlobalDispatcher,
  installedExports
}

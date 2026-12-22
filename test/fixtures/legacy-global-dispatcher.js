'use strict'

// Exercises how undici treats a global dispatcher that an older undici
// (v6, or the one bundled in Node.js 22) stored in the legacy slot.
// Run with one of the scenario names below; prints a JSON result.

const http = require('node:http')
const { once } = require('node:events')

const legacySymbol = Symbol.for('undici.globalDispatcher.1')
const currentSymbol = Symbol.for('undici.globalDispatcher.2')

// A dispatcher that only accepts the legacy handler interface, like the
// dispatchers of undici v6. These modules do not load lib/global.js.
function createLegacyDispatcher () {
  const Agent = require('../../lib/dispatcher/agent')
  const Dispatcher1Wrapper = require('../../lib/dispatcher/dispatcher1-wrapper')
  const inner = new Dispatcher1Wrapper(new Agent())

  return {
    calls: 0,
    dispatch (opts, handler) {
      this.calls++
      if (typeof handler.onConnect !== 'function' || typeof handler.onRequestStart === 'function') {
        throw new Error('expected a legacy handler')
      }
      return inner.dispatch(opts, handler)
    },
    close () { return inner.close() },
    destroy () { return inner.destroy() }
  }
}

// The way undici v6 stores its global dispatcher.
function setLegacyGlobalDispatcher (dispatcher) {
  Object.defineProperty(globalThis, legacySymbol, {
    value: dispatcher,
    writable: true,
    enumerable: false,
    configurable: false
  })
}

function globalFetch (...args) {
  // eslint-disable-next-line no-restricted-globals
  return fetch(...args)
}

async function usedBy (legacy, fn) {
  const before = legacy.calls
  const body = await fn()
  return body === 'ok' && legacy.calls > before
}

const scenarios = {
  async 'set-before-import' (url) {
    const legacy = createLegacyDispatcher()
    setLegacyGlobalDispatcher(legacy)

    const undici = require('../..')

    return {
      keptLegacy: globalThis[legacySymbol] === legacy,
      undiciFetch: await usedBy(legacy, async () => (await undici.fetch(url)).text()),
      undiciRequest: await usedBy(legacy, async () => (await undici.request(url)).body.text()),
      undiciPost: await usedBy(legacy, async () => {
        const res = await undici.fetch(url, { method: 'POST', body: 'ok' })
        return res.text()
      }),
      globalFetch: await usedBy(legacy, async () => (await globalFetch(url)).text()),
      stillKeptLegacy: globalThis[legacySymbol] === legacy
    }
  },

  async 'set-after-import' (url) {
    const undici = require('../..')
    const initial = undici.getGlobalDispatcher()

    const legacy = createLegacyDispatcher()
    setLegacyGlobalDispatcher(legacy)

    return {
      followed: undici.getGlobalDispatcher() !== initial,
      undiciFetch: await usedBy(legacy, async () => (await undici.fetch(url)).text()),
      keptLegacy: globalThis[legacySymbol] === legacy
    }
  },

  async 'explicit-set-wins' (url) {
    const legacy = createLegacyDispatcher()
    setLegacyGlobalDispatcher(legacy)

    const undici = require('../..')
    const agent = new undici.Agent()
    undici.setGlobalDispatcher(agent)

    const before = legacy.calls
    const bodies = [
      await (await undici.fetch(url)).text(),
      await (await globalFetch(url)).text()
    ]

    return {
      current: undici.getGlobalDispatcher() === agent,
      legacyReplaced: globalThis[legacySymbol] !== legacy,
      bodies,
      legacyUnused: legacy.calls === before
    }
  },

  async restore (url) {
    const legacy = createLegacyDispatcher()
    setLegacyGlobalDispatcher(legacy)

    const undici = require('../..')
    const previous = undici.getGlobalDispatcher()

    undici.setGlobalDispatcher(new undici.Agent())
    undici.setGlobalDispatcher(previous)

    return {
      current: undici.getGlobalDispatcher() === previous,
      legacyRestored: globalThis[legacySymbol] === legacy,
      undiciFetch: await usedBy(legacy, async () => (await undici.fetch(url)).text()),
      globalFetch: await usedBy(legacy, async () => (await globalFetch(url)).text())
    }
  },

  async frozen (url) {
    const legacy = createLegacyDispatcher()
    setLegacyGlobalDispatcher(legacy)
    Object.freeze(globalThis)

    const undici = require('../..')

    return {
      keptLegacy: globalThis[legacySymbol] === legacy,
      currentSlotEmpty: globalThis[currentSymbol] === undefined,
      undiciFetch: await usedBy(legacy, async () => (await undici.fetch(url)).text())
    }
  },

  // Node.js global fetch installs the bundled undici's dispatcher first.
  async 'global-fetch-first' (url) {
    const first = await (await globalFetch(url)).text()
    const bundledLegacy = globalThis[legacySymbol]
    const bundledCurrent = globalThis[currentSymbol]

    const undici = require('../..')

    return {
      first,
      keptLegacy: globalThis[legacySymbol] === bundledLegacy,
      keptCurrent: bundledCurrent === undefined || globalThis[currentSymbol] === bundledCurrent,
      undiciFetch: await (await undici.fetch(url)).text(),
      undiciRequest: await (await undici.request(url)).body.text(),
      globalFetch: await (await globalFetch(url)).text()
    }
  }
}

async function main () {
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      req.pipe(res)
    } else {
      res.end('ok')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const result = await scenarios[process.argv[2]](`http://127.0.0.1:${server.address().port}/`)
  process.stdout.write(JSON.stringify(result))

  server.closeAllConnections()
  server.close()
}

main().catch((err) => {
  console.error(err?.cause?.stack || err?.stack || err)
  process.exitCode = 1
})

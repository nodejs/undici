'use strict'

// In case of breaking changes, increase the version
// number to avoid conflicts.
const globalOrigin = Symbol.for('undici.globalOrigin.1')

// Fallback storage for when globalThis is not extensible (e.g. frozen), as in
// lib/global.js. undefined is a valid origin, so track whether it is in use.
let fallbackOrigin
let useFallbackOrigin = false

function getGlobalOrigin () {
  return useFallbackOrigin ? fallbackOrigin : globalThis[globalOrigin]
}

function defineGlobalOrigin (value) {
  try {
    Object.defineProperty(globalThis, globalOrigin, {
      value,
      writable: true,
      enumerable: false,
      configurable: false
    })
  } catch (err) {
    if (!(err instanceof TypeError)) {
      throw err
    }
    fallbackOrigin = value
    useFallbackOrigin = true
    return
  }
  fallbackOrigin = undefined
  useFallbackOrigin = false
}

function setGlobalOrigin (newOrigin) {
  if (newOrigin === undefined) {
    defineGlobalOrigin(undefined)
    return
  }

  const parsedURL = new URL(newOrigin)

  if (parsedURL.protocol !== 'http:' && parsedURL.protocol !== 'https:') {
    throw new TypeError(`Only http & https urls are allowed, received ${parsedURL.protocol}`)
  }

  defineGlobalOrigin(parsedURL)
}

module.exports = {
  getGlobalOrigin,
  setGlobalOrigin
}

'use strict'

const { readFileSync, writeFileSync } = require('node:fs')

function writeWasmChunk (path, dest) {
  const base64 = readFileSync(path).toString('base64')
  writeFileSync(dest, `'use strict'

const { Buffer } = require('node:buffer')

const wasmBase64 = '${base64}'

let wasmBuffer

Object.defineProperty(module, 'exports', {
  get: () => {
    return wasmBuffer
      ? wasmBuffer
      : (wasmBuffer = Buffer.from(wasmBase64, 'base64'))
  }
})
`)
}

module.exports = writeWasmChunk

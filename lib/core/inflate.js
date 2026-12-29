'use strict'

const { Duplex } = require('node:stream')
const zlib = require('node:zlib')

// Some servers omit the zlib wrapper for `Content-Encoding: deflate` (RFC 9110 §8.4.1.2).
// Choose the decoder from the first non-empty chunk of this decoding stage.
class InflateStream extends Duplex {
  #options
  #inflate

  constructor (options) {
    super()
    this.#options = options
  }

  #getInflater (firstByte) {
    if (!this.#inflate) {
      // The low nibble of the zlib header is the compression method (8 for DEFLATE).
      // For empty input, let zlib apply the caller's `finishFlush` policy.
      const inflate = firstByte === undefined || (firstByte & 0x0F) === 0x08
        ? zlib.createInflate(this.#options)
        : zlib.createInflateRaw(this.#options)
      this.#inflate = inflate
      inflate.on('data', chunk => {
        if (!this.push(chunk)) {
          inflate.pause()
        }
      })
      // Only end the readable side once zlib has flushed and checked the trailer.
      inflate.on('end', () => this.push(null))
      inflate.on('error', err => this.destroy(err))
    }
    return this.#inflate
  }

  _read () {
    this.#inflate?.resume()
  }

  _write (chunk, encoding, callback) {
    if (chunk.length === 0) {
      callback()
      return
    }
    this.#getInflater(chunk[0]).write(chunk, encoding, callback)
  }

  _final (callback) {
    this.#getInflater().end(callback)
  }

  _destroy (err, callback) {
    this.#inflate?.destroy()
    callback(err)
  }
}

/** @param {zlib.ZlibOptions} [options] */
module.exports = function createInflate (options) {
  return new InflateStream(options)
}

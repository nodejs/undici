'use strict'
const buffer = require('node:buffer')
const { Transform } = require('node:stream')
const { isASCIINumber, isValidLastEventId } = require('./util')

/**
 * @type {number[]} BOM
 */
const BOM = [0xEF, 0xBB, 0xBF]
/**
 * @type {10} LF
 */
const LF = 0x0A
/**
 * @type {13} CR
 */
const CR = 0x0D
/**
 * @type {58} COLON
 */
const COLON = 0x3A
/**
 * @type {32} SPACE
 */
const SPACE = 0x20

const defaultMaxEventSize = buffer.kStringMaxLength

const EMPTY_BUFFER = Buffer.alloc(0)

// Each data field creates a string node, and each unconsumed input chunk keeps
// a Buffer wrapper. The absolute ceiling protects the large default byte limit.
const minParserItems = 1024
const maxParserItems = 131072
const bytesPerParserItem = 128

function isASCIINumberBytes (buffer, start, end) {
  if (start >= end) {
    return false
  }

  for (let i = start; i < end; i++) {
    const byte = buffer[i]
    if (byte < 0x30 || byte > 0x39) {
      return false
    }
  }

  return true
}

function isValidLastEventIdBytes (buffer, start, end) {
  if (end - start >= 16) {
    const idx = buffer.indexOf(0x00, start)
    return idx === -1 || idx >= end
  }

  for (let i = start; i < end; i++) {
    if (buffer[i] === 0x00) {
      return false
    }
  }

  return true
}

function createMaxEventSizeExceededError () {
  const error = new Error('EventSource message size exceeded')
  error.aborted = false
  return error
}

/**
 * @typedef {object} EventSourceStreamEvent
 * @type {object}
 * @property {string} [event] The event type.
 * @property {string} [data] The data of the message.
 * @property {string} [id] A unique ID for the event.
 * @property {string} [retry] The reconnection time, in milliseconds.
 */

/**
 * @typedef eventSourceSettings
 * @type {object}
 * @property {string} [lastEventId] The last event ID received from the server.
 * @property {string} [origin] The origin of the event source.
 * @property {number} [reconnectionTime] The reconnection time, in milliseconds.
 */

class EventSourceStream extends Transform {
  /**
   * @type {eventSourceSettings}
   */
  state

  /**
   * Leading byte-order-mark check.
   * @type {boolean}
   */
  checkBOM = true

  /**
   * @type {boolean}
   */
  crlfCheck = false

  /**
   * @type {boolean}
   */
  eventEndCheck = false

  /**
   * @type {Buffer[]}
   */
  chunks = []

  chunkIndex = 0
  pos = 0
  lineChunkIndex = 0
  linePos = 0
  lineLength = 0
  eventSize = 0
  eventFieldSizes = { data: 0, event: 0, id: 0, retry: 0 }
  dataLineCount = 0
  maxEventSize
  maxDataLines
  maxBufferedChunks

  event = {
    data: undefined,
    event: undefined,
    id: undefined,
    retry: undefined
  }

  /**
   * @param {object} options
   * @param {boolean} [options.readableObjectMode]
   * @param {number} [options.maxEventSize]
   * @param {eventSourceSettings} [options.eventSourceSettings]
   * @param {(chunk: any, encoding?: BufferEncoding | undefined) => boolean} [options.push]
   */
  constructor (options = {}) {
    // Enable object mode as EventSourceStream emits objects of shape
    // EventSourceStreamEvent
    options.readableObjectMode = true

    super(options)

    this.state = options.eventSourceSettings || {}
    this.maxEventSize = options.maxEventSize ?? defaultMaxEventSize
    const parserItemLimit = this.maxEventSize > 0
      ? Math.min(maxParserItems, Math.max(minParserItems, Math.floor(this.maxEventSize / bytesPerParserItem)))
      : 0
    this.maxDataLines = parserItemLimit
    this.maxBufferedChunks = parserItemLimit
    if (options.push) {
      this.push = options.push
    }
  }

  /**
   * @param {Buffer} chunk
   * @param {string} _encoding
   * @param {Function} callback
   * @returns {void}
   */
  _transform (chunk, _encoding, callback) {
    if (chunk.length === 0) {
      callback()
      return
    }

    // A leading line ending can immediately release the currently buffered
    // line, even when it uses the final allowed chunk slot.
    if (this.maxEventSize > 0 &&
        this.chunks.length >= this.maxBufferedChunks &&
        chunk[0] !== LF && chunk[0] !== CR) {
      callback(createMaxEventSizeExceededError())
      return
    }
    this.chunks.push(chunk)

    // Strip leading byte-order-mark if we opened the stream and started
    // the processing of the incoming data
    if (this.checkBOM) {
      if (this.handleBOM()) {
        callback()
        return
      }
    }

    const maxEventSize = this.maxEventSize
    // readLine() is only called after CR or LF. Reject an unfinished line
    // before it can retain an unbounded number of decoded chunks. The seven
    // extra bytes allow the longest field prefix ("event: " or "retry: ").
    const maxLineLength = maxEventSize > 0 ? maxEventSize + 7 : 0
    const defaultParseLine = this.parseLine === EventSourceStream.prototype.parseLine

    while (this.chunkIndex < this.chunks.length) {
      const cur = this.chunks[this.chunkIndex]
      const len = cur.length
      let pos = this.pos
      let nextLF = -2
      let nextCR = -2

      while (pos < len) {
        // If the previous line ended with an end-of-line, we need to check
        // if the next character is also an end-of-line.
        if (this.eventEndCheck) {
          const byte = cur[pos]

          // If the previous line ended with a carriage return, we need to
          // check if the current character is a line feed and remove it
          // from the buffer.
          if (this.crlfCheck) {
            this.crlfCheck = false
            if (byte === LF) {
              pos++
              if (pos < len) {
                this.pos = pos
                this.linePos = pos
                this.lineLength = 0
                continue
              }
              this.chunkIndex++
              this.pos = 0
              this.syncLineStartToCursor()
              break
            }
          }

          if (byte === LF || byte === CR) {
            // If the current character is a carriage return, we need to
            // set the crlfCheck flag to true, as we need to check if the
            // next character is a line feed so we can remove it from the
            // buffer.
            if (byte === CR) {
              this.crlfCheck = true
            }

            pos++
            if (pos < len) {
              this.pos = pos
              this.linePos = pos
              this.lineLength = 0
            } else {
              this.chunkIndex++
              this.pos = 0
              this.syncLineStartToCursor()
            }

            if (this.hasPendingEvent()) {
              this.processEvent(this.event)
            }
            this.clearEvent()

            if (pos >= len || this.chunks.length === 0) {
              break
            }
            continue
          }

          // If the current character is not an end-of-line, then the event
          // is not finished and we have to reset the eventEndCheck flag.
          this.eventEndCheck = false
        }

        // Scan forward in `cur` for the next LF or CR. Use native SIMD
        // Buffer.indexOf for >= 16-byte slices (caching nextCR === -1 once
        // per chunk on LF-only streams) and a tight local byte loop for
        // shorter slices so tiny chunks avoid C++ call overhead.
        let eol = -1
        if (len >= 16 && len - pos >= 16) {
          if (nextLF !== -1 && nextLF < pos) {
            nextLF = cur.indexOf(LF, pos)
          }
          if (nextCR !== -1 && nextCR < pos) {
            nextCR = cur.indexOf(CR, pos)
          }
          if (nextLF === -1) {
            eol = nextCR
          } else if (nextCR === -1) {
            eol = nextLF
          } else {
            eol = nextLF < nextCR ? nextLF : nextCR
          }
        } else {
          for (let i = pos; i < len; i++) {
            const byte = cur[i]
            if (byte === LF || byte === CR) {
              eol = i
              break
            }
          }
        }

        if (eol === -1) {
          const nextLineLength = this.lineLength + (len - pos)
          if (maxLineLength > 0 && nextLineLength > maxLineLength) {
            callback(createMaxEventSizeExceededError())
            return
          }
          this.lineLength = nextLineLength
          this.chunkIndex++
          this.pos = 0
          break
        }

        const span = eol - pos
        if (maxLineLength > 0 && this.lineLength + span > maxLineLength) {
          callback(createMaxEventSizeExceededError())
          return
        }

        // If the line ended with a carriage return, we need to set the
        // crlfCheck flag to true to skip a paired line feed.
        if (cur[eol] === CR) {
          this.crlfCheck = true
        }

        this.pos = eol
        try {
          if (defaultParseLine && this.lineChunkIndex === this.chunkIndex) {
            this.parseLine(cur, this.event, this.linePos, eol)
          } else {
            this.parseLine(this.readLine(), this.event)
          }
        } catch (error) {
          callback(error)
          return
        }

        pos = eol + 1
        // A line was processed and this could be the end of the event. We need
        // to check if the next line is empty to determine if the event is
        // finished.
        this.eventEndCheck = true
        if (pos < len) {
          this.pos = pos
          if (this.lineChunkIndex !== this.chunkIndex) {
            this.lineChunkIndex = this.chunkIndex
            this.linePos = pos
            this.lineLength = 0
            this.dropConsumedChunks()
          } else {
            this.linePos = pos
            this.lineLength = 0
          }
        } else {
          this.chunkIndex++
          this.pos = 0
          this.syncLineStartToCursor()
          break
        }
      }
    }

    callback()
  }

  _destroy (error, callback) {
    this.chunks.length = 0
    this.clearEvent()
    super._destroy(error, callback)
  }

  /**
   * @param {Buffer} line
   * @param {EventSourceStreamEvent} event
   * @param {number} [start]
   * @param {number} [end]
   */
  parseLine (line, event, start = 0, end = line.length) {
    // If the line is empty (a blank line)
    // Dispatch the event, as defined below.
    // This will be handled in the _transform method
    const length = end - start
    if (length <= 0) {
      return
    }

    const firstByte = line[start]

    // If the line starts with a U+003A COLON character (:)
    // Ignore the line.
    if (firstByte === COLON) {
      return
    }

    // Fast-dispatch the four valid SSE fields ("data", "id", "event", "retry")
    // directly on the raw slice without allocating a subarray or scanning the
    // value for colons.
    if (firstByte === 0x64) { // 'd' -> "data"
      if (
        length < 4 ||
        line[start + 1] !== 0x61 || // 'a'
        line[start + 2] !== 0x74 || // 't'
        line[start + 3] !== 0x61 // 'a'
      ) {
        return
      }

      let valueStart
      if (length === 4) {
        valueStart = end
      } else if (line[start + 4] === COLON) {
        valueStart = start + 5
        if (valueStart < end && line[valueStart] === SPACE) {
          valueStart++
        }
      } else {
        return
      }

      if (this.maxEventSize > 0 && this.dataLineCount >= this.maxDataLines) {
        throw createMaxEventSizeExceededError()
      }
      const valueBytes = end - valueStart
      const dataSize = this.eventFieldSizes.data + (event.data === undefined ? 0 : 1) + valueBytes
      this.setEventFieldSize('data', dataSize)

      const value = valueBytes === 0 ? '' : line.toString('utf8', valueStart, end)

      if (event.data === undefined) {
        event.data = value
      } else if (valueBytes === 0) {
        event.data += '\n'
      } else {
        event.data += `\n${value}`
      }
      this.dataLineCount++
      return
    }

    if (firstByte === 0x69) { // 'i' -> "id"
      if (length < 2 || line[start + 1] !== 0x64) { // 'd'
        return
      }

      let valueStart
      if (length === 2) {
        valueStart = end
      } else if (line[start + 2] === COLON) {
        valueStart = start + 3
        if (valueStart < end && line[valueStart] === SPACE) {
          valueStart++
        }
      } else {
        return
      }

      if (isValidLastEventIdBytes(line, valueStart, end)) {
        const valueBytes = end - valueStart
        this.setEventFieldSize('id', valueBytes)
        event.id = valueBytes === 0 ? '' : line.toString('utf8', valueStart, end)
      }
      return
    }

    if (firstByte === 0x65) { // 'e' -> "event"
      if (
        length <= 6 ||
        line[start + 1] !== 0x76 || // 'v'
        line[start + 2] !== 0x65 || // 'e'
        line[start + 3] !== 0x6E || // 'n'
        line[start + 4] !== 0x74 || // 't'
        line[start + 5] !== COLON
      ) {
        return
      }

      let valueStart = start + 6
      if (valueStart < end && line[valueStart] === SPACE) {
        valueStart++
      }

      if (valueStart < end) {
        this.setEventFieldSize('event', end - valueStart)
        event.event = line.toString('utf8', valueStart, end)
      }
      return
    }

    if (firstByte === 0x72) { // 'r' -> "retry"
      if (
        length <= 6 ||
        line[start + 1] !== 0x65 || // 'e'
        line[start + 2] !== 0x74 || // 't'
        line[start + 3] !== 0x72 || // 'r'
        line[start + 4] !== 0x79 || // 'y'
        line[start + 5] !== COLON
      ) {
        return
      }

      let valueStart = start + 6
      if (valueStart < end && line[valueStart] === SPACE) {
        valueStart++
      }

      if (isASCIINumberBytes(line, valueStart, end)) {
        this.setEventFieldSize('retry', end - valueStart)
        event.retry = line.toString('utf8', valueStart, end)
      }
    }
  }

  setEventFieldSize (field, size) {
    const eventSize = this.eventSize - this.eventFieldSizes[field] + size
    if (this.maxEventSize > 0 && eventSize > this.maxEventSize) {
      throw createMaxEventSizeExceededError()
    }
    this.eventSize = eventSize
    this.eventFieldSizes[field] = size
  }

  /**
   * @param {EventSourceStreamEvent} event
   */
  processEvent (event) {
    if (event.retry && isASCIINumber(event.retry)) {
      this.state.reconnectionTime = parseInt(event.retry, 10)
    }

    if (event.id !== undefined && isValidLastEventId(event.id)) {
      this.state.lastEventId = event.id
    }

    // only dispatch event, when data is provided
    if (event.data !== undefined) {
      this.push({
        type: event.event || 'message',
        options: {
          data: event.data,
          lastEventId: this.state.lastEventId,
          origin: this.state.origin
        }
      })
    }
  }

  clearEvent () {
    this.event.data = undefined
    this.event.event = undefined
    this.event.id = undefined
    this.event.retry = undefined
    this.eventSize = 0
    this.dataLineCount = 0
    this.eventFieldSizes.data = 0
    this.eventFieldSizes.event = 0
    this.eventFieldSizes.id = 0
    this.eventFieldSizes.retry = 0
  }

  hasPendingEvent () {
    return this.event.data !== undefined ||
      this.event.event !== undefined ||
      this.event.id !== undefined ||
      this.event.retry !== undefined
  }

  hasCurrentByte () {
    return this.chunkIndex < this.chunks.length &&
      this.pos < this.chunks[this.chunkIndex].length
  }

  syncLineStartToCursor () {
    this.lineChunkIndex = this.chunkIndex
    this.linePos = this.pos
    this.lineLength = 0
    this.dropConsumedChunks()
  }

  dropConsumedChunks () {
    if (this.chunkIndex === this.chunks.length && this.lineChunkIndex === this.chunkIndex) {
      this.chunks.length = 0
      this.chunkIndex = 0
      this.pos = 0
      this.lineChunkIndex = 0
      this.linePos = 0
      return
    }

    if (this.lineChunkIndex > 0) {
      const consumed = this.lineChunkIndex
      this.chunks.splice(0, consumed)
      this.lineChunkIndex = 0
      this.chunkIndex -= consumed
    }
  }

  readLine () {
    if (this.lineChunkIndex === this.chunkIndex) {
      return this.chunks[this.chunkIndex].subarray(this.linePos, this.pos)
    }

    const chunks = []
    let length = 0

    for (let i = this.lineChunkIndex; i <= this.chunkIndex; i++) {
      const chunk = this.chunks[i]
      const start = i === this.lineChunkIndex ? this.linePos : 0
      const end = i === this.chunkIndex ? this.pos : chunk.length
      if (end > start) {
        const slice = (start === 0 && end === chunk.length)
          ? chunk
          : chunk.subarray(start, end)
        length += slice.length
        chunks.push(slice)
      }
    }

    if (chunks.length === 0) {
      return EMPTY_BUFFER
    }

    if (chunks.length === 1) {
      return chunks[0]
    }

    return Buffer.concat(chunks, length)
  }

  peekBufferedByte (offset) {
    let chunkIndex = this.lineChunkIndex
    let pos = this.linePos

    while (chunkIndex < this.chunks.length) {
      const chunk = this.chunks[chunkIndex]
      const remaining = chunk.length - pos

      if (offset < remaining) {
        return chunk[pos + offset]
      }

      offset -= remaining
      chunkIndex++
      pos = 0
    }
  }

  discardLeadingBytes (count) {
    while (count > 0 && this.lineChunkIndex < this.chunks.length) {
      const chunk = this.chunks[this.lineChunkIndex]
      const remaining = chunk.length - this.linePos

      if (count < remaining) {
        this.linePos += count
        count = 0
      } else {
        count -= remaining
        this.lineChunkIndex++
        this.linePos = 0
      }
    }

    this.chunkIndex = this.lineChunkIndex
    this.pos = this.linePos
    this.dropConsumedChunks()
  }

  handleBOM () {
    const first = this.peekBufferedByte(0)
    const second = this.peekBufferedByte(1)
    const third = this.peekBufferedByte(2)

    if (second === undefined) {
      if (first === BOM[0]) {
        return true
      }

      this.checkBOM = false
      return true
    }

    if (third === undefined) {
      if (first === BOM[0] && second === BOM[1]) {
        return true
      }

      this.checkBOM = false
      return false
    }

    if (first === BOM[0] && second === BOM[1] && third === BOM[2]) {
      this.discardLeadingBytes(3)
    }

    this.checkBOM = false
    return !this.hasCurrentByte()
  }
}

module.exports = {
  EventSourceStream
}

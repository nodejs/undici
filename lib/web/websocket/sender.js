'use strict'

const { WebsocketFrameSend } = require('./frame')
const { opcodes, sendHints, emptyBuffer } = require('./constants')
const FixedQueue = require('../../dispatcher/fixed-queue')
const bufferutil = require('./buffer-util')
const { channels } = require('../../core/diagnostics')

/**
 * @typedef {object} SendQueueNode
 * @property {Promise<void> | null} promise
 * @property {((...args: any[]) => any)} callback
 * @property {Buffer | null} frame
 */

class SendQueue {
  /**
   * @type {FixedQueue}
   */
  #queue = new FixedQueue()

  /**
   * @type {boolean}
   */
  #running = false

  /** @type {import('node:net').Socket} */
  #socket

  /** @type {import('./websocket').WebSocket|undefined} */
  #websocket

  constructor (socket, websocket) {
    this.#socket = socket
    this.#websocket = websocket
  }

  add (item, cb, hint) {
    if (hint !== sendHints.blob) {
      if (!this.#running) {
        if (channels.frameSent.hasSubscribers && this.#websocket) {
          const isText = hint === sendHints.text
          const opcode = isText ? opcodes.TEXT : opcodes.BINARY
          const payloadData = isText ? item : toBufferView(item, hint)
          const frame = new WebsocketFrameSend(payloadData).createFrame(opcode)
          channels.frameSent.publish({
            websocket: this.#websocket,
            opcode,
            payloadData
          })
          this.#socket.write(frame, cb)
        } else if (hint === sendHints.text) {
          // TODO(@tsctx): support fast-path for string on running
          // special fast-path for string
          const { 0: head, 1: body } = WebsocketFrameSend.createFastTextFrame(item)
          this.#socket.cork()
          this.#socket.write(head)
          this.#socket.write(body, cb)
          this.#socket.uncork()
        } else {
          // direct writing
          this.#socket.write(createFrame(item, hint), cb)
        }
      } else {
        /** @type {SendQueueNode} */
        const node = {
          promise: null,
          callback: cb,
          frame: createFrame(item, hint)
        }
        this.#queue.push(node)
      }
      return
    }

    /** @type {SendQueueNode} */
    const node = {
      promise: item.arrayBuffer().then((ab) => {
        node.promise = null
        node.frame = createFrame(ab, hint)
      }),
      callback: cb,
      frame: null
    }

    this.#queue.push(node)

    if (!this.#running) {
      this.#run()
    }
  }

  async #run () {
    this.#running = true
    const queue = this.#queue
    while (!queue.isEmpty()) {
      const node = queue.shift()
      // wait pending promise
      if (node.promise !== null) {
        await node.promise
      }
      // write
      if (channels.frameSent.hasSubscribers && this.#websocket) {
        publishQueuedFrame(this.#websocket, node.frame)
      }
      this.#socket.write(node.frame, node.callback)
      // cleanup
      node.callback = node.frame = null
    }
    this.#running = false
  }
}

function createFrame (data, hint) {
  return new WebsocketFrameSend(toBuffer(data, hint)).createFrame(hint === sendHints.text ? opcodes.TEXT : opcodes.BINARY)
}

function toBuffer (data, hint) {
  switch (hint) {
    case sendHints.text:
    case sendHints.typedArray:
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    case sendHints.arrayBuffer:
    case sendHints.blob:
      return new Uint8Array(data)
  }
}

function toBufferView (data, hint) {
  if (hint === sendHints.arrayBuffer) {
    return Buffer.from(data)
  }

  return Buffer.isBuffer(data)
    ? data
    : Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

function publishQueuedFrame (websocket, frame) {
  const opcode = frame[0] & 0x0F
  const len = frame[1] & 0x7F
  let maskOffset = 2
  let bodyLength = len

  if (len === 126) {
    bodyLength = frame.readUInt16BE(2)
    maskOffset = 4
  } else if (len === 127) {
    bodyLength = frame.readUIntBE(4, 6)
    maskOffset = 10
  }

  let payloadData
  if (bodyLength === 0) {
    payloadData = emptyBuffer
  } else {
    const dataOffset = maskOffset + 4
    payloadData = Buffer.allocUnsafe(bodyLength)
    // XOR masking is symmetric; mask() copies and unmasks in a single pass.
    bufferutil.mask(
      frame.subarray(dataOffset),
      frame.subarray(maskOffset, dataOffset),
      payloadData,
      0,
      bodyLength
    )
  }

  channels.frameSent.publish({
    websocket,
    opcode,
    payloadData
  })
}

module.exports = { SendQueue }

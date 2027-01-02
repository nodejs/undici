'use strict'

const { WebsocketFrameSend } = require('./frame')
const { opcodes, sendHints } = require('./constants')
const FixedQueue = require('../../dispatcher/fixed-queue')

/**
 * @typedef {object} SendQueueNode
 * @property {Promise<void> | null} promise
 * @property {((...args: any[]) => any) | null} callback
 * @property {Buffer | null} frame
 * @property {unknown} error
 * @property {boolean} failed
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

  /** @type {(error: unknown) => void} */
  #onError

  constructor (socket, onError) {
    this.#socket = socket
    this.#onError = onError
  }

  add (item, cb, hint) {
    if (hint !== sendHints.blob) {
      if (!this.#running) {
        // TODO(@tsctx): support fast-path for string on running
        if (hint === sendHints.text) {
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
          frame: createFrame(item, hint),
          error: null,
          failed: false
        }
        this.#queue.push(node)
      }
      return
    }

    /** @type {SendQueueNode} */
    const node = {
      promise: null,
      callback: cb,
      frame: null,
      error: null,
      failed: false
    }
    node.promise = item.arrayBuffer().then(
      (ab) => {
        node.promise = null
        node.frame = createFrame(ab, hint)
      },
      (error) => {
        node.promise = null
        node.error = error
        node.failed = true
      }
    )

    this.#queue.push(node)

    if (!this.#running) {
      this.#run()
    }
  }

  async #run () {
    this.#running = true
    const queue = this.#queue
    try {
      while (!queue.isEmpty()) {
        const node = queue.shift()
        // wait pending promise
        if (node.promise !== null) {
          await node.promise
        }
        if (node.failed) {
          const { error } = node
          this.#discard(node)
          while (!queue.isEmpty()) {
            this.#discard(queue.shift())
          }
          this.#onError(error)
          return
        }
        // write
        this.#socket.write(node.frame, node.callback)
        // cleanup
        node.callback = node.frame = null
      }
    } finally {
      this.#running = false
    }
  }

  #discard (node) {
    node.callback?.()
    node.callback = node.frame = null
    node.error = null
    node.failed = false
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

module.exports = { SendQueue }

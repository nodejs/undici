'use strict'

const { WebsocketFrameSend } = require('./frame')
const { opcodes, sendHints } = require('./constants')
const FixedQueue = require('../../dispatcher/fixed-queue')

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

  /**
   * @type {boolean}
   */
  #failed = false

  /** @type {(err: Error) => void} */
  #onError

  /** @type {SendQueueNode | null} */
  #current = null

  /** @type {import('node:net').Socket} */
  #socket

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
          frame: createFrame(item, hint)
        }
        this.#queue.push(node)
      }
      return
    }

    /** @type {SendQueueNode} */
    const node = {
      promise: item.arrayBuffer().then(
        (ab) => {
          node.promise = null
          node.frame = createFrame(ab, hint)
        },
        (err) => {
          node.promise = null
          this.#fail(err)
        }
      ),
      callback: cb,
      frame: null
    }

    this.#queue.push(node)

    if (!this.#running) {
      this.#run()
    }
  }

  #drain () {
    if (this.#current !== null) {
      this.#current.callback?.()
      this.#current.callback = this.#current.frame = null
      this.#current = null
    }
    while (!this.#queue.isEmpty()) {
      const node = this.#queue.shift()
      node.callback?.()
      node.callback = node.frame = null
    }
  }

  #fail (err) {
    if (this.#failed) {
      return
    }
    this.#failed = true
    this.#drain()
    this.#onError?.(err)
  }

  async #run () {
    this.#running = true
    const queue = this.#queue
    try {
      while (!queue.isEmpty() && !this.#failed) {
        const node = queue.shift()
        this.#current = node
        // wait pending promise
        if (node.promise !== null) {
          await node.promise
        }
        if (this.#failed || node.frame === null) {
          if (this.#current !== null) {
            this.#current.callback?.()
            this.#current.callback = this.#current.frame = null
            this.#current = null
          }
          break
        }
        // write
        this.#socket.write(node.frame, node.callback)
        // cleanup
        node.callback = node.frame = null
        this.#current = null
      }
    } finally {
      this.#drain()
      this.#running = false
    }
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

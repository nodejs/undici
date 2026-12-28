'use strict'

const { test } = require('node:test')
const { ByteParser } = require('../../lib/web/websocket/receiver')
const { opcodes, states } = require('../../lib/web/websocket/constants')

function createHandler () {
  const messages = []
  let aborted = false
  return {
    readyState: states.OPEN,
    socket: { writableNeedDrain: false, destroyed: false, write () { return true }, destroy () { this.destroyed = true } },
    closeState: new Set(),
    controller: { abort () { aborted = true } },
    onMessage (opcode, data) { messages.push({ opcode, data: Buffer.from(data) }) },
    onPing () {},
    onPong () {},
    messages,
    get aborted () { return aborted }
  }
}

function encodeFrame (opcode, payload, fin = true) {
  const len = payload.length
  const b0 = (fin ? 0x80 : 0x00) | (opcode & 0x0F)
  let header
  if (len > 0xFFFF) {
    header = Buffer.allocUnsafe(10)
    header[0] = b0
    header[1] = 127
    header.writeUInt32BE(0, 2)
    header.writeUInt32BE(len, 6)
  } else if (len > 125) {
    header = Buffer.allocUnsafe(4)
    header[0] = b0
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.from([b0, len])
  }
  return Buffer.concat([header, payload])
}

test('ByteParser handles 1-byte splits across 7/16/64-bit lengths, empty chunks, and fragmentation', (t) => {
  const handler = createHandler()
  const parser = new ByteParser(handler)

  const payloads = [
    Buffer.alloc(0),
    Buffer.alloc(125, 0x61),
    Buffer.alloc(126, 0x62),
    Buffer.alloc(65536, 0x63)
  ]
  const stream = Buffer.concat([
    ...payloads.map((p) => encodeFrame(opcodes.BINARY, p)),
    encodeFrame(opcodes.TEXT, Buffer.from('hel'), false),
    encodeFrame(opcodes.PING, Buffer.from('p'), true),
    encodeFrame(opcodes.CONTINUATION, Buffer.from('lo'), true)
  ])

  parser.write(Buffer.alloc(0))
  for (let i = 0; i < stream.length; i++) {
    parser.write(stream.subarray(i, i + 1))
  }

  t.assert.strictEqual(handler.aborted, false)
  t.assert.strictEqual(handler.messages.length, 5)
  for (let i = 0; i < payloads.length; i++) {
    t.assert.deepStrictEqual(handler.messages[i].data, payloads[i])
  }
  t.assert.strictEqual(handler.messages[4].data.toString('utf8'), 'hello')
})

test('ByteParser compacts cursor across many chunks and clears on destroy', (t) => {
  const handler = createHandler()
  const parser = new ByteParser(handler)

  // Queue >64 small chunks spanning a single frame, then partial + coalesced frames
  const big = Buffer.alloc(1024, 0x41)
  const frame = encodeFrame(opcodes.BINARY, big)
  for (let i = 0; i < frame.length; i += 8) {
    parser.write(frame.subarray(i, Math.min(i + 8, frame.length)))
  }
  parser.write(Buffer.concat([
    encodeFrame(opcodes.TEXT, Buffer.from('one')),
    encodeFrame(opcodes.TEXT, Buffer.from('two'))
  ]))

  t.assert.strictEqual(handler.aborted, false)
  t.assert.strictEqual(handler.messages.length, 3)
  t.assert.deepStrictEqual(handler.messages[0].data, big)
  t.assert.strictEqual(handler.messages[1].data.toString('utf8'), 'one')
  t.assert.strictEqual(handler.messages[2].data.toString('utf8'), 'two')

  // Partial frame followed by destroy() must not emit
  parser.write(encodeFrame(opcodes.BINARY, Buffer.alloc(64)).subarray(0, 10))
  parser.destroy()
  t.assert.strictEqual(handler.messages.length, 3)
})

test('ByteParser reassembles 50k small chunks in linear time', (t) => {
  const handler = createHandler()
  const parser = new ByteParser(handler)
  const chunkCount = 50_000
  const chunkSize = 100
  const totalLen = chunkCount * chunkSize

  const header = Buffer.allocUnsafe(10)
  header[0] = 0x80 | opcodes.BINARY
  header[1] = 127
  header.writeUInt32BE(0, 2)
  header.writeUInt32BE(totalLen, 6)
  parser.write(header)

  const chunk = Buffer.alloc(chunkSize, 0x7A)
  for (let i = 0; i < chunkCount; i++) {
    parser.write(chunk)
  }

  t.assert.strictEqual(handler.aborted, false)
  t.assert.strictEqual(handler.messages.length, 1)
  t.assert.strictEqual(handler.messages[0].data.length, totalLen)
})

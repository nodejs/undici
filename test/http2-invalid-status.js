'use strict'

const assert = require('node:assert')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { Writable } = require('node:stream')
const { test } = require('node:test')

const { Client } = require('..')

const PREFACE_LENGTH = 24
const FRAME_HEADER_LENGTH = 9
const DATA = 0x0
const HEADERS = 0x1
const SETTINGS = 0x4
const END_STREAM = 0x1
const END_HEADERS = 0x4

function frame (type, flags, streamId, payload = Buffer.alloc(0)) {
  const header = Buffer.alloc(FRAME_HEADER_LENGTH)
  header.writeUIntBE(payload.length, 0, 3)
  header[3] = type
  header[4] = flags
  header.writeUInt32BE(streamId, 5)
  return Buffer.concat([header, payload])
}

// node:http2 refuses to send an invalid :status, so write the frames by hand.
function respond (socket, streamId, status) {
  const name = Buffer.from(':status')
  const value = Buffer.from(status)
  const block = Buffer.concat([Buffer.from([0, name.length]), name, Buffer.from([value.length]), value])
  socket.write(Buffer.concat([
    frame(HEADERS, END_HEADERS, streamId, block),
    frame(DATA, END_STREAM, streamId, Buffer.from('abc'))
  ]))
}

async function setup (t, status) {
  const server = createServer((socket) => {
    let buffered = Buffer.alloc(0)
    let prefaceRead = false

    socket.on('error', () => {})
    socket.write(frame(SETTINGS, 0, 0))
    socket.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk])
      if (!prefaceRead) {
        if (buffered.length < PREFACE_LENGTH) return
        buffered = buffered.subarray(PREFACE_LENGTH)
        prefaceRead = true
      }
      while (buffered.length >= FRAME_HEADER_LENGTH) {
        const end = FRAME_HEADER_LENGTH + buffered.readUIntBE(0, 3)
        if (buffered.length < end) return
        if (buffered[3] === HEADERS) {
          respond(socket, buffered.readUInt32BE(5), status)
        }
        buffered = buffered.subarray(end)
      }
    })
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const client = new Client(`http://127.0.0.1:${server.address().port}`, { useH2c: true })
  t.after(() => client.destroy())
  return client
}

function drain () {
  return new Writable({ write (chunk, encoding, callback) { callback() } })
}

// The error depends on the Node.js version: recent nghttp2 releases reject the
// response themselves.
for (const status of ['000', '099']) {
  test(`request() rejects a final HTTP/2 response with status ${status}`, { timeout: 5000 }, async (t) => {
    const client = await setup(t, status)
    await assert.rejects(client.request({ path: '/', method: 'GET' }), Error)
  })

  test(`stream() rejects a final HTTP/2 response with status ${status}`, { timeout: 5000 }, async (t) => {
    const client = await setup(t, status)
    await assert.rejects(client.stream({ path: '/', method: 'GET' }, drain), Error)
  })
}

test('request() accepts a valid status from the same server', { timeout: 5000 }, async (t) => {
  const client = await setup(t, '200')
  const { statusCode, body } = await client.request({ path: '/', method: 'GET' })
  assert.strictEqual(statusCode, 200)
  assert.strictEqual(await body.text(), 'abc')
})

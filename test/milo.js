'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { Client } = require('..')
const { H1Parser } = require('../lib/dispatcher/parser-h1')
const { kParser, kUseMilo } = require('../lib/core/symbols')

function createSocket () {
  const socket = {
    destroyed: false,
    errored: null,
    readable: true,
    readableLength: 0,
    on () { return this },
    once () { return this },
    removeListener () { return this },
    unshift () {}
  }

  return socket
}

test('uses Milo when enabled on a Client', async (t) => {
  const client = new Client('http://localhost:1', { useMilo: true })
  const socket = createSocket()

  const connectH1 = require('../lib/dispatcher/client-h1')
  connectH1(client, socket)

  t.assert.strictEqual(client[kUseMilo], true)
  t.assert.ok(socket[kParser] instanceof H1Parser)
  socket[kParser].destroy()
})

test('Milo applies maxHeaderSize across more than 100 fields', async (t) => {
  const server = createServer(socket => {
    socket.once('data', () => {
      socket.end(`HTTP/1.1 200 OK\r\n${'x: y\r\n'.repeat(101)}Content-Length: 0\r\n\r\n`)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  // The field names and values total 217 bytes, excluding delimiters.
  const origin = `http://127.0.0.1:${server.address().port}`
  const client = new Client(origin, { useMilo: true, maxHeaderSize: 218 })
  const limited = new Client(origin, { useMilo: true, maxHeaderSize: 217 })
  t.after(() => Promise.all([client.destroy(), limited.destroy()]))

  const request = { method: 'GET', path: '/' }
  const { body, statusCode } = await client.request(request)
  t.assert.strictEqual(statusCode, 200)
  await body.dump()
  await t.assert.rejects(limited.request(request), { code: 'UND_ERR_HEADERS_OVERFLOW' })
})

test('allows disabling Milo explicitly', async (t) => {
  const client = new Client('http://localhost:1', { useMilo: false })
  const socket = createSocket()

  const connectH1 = require('../lib/dispatcher/client-h1')
  connectH1(client, socket)

  t.assert.strictEqual(client[kUseMilo], false)
  t.assert.ok(!(socket[kParser] instanceof H1Parser))
  socket[kParser].destroy()
})

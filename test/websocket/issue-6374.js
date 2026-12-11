'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { setImmediate } = require('node:timers/promises')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')
const { ByteParser } = require('../../lib/web/websocket/receiver')

test('a closed WebSocket does not keep its parser alive', { skip: typeof global.gc !== 'function' }, async (t) => {
  let parserRef
  const write = ByteParser.prototype._write
  ByteParser.prototype._write = function (...args) {
    parserRef ??= new WeakRef(this)
    return write.apply(this, args)
  }
  t.after(() => { ByteParser.prototype._write = write })

  const wss = new WebSocketServer({ port: 0 })
  t.after(() => wss.close())

  wss.on('connection', (ws) => {
    // The header of a 64 KiB binary frame and only part of its payload.
    ws._socket.end(Buffer.concat([Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 1, 0, 0]), Buffer.alloc(1024)]))
  })

  await once(wss, 'listening')

  const ws = new WebSocket(`ws://localhost:${wss.address().port}`)
  ws.onerror = () => {}
  await once(ws, 'close')

  for (let i = 0; i < 5; i++) {
    await setImmediate()
    global.gc()
  }

  t.assert.strictEqual(ws.readyState, WebSocket.CLOSED)
  t.assert.strictEqual(parserRef.deref(), undefined)
})

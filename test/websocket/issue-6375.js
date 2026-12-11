'use strict'

const { test } = require('node:test')
const { once } = require('node:events')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

function textFrame (payload) {
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
}

test('no message event after the connection failed', async (t) => {
  const server = new WebSocketServer({ port: 0 })

  server.on('connection', (ws) => {
    // The second frame is not valid UTF-8, so the client fails the connection
    // before it reaches the third one.
    ws._socket.write(Buffer.concat([
      textFrame(Buffer.from('m1')),
      textFrame(Buffer.from([0xff])),
      textFrame(Buffer.from('m2'))
    ]))
  })

  t.after(() => server.close())

  const events = []
  const ws = new WebSocket(`ws://localhost:${server.address().port}`)

  ws.addEventListener('message', (e) => events.push(`message ${e.data}`))
  ws.addEventListener('error', () => events.push('error'))
  ws.addEventListener('close', (e) => events.push(`close ${e.code}`))

  await once(ws, 'close')

  t.assert.deepStrictEqual(events, ['message m1', 'error', 'close 1006'])
})

'use strict'

const { describe, test } = require('node:test')
const { WebSocketServer } = require('ws')
const { WebSocket } = require('../..')

describe('Close while connecting', () => {
  test('does not move a closed socket back to CLOSING', async (t) => {
    const server = new WebSocketServer({ port: 0 })
    t.after(() => server.close())

    const ws = new WebSocket(`ws://localhost:${server.address().port}`)
    const closed = new Promise((resolve) => {
      ws.addEventListener('close', () => resolve(ws.readyState), { once: true })
    })

    ws.close()

    t.assert.strictEqual(await closed, WebSocket.CLOSED)
    await new Promise((resolve) => setTimeout(resolve, 50))
    t.assert.strictEqual(ws.readyState, WebSocket.CLOSED)
  })
})

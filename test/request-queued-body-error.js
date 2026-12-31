'use strict'

const assert = require('node:assert')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { Readable } = require('node:stream')
const { test } = require('node:test')

const { Pool } = require('..')

test('a body error rejects a request() that is still queued', async (t) => {
  const paths = []
  let heldResponse
  const server = createServer((req, res) => {
    paths.push(req.url)
    if (req.url === '/held') {
      heldResponse = res
      server.emit('held')
      return
    }
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())

  const pool = new Pool(`http://127.0.0.1:${server.address().port}`, { connections: 1 })
  t.after(() => pool.destroy())

  // Occupy the only connection so that the upload waits in the pool's queue.
  const held = pool.request({ path: '/held', method: 'GET' })
  await once(server, 'held')

  const body = new Readable({ read () {} })
  const upload = pool.request({ path: '/upload', method: 'POST', body })
  const error = new Error('body failed')
  body.destroy(error)
  await assert.rejects(upload, error)

  // The failed request must not reach the server or block the queue.
  const next = pool.request({ path: '/next', method: 'GET' })
  heldResponse.end('ok')
  assert.strictEqual(await (await held).body.text(), 'ok')
  assert.strictEqual(await (await next).body.text(), 'ok')
  assert.deepStrictEqual(paths, ['/held', '/next'])
})

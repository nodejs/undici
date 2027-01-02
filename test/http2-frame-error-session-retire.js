'use strict'

const assert = require('node:assert')
const { once } = require('node:events')
const { createSecureServer } = require('node:http2')
const { test } = require('node:test')
const { setImmediate: tick } = require('node:timers/promises')
const pem = require('@metcoder95/https-pem')
const { Agent } = require('..')

test('an oversized request must not break the other requests of a shared h2 session', async (t) => {
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }), (req, res) => {
    setTimeout(() => res.end('ok'), req.url === '/slow' ? 1000 : 0)
  })
  // Like nginx, ignore the GOAWAY that Node.js sends after a frame error.
  const sessions = []
  server.on('session', (session) => {
    session.goaway = () => {}
    sessions.push(session)
  })
  await once(server.listen(0), 'listening')

  const agent = new Agent({ connect: { rejectUnauthorized: false } })
  t.after(async () => {
    await agent.destroy()
    for (const session of sessions) session.destroy()
    server.close()
  })

  const origin = `https://localhost:${server.address().port}`
  const get = async (path) => {
    const { statusCode, body } = await agent.request({ origin, path, method: 'GET' })
    await body.dump()
    return statusCode
  }

  assert.strictEqual(await get('/warm-up'), 200)

  const slow = get('/slow')
  slow.catch(() => {})
  await assert.rejects(get(`/${'a'.repeat(70000)}`), /frameError/)
  await tick() // Node.js closes the session in a setImmediate()

  assert.strictEqual(await get('/next'), 200)
  assert.strictEqual(await slow, 200)
})

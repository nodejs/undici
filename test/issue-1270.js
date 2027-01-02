'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const {
  Pool,
  Client,
  Agent,
  request,
  errors
} = require('..')

// https://github.com/nodejs/undici/issues/1270

test('Pool.request() throws if opts.dispatcher is provided', async (t) => {
  t.plan(2)

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('ok')
  })

  server.listen(0)
  await once(server, 'listening')

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  const pool = new Pool(`http://localhost:${server.address().port}`)
  after(() => pool.close())

  const otherAgent = new Agent()
  after(() => otherAgent.close())

  try {
    await pool.request({
      path: '/',
      method: 'GET',
      dispatcher: otherAgent
    })
    t.assert.fail('should have thrown')
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.ok(err.message.includes('opts.dispatcher is not supported'))
  }
})

test('Client.request() throws if opts.dispatcher is provided', async (t) => {
  t.plan(2)

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('ok')
  })

  server.listen(0)
  await once(server, 'listening')

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.close())

  const otherPool = new Pool(`http://localhost:${server.address().port}`)
  after(() => otherPool.close())

  try {
    await client.request({
      path: '/',
      method: 'GET',
      dispatcher: otherPool
    })
    t.assert.fail('should have thrown')
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.ok(err.message.includes('opts.dispatcher is not supported'))
  }
})

test('Top-level request() still works with opts.dispatcher', async (t) => {
  t.plan(2)

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('hello')
  })

  server.listen(0)
  await once(server, 'listening')

  const pool = new Pool(`http://localhost:${server.address().port}`)

  after(async () => {
    await pool.close()
    server.close()
    await once(server, 'close')
  })

  const { statusCode, body } = await request(`http://localhost:${server.address().port}`, {
    method: 'GET',
    dispatcher: pool
  })

  t.assert.equal(statusCode, 200)
  t.assert.equal(await body.text(), 'hello')
})

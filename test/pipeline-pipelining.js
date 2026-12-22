'use strict'

const { test, after } = require('node:test')
const { Client } = require('..')
const { createServer } = require('node:http')
const { kConnect } = require('../lib/core/symbols')
const { kBusy, kPending, kRunning } = require('../lib/core/symbols')

test('pipeline pipelining', async (t) => {
  t.plan(10, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.deepStrictEqual(req.headers['transfer-encoding'], undefined)
    res.end()
  })

  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 2
    })
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client[kConnect](() => {
      t.assert.equal(client[kRunning], 0)
      client.pipeline({
        method: 'GET',
        path: '/',
        blocking: false
      }, ({ body }) => body).end().resume()
      t.assert.equal(client[kBusy], true)
      t.assert.deepStrictEqual(client[kRunning], 0)
      t.assert.deepStrictEqual(client[kPending], 1)

      client.pipeline({
        method: 'GET',
        path: '/',
        blocking: false
      }, ({ body }) => body).end().resume()
      t.assert.equal(client[kBusy], true)
      t.assert.deepStrictEqual(client[kRunning], 0)
      t.assert.deepStrictEqual(client[kPending], 2)
      process.nextTick(() => {
        t.assert.equal(client[kRunning], 2)
      })
    })
  })
})

test('pipeline pipelining retry', async (t) => {
  t.plan(13, { wait: true })

  let count = 0
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    if (count++ === 0) {
      res.destroy()
    } else {
      res.end()
    }
  })

  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    after(() => client.destroy())

    client.once('disconnect', () => {
      t.assert.ok(true, 'pass')
    })

    client[kConnect](() => {
      client.pipeline({
        method: 'GET',
        path: '/',
        blocking: false
      }, ({ body }) => body).end().resume()
        .on('error', (err) => {
          t.assert.ok(err)
        })
      t.assert.equal(client[kBusy], true)
      t.assert.deepStrictEqual(client[kRunning], 0)
      t.assert.deepStrictEqual(client[kPending], 1)

      client.pipeline({
        method: 'GET',
        path: '/',
        blocking: false
      }, ({ body }) => body).end().resume()
      t.assert.equal(client[kBusy], true)
      t.assert.deepStrictEqual(client[kRunning], 0)
      t.assert.deepStrictEqual(client[kPending], 2)

      client.pipeline({
        method: 'GET',
        path: '/',
        blocking: false
      }, ({ body }) => body).end().resume()
      t.assert.equal(client[kBusy], true)
      t.assert.deepStrictEqual(client[kRunning], 0)
      t.assert.deepStrictEqual(client[kPending], 3)

      process.nextTick(() => {
        t.assert.equal(client[kRunning], 3)
      })

      client.close(() => {
        t.assert.ok(true, 'pass')
      })
    })
  })
})

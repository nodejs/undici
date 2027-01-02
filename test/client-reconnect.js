'use strict'

const { test, after } = require('node:test')
const { once } = require('node:events')
const { Client } = require('..')
const { createServer } = require('node:http')
const FakeTimers = require('@sinonjs/fake-timers')
const timers = require('../lib/util/timers')

test('multiple reconnect', async (t) => {
  t.plan(5, { wait: true })

  let n = 0
  const clock = FakeTimers.install()
  after(() => clock.uninstall())

  const orgTimers = { ...timers }
  Object.assign(timers, { setTimeout, clearTimeout })
  after(() => {
    Object.assign(timers, orgTimers)
  })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    n === 0 ? res.destroy() : res.end('ok')
  })
  after(() => server.close())

  server.listen(0)
  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)
  after(client.destroy.bind(client))

  client.request({ path: '/', method: 'GET' }, (err, data) => {
    t.assert.ok(err)
    t.assert.strictEqual(err.code, 'UND_ERR_SOCKET')
  })

  client.request({ path: '/', method: 'GET' }, (err, data) => {
    t.assert.ifError(err)
    data.body
      .resume()
      .on('end', () => {
        t.assert.ok(true, 'pass')
      })
  })

  client.on('disconnect', () => {
    if (++n === 1) {
      t.assert.ok(true, 'pass')
    } else if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
    process.nextTick(() => {
      clock.tick(1000)
    })
  })
})

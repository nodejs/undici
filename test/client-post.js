'use strict'

const { tspl } = require('@matteo.collina/tspl')
const { test, after } = require('node:test')
const { once } = require('node:events')
const { Client } = require('..')
const { guardAgainstUnexpectedDisconnect } = require('./utils/h2-disconnect-guard')
const { createServer } = require('node:http')

test('request post blob', async (t) => {
  t = tspl(t, { plan: 3 })

  const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
    t.strictEqual(req.headers['content-type'], 'application/json')
    let str = ''
    for await (const chunk of req) {
      str += chunk
    }
    t.strictEqual(str, 'asd')
    res.end()
  })
  after(server.close.bind(server))

  server.listen(0)

  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`)
  after(client.destroy.bind(client))
  guardAgainstUnexpectedDisconnect(t, client)

  client.request({
    path: '/',
    method: 'GET',
    body: new Blob(['asd'], {
      type: 'application/json'
    })
  }, (err, data) => {
    t.ifError(err)
    data.body.resume().on('end', () => {
      t.end()
    })
  })
  await t.completed
})

test('request post arrayBuffer', async (t) => {
  t = tspl(t, { plan: 3 })

  const server = createServer({ joinDuplicateHeaders: true }, async (req, res) => {
    let str = ''
    for await (const chunk of req) {
      str += chunk
    }
    t.strictEqual(str, 'asd')
    res.end()
  })

  after(() => server.close())

  server.listen(0)

  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.destroy())
  guardAgainstUnexpectedDisconnect(t, client)

  const buf = Buffer.from('asd')
  const dst = new ArrayBuffer(buf.byteLength)
  buf.copy(new Uint8Array(dst))

  client.request({
    path: '/',
    method: 'GET',
    body: dst
  }, (err, data) => {
    t.ifError(err)
    data.body.resume().on('end', () => {
      t.ok(true, 'pass')
    })
  })

  await t.completed
})

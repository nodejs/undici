'use strict'

const { test, after } = require('node:test')
const { Client, errors } = require('..')
const { createServer } = require('node:http')
const net = require('node:net')
const { once } = require('node:events')

test('ignore informational response', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    req.pipe(res)
  })
  after(() => server.close())
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.request({
    path: '/',
    method: 'POST',
    body: 'hello'
  }, (err, response) => {
    t.assert.ifError(err)
    const bufs = []
    response.body.on('data', (buf) => {
      bufs.push(buf)
    })
    response.body.on('end', () => {
      t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
    })
  })
})

test('error 103 body', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (socket) => {
    socket.write('HTTP/1.1 103 Early Hints\r\n')
    socket.write('Content-Length: 1\r\n')
    socket.write('\r\n')
    socket.write('a\r\n')
  })
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)

  after(() => server.close())
  after(() => client.close())

  client.on('disconnect', () => {
    t.assert.ok(true, 'pass')
  })

  t.assert.rejects(client.request({
    path: '/',
    method: 'GET'
  }), errors.HTTPParserError)
})

test('error 100 body', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (socket) => {
    socket.write('HTTP/1.1 100 Early Hints\r\n')
    socket.write('\r\n')
  })
  after(() => server.close())
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.close())

  client.request({
    path: '/',
    method: 'GET'
  }, (err) => {
    t.assert.strictEqual(err.message, 'bad response')
  })
  client.on('disconnect', () => {
    t.assert.ok(true, 'pass')
  })
})

test('error 101 upgrade', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: example/1\r\nConnection: Upgrade\r\n')
    socket.write('\r\n')
  })
  after(() => server.close())
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)
  after(() => client.close())

  client.request({
    path: '/',
    method: 'GET'
  }, (err) => {
    t.assert.strictEqual(err.message, 'bad upgrade')
  })
  client.on('disconnect', () => {
    t.assert.ok(true, 'pass')
  })
})

test('1xx response without timeouts', async t => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    setTimeout(() => req.pipe(res), 2000)
  })
  after(() => server.close())
  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`, {
    bodyTimeout: 0,
    headersTimeout: 0
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  client.request({
    path: '/',
    method: 'POST',
    body: 'hello'
  }, (err, response) => {
    t.assert.ifError(err)
    const bufs = []
    response.body.on('data', (buf) => {
      bufs.push(buf)
    })
    response.body.on('end', () => {
      t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
    })
  })
})

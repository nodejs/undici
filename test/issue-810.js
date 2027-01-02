'use strict'

const { test, after } = require('node:test')
const { once } = require('node:events')
const { Client, errors } = require('..')
const net = require('node:net')

test('https://github.com/mcollina/undici/issues/810', async (t) => {
  t.plan(3, { wait: true })

  let x = 0
  const server = net.createServer(socket => {
    if (x++ === 0) {
      socket.write('HTTP/1.1 200 OK\r\n')
      socket.write('Content-Length: 1\r\n\r\n')
      socket.write('11111\r\n')
    } else {
      socket.write('HTTP/1.1 200 OK\r\n')
      socket.write('Content-Length: 0\r\n\r\n')
      socket.write('\r\n')
    }
  })
  after(() => server.close())

  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`, { pipelining: 2 })
  after(() => client.close())

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ifError(err)
    data.body.resume().on('end', () => {
      // t.fail() FIX: Should fail.
      t.assert.ok(true, 'pass')
    }).on('error', err => (
      t.assert.ok(err instanceof errors.HTTPParserError)
    ))
  })
  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ok(err instanceof errors.HTTPParserError)
  })
})

test('https://github.com/mcollina/undici/issues/810 no pipelining', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer(socket => {
    socket.write('HTTP/1.1 200 OK\r\n')
    socket.write('Content-Length: 1\r\n\r\n')
    socket.write('11111\r\n')
  })
  after(() => server.close())

  server.listen(0)

  await once(server, 'listening')
  const client = new Client(`http://localhost:${server.address().port}`)

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ifError(err)
    data.body.resume().on('end', () => {
      // t.fail() FIX: Should fail.
      t.assert.ok(true, 'pass')
    })
  })
})

test('https://github.com/mcollina/undici/issues/810 pipelining', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer(socket => {
    socket.write('HTTP/1.1 200 OK\r\n')
    socket.write('Content-Length: 1\r\n\r\n')
    socket.write('11111\r\n')
  })
  after(() => server.close())

  server.listen(0)

  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`, { pipelining: true })
  after(() => client.close())

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ifError(err)
    data.body.resume().on('end', () => {
      // t.fail() FIX: Should fail.
      t.assert.ok(true, 'pass')
    })
  })
})

test('https://github.com/mcollina/undici/issues/810 pipelining 2', async (t) => {
  t.plan(3, { wait: true })

  const server = net.createServer(socket => {
    socket.write('HTTP/1.1 200 OK\r\n')
    socket.write('Content-Length: 1\r\n\r\n')
    socket.write('11111\r\n')
  })
  after(() => server.close())

  server.listen(0)

  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`, { pipelining: true })
  after(() => client.close())

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ifError(err)
    data.body.resume().on('end', () => {
      // t.fail() FIX: Should fail.
      t.assert.ok(true, 'pass')
    })
  })

  client.request({
    path: '/',
    method: 'GET'
  }, (err, data) => {
    t.assert.ok(err instanceof errors.HTTPParserError)
  })
})

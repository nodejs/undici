'use strict'

const { test } = require('node:test')
const { Client, errors } = require('../..')
const http = require('node:http')
const EE = require('node:events')
const { kBusy } = require('../../lib/core/symbols')
const { closeServerAsPromise } = require('../utils/node-http')

test('basic connect', async (t) => {
  t.plan(3, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (c) => {
    t.assert.ok(0)
  })
  server.on('connect', (req, socket, firstBodyChunk) => {
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n')

    let data = firstBodyChunk.toString()
    socket.on('data', (buf) => {
      data += buf.toString()
    })

    socket.on('end', () => {
      socket.end(data)
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(() => { return client.close() })

    const signal = new EE()
    const promise = client.connect({
      signal,
      path: '/'
    })
    t.assert.strictEqual(signal.listenerCount('abort'), 1)
    const { socket } = await promise
    t.assert.strictEqual(signal.listenerCount('abort'), 0)

    let recvData = ''
    socket.on('data', (d) => {
      recvData += d
    })

    socket.on('end', () => {
      t.assert.strictEqual(recvData.toString(), 'Body')
    })

    socket.write('Body')
    socket.end()
  })
})

test('connect error', async (t) => {
  t.plan(1, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (c) => {
    t.assert.ok(0)
  })
  server.on('connect', (req, socket, firstBodyChunk) => {
    socket.destroy()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(() => { return client.close() })

    try {
      await client.connect({
        path: '/'
      })
    } catch (err) {
      t.assert.ok(err)
    }
  })
})

test('connect invalid opts', (t) => {
  t.plan(6)

  const client = new Client('http://localhost:5432')

  client.connect(null, err => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid opts')
  })

  try {
    client.connect(null, null)
    t.assert.ok(0)
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid opts')
  }

  try {
    client.connect({ path: '/' }, null)
    t.assert.ok(0)
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid callback')
  }
})

test('connect wait for empty pipeline', async (t) => {
  t.plan(7, { wait: true })

  let canConnect = false
  const server = http.createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end()
    canConnect = true
  })
  server.on('connect', (req, socket, firstBodyChunk) => {
    t.assert.strictEqual(canConnect, true)
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n')

    let data = firstBodyChunk.toString()
    socket.on('data', (buf) => {
      data += buf.toString()
    })

    socket.on('end', () => {
      socket.end(data)
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    t.after(() => { return client.close() })

    client.request({
      path: '/',
      method: 'GET',
      blocking: false
    }, (err) => {
      t.assert.ifError(err)
    })
    client.once('connect', () => {
      process.nextTick(() => {
        t.assert.strictEqual(client[kBusy], false)

        client.connect({
          path: '/'
        }, (err, { socket }) => {
          t.assert.ifError(err)
          let recvData = ''
          socket.on('data', (d) => {
            recvData += d
          })

          socket.on('end', () => {
            t.assert.strictEqual(recvData.toString(), 'Body')
          })

          socket.write('Body')
          socket.end()
        })
        t.assert.strictEqual(client[kBusy], true)

        client.request({
          path: '/',
          method: 'GET'
        }, (err) => {
          t.assert.ifError(err)
        })
      })
    })
  })
})

test('connect aborted', async (t) => {
  t.plan(6, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.ok(0)
  })
  server.on('connect', (req, c, firstBodyChunk) => {
    t.assert.ok(0)
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    t.after(() => {
      client.destroy()
    })

    const signal = new EE()
    client.connect({
      path: '/',
      signal,
      opaque: 'asd'
    }, (err, { opaque }) => {
      t.assert.strictEqual(opaque, 'asd')
      t.assert.strictEqual(signal.listenerCount('abort'), 0)
      t.assert.ok(err instanceof errors.RequestAbortedError)
    })
    t.assert.strictEqual(client[kBusy], true)
    t.assert.strictEqual(signal.listenerCount('abort'), 1)
    signal.emit('abort')

    client.close(() => {
      t.assert.ok(1)
    })
  })
})

test('basic connect error', async (t) => {
  t.plan(2, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (c) => {
    t.assert.ok(0)
  })
  server.on('connect', (req, socket, firstBodyChunk) => {
    socket.write('HTTP/1.1 200 Connection established\r\n\r\n')

    let data = firstBodyChunk.toString()
    socket.on('data', (buf) => {
      data += buf.toString()
    })

    socket.on('end', () => {
      socket.end(data)
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(() => { return client.close() })

    const _err = new Error()
    client.connect({
      path: '/'
    }, (err, { socket }) => {
      t.assert.ifError(err)
      socket.on('error', (err) => {
        t.assert.strictEqual(err, _err)
      })
      throw _err
    })
  })
})

test('connect invalid signal', async (t) => {
  t.plan(2, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.ok(0)
  })
  server.on('connect', (req, c, firstBodyChunk) => {
    t.assert.ok(0)
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.on('disconnect', () => {
      t.assert.ok(0)
    })

    client.connect({
      path: '/',
      signal: 'error',
      opaque: 'asd'
    }, (err, { opaque }) => {
      t.assert.strictEqual(opaque, 'asd')
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })
  })
})

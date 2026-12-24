'use strict'

const { test, after } = require('node:test')
const { Client, errors } = require('..')
const net = require('node:net')
const http = require('node:http')
const EE = require('node:events')
const { kBusy } = require('../lib/core/symbols')

// RFC 9112 requires a space after the status code even when the reason phrase is empty.
const SWITCHING_PROTOCOLS = 'HTTP/1.1 101 Switching Protocols\r\n'

test('basic upgrade', async (t) => {
  t.plan(6, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (c) => {
    c.on('data', (d) => {
      t.assert.ok(/upgrade: websocket/i.test(d))
      c.write(SWITCHING_PROTOCOLS)
      c.write('hello: world\r\n')
      c.write('connection: upgrade\r\n')
      c.write('upgrade: websocket\r\n')
      c.write('\r\n')
      c.write('Body')
    })

    c.on('end', () => {
      c.end()
    })
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    const signal = new EE()
    client.upgrade({
      signal,
      path: '/',
      method: 'GET',
      protocol: 'Websocket'
    }, (err, data) => {
      t.assert.ifError(err)

      t.assert.strictEqual(signal.listenerCount('abort'), 0)

      const { headers, socket } = data

      let recvData = ''
      data.socket.on('data', (d) => {
        recvData += d
      })

      socket.on('close', () => {
        t.assert.strictEqual(recvData.toString(), 'Body')
      })

      t.assert.deepStrictEqual(headers, {
        hello: 'world',
        connection: 'upgrade',
        upgrade: 'websocket'
      })
      socket.end()
    })
    t.assert.strictEqual(signal.listenerCount('abort'), 1)
  })
})

test('basic upgrade promise', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (c) => {
    c.on('data', (d) => {
      c.write(SWITCHING_PROTOCOLS)
      c.write('hello: world\r\n')
      c.write('connection: upgrade\r\n')
      c.write('upgrade: websocket\r\n')
      c.write('\r\n')
      c.write('Body')
    })

    c.on('end', () => {
      c.end()
    })
  })
  after(() => server.close())

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    const { headers, socket } = await client.upgrade({
      path: '/',
      method: 'GET',
      protocol: 'Websocket'
    })

    let recvData = ''
    socket.on('data', (d) => {
      recvData += d
    })

    socket.on('close', () => {
      t.assert.strictEqual(recvData.toString(), 'Body')
    })

    t.assert.deepStrictEqual(headers, {
      hello: 'world',
      connection: 'upgrade',
      upgrade: 'websocket'
    })
    socket.end()
  })
})

test('upgrade error', async (t) => {
  t.plan(1, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (c) => {
    c.on('data', (d) => {
      c.write(SWITCHING_PROTOCOLS)
      c.write('hello: world\r\n')
      c.write('connection: upgrade\r\n')
      c.write('\r\n')
      c.write('Body')
    })
    c.on('error', () => {
      // Whether we get an error, end or close is undefined.
      // Ignore error.
    })
  })
  after(() => server.close())

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    try {
      await client.upgrade({
        path: '/',
        method: 'GET',
        protocol: 'Websocket'
      })
    } catch (err) {
      t.assert.ok(err)
    }
  })
})

test('upgrade invalid opts', async (t) => {
  t.plan(6)

  const client = new Client('http://localhost:5432')

  client.upgrade(null, err => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid opts')
  })

  try {
    client.upgrade(null, null)
    t.assert.fail()
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid opts')
  }

  try {
    client.upgrade({ path: '/' }, null)
    t.assert.fail()
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid callback')
  }
})

test('basic upgrade2', async (t) => {
  t.plan(3, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true })
  server.on('upgrade', (req, c, head) => {
    c.write(SWITCHING_PROTOCOLS)
    c.write('hello: world\r\n')
    c.write('connection: upgrade\r\n')
    c.write('upgrade: websocket\r\n')
    c.write('\r\n')
    c.write('Body')
    c.end()
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.upgrade({
      path: '/',
      method: 'GET',
      protocol: 'Websocket'
    }, (err, data) => {
      t.assert.ifError(err)

      const { headers, socket } = data

      let recvData = ''
      data.socket.on('data', (d) => {
        recvData += d
      })

      socket.on('close', () => {
        t.assert.strictEqual(recvData.toString(), 'Body')
      })

      t.assert.deepStrictEqual(headers, {
        hello: 'world',
        connection: 'upgrade',
        upgrade: 'websocket'
      })
      socket.end()
    })
  })
})

test('upgrade wait for empty pipeline', async (t) => {
  t.plan(7, { wait: true })

  let canConnect = false
  const server = http.createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end()
    canConnect = true
  })
  server.on('upgrade', (req, c, firstBodyChunk) => {
    t.assert.strictEqual(canConnect, true)
    c.write(SWITCHING_PROTOCOLS)
    c.write('hello: world\r\n')
    c.write('connection: upgrade\r\n')
    c.write('upgrade: websocket\r\n')
    c.write('\r\n')
    c.write('Body')
    c.end()
  })
  after(() => server.close())

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    after(() => client.close())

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

        client.upgrade({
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

test('upgrade aborted', async (t) => {
  t.plan(6, { wait: true })

  const server = http.createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.fail()
  })
  server.on('upgrade', (req, c, firstBodyChunk) => {
    t.assert.fail()
  })
  after(() => server.close())

  server.listen(0, async () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    after(() => client.destroy())

    const signal = new EE()
    client.upgrade({
      path: '/',
      signal,
      opaque: 'asd'
    }, (err, { opaque }) => {
      t.assert.strictEqual(opaque, 'asd')
      t.assert.ok(err instanceof errors.RequestAbortedError)
      t.assert.strictEqual(signal.listenerCount('abort'), 0)
    })
    t.assert.strictEqual(client[kBusy], true)
    t.assert.strictEqual(signal.listenerCount('abort'), 1)
    signal.emit('abort')

    client.close(() => {
      t.assert.ok(true, 'pass')
    })
  })
})

test('basic aborted after res', async (t) => {
  t.plan(1, { wait: true })

  const signal = new EE()
  const server = http.createServer({ joinDuplicateHeaders: true })
  server.on('upgrade', (req, c, head) => {
    c.write(SWITCHING_PROTOCOLS)
    c.write('hello: world\r\n')
    c.write('connection: upgrade\r\n')
    c.write('upgrade: websocket\r\n')
    c.write('\r\n')
    c.write('Body')
    c.end()
    c.on('error', () => {

    })
    signal.emit('abort')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.upgrade({
      path: '/',
      method: 'GET',
      protocol: 'Websocket',
      signal
    }, (err) => {
      t.assert.ok(err instanceof errors.RequestAbortedError)
    })
  })
})

test('basic upgrade error', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, (c) => {
    c.on('data', (d) => {
      c.write(SWITCHING_PROTOCOLS)
      c.write('hello: world\r\n')
      c.write('connection: upgrade\r\n')
      c.write('upgrade: websocket\r\n')
      c.write('\r\n')
      c.write('Body')
    })
    c.on('error', () => {

    })
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    const _err = new Error()
    client.upgrade({
      path: '/',
      method: 'GET',
      protocol: 'Websocket'
    }, (err, data) => {
      t.assert.ifError(err)
      data.socket.on('error', (err) => {
        t.assert.strictEqual(err, _err)
      })
      throw _err
    })
  })
})

test('upgrade disconnect', async (t) => {
  t.plan(3, { wait: true })

  const server = net.createServer(connection => {
    connection.destroy()
  })

  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', (origin, [self], error) => {
      t.assert.strictEqual(client, self)
      t.assert.ok(error instanceof Error)
    })

    client
      .upgrade({ path: '/', method: 'GET' })
      .then(() => {
        t.assert.fail()
      })
      .catch(error => {
        t.assert.ok(error instanceof Error)
      })
  })
})

test('upgrade invalid signal', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true }, () => {
    t.assert.fail()
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.on('disconnect', () => {
      t.assert.fail()
    })

    client.upgrade({
      path: '/',
      method: 'GET',
      protocol: 'Websocket',
      signal: 'error',
      opaque: 'asd'
    }, (err, { opaque }) => {
      t.assert.strictEqual(opaque, 'asd')
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })
  })
})

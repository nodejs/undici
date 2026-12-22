'use strict'

const { test, after } = require('node:test')
const { Client, errors } = require('..')
const { createServer } = require('node:http')

test('handle headers as array', async (t) => {
  t.plan(3, { wait: true })
  const headers = ['a', '1', 'b', '2', 'c', '3']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.a, '1')
    t.assert.strictEqual(req.headers.b, '2')
    t.assert.strictEqual(req.headers.c, '3')
    res.end()
  })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, () => { })
  })
})

test('handle multi-valued headers as array', async (t) => {
  t.plan(4, { wait: true })
  const headers = ['a', '1', 'b', '2', 'c', '3', 'd', '4', 'd', '5']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.a, '1')
    t.assert.strictEqual(req.headers.b, '2')
    t.assert.strictEqual(req.headers.c, '3')
    t.assert.strictEqual(req.headers.d, '4, 5')
    res.end()
  })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, () => { })
  })
})

test('handle headers with array', async (t) => {
  t.plan(4, { wait: true })
  const headers = { a: '1', b: '2', c: '3', d: ['4'] }

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.a, '1')
    t.assert.strictEqual(req.headers.b, '2')
    t.assert.strictEqual(req.headers.c, '3')
    t.assert.strictEqual(req.headers.d, '4')
    res.end()
  })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, () => { })
  })
})

test('handle multi-valued headers', async (t) => {
  t.plan(4, { wait: true })
  const headers = { a: '1', b: '2', c: '3', d: ['4', '5'] }

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual(req.headers.a, '1')
    t.assert.strictEqual(req.headers.b, '2')
    t.assert.strictEqual(req.headers.c, '3')
    t.assert.strictEqual(req.headers.d, '4, 5')
    res.end()
  })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, () => { })
  })
})

test('fail if headers array is odd', async (t) => {
  t.plan(2, { wait: true })
  const headers = ['a', '1', 'b', '2', 'c', '3', 'd']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'headers array must be even')
    })
  })
})

test('fail if headers is not an object or an array', async (t) => {
  t.plan(2, { wait: true })
  const headers = 'not an object or an array'

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.on('disconnect', () => {
      if (!client.closed && !client.destroyed) {
        t.assert.fail('unexpected disconnect')
      }
    })

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'headers must be an object or an array')
    })
  })
})

test('fail if duplicate content-length headers (different case)', async (t) => {
  t.plan(2, { wait: true })
  const headers = ['Content-Length', '5', 'content-length', '0']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.request({
      path: '/',
      method: 'POST',
      headers,
      body: 'hello'
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'duplicate content-length header')
    })
  })
})

test('fail if duplicate content-length headers (same case)', async (t) => {
  t.plan(2, { wait: true })
  const headers = ['content-length', '5', 'content-length', '0']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.request({
      path: '/',
      method: 'POST',
      headers,
      body: 'hello'
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'duplicate content-length header')
    })
  })
})

test('fail if duplicate host headers (different case)', async (t) => {
  t.plan(2, { wait: true })
  const headers = ['Host', 'example.com', 'host', 'evil.com']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'duplicate host header')
    })
  })
})

test('fail if duplicate host headers (same case)', async (t) => {
  t.plan(2, { wait: true })
  const headers = ['host', 'example.com', 'host', 'evil.com']

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => { res.end() })
  after(() => server.close())
  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.request({
      path: '/',
      method: 'GET',
      headers
    }, (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
      t.assert.strictEqual(err.message, 'duplicate host header')
    })
  })
})

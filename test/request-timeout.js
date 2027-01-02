'use strict'

const { resolve: pathResolve } = require('node:path')
const { test, after, beforeEach } = require('node:test')
const { createReadStream, writeFileSync, unlinkSync } = require('node:fs')
const { Client, errors } = require('..')
const { createServer } = require('node:http')
const EventEmitter = require('node:events')
const FakeTimers = require('@sinonjs/fake-timers')
const { AbortController } = require('abort-controller')
const {
  pipeline,
  Readable,
  Writable,
  PassThrough
} = require('node:stream')
const {
  tick: fastTimersTick,
  reset: resetFastTimers
} = require('../lib/util/timers')

beforeEach(() => {
  resetFastTimers()
})

function tickOnConnect (client, tick) {
  client.once('connect', () => {
    process.nextTick(tick)
  })
}

test('request timeout', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 2000)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { headersTimeout: 500 })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('request timeout with readable body', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
  })
  after(() => server.close())

  const tempfile = pathResolve(__dirname, 'request-timeout.10mb.bin')
  writeFileSync(tempfile, Buffer.alloc(10 * 1024 * 1024))
  after(() => unlinkSync(tempfile))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { headersTimeout: 1e3 })
    after(() => client.destroy())

    const body = createReadStream(tempfile)
    client.request({ path: '/', method: 'POST', body }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('body timeout', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { bodyTimeout: 50 })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET' }, (err, { body }) => {
      t.assert.ifError(err)
      body.on('data', () => {
        clock.tick(100)
        fastTimersTick(100)
      }).on('error', (err) => {
        t.assert.ok(err instanceof errors.BodyTimeoutError)
      })
    })
  })
})

test('overridden request timeout', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(100)
    fastTimersTick(100)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { headersTimeout: 500 })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET', headersTimeout: 50 }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('overridden body timeout', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { bodyTimeout: 500 })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      fastTimersTick()
      fastTimersTick()
    })

    client.request({ path: '/', method: 'GET', bodyTimeout: 50 }, (err, { body }) => {
      t.assert.ifError(err)
      body.on('data', () => {
        fastTimersTick()
        fastTimersTick()
      }).on('error', (err) => {
        t.assert.ok(err instanceof errors.BodyTimeoutError)
      })
    })
  })
})

test('With EE signal', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(100)
    fastTimersTick(100)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    const ee = new EventEmitter()
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET', signal: ee }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('With abort-controller signal', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(100)
    fastTimersTick(100)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    const abortController = new AbortController()
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET', signal: abortController.signal }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('Abort before timeout (EE)', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const ee = new EventEmitter()
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    ee.emit('abort')
    clock.tick(50)
    fastTimersTick(50)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET', signal: ee }, (err, response) => {
      t.assert.ok(err instanceof errors.RequestAbortedError)
      clock.tick(100)
      fastTimersTick(100)
    })
  })
})

test('Abort before timeout (abort-controller)', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const abortController = new AbortController()
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    abortController.abort()
    clock.tick(50)
    fastTimersTick(50)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET', signal: abortController.signal }, (err, response) => {
      t.assert.ok(err instanceof errors.RequestAbortedError)
      clock.tick(100)
      fastTimersTick(100)
    })
  })
})

test('Timeout with pipelining', async (t) => {
  t.plan(3, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(50)
    fastTimersTick(50)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 10,
      headersTimeout: 50
    })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('Global option', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(100)
    fastTimersTick(100)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('Request options overrides global option', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 100)
    clock.tick(100)
    fastTimersTick(100)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 50
    })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(50)
      fastTimersTick(50)
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('client.destroy should cancel the timeout', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 100
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.ClientDestroyedError)
    })

    client.destroy(err => {
      t.assert.ifError(err)
    })
  })
})

test('client.close should wait for the timeout', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 100
    })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(100)
      fastTimersTick(100)
    })

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })

    client.close((err) => {
      t.assert.ifError(err)
    })
  })
})

test('Validation', async (t) => {
  t.plan(4, { wait: true })

  try {
    const client = new Client('http://localhost:3000', {
      headersTimeout: 'foobar'
    })
    after(() => client.destroy())
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  }

  try {
    const client = new Client('http://localhost:3000', {
      headersTimeout: -1
    })
    after(() => client.destroy())
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  }

  try {
    const client = new Client('http://localhost:3000', {
      bodyTimeout: 'foobar'
    })
    after(() => client.destroy())
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  }

  try {
    const client = new Client('http://localhost:3000', {
      bodyTimeout: -1
    })
    after(() => client.destroy())
  } catch (err) {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  }
})

test('Disable request timeout', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 32e3)
    clock.tick(33e3)
    fastTimersTick(33e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 0,
      connectTimeout: 0
    })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ifError(err)
      const bufs = []
      response.body.on('data', (buf) => {
        bufs.push(buf)
      })
      response.body.on('end', () => {
        t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
      })
    })

    clock.tick(31e3)
    fastTimersTick(31e3)
  })
})

test('Disable request timeout for a single request', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 32e3)
    clock.tick(33e3)
    fastTimersTick(33e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 0,
      connectTimeout: 0
    })
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET' }, (err, response) => {
      t.assert.ifError(err)
      const bufs = []
      response.body.on('data', (buf) => {
        bufs.push(buf)
      })
      response.body.on('end', () => {
        t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
      })
    })

    clock.tick(31e3)
    fastTimersTick(31e3)
  })
})

test('stream timeout', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 301e3)
    clock.tick(301e3)
    fastTimersTick(301e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, { connectTimeout: 0 })
    after(() => client.destroy())

    client.stream({
      path: '/',
      method: 'GET',
      opaque: new PassThrough()
    }, (result) => {
      t.assert.fail('Should not be called')
    }, (err) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('stream custom timeout', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      res.end('hello')
    }, 31e3)
    clock.tick(31e3)
    fastTimersTick(31e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 30e3
    })
    after(() => client.destroy())

    client.stream({
      path: '/',
      method: 'GET',
      opaque: new PassThrough()
    }, (result) => {
      t.assert.fail('Should not be called')
    }, (err) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })
  })
})

test('pipeline timeout', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      req.pipe(res)
    }, 301e3)
    clock.tick(301e3)
    fastTimersTick(301e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    const buf = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf)
          this.push(null)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, (result) => {
        t.assert.fail('Should not be called')
      }, (e) => {
        t.assert.fail('Should not be called')
      }),
      new Writable({
        write (chunk, encoding, callback) {
          callback()
        },
        final (callback) {
          callback()
        }
      }),
      (err) => {
        t.assert.ok(err instanceof errors.HeadersTimeoutError)
      }
    )
  })
})

test('pipeline timeout', async (t) => {
  t.plan(1, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    setTimeout(() => {
      req.pipe(res)
    }, 31e3)
    clock.tick(31e3)
    fastTimersTick(31e3)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      headersTimeout: 30e3
    })
    after(() => client.destroy())

    const buf = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf)
          this.push(null)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, (result) => {
        t.assert.fail('Should not be called')
      }, (e) => {
        t.assert.fail('Should not be called')
      }),
      new Writable({
        write (chunk, encoding, callback) {
          callback()
        },
        final (callback) {
          callback()
        }
      }),
      (err) => {
        t.assert.ok(err instanceof errors.HeadersTimeoutError)
      }
    )
  })
})

test('client.close should not deadlock', async (t) => {
  t.plan(2, { wait: true })

  const clock = FakeTimers.install({
    shouldClearNativeTimers: true,
    toFake: ['setTimeout', 'clearTimeout']
  })
  after(() => clock.uninstall())

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      bodyTimeout: 200,
      headersTimeout: 100
    })
    after(() => client.destroy())

    tickOnConnect(client, () => {
      clock.tick(100)
      fastTimersTick(100)
    })

    client.request({
      path: '/',
      method: 'GET'
    }, (err, response) => {
      t.assert.ok(err instanceof errors.HeadersTimeoutError)
    })

    client.close((err) => {
      t.assert.ifError(err)
    })
  })
})

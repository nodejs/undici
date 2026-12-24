'use strict'

const assert = require('node:assert')
const https = require('node:https')
const net = require('node:net')
const { Readable } = require('node:stream')
const { test, after } = require('node:test')
const { Client, Pool, errors } = require('../..')
const { createServer } = require('node:http')
const pem = require('@metcoder95/https-pem')

const { kSocket } = require('../../lib/core/symbols')
const { wrapWithAsyncIterable, maybeWrapStream, consts } = require('../utils/async-iterators')

const { closeServerAsPromise } = require('../utils/node-http')

class IteratorError extends Error {}

test('GET errors and reconnect with pipelining 1', async (t) => {
  t.plan(9, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })

  server.once('request', (req, res) => {
    // first request received, destroying
    t.assert.ok(1)
    res.socket.destroy()

    server.once('request', (req, res) => {
      t.assert.strictEqual('/', req.url)
      t.assert.strictEqual('GET', req.method)
      res.setHeader('content-type', 'text/plain')
      res.end('hello')
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 1
    })
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET', idempotent: false, opaque: 'asd' }, (err, data) => {
      t.assert.ok(err instanceof Error) // we are expecting an error
      t.assert.strictEqual(data.opaque, 'asd')
    })

    client.request({ path: '/', method: 'GET' }, (err, { statusCode, headers, body }) => {
      t.assert.ifError(err)
      t.assert.strictEqual(statusCode, 200)
      t.assert.strictEqual(headers['content-type'], 'text/plain')
      const bufs = []
      body.on('data', (buf) => {
        bufs.push(buf)
      })
      body.on('end', () => {
        t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
      })
    })
  })
})

test('GET errors and reconnect with pipelining 3', async (t) => {
  const server = createServer({ joinDuplicateHeaders: true })
  const requestsThatWillError = 3
  let requests = 0

  t.plan(6 + requestsThatWillError * 3, { wait: true })

  server.on('request', (req, res) => {
    if (requests++ < requestsThatWillError) {
      // request received, destroying
      t.assert.ok(1)

      // socket might not be there if it was destroyed by another
      // pipelined request
      if (res.socket) {
        res.socket.destroy()
      }
    } else {
      t.assert.strictEqual('/', req.url)
      t.assert.strictEqual('GET', req.method)
      res.setHeader('content-type', 'text/plain')
      res.end('hello')
    }
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    t.after(client.destroy.bind(client))

    // all of these will error
    for (let i = 0; i < 3; i++) {
      client.request({ path: '/', method: 'GET', idempotent: false, opaque: 'asd' }, (err, data) => {
        t.assert.ok(err instanceof Error) // we are expecting an error
        t.assert.strictEqual(data.opaque, 'asd')
      })
    }

    // this will be queued up
    client.request({ path: '/', method: 'GET', idempotent: false }, (err, { statusCode, headers, body }) => {
      t.assert.ifError(err)
      t.assert.strictEqual(statusCode, 200)
      t.assert.strictEqual(headers['content-type'], 'text/plain')
      const bufs = []
      body.on('data', (buf) => {
        bufs.push(buf)
      })
      body.on('end', () => {
        t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
      })
    })
  })
})

function installErrorAndReconnectServer (server, p, { contentLength, trackPostWithPlan }) {
  let sawPost = false
  let sawGet = false

  server.on('request', (req, res) => {
    if (req.method === 'GET') {
      if (sawGet) {
        req.socket?.destroy()
        return
      }

      sawGet = true
      p.strictEqual('/', req.url)
      p.strictEqual('GET', req.method)
      res.setHeader('content-type', 'text/plain')
      res.end('hello')
      return
    }

    if (sawPost) {
      // Node.js 26 can surface additional POST attempts around the queued GET.
      // Tear them down and keep the test focused on the reconnect behavior.
      req.resume()
      req.socket?.destroy()
      return
    }

    sawPost = true

    if (trackPostWithPlan) {
      p.strictEqual('/', req.url)
      p.strictEqual('POST', req.method)
      p.strictEqual(req.headers['content-length'], contentLength)
    } else {
      assert.strictEqual('/', req.url)
      assert.strictEqual('POST', req.method)
      assert.strictEqual(req.headers['content-length'], contentLength)
    }

    const bufs = []
    req.on('data', (buf) => {
      bufs.push(buf)
    })

    req.on('aborted', () => {
      // we will abruptly close the connection here
      // but this will still end
      if (trackPostWithPlan) {
        p.strictEqual('a string', Buffer.concat(bufs).toString('utf8'))
      } else {
        assert.strictEqual('a string', Buffer.concat(bufs).toString('utf8'))
      }
    })
  })
}

function errorAndPipelining (type) {
  test(`POST with a ${type} that errors and pipelining 1 should reconnect`, async (t) => {
    const trackPostWithPlan = type !== consts.STREAM
    t.plan(trackPostWithPlan ? 12 : 8, { wait: true })

    const server = createServer({ joinDuplicateHeaders: true })
    installErrorAndReconnectServer(server, t.assert, {
      contentLength: '42',
      trackPostWithPlan
    })
    t.after(closeServerAsPromise(server))

    server.listen(0, () => {
      const client = new Client(`http://localhost:${server.address().port}`)
      t.after(client.destroy.bind(client))

      client.request({
        path: '/',
        method: 'POST',
        headers: {
          // higher than the length of the string
          'content-length': 42
        },
        opaque: 'asd',
        body: maybeWrapStream(new Readable({
          read () {
            this.push('a string')
            this.destroy(new Error('kaboom'))
          }
        }), type)
      }, (err, data) => {
        t.assert.strictEqual(err.message, 'kaboom')
        t.assert.strictEqual(data.opaque, 'asd')
      })

      // this will be queued up
      client.request({ path: '/', method: 'GET', idempotent: false }, (err, { statusCode, headers, body }) => {
        t.assert.ifError(err)
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['content-type'], 'text/plain')
        const bufs = []
        body.on('data', (buf) => {
          bufs.push(buf)
        })
        body.on('end', () => {
          t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
        })
      })
    })
  })
}

errorAndPipelining(consts.STREAM)
errorAndPipelining(consts.ASYNC_ITERATOR)

function errorAndChunkedEncodingPipelining (type) {
  test(`POST with chunked encoding, ${type} body that errors and pipelining 1 should reconnect`, async (t) => {
    const trackPostWithPlan = type !== consts.STREAM
    t.plan(trackPostWithPlan ? 12 : 8, { wait: true })

    const server = createServer({ joinDuplicateHeaders: true })
    installErrorAndReconnectServer(server, t.assert, {
      contentLength: undefined,
      trackPostWithPlan
    })
    t.after(closeServerAsPromise(server))

    server.listen(0, () => {
      const client = new Client(`http://localhost:${server.address().port}`)
      t.after(client.destroy.bind(client))

      client.request({
        path: '/',
        method: 'POST',
        opaque: 'asd',
        body: maybeWrapStream(new Readable({
          read () {
            this.push('a string')
            this.destroy(new Error('kaboom'))
          }
        }), type)
      }, (err, data) => {
        t.assert.strictEqual(err.message, 'kaboom')
        t.assert.strictEqual(data.opaque, 'asd')
      })

      // this will be queued up
      client.request({ path: '/', method: 'GET' }, (err, { statusCode, headers, body }) => {
        t.assert.ifError(err)
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['content-type'], 'text/plain')
        const bufs = []
        body.on('data', (buf) => {
          bufs.push(buf)
        })
        body.on('end', () => {
          t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
        })
      })
    })
  })
}

errorAndChunkedEncodingPipelining(consts.STREAM)
errorAndChunkedEncodingPipelining(consts.ASYNC_ITERATOR)

test('invalid options throws', (t, done) => {
  try {
    new Client({ port: 'foobar', protocol: 'https:' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'Invalid URL: port must be a valid integer or a string representation of an integer.')
  }

  try {
    new Client(new URL('http://asd:200/somepath')) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid url')
  }

  try {
    new Client(new URL('http://asd:200?q=asd')) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid url')
  }

  try {
    new Client(new URL('http://asd:200#asd')) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid url')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      socketPath: 1
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid socketPath')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      keepAliveTimeout: 'asd'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid keepAliveTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      localAddress: 123
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'localAddress must be valid string IP address')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      localAddress: 'abcd123'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'localAddress must be valid string IP address')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      keepAliveMaxTimeout: 'asd'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid keepAliveMaxTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      keepAliveMaxTimeout: 0
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid keepAliveMaxTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      keepAliveTimeoutThreshold: 'asd'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid keepAliveTimeoutThreshold')
  }

  try {
    new Client({ // eslint-disable-line
      protocol: 'asd'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'Invalid URL protocol: the URL must start with `http:` or `https:`.')
  }

  try {
    new Client({ // eslint-disable-line
      hostname: 1
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'Invalid URL hostname: the hostname must be a string or null/undefined.')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      maxHeaderSize: 'asd'
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid maxHeaderSize')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      maxHeaderSize: 0
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid maxHeaderSize')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      maxHeaderSize: 0
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid maxHeaderSize')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      maxHeaderSize: -10
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid maxHeaderSize')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      maxHeaderSize: 1.5
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid maxHeaderSize')
  }

  try {
    new Client(1) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'Invalid URL: The URL argument must be a non-null object.')
  }

  try {
    const client = new Client(new URL('http://localhost:200'))
    client.destroy(null, null)
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid callback')
  }

  try {
    const client = new Client(new URL('http://localhost:200'))
    client.close(null, null)
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid callback')
  }

  try {
    new Client(new URL('http://localhost:200'), { maxKeepAliveTimeout: 1e3 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'unsupported maxKeepAliveTimeout, use keepAliveMaxTimeout instead')
  }

  try {
    new Client(new URL('http://localhost:200'), { keepAlive: false }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'unsupported keepAlive, use pipelining=0 instead')
  }

  try {
    new Client(new URL('http://localhost:200'), { idleTimeout: 30e3 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'unsupported idleTimeout, use keepAliveTimeout instead')
  }

  try {
    new Client(new URL('http://localhost:200'), { socketTimeout: 30e3 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'unsupported socketTimeout, use headersTimeout & bodyTimeout instead')
  }

  try {
    new Client(new URL('http://localhost:200'), { requestTimeout: 30e3 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'unsupported requestTimeout, use headersTimeout & bodyTimeout instead')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectTimeout: -1 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid connectTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectTimeout: Infinity }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid connectTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectTimeout: 'asd' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'invalid connectTimeout')
  }

  try {
    new Client(new URL('http://localhost:200'), { connect: 'asd' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connect must be a function or an object')
  }

  try {
    new Client(new URL('http://localhost:200'), { connect: -1 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connect must be a function or an object')
  }

  try {
    new Pool(new URL('http://localhost:200'), { connect: 'asd' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connect must be a function or an object')
  }

  try {
    new Pool(new URL('http://localhost:200'), { connect: -1 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connect must be a function or an object')
  }

  try {
    new Client(new URL('http://localhost:200'), { maxCachedSessions: -10 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'maxCachedSessions must be a positive integer or zero')
  }

  try {
    new Client(new URL('http://localhost:200'), { maxCachedSessions: 'foo' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'maxCachedSessions must be a positive integer or zero')
  }

  try {
    new Client(new URL('http://localhost:200'), { maxRequestsPerClient: 'foo' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'maxRequestsPerClient must be a positive number')
  }

  try {
    new Client(new URL('http://localhost:200'), { autoSelectFamilyAttemptTimeout: 'foo' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'autoSelectFamilyAttemptTimeout must be a positive number')
  }

  try {
    new Client(new URL('http://localhost:200'), { initialWindowSize: 'foo' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { initialWindowSize: 0 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { initialWindowSize: -1 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { initialWindowSize: 1.5 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectionWindowSize: 'foo' }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectionWindowSize: 0 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectionWindowSize: -1 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { connectionWindowSize: 1.5 }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { // eslint-disable-line
      h2Options: {
        settings: { initialWindowSize: 'foo' }
      }
    })
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.settings.initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { settings: { initialWindowSize: 0 }} }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.settings.initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { settings: { initialWindowSize: -1 }} }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.settings.initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { settings: { initialWindowSize: 1.5 }} }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.settings.initialWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { connectionWindowSize: 'foo' } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { connectionWindowSize: 0 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { connectionWindowSize: -1 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { connectionWindowSize: 1.5 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.connectionWindowSize must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { useH2c: 'foo' } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.useH2c must be a valid boolean value')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { useH2c: 0 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.useH2c must be a valid boolean value')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { useH2c: -1 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.useH2c must be a valid boolean value')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { pingInterval: 'foo' } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.pingInterval must be a positive integer, greater or equal to 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { pingInterval: -1 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.pingInterval must be a positive integer, greater or equal to 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { pingInterval: 1.5 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.pingInterval must be a positive integer, greater or equal to 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { maxConcurrentStreams: 'foo' } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.maxConcurrentStreams must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { maxConcurrentStreams: 0 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.maxConcurrentStreams must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { maxConcurrentStreams: -1 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.maxConcurrentStreams must be a positive integer, greater than 0')
  }

  try {
    new Client(new URL('http://localhost:200'), { h2Options: { maxConcurrentStreams: 1.5 } }) // eslint-disable-line
    assert.ok(0)
  } catch (err) {
    assert.ok(err instanceof errors.InvalidArgumentError)
    assert.strictEqual(err.message, 'h2Options.maxConcurrentStreams must be a positive integer, greater than 0')
  }

  done()
})

test('POST which fails should error response', async (t) => {
  t.plan(6, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    req.once('data', () => {
      res.destroy()
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    function checkError (err) {
      // Different platforms error with different codes...
      t.assert.ok(
        err.code === 'EPIPE' ||
        err.code === 'ECONNRESET' ||
        err.code === 'UND_ERR_SOCKET' ||
        err.message === 'other side closed'
      )
    }

    {
      const body = new Readable({ read () {} })
      body.push('asd')
      body.on('error', (err) => {
        checkError(err)
      })

      client.request({
        path: '/',
        method: 'POST',
        body
      }, (err) => {
        checkError(err)
      })
    }

    {
      const body = new Readable({ read () {} })
      body.push('asd')
      body.on('error', (err) => {
        checkError(err)
      })

      client.request({
        path: '/',
        method: 'POST',
        headers: {
          'content-length': 100
        },
        body
      }, (err) => {
        checkError(err)
      })
    }

    {
      const body = wrapWithAsyncIterable(['asd'], true)

      client.request({
        path: '/',
        method: 'POST',
        body
      }, (err) => {
        checkError(err)
      })
    }

    {
      const body = wrapWithAsyncIterable(['asd'], true)

      client.request({
        path: '/',
        method: 'POST',
        headers: {
          'content-length': 100
        },
        body
      }, (err) => {
        checkError(err)
      })
    }
  })
})

test('client destroy cleanup', async (t) => {
  t.plan(3, { wait: true })

  const _err = new Error('kaboom')
  let client
  const server = createServer({ joinDuplicateHeaders: true })
  server.once('request', (req, res) => {
    req.once('data', () => {
      client.destroy(_err, (err) => {
        t.assert.ifError(err)
      })
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    const body = new Readable({ read () {} })
    body.push('asd')
    body.on('error', (err) => {
      t.assert.strictEqual(err, _err)
    })

    client.request({
      path: '/',
      method: 'POST',
      body
    }, (err, data) => {
      t.assert.strictEqual(err, _err)
    })
  })
})

test('throwing async-iterator causes error', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end(Buffer.alloc(4 + 1, 'a'))
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({
      method: 'POST',
      path: '/',
      body: (async function * () {
        yield 'hello'
        throw new IteratorError('bad iterator')
      })()
    }, (err) => {
      t.assert.ok(err instanceof IteratorError)
    })
  })
})

test('client async-iterator destroy cleanup', async (t) => {
  t.plan(2, { wait: true })

  const _err = new Error('kaboom')
  let client
  const server = createServer({ joinDuplicateHeaders: true })
  server.once('request', (req, res) => {
    req.once('data', () => {
      client.destroy(_err, (err) => {
        t.assert.ifError(err)
      })
    })
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    const body = wrapWithAsyncIterable(['asd'], true)

    client.request({
      path: '/',
      method: 'POST',
      body
    }, (err, data) => {
      t.assert.strictEqual(err, _err)
    })
  })
})

test('GET errors body', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.once('request', (req, res) => {
    res.write('asd')
    setTimeout(() => {
      res.destroy()
    }, 19)
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET' }, (err, { statusCode, headers, body }) => {
      t.assert.ifError(err)
      body.resume()
      body.on('error', err => (
        t.assert.ok(err)
      ))
    })
  })
})

test('validate request body', async (t) => {
  t.plan(6, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('asd')
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(() => { return client.close() })

    client.request({
      path: '/',
      method: 'POST',
      body: /asdasd/
    }, (err, data) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })

    client.request({
      path: '/',
      method: 'POST',
      body: 0
    }, (err, data) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })

    client.request({
      path: '/',
      method: 'POST',
      body: false
    }, (err, data) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })

    client.request({
      path: '/',
      method: 'POST',
      body: ''
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
    })

    client.request({
      path: '/',
      method: 'POST',
      body: new Uint8Array()
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
    })

    client.request({
      path: '/',
      method: 'POST',
      body: Buffer.alloc(10)
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
    })
  })
})

function socketFailWrite (type) {
  test(`socket fail while writing ${type} request body`, async (t) => {
    t.plan(2, { wait: true })

    const server = createServer({ joinDuplicateHeaders: true })
    server.once('request', (req, res) => {
    })
    t.after(closeServerAsPromise(server))

    server.listen(0, () => {
      const client = new Client(`http://localhost:${server.address().port}`)
      t.after(client.destroy.bind(client))

      const preBody = new Readable({ read () {} })
      preBody.push('asd')
      const body = maybeWrapStream(preBody, type)
      client.on('connect', () => {
        process.nextTick(() => {
          client[kSocket].destroy('kaboom')
        })
      })

      client.request({
        path: '/',
        method: 'POST',
        body
      }, (err) => {
        t.assert.ok(err)
      })
      client.close((err) => {
        t.assert.ifError(err)
      })
    })
  })
}
socketFailWrite(consts.STREAM)
socketFailWrite(consts.ASYNC_ITERATOR)

function socketFailEndWrite (type) {
  test(`socket fail while ending ${type} request body`, async (t) => {
    t.plan(3, { wait: true })

    const server = createServer({ joinDuplicateHeaders: true })
    server.once('request', (req, res) => {
      res.end()
    })
    t.after(closeServerAsPromise(server))

    server.listen(0, () => {
      const client = new Client(`http://localhost:${server.address().port}`, {
        pipelining: 2
      })
      t.after(client.destroy.bind(client))

      const _err = new Error('kaboom')
      client.on('connect', () => {
        process.nextTick(() => {
          client[kSocket].destroy(_err)
        })
      })
      const preBody = new Readable({ read () {} })
      preBody.push(null)
      const body = maybeWrapStream(preBody, type)

      client.request({
        path: '/',
        method: 'POST',
        body
      }, (err) => {
        t.assert.strictEqual(err, _err)
      })
      client.close((err) => {
        t.assert.ifError(err)
        client.close((err) => {
          t.assert.ok(err instanceof errors.ClientDestroyedError)
        })
      })
    })
  })
}

socketFailEndWrite(consts.STREAM)
socketFailEndWrite(consts.ASYNC_ITERATOR)

test('queued request should not fail on socket destroy', async (t) => {
  t.plan(4, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 1
    })
    t.after(client.destroy.bind(client))

    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume().on('error', () => {
        t.assert.ok(1)
      })
      client[kSocket].destroy()
      client.request({
        path: '/',
        method: 'GET'
      }, (err, data) => {
        t.assert.ifError(err)
        data.body.resume().on('end', () => {
          t.assert.ok(1)
        })
      })
    })
  })
})

test('queued request should fail on client destroy', async (t) => {
  t.plan(6, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 1
    })
    t.after(client.destroy.bind(client))

    let requestErrored = false
    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
        .on('error', () => {
          t.assert.ok(1)
        })
      client.destroy((err) => {
        t.assert.ifError(err)
        t.assert.strictEqual(requestErrored, true)
      })
    })
    client.request({
      path: '/',
      method: 'GET',
      opaque: 'asd'
    }, (err, data) => {
      requestErrored = true
      t.assert.ok(err)
      t.assert.strictEqual(data.opaque, 'asd')
    })
  })
})

test('retry idempotent inflight', async (t) => {
  t.plan(3, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    t.after(() => { return client.close() })

    client.request({
      path: '/',
      method: 'POST',
      body: new Readable({
        read () {
          this.destroy(new Error('kaboom'))
        }
      })
    }, (err) => {
      t.assert.ok(err)
    })
    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
    })
    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()
    })
  })
})

test('invalid opts', async (t) => {
  t.plan(7, { wait: true })

  const client = new Client('http://localhost:5000')
  client.request(null, (err) => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  })
  client.pipeline(null).on('error', (err) => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  })
  client.request({
    path: '/',
    method: 'GET',
    highWaterMark: '1000'
  }, (err) => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid highWaterMark')
  })
  client.request({
    path: '/',
    method: 'GET',
    highWaterMark: -1
  }, (err) => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid highWaterMark')
  })
  client.request({
    path: '/',
    method: 'GET',
    highWaterMark: Number.NaN
  }, (err) => {
    t.assert.ok(err instanceof errors.InvalidArgumentError)
    t.assert.strictEqual(err.message, 'invalid highWaterMark')
  })
})

test('default port for http and https', async (t) => {
  t.plan(4)

  try {
    new Client(new URL('http://localhost:80')) // eslint-disable-line
    t.assert.ok('Should not throw')
  } catch (err) {
    t.assert.fail(err)
  }

  try {
    new Client(new URL('http://localhost')) // eslint-disable-line
    t.assert.ok('Should not throw')
  } catch (err) {
    t.assert.fail(err)
  }

  try {
    new Client(new URL('https://localhost:443')) // eslint-disable-line
    t.assert.ok('Should not throw')
  } catch (err) {
    t.assert.fail(err)
  }

  try {
    new Client(new URL('https://localhost')) // eslint-disable-line
    t.assert.ok('Should not throw')
  } catch (err) {
    t.assert.fail(err)
  }
})

test('CONNECT throws in next tick', async (t) => {
  t.plan(3, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body
        .on('end', () => {
          let ticked = false
          client.request({
            path: '/',
            method: 'CONNECT'
          }, (err) => {
            t.assert.ok(err)
            t.assert.strictEqual(ticked, true)
          })
          ticked = true
        })
        .resume()
    })
  })
})

test('invalid signal', async (t) => {
  t.plan(8, { wait: true })

  const client = new Client('http://localhost:3333')
  t.after(client.destroy.bind(client))

  let ticked = false
  client.request({ path: '/', method: 'GET', signal: {}, opaque: 'asd' }, (err, { opaque }) => {
    t.assert.strictEqual(ticked, true)
    t.assert.strictEqual(opaque, 'asd')
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  })
  client.pipeline({ path: '/', method: 'GET', signal: {} }, () => {})
    .on('error', (err) => {
      t.assert.strictEqual(ticked, true)
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })
  client.stream({ path: '/', method: 'GET', signal: {}, opaque: 'asd' }, () => {}, (err, { opaque }) => {
    t.assert.strictEqual(ticked, true)
    t.assert.strictEqual(opaque, 'asd')
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  })
  ticked = true
})

test('invalid body chunk does not crash', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({
      path: '/',
      body: new Readable({
        objectMode: true,
        read () {
          this.push({})
        }
      }),
      method: 'GET'
    }, (err) => {
      t.assert.strictEqual(err.code, 'ERR_INVALID_ARG_TYPE')
    })
  })
})

test('socket errors', async (t) => {
  t.plan(2, { wait: true })
  const client = new Client('http://localhost:5554')
  t.after(client.destroy.bind(client))

  client.request({ path: '/', method: 'GET' }, (err, data) => {
    t.assert.ok(err)
    // TODO: Why UND_ERR_SOCKET?
    t.assert.ok(err.code === 'ECONNREFUSED' || err.code === 'UND_ERR_SOCKET', err.code)
  })
})

test('headers overflow', (t, done) => {
  t.plan(2)
  const server = createServer({ joinDuplicateHeaders: true })
  server.on('request', (req, res) => {
    res.writeHead(200, {
      'x-test-1': '1',
      'x-test-2': '2'
    })
    res.end()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      maxHeaderSize: 10
    })
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET' }, (err, data) => {
      t.assert.ok(err)
      t.assert.strictEqual(err.code, 'UND_ERR_HEADERS_OVERFLOW')
      done()
    })
  })
})

test('SocketError should expose socket details (net)', async (t) => {
  t.plan(8, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })

  server.once('request', (req, res) => {
    res.destroy()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET' }, (err, data) => {
      t.assert.ok(err instanceof errors.SocketError)
      if (err.socket.remoteFamily === 'IPv4') {
        t.assert.strictEqual(err.socket.remoteFamily, 'IPv4')
        t.assert.strictEqual(err.socket.localAddress, '127.0.0.1')
        t.assert.strictEqual(err.socket.remoteAddress, '127.0.0.1')
      } else {
        t.assert.strictEqual(err.socket.remoteFamily, 'IPv6')
        t.assert.strictEqual(err.socket.localAddress, '::1')
        t.assert.strictEqual(err.socket.remoteAddress, '::1')
      }
      t.assert.ok(typeof err.socket.localPort === 'number')
      t.assert.ok(typeof err.socket.remotePort === 'number')
      t.assert.ok(typeof err.socket.bytesWritten === 'number')
      t.assert.ok(typeof err.socket.bytesRead === 'number')
    })
  })
})

test('SocketError should expose socket details (tls)', async (t) => {
  t.plan(8, { wait: true })

  const server = https.createServer({ ...pem, joinDuplicateHeaders: true })

  server.once('request', (req, res) => {
    res.destroy()
  })
  t.after(closeServerAsPromise(server))

  server.listen(0, () => {
    const client = new Client(`https://localhost:${server.address().port}`, {
      tls: {
        rejectUnauthorized: false
      }
    })
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET' }, (err, data) => {
      t.assert.ok(err instanceof errors.SocketError)
      if (err.socket.remoteFamily === 'IPv4') {
        t.assert.strictEqual(err.socket.remoteFamily, 'IPv4')
        t.assert.strictEqual(err.socket.localAddress, '127.0.0.1')
        t.assert.strictEqual(err.socket.remoteAddress, '127.0.0.1')
      } else {
        t.assert.strictEqual(err.socket.remoteFamily, 'IPv6')
        t.assert.strictEqual(err.socket.localAddress, '::1')
        t.assert.strictEqual(err.socket.remoteAddress, '::1')
      }
      t.assert.ok(typeof err.socket.localPort === 'number')
      t.assert.ok(typeof err.socket.remotePort === 'number')
      t.assert.ok(typeof err.socket.bytesWritten === 'number')
      t.assert.ok(typeof err.socket.bytesRead === 'number')
    })
  })
})

test('parser error', async (t) => {
  t.plan(2, { wait: true })

  const server = net.createServer({ joinDuplicateHeaders: true })
  server.once('connection', (socket) => {
    socket.write('asd\n\r213123')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.request({ path: '/', method: 'GET' }, (err) => {
      t.assert.ok(err)
      client.close((err) => {
        t.assert.ifError(err)
      })
    })
  })
})

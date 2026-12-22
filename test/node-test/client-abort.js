'use strict'

const { test } = require('node:test')
const { Client, errors } = require('../..')
const { createServer } = require('node:http')
const { Readable } = require('node:stream')

class OnAbortError extends Error {}

test('aborted response errors', async (t) => {
  t.plan(3, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true })
  server.once('request', (req, res) => {
    // TODO: res.write will cause body to emit 'error' twice
    // due to bug in readable-stream.
    res.end('asd')
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({ path: '/', method: 'GET' }, (err, { statusCode, headers, body }) => {
      t.assert.ifError(err)
      body.destroy()
      body
        .on('error', err => {
          t.assert.ok(err instanceof errors.RequestAbortedError)
        })
        .on('close', () => {
          t.assert.ok(1)
        })
    })
  })
})

test('aborted req', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end(Buffer.alloc(4 + 1, 'a'))
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.request({
      method: 'POST',
      path: '/',
      body: new Readable({
        read () {
          setImmediate(() => {
            this.destroy()
          })
        }
      })
    }, (err) => {
      t.assert.ok(err instanceof errors.RequestAbortedError)
    })
  })
})

test('abort', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end()
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.dispatch({
      method: 'GET',
      path: '/'
    }, {
      onRequestStart (controller) {
        setImmediate(() => controller.abort())
      },
      onResponseStart () {
        t.assert.ok(0)
      },
      onResponseData () {
        t.assert.ok(0)
      },
      onResponseEnd () {
        t.assert.ok(0)
      },
      onResponseError (_controller, err) {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      }
    })

    client.on('disconnect', () => {
      t.assert.ok(1)
    })
  })
})

test('abort pipelined', async (t) => {
  t.plan(6, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 2
    })
    t.after(client.destroy.bind(client))

    let counter = 0
    client.dispatch({
      method: 'GET',
      path: '/',
      blocking: false
    }, {
      onRequestStart (controller) {
        // This request will be retried
        if (counter++ === 1) {
          controller.abort()
        }
        t.assert.ok(1)
      },
      onResponseStart () {
        t.assert.ok(0)
      },
      onResponseData () {
        t.assert.ok(0)
      },
      onResponseEnd () {
        t.assert.ok(0)
      },
      onResponseError (_controller, err) {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      }
    })

    client.dispatch({
      method: 'GET',
      path: '/',
      blocking: false
    }, {
      onRequestStart (controller) {
        controller.abort()
      },
      onResponseStart () {
        t.assert.ok(0)
      },
      onResponseData () {
        t.assert.ok(0)
      },
      onResponseEnd () {
        t.assert.ok(0)
      },
      onResponseError (_controller, err) {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      }
    })

    client.on('disconnect', () => {
      t.assert.ok(1)
    })
  })
})

test('propagate unallowed throws in request.onError', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end()
  })
  t.after(server.close.bind(server))

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    t.after(client.destroy.bind(client))

    client.dispatch({
      method: 'GET',
      path: '/'
    }, {
      onRequestStart (controller) {
        setImmediate(() => controller.abort())
      },
      onResponseStart () {
        t.assert.ok(0)
      },
      onResponseData () {
        t.assert.ok(0)
      },
      onResponseEnd () {
        t.assert.ok(0)
      },
      onResponseError () {
        throw new OnAbortError('error')
      }
    })

    client.on('error', (err) => {
      t.assert.ok(err instanceof OnAbortError)
    })

    client.on('disconnect', () => {
      t.assert.ok(1)
    })
  })
})

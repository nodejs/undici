'use strict'

const { test, after } = require('node:test')
const { createSecureServer } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')

const { Client } = require('..')
const { kHTTP2Options } = require('../lib/core/symbols')

test('Should throw if bad allowH2 has been passed', async t => {
  t.plan(1, { wait: true })

  t.assert.throws(() => {
    // eslint-disable-next-line
    new Client('https://localhost:1000', {
      allowH2: 'true'
    })
  }, {
    message: 'allowH2 must be a valid boolean value'
  })
})

test('Should throw if bad maxConcurrentStreams has been passed', async t => {
  t.plan(2, { wait: true })

  t.assert.throws(() => {
    // eslint-disable-next-line
    new Client('https://localhost:1000', {
      allowH2: true,
      maxConcurrentStreams: {}
    })
  }, {
    message: 'maxConcurrentStreams must be a positive integer, greater than 0'
  })

  t.assert.throws(() => {
    // eslint-disable-next-line
    new Client('https://localhost:1000', {
      allowH2: true,
      maxConcurrentStreams: -1
    })
  }, {
    message: 'maxConcurrentStreams must be a positive integer, greater than 0'
  })
})

test('Should accept each h2Options field on its own', async t => {
  t.plan(3, { wait: true })

  const maxConcurrentStreams = new Client('https://localhost:1000', { allowH2: true, h2Options: { maxConcurrentStreams: 10 } })
  t.after(() => maxConcurrentStreams.close())
  t.assert.strictEqual(maxConcurrentStreams[kHTTP2Options].maxConcurrentStreams, 10)

  const connectionWindowSize = new Client('https://localhost:1000', { allowH2: true, h2Options: { connectionWindowSize: 65535 } })
  t.after(() => connectionWindowSize.close())
  t.assert.strictEqual(connectionWindowSize[kHTTP2Options].connectionWindowSize, 65535)

  const pingInterval = new Client('https://localhost:1000', { allowH2: true, h2Options: { pingInterval: 1000 } })
  t.after(() => pingInterval.close())
  t.assert.strictEqual(pingInterval[kHTTP2Options].pingInterval, 1000)
})

test(
  'Request should fail if allowH2 is false and server advertises h1 only',
  async t => {
    t.plan(1, { wait: true })

    const server = createSecureServer(
      {
        ...await pem.generate({ opts: { keySize: 2048 } }),
        allowHTTP1: false,
        ALPNProtocols: ['http/1.1']
      },
      (req, res) => {
        t.assert.fail('Should not create a valid h2 stream')
      }
    )

    after(() => server.close())
    await once(server.listen(0), 'listening')

    const client = new Client(`https://localhost:${server.address().port}`, {
      allowH2: false,
      connect: {
        rejectUnauthorized: false
      }
    })
    after(() => client.close())

    await t.assert.rejects(client.request({
      path: '/',
      method: 'GET',
      headers: {
        'x-my-header': 'foo'
      }
    }))
  })

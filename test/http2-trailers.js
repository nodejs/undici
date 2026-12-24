'use strict'

const { test, after } = require('node:test')
const { createSecureServer } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')

const { Client } = require('..')

test('Should handle http2 trailers', async t => {
  t.plan(4, { wait: true })

  const server = createSecureServer(pem)
  let client = null

  after(async () => {
    await client?.close()
    await new Promise(resolve => server.close(resolve))
  })

  server.on('stream', (stream) => {
    stream.respond({
      'content-type': 'text/plain; charset=utf-8',
      ':status': 200
    }, {
      waitForTrailers: true
    })

    stream.on('wantTrailers', () => {
      stream.sendTrailers({
        'x-trailer': 'hello'
      })
    })

    stream.end('hello h2!')
  })

  await once(server.listen(0, '127.0.0.1'), 'listening')

  client = new Client(`https://${server.address().address}:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  const { statusCode, headers, body, trailers } = await client.request({
    path: '/',
    method: 'PUT',
    body: 'hello'
  })

  t.assert.strictEqual(statusCode, 200)
  t.assert.strictEqual(headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(await body.text(), 'hello h2!')
  t.assert.deepStrictEqual(trailers, { 'x-trailer': 'hello' })
})

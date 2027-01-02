'use strict'

const { test, after } = require('node:test')
const { createSecureServer } = require('node:http2')
const { once } = require('node:events')

const pem = require('@metcoder95/https-pem')

const { Client } = require('..')

test('Should handle h2 continue', async t => {
  t.plan(7, { wait: true })

  const requestBody = []
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }), () => {})
  const responseBody = []

  server.on('checkContinue', (request, response) => {
    t.assert.strictEqual(request.headers.expect, '100-continue')
    t.assert.strictEqual(request.headers['x-my-header'], 'foo')
    t.assert.strictEqual(request.headers[':method'], 'POST')
    response.writeContinue()

    request.on('data', chunk => requestBody.push(chunk))

    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'x-custom-h2': 'foo'
    })
    response.end('hello h2!')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    expectContinue: true,
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  const response = await client.request({
    path: '/',
    method: 'POST',
    headers: {
      'x-my-header': 'foo'
    },
    expectContinue: true
  })

  response.body.on('data', chunk => {
    responseBody.push(chunk)
  })

  await once(response.body, 'end')

  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(response.headers['content-type'], 'text/plain; charset=utf-8')
  t.assert.strictEqual(response.headers['x-custom-h2'], 'foo')
  t.assert.strictEqual(Buffer.concat(responseBody).toString('utf-8'), 'hello h2!')
})

test('Should deliver an early final response to an Expect: 100-continue request without sending the body', async t => {
  t.plan(4, { wait: true })

  let requestBodyBytes = 0
  const server = createSecureServer(await pem.generate({ opts: { keySize: 2048 } }), () => {})

  server.on('checkContinue', (request, response) => {
    t.assert.strictEqual(request.headers.expect, '100-continue')
    request.on('data', chunk => { requestBodyBytes += chunk.length })

    // Answer from the header fields alone; do not send 100 (Continue).
    response.writeHead(401, { 'content-type': 'text/plain' })
    response.end('denied')
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`https://localhost:${server.address().port}`, {
    connect: {
      rejectUnauthorized: false
    },
    allowH2: true
  })
  after(() => client.close())

  client.on('disconnect', () => {
    if (!client.closed && !client.destroyed) {
      t.assert.fail('unexpected disconnect')
    }
  })

  const response = await client.request({
    path: '/',
    method: 'POST',
    headers: {
      'content-type': 'text/plain'
    },
    body: 'x'.repeat(1024),
    expectContinue: true
  })

  t.assert.strictEqual(response.statusCode, 401)
  t.assert.strictEqual(await response.body.text(), 'denied')
  t.assert.strictEqual(requestBodyBytes, 0)
})

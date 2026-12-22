'use strict'

const { test, after } = require('node:test')
const diagnosticsChannel = require('node:diagnostics_channel')
const { Client } = require('../../..')
const { createServer } = require('node:http')

test('Diagnostics channel - get', (t) => {
  t.plan(35)
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.setHeader('Content-Type', 'text/plain')
    res.setHeader('trailer', 'foo')
    res.write('hello')
    res.addTrailers({
      foo: 'oof'
    })
    res.end()
  })

  after(server.close.bind(server))

  const reqHeaders = {
    foo: undefined,
    bar: 'bar'
  }

  let _req
  diagnosticsChannel.channel('undici:request:create').subscribe(({ request }) => {
    _req = request
    t.assert.equal(request.origin, `http://localhost:${server.address().port}`)
    t.assert.equal(request.completed, false)
    t.assert.equal(request.method, 'GET')
    t.assert.equal(request.path, '/')
    t.assert.deepStrictEqual(request.headers, ['bar', 'bar'])
    request.addHeader('hello', 'world')
    t.assert.deepStrictEqual(request.headers, ['bar', 'bar', 'hello', 'world'])
  })

  let _connector
  diagnosticsChannel.channel('undici:client:beforeConnect').subscribe(({ connectParams, connector }) => {
    _connector = connector

    t.assert.equal(typeof _connector, 'function')
    t.assert.equal(Object.keys(connectParams).length, 7)

    const { host, hostname, protocol, port, servername } = connectParams

    t.assert.equal(host, `localhost:${server.address().port}`)
    t.assert.equal(hostname, 'localhost')
    t.assert.equal(port, String(server.address().port))
    t.assert.equal(protocol, 'http:')
    t.assert.equal(servername, null)
  })

  let _socket
  diagnosticsChannel.channel('undici:client:connected').subscribe(({ connectParams, socket, connector }) => {
    _socket = socket

    t.assert.equal(_connector, connector)
    t.assert.equal(Object.keys(connectParams).length, 7)

    const { host, hostname, protocol, port, servername } = connectParams

    t.assert.equal(host, `localhost:${server.address().port}`)
    t.assert.equal(hostname, 'localhost')
    t.assert.equal(port, String(server.address().port))
    t.assert.equal(protocol, 'http:')
    t.assert.equal(servername, null)
  })

  diagnosticsChannel.channel('undici:client:sendHeaders').subscribe(({ request, headers, socket }) => {
    t.assert.equal(_req, request)
    t.assert.equal(_socket, socket)

    const expectedHeaders = [
      'GET / HTTP/1.1',
      `host: localhost:${server.address().port}`,
      'connection: keep-alive',
      'bar: bar',
      'hello: world'
    ]

    t.assert.deepStrictEqual(headers, expectedHeaders.join('\r\n') + '\r\n')
  })

  diagnosticsChannel.channel('undici:request:headers').subscribe(({ request, response }) => {
    t.assert.equal(_req, request)
    t.assert.equal(response.statusCode, 200)
    const expectedHeaders = [
      Buffer.from('Content-Type'),
      Buffer.from('text/plain'),
      Buffer.from('trailer'),
      Buffer.from('foo'),
      Buffer.from('Date'),
      response.headers[5], // This is a date
      Buffer.from('Connection'),
      Buffer.from('keep-alive'),
      Buffer.from('Keep-Alive'),
      Buffer.from('timeout=5'),
      Buffer.from('Transfer-Encoding'),
      Buffer.from('chunked')
    ]
    t.assert.deepStrictEqual(response.headers, expectedHeaders)
    t.assert.equal(response.statusText, 'OK')
  })

  let bodySent = false
  diagnosticsChannel.channel('undici:request:bodySent').subscribe(({ request }) => {
    t.assert.equal(_req, request)
    bodySent = true
  })
  diagnosticsChannel.channel('undici:request:bodyChunkSent').subscribe(() => {
    t.assert.fail('should not emit undici:request:bodyChunkSent for GET requests')
  })

  let endEmitted = false

  return new Promise((resolve) => {
    const respChunks = []
    diagnosticsChannel.channel('undici:request:bodyChunkReceived').subscribe(({ chunk }) => {
      respChunks.push(chunk)
    })

    diagnosticsChannel.channel('undici:request:trailers').subscribe(({ request, trailers }) => {
      t.assert.equal(bodySent, true)
      t.assert.equal(request.completed, true)
      t.assert.equal(_req, request)
      // This event is emitted after the last chunk has been added to the body stream,
      // not when it was consumed by the application
      t.assert.equal(endEmitted, false)
      t.assert.deepStrictEqual(trailers, [Buffer.from('foo'), Buffer.from('oof')])

      const respData = Buffer.concat(respChunks)
      t.assert.deepStrictEqual(respData, Buffer.from('hello'))

      resolve()
    })

    server.listen(0, () => {
      const client = new Client(`http://localhost:${server.address().port}`, {
        keepAliveTimeout: 300e3
      })

      client.request({
        path: '/',
        method: 'GET',
        headers: reqHeaders
      }, (err, data) => {
        t.assert.ok(!err)
        client.close()

        data.body.on('end', function () {
          endEmitted = true
        })
      })
    })
  })
})

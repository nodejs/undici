'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http2')
const { once } = require('node:events')

const { Client } = require('..')

test('Should keep an empty value when merging duplicate request headers', async t => {
  const server = createServer()

  server.on('stream', (stream, headers) => {
    stream.respond({ ':status': 200 })
    stream.end(JSON.stringify([headers['x-empty-first'], headers['x-dup']]))
  })

  after(() => server.close())
  await once(server.listen(0), 'listening')

  const client = new Client(`http://localhost:${server.address().port}`, {
    allowH2: true,
    useH2c: true
  })
  after(() => client.close())

  const { body } = await client.request({
    path: '/',
    method: 'GET',
    headers: ['x-empty-first', '', 'x-empty-first', 'b', 'x-dup', 'a', 'x-dup', 'b']
  })

  t.assert.deepStrictEqual(await body.json(), [', b', 'a, b'])
})

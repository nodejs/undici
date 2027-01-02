'use strict'

const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { tspl } = require('@matteo.collina/tspl')
const { Client, MockAgent, interceptors } = require('../..')

async function startClient (statusCode, headers) {
  const server = createServer((req, res) => {
    res.writeHead(statusCode, headers).end()
  })
  server.listen(0)
  after(() => server.close())
  await once(server, 'listening')

  const client = new Client(`http://localhost:${server.address().port}`)
    .compose(interceptors.decompress())
  after(() => client.close())

  return client
}

const cases = [
  [200, { 'content-encoding': 'gzip', 'content-length': '0' }],
  [200, { 'content-encoding': 'gzip' }],
  [201, { 'content-encoding': 'br', 'content-length': '0' }],
  [200, { 'content-encoding': 'deflate', 'content-length': '0' }],
  [200, { 'content-encoding': 'zstd', 'content-length': '0' }],
  [200, { 'content-encoding': 'gzip, br', 'content-length': '0' }],
  [301, { 'content-encoding': 'gzip', 'content-length': '0' }]
]

for (const [statusCode, headers] of cases) {
  const framing = headers['content-length'] ? 'content-length: 0' : 'chunked'

  test(`empty ${statusCode} body labelled ${headers['content-encoding']} (${framing})`, async (t) => {
    t = tspl(t, { plan: 2 })

    const client = await startClient(statusCode, headers)
    const response = await client.request({ method: 'GET', path: '/' })

    t.strictEqual(response.statusCode, statusCode)
    t.strictEqual(await response.body.text(), '')

    await t.completed
  })
}

test('empty mocked body delivered as a zero length chunk', async (t) => {
  t = tspl(t, { plan: 2 })

  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  after(() => mockAgent.close())

  mockAgent.get('http://localhost')
    .intercept({ path: '/' })
    .reply(200, '', { headers: { 'content-encoding': 'gzip' } })

  const response = await mockAgent
    .compose(interceptors.decompress())
    .request({ origin: 'http://localhost', method: 'GET', path: '/' })

  t.strictEqual(response.statusCode, 200)
  t.strictEqual(await response.body.text(), '')

  await t.completed
})

test('reports an error thrown while completing an empty body', async (t) => {
  t = tspl(t, { plan: 1 })

  const client = await startClient(200, { 'content-encoding': 'gzip', 'content-length': '0' })

  client.dispatch({ method: 'GET', path: '/' }, {
    onRequestStart () {},
    onResponseStart () {},
    onResponseEnd () {
      throw new Error('boom')
    },
    onResponseError (controller, error) {
      t.strictEqual(error.message, 'boom')
    }
  })

  await t.completed
})

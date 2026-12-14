'use strict'

const { tspl } = require('@matteo.collina/tspl')
const { test, after } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { Writable } = require('node:stream')
const { Agent, request, stream, pipeline } = require('..')

// The top-level functions pick the dispatcher from opts.dispatcher. The
// options they pass on to its method must not carry that key: undici 8
// refuses it since #5007, and Node.js 26 can install its bundled undici 8 as
// the global dispatcher.
function recordingAgent (seen) {
  const agent = new Agent()
  after(() => agent.close())
  return agent.compose((dispatch) => (opts, handler) => {
    seen.push(Object.hasOwn(opts, 'dispatcher'))
    return dispatch(opts, handler)
  })
}

async function startServer () {
  const server = createServer((req, res) => {
    req.resume()
    res.end('ok')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

test('request() does not pass opts.dispatcher on to the dispatcher', async (t) => {
  t = tspl(t, { plan: 2 })
  const seen = []
  const origin = await startServer()
  const { body } = await request(origin, { dispatcher: recordingAgent(seen) })
  t.strictEqual(await body.text(), 'ok')
  t.deepStrictEqual(seen, [false])
})

test('stream() does not pass opts.dispatcher on to the dispatcher', async (t) => {
  t = tspl(t, { plan: 2 })
  const seen = []
  const origin = await startServer()
  const chunks = []
  await stream(origin, { dispatcher: recordingAgent(seen) }, () => new Writable({
    write (chunk, encoding, callback) {
      chunks.push(chunk)
      callback()
    }
  }))
  t.strictEqual(Buffer.concat(chunks).toString(), 'ok')
  t.deepStrictEqual(seen, [false])
})

test('pipeline() does not pass opts.dispatcher on to the dispatcher', async (t) => {
  t = tspl(t, { plan: 2 })
  const seen = []
  const origin = await startServer()
  const chunks = []
  const duplex = pipeline(origin, { dispatcher: recordingAgent(seen) }, ({ body }) => body)
  duplex.end()
  for await (const chunk of duplex) chunks.push(chunk)
  t.strictEqual(Buffer.concat(chunks).toString(), 'ok')
  t.deepStrictEqual(seen, [false])
})

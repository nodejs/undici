'use strict'

const { tspl } = require('@matteo.collina/tspl')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { test, after } = require('node:test')
const { Client } = require('..')

for (const earlyResponse of [true, false]) {
  test(`async iterable body outliving its connection does not crash with pipelining (${earlyResponse ? 'early response' : 'connection closed'})`, async (t) => {
    t = tspl(t, { plan: 5 })

    let gets = 0
    const pipelined = Promise.withResolvers()
    const answerGets = Promise.withResolvers()

    const server = createServer((socket) => {
      socket.on('error', () => {})
      let received = ''
      let isUpload = false
      let seen = 0
      socket.on('data', (chunk) => {
        received += chunk.toString('latin1')

        if (received.startsWith('POST') && !isUpload) {
          isUpload = true
          if (earlyResponse) {
            socket.end('HTTP/1.1 413 Payload Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
          } else {
            socket.destroy()
          }
          return
        }

        const total = received.split('GET /').length - 1
        gets += total - seen
        if (seen === 0 && total > 0) {
          // Keep the first response open so the second request is pipelined.
          socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\na')
          answerGets.promise.then(() => {
            socket.write('bHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\ncd')
          })
        }
        seen = total
        if (gets === 2) {
          pipelined.resolve()
        }
      })
    })
    after(() => server.close())

    server.listen(0)
    await once(server, 'listening')

    const client = new Client(`http://localhost:${server.address().port}`, { pipelining: 2 })
    after(() => client.destroy())

    const produceMore = Promise.withResolvers()
    const bodyFinished = Promise.withResolvers()
    async function * body () {
      try {
        yield 'part1'
        await produceMore.promise
        yield 'part2'
      } finally {
        // The writer handles the end of the iteration right after this.
        setImmediate(bodyFinished.resolve)
      }
    }

    const upload = client.request({ path: '/upload', method: 'POST', body: body() })
    if (earlyResponse) {
      const res = await upload
      t.strictEqual(res.statusCode, 413)
      await res.body.dump()
    } else {
      await t.rejects(upload, { code: 'UND_ERR_SOCKET' })
    }

    const first = client.request({ path: '/first', method: 'GET' })
    const second = client.request({ path: '/second', method: 'GET' })
    await pipelined.promise

    // Both requests are running on the new connection. Resume the old body.
    produceMore.resolve()
    await bodyFinished.promise
    answerGets.resolve()

    const firstRes = await first
    t.strictEqual(firstRes.statusCode, 200)
    t.strictEqual(await firstRes.body.text(), 'ab')
    const secondRes = await second
    t.strictEqual(secondRes.statusCode, 200)
    t.strictEqual(await secondRes.body.text(), 'cd')

    await t.completed
  })
}

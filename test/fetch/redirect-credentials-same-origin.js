'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { fetch, setGlobalOrigin } = require('../..')

// Reported in https://github.com/nodejs/undici/issues/4740
// HTTP-redirect fetch step 9 compares the request's origin with the Location
// URL's origin. The check passed the request itself to sameOrigin(), so it was
// never same origin and every redirect to a URL with credentials failed in the
// default "cors" mode, even a redirect back to the same origin.

async function listen (t, handler) {
  const server = createServer(handler).listen(0)
  t.after(() => server.close())
  await once(server, 'listening')
  return `localhost:${server.address().port}`
}

test('a same-origin redirect to a URL with credentials is followed', async (t) => {
  t.plan(2)

  const host = await listen(t, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: `http://user:pass@${host}/target` })
      res.end()
      return
    }
    t.assert.strictEqual(req.url, '/target')
    res.end('ok')
  })

  const res = await fetch(`http://${host}/redirect`)
  t.assert.strictEqual(await res.text(), 'ok')
})

test('a same-origin redirect to a URL with credentials is followed with a global origin', async (t) => {
  t.plan(2)

  const host = await listen(t, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: `http://user:pass@${host}/target` })
      res.end()
      return
    }
    t.assert.strictEqual(req.url, '/target')
    res.end('ok')
  })

  setGlobalOrigin(`http://${host}`)
  t.after(() => setGlobalOrigin(undefined))

  const res = await fetch(`http://${host}/redirect`)
  t.assert.strictEqual(await res.text(), 'ok')
})

test('a cross-origin redirect to a URL with credentials is still a network error', async (t) => {
  t.plan(1)

  const target = await listen(t, (req, res) => {
    t.assert.fail('the cross-origin target must not be requested')
  })
  const host = await listen(t, (req, res) => {
    res.writeHead(302, { Location: `http://user:pass@${target}/target` })
    res.end()
  })

  await t.assert.rejects(fetch(`http://${host}/redirect`), TypeError)
})

// In the spec, step 10 rejects these: the cross-origin hop taints the response
// "cors". Main fetch never taints the first hop, so step 9 has to catch them.
for (const withGlobalOrigin of [false, true]) {
  test(`a cross-origin hop cannot redirect back with credentials${withGlobalOrigin ? ' with a global origin' : ''}`, async (t) => {
    t.plan(1)

    const origin = await listen(t, (req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: `http://${remote}/redirect` })
        res.end()
        return
      }
      t.assert.fail('the credentialed redirect must not be followed')
    })
    const remote = await listen(t, (req, res) => {
      res.writeHead(302, { Location: `http://user:pass@${origin}/target` })
      res.end()
    })

    if (withGlobalOrigin) {
      setGlobalOrigin(`http://${origin}`)
      t.after(() => setGlobalOrigin(undefined))
    }

    await t.assert.rejects(fetch(`http://${origin}/redirect`), TypeError)
  })
}

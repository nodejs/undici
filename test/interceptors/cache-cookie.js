'use strict'

const { createServer } = require('node:http')
const { once } = require('node:events')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { mkdtemp, rm } = require('node:fs/promises')
const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  Client,
  interceptors,
  cacheStores: { MemoryCacheStore, SqliteCacheStore }
} = require('../../')
const { runtimeFeatures } = require('../../lib/util/runtime-features.js')

async function listen (server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
}

async function closeServer (server) {
  server.close()
  await once(server, 'close')
}

async function withStore (kind, fn) {
  if (kind === 'memory') {
    return fn(new MemoryCacheStore())
  }

  const directory = await mkdtemp(join(tmpdir(), 'undici-cache-cookie-'))
  const store = new SqliteCacheStore({ location: join(directory, 'cache.sqlite') })
  try {
    return await fn(store)
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
}

for (const kind of ['memory', 'sqlite']) {
  test(`shared ${kind} cache does not replay an unkeyed response to Cookie requests`, {
    skip: kind === 'sqlite' && !runtimeFeatures.has('sqlite')
  }, async t => {
    for (const { name, setHeaders } of [
      {
        name: 'max-age',
        setHeaders: res => res.setHeader('cache-control', 'max-age=60')
      },
      {
        name: 'Expires',
        setHeaders: res => res.setHeader('expires', new Date(Date.now() + 3600e3).toUTCString())
      },
      {
        name: 'heuristic Last-Modified',
        setHeaders: res => res.setHeader('last-modified', new Date(Date.now() - 365 * 864e5).toUTCString())
      }
    ]) {
      await t.test(name, async () => {
        await withStore(kind, async store => {
          let requestsToOrigin = 0
          const server = createServer((req, res) => {
            requestsToOrigin++
            setHeaders(res)
            res.end((req.headers.cookie || 'anonymous').replace('session=', ''))
          })
          await listen(server)

          const client = new Client(`http://127.0.0.1:${server.address().port}`)
            .compose(interceptors.cache({ store, type: 'shared' }))

          const get = async cookie => {
            const response = await client.request({
              method: 'GET',
              path: '/account',
              headers: cookie ? { cookie } : undefined
            })
            return response.body.text()
          }

          try {
            assert.equal(await get(), 'anonymous')
            assert.equal(await get(), 'anonymous')
            assert.equal(requestsToOrigin, 1, 'anonymous response should be cached')

            assert.equal(await get('session=alice'), 'alice')
            assert.equal(await get('session=bob'), 'bob')
            assert.equal(requestsToOrigin, 3, 'Cookie requests should bypass and not replace the unkeyed entry')

            assert.equal(await get(), 'anonymous')
            assert.equal(requestsToOrigin, 3, 'the anonymous entry should remain usable')
          } finally {
            await client.close()
            await closeServer(server)
          }
        })
      })
    }
  })

  test(`shared ${kind} cache keeps Cookie variants separated by Vary`, {
    skip: kind === 'sqlite' && !runtimeFeatures.has('sqlite')
  }, async () => {
    await withStore(kind, async store => {
      let requestsToOrigin = 0
      const server = createServer((req, res) => {
        requestsToOrigin++
        res.setHeader('cache-control', 'max-age=60')
        res.setHeader('vary', 'cookie')
        res.end((req.headers.cookie || 'anonymous').replace('session=', ''))
      })
      await listen(server)

      const client = new Client(`http://127.0.0.1:${server.address().port}`)
        .compose(interceptors.cache({ store, type: 'shared' }))

      const get = async cookie => {
        const response = await client.request({
          method: 'GET',
          path: '/account',
          headers: { cookie }
        })
        return response.body.text()
      }

      try {
        assert.equal(await get('session=alice'), 'alice')
        assert.equal(await get('session=bob'), 'bob')
        assert.equal(await get('session=alice'), 'alice')
        assert.equal(requestsToOrigin, 2)
      } finally {
        await client.close()
        await closeServer(server)
      }
    })
  })
}

test('shared cache stores Cookie responses that explicitly permit shared caching', async t => {
  for (const cacheControl of [
    'public, max-age=60',
    's-maxage=60',
    'must-revalidate, max-age=60'
  ]) {
    await t.test(cacheControl, async () => {
      let requestsToOrigin = 0
      const server = createServer((req, res) => {
        requestsToOrigin++
        res.setHeader('cache-control', cacheControl)
        res.end('account')
      })
      await listen(server)

      const client = new Client(`http://127.0.0.1:${server.address().port}`)
        .compose(interceptors.cache({ type: 'shared' }))

      const request = {
        method: 'GET',
        path: '/account',
        headers: { cookie: 'session=alice' }
      }

      try {
        assert.equal(await (await client.request(request)).body.text(), 'account')
        assert.equal(await (await client.request(request)).body.text(), 'account')
        assert.equal(requestsToOrigin, 1)
      } finally {
        await client.close()
        await closeServer(server)
      }
    })
  }
})

test('private cache behavior for Cookie requests is unchanged', async () => {
  let requestsToOrigin = 0
  const server = createServer((req, res) => {
    requestsToOrigin++
    res.setHeader('cache-control', 'max-age=60')
    res.end('account')
  })
  await listen(server)

  const client = new Client(`http://127.0.0.1:${server.address().port}`)
    .compose(interceptors.cache({ type: 'private' }))

  const request = {
    method: 'GET',
    path: '/account',
    headers: { cookie: 'session=alice' }
  }

  try {
    assert.equal(await (await client.request(request)).body.text(), 'account')
    assert.equal(await (await client.request(request)).body.text(), 'account')
    assert.equal(requestsToOrigin, 1)
  } finally {
    await client.close()
    await closeServer(server)
  }
})

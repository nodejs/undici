'use strict'

const assert = require('node:assert')
const { test } = require('node:test')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

const cwd = join(__dirname, '../..')
const isNode26Plus = Number(process.versions.node.split('.')[0]) >= 26

function runNode (source) {
  return spawnSync(process.execPath, ['-e', source], {
    cwd,
    encoding: 'utf8'
  })
}

function runNodeFile (filename) {
  return spawnSync(process.execPath, [join(cwd, filename)], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000
  })
}

test('setGlobalDispatcher does not break Node.js global fetch', () => {
  const script = `
    const { Agent, setGlobalDispatcher } = require('./index.js')
    const http = require('node:http')
    const { once } = require('node:events')

    ;(async () => {
      const server = http.createServer((req, res) => res.end('ok'))
      server.listen(0)
      await once(server, 'listening')

      setGlobalDispatcher(new Agent())
      const url = 'http://127.0.0.1:' + server.address().port
      const res = await fetch(url)
      process.stdout.write(await res.text())

      server.close()
    })().catch((err) => {
      console.error(err?.cause?.stack || err?.stack || err)
      process.exit(1)
    })
  `

  const result = runNode(script)
  assert.strictEqual(result.status, 0, result.stderr)
  assert.strictEqual(result.stdout, 'ok')
})

test('setGlobalDispatcher mirrors a v1-compatible dispatcher that Node.js global fetch uses', () => {
  const script = `
    const { Agent, Dispatcher1Wrapper, setGlobalDispatcher } = require('./index.js')
    const http = require('node:http')
    const { once } = require('node:events')

    ;(async () => {
      const dispatcherV1Symbol = Symbol.for('undici.globalDispatcher.1')
      const dispatcherV2Symbol = Symbol.for('undici.globalDispatcher.2')
      const server = http.createServer((req, res) => res.end('ok'))
      server.listen(0)
      await once(server, 'listening')

      let count = 0
      class CountingAgent extends Agent {
        dispatch (opts, handler) {
          count++
          return super.dispatch(opts, handler)
        }
      }

      const agent = new CountingAgent()
      setGlobalDispatcher(agent)

      const dispatcherV1 = globalThis[dispatcherV1Symbol]
      if (!(dispatcherV1 instanceof Dispatcher1Wrapper)) {
        throw new Error('expected v1 global dispatcher to be a Dispatcher1Wrapper')
      }

      const url = 'http://127.0.0.1:' + server.address().port
      const res = await fetch(url)
      const body = await res.text()

      process.stdout.write(JSON.stringify({
        body,
        count,
        mirroredV2: globalThis[dispatcherV2Symbol] === agent
      }))

      server.close()
    })().catch((err) => {
      console.error(err?.cause?.stack || err?.stack || err)
      process.exit(1)
    })
  `

  const result = runNode(script)
  assert.strictEqual(result.status, 0, result.stderr)

  const payload = JSON.parse(result.stdout)
  assert.strictEqual(payload.body, 'ok')
  assert.strictEqual(payload.count, 1)
  assert.strictEqual(payload.mirroredV2, true)
})

// https://github.com/nodejs/undici/issues/5858
test('importing Undici does not break redirects in Node.js global fetch', () => {
  const result = runNodeFile('test/fixtures/global-fetch-redirect.js')
  assert.strictEqual(result.status, 0, result.stderr)
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    status: 200,
    redirected: true,
    finalPath: '/final',
    finalHeader: 'true',
    body: 'ok'
  })
})

// https://github.com/nodejs/undici/issues/5865
test('Node.js global fetch preserves headers and decodes gzip through the legacy bridge', () => {
  const result = runNodeFile('test/fixtures/global-fetch-h2-headers.js')
  assert.strictEqual(result.status, 0, result.stderr)
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    status: 200,
    contentEncoding: 'gzip',
    body: { ok: true }
  })
})

test('setGlobalDispatcher lets Node.js global fetch use a MockAgent interceptor', () => {
  const script = `
    const { MockAgent, setGlobalDispatcher } = require('./index.js')

    ;(async () => {
      const agent = new MockAgent()
      agent.disableNetConnect()
      agent
        .get('https://example.com')
        .intercept({ path: '/v1/test' })
        .reply(200, { mocked: true })

      setGlobalDispatcher(agent)
      const response = await fetch('https://example.com/v1/test')
      process.stdout.write(JSON.stringify({
        status: response.status,
        body: await response.json()
      }))

      await agent.close()
    })().catch((err) => {
      console.error(err?.cause?.stack || err?.stack || err)
      process.exit(1)
    })
  `

  const result = runNode(script)
  assert.strictEqual(result.status, 0, result.stderr)
  assert.deepStrictEqual(JSON.parse(result.stdout), {
    status: 200,
    body: { mocked: true }
  })
})

for (const [name, agentOptions] of [['MockPool', '{}'], ['MockClient', '{ connections: 1 }']]) {
  test(`${name}.cleanMocks() also clears the interceptors that Node.js global fetch uses`, () => {
    const script = `
      const { MockAgent, setGlobalDispatcher } = require('./index.js')

      ;(async () => {
        const agent = new MockAgent(${agentOptions})
        agent.disableNetConnect()
        setGlobalDispatcher(agent)

        const mockDispatcher = agent.get('https://example.com')
        mockDispatcher.intercept({ path: '/v1/test' }).reply(200, 'first').persist()
        const first = await (await fetch('https://example.com/v1/test')).text()

        mockDispatcher.cleanMocks()
        mockDispatcher.intercept({ path: '/v1/test' }).reply(200, 'second').persist()
        const second = await (await fetch('https://example.com/v1/test')).text()

        process.stdout.write(JSON.stringify({ first, second }))

        await agent.close()
      })().catch((err) => {
        console.error(err?.cause?.stack || err?.stack || err)
        process.exit(1)
      })
    `

    const result = runNode(script)
    assert.strictEqual(result.status, 0, result.stderr)
    assert.deepStrictEqual(JSON.parse(result.stdout), {
      first: 'first',
      second: 'second'
    })
  })
}

test('Dispatcher1Wrapper bridges legacy handlers to a new Agent', () => {
  const script = `
    const { Agent, Dispatcher1Wrapper } = require('./index.js')
    const http = require('node:http')
    const { once } = require('node:events')

    ;(async () => {
      const server = http.createServer((req, res) => res.end('ok'))
      server.listen(0)
      await once(server, 'listening')

      const dispatcherV1 = Symbol.for('undici.globalDispatcher.1')
      globalThis[dispatcherV1] = new Dispatcher1Wrapper(new Agent())

      const url = 'http://127.0.0.1:' + server.address().port
      const res = await fetch(url)
      process.stdout.write(await res.text())

      server.close()
    })().catch((err) => {
      console.error(err?.cause?.stack || err?.stack || err)
      process.exit(1)
    })
  `

  const result = runNode(script)
  assert.strictEqual(result.status, 0, result.stderr)
  assert.strictEqual(result.stdout, 'ok')
})

test('Node.js global fetch preserves headers and decoding with an undici Agent dispatcher', { skip: !isNode26Plus }, () => {
  const script = `
    const assert = require('node:assert')
    const { createServer } = require('node:http')
    const { once } = require('node:events')
    const { brotliCompressSync } = require('node:zlib')
    const { Agent } = require('./index.js')

    ;(async () => {
      const body = Buffer.from('body content')
      const compressedBody = brotliCompressSync(body)
      const server = createServer((_request, response) => {
        response.writeHead(200, {
          'content-type': 'application/x-ndjson',
          'content-encoding': 'br',
          'another-test-header': 'test-value'
        })
        response.end(compressedBody)
      })
      server.listen(0)
      await once(server, 'listening')

      const url = 'http://127.0.0.1:' + server.address().port
      const cases = [
        ['global dispatcher', {}],
        ['custom dispatcher', { dispatcher: new Agent() }]
      ]

      for (const [label, init] of cases) {
        const response = await fetch(url, init)
        const responseBody = Buffer.from(await response.arrayBuffer()).toString('utf8')

        assert.strictEqual(response.headers.get('content-type'), 'application/x-ndjson', label)
        assert.strictEqual(response.headers.get('content-encoding'), 'br', label)
        assert.strictEqual(response.headers.get('another-test-header'), 'test-value', label)
        assert.strictEqual(responseBody, 'body content', label)
      }

      server.close()
    })().catch((err) => {
      console.error(err?.cause?.stack || err?.stack || err)
      process.exit(1)
    })
  `

  const result = runNode(script)
  assert.strictEqual(result.status, 0, result.stderr)
})

// https://github.com/nodejs/undici/issues/5500#issuecomment-7514580779
function runLegacyScenario (scenario) {
  const result = spawnSync(process.execPath, [join(cwd, 'test/fixtures/legacy-global-dispatcher.js'), scenario], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000
  })
  assert.strictEqual(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}

test('importing Undici keeps and uses a legacy global dispatcher that is already set', () => {
  assert.deepStrictEqual(runLegacyScenario('set-before-import'), {
    keptLegacy: true,
    undiciFetch: true,
    undiciRequest: true,
    undiciPost: true,
    globalFetch: true,
    stillKeptLegacy: true
  })
})

test('Undici follows a legacy global dispatcher that an older undici sets later', () => {
  assert.deepStrictEqual(runLegacyScenario('set-after-import'), {
    followed: true,
    undiciFetch: true,
    keptLegacy: true
  })
})

test('setGlobalDispatcher replaces a legacy global dispatcher', () => {
  assert.deepStrictEqual(runLegacyScenario('explicit-set-wins'), {
    current: true,
    legacyReplaced: true,
    bodies: ['ok', 'ok'],
    legacyUnused: true
  })
})

test('restoring the dispatcher from getGlobalDispatcher puts the legacy dispatcher back', () => {
  assert.deepStrictEqual(runLegacyScenario('restore'), {
    current: true,
    legacyRestored: true,
    undiciFetch: true,
    globalFetch: true
  })
})

test('importing Undici uses a legacy global dispatcher when globalThis is frozen', () => {
  assert.deepStrictEqual(runLegacyScenario('frozen'), {
    keptLegacy: true,
    currentSlotEmpty: true,
    undiciFetch: true
  })
})

test('importing Undici after Node.js global fetch keeps the bundled dispatcher working', () => {
  assert.deepStrictEqual(runLegacyScenario('global-fetch-first'), {
    first: 'ok',
    keptLegacy: true,
    keptCurrent: true,
    undiciFetch: 'ok',
    undiciRequest: 'ok',
    globalFetch: 'ok'
  })
})

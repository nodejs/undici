'use strict'

const { test, describe, after, beforeEach } = require('node:test')
const { EnvHttpProxyAgent, ProxyAgent, Agent, fetch, MockAgent } = require('..')
const { kNoProxyAgent, kHttpProxyAgent, kHttpsProxyAgent, kClosed, kDestroyed, kProxy } = require('../lib/core/symbols')
const { createServer } = require('node:http')
const { createProxy } = require('proxy')

const env = { ...process.env }

beforeEach(() => {
  ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'].forEach((varname) => {
    delete process.env[varname]
  })
})

after(() => {
  process.env = { ...env }
})

test('does not create any proxy agents if http_proxy and https_proxy are not set', async (t) => {
  t.plan(4)
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.deepStrictEqual(dispatcher[kHttpProxyAgent], dispatcher[kNoProxyAgent])
  t.assert.deepStrictEqual(dispatcher[kHttpsProxyAgent], dispatcher[kNoProxyAgent])
  return dispatcher.close()
})

test('creates one proxy agent for both http and https when only http_proxy is defined', async (t) => {
  t.plan(5)
  process.env.http_proxy = 'http://example.com:8080'
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.ok(dispatcher[kHttpProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://example.com:8080/')
  t.assert.deepStrictEqual(dispatcher[kHttpsProxyAgent], dispatcher[kHttpProxyAgent])
  return dispatcher.close()
})

test('creates separate proxy agent for http and https when http_proxy and https_proxy are set', async (t) => {
  t.plan(6)
  process.env.http_proxy = 'http://example.com:8080'
  process.env.https_proxy = 'http://example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.ok(dispatcher[kHttpProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://example.com:8080/')
  t.assert.ok(dispatcher[kHttpsProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://example.com:8443/')
  return dispatcher.close()
})

test('handles uppercase HTTP_PROXY and HTTPS_PROXY', async (t) => {
  t.plan(6)
  process.env.HTTP_PROXY = 'http://example.com:8080'
  process.env.HTTPS_PROXY = 'http://example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.ok(dispatcher[kHttpProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://example.com:8080/')
  t.assert.ok(dispatcher[kHttpsProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://example.com:8443/')
  return dispatcher.close()
})

test('accepts httpProxy and httpsProxy options', async (t) => {
  t.plan(6)
  const opts = {
    httpProxy: 'http://example.com:8080',
    httpsProxy: 'http://example.com:8443'
  }
  const dispatcher = new EnvHttpProxyAgent(opts)
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.ok(dispatcher[kHttpProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://example.com:8080/')
  t.assert.ok(dispatcher[kHttpsProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://example.com:8443/')
  return dispatcher.close()
})

test('prefers options over env vars', async (t) => {
  t.plan(2)
  const opts = {
    httpProxy: 'http://opts.example.com:8080',
    httpsProxy: 'http://opts.example.com:8443'
  }
  process.env.http_proxy = 'http://lower.example.com:8080'
  process.env.https_proxy = 'http://lower.example.com:8443'
  process.env.HTTP_PROXY = 'http://upper.example.com:8080'
  process.env.HTTPS_PROXY = 'http://upper.example.com:8443'
  const dispatcher = new EnvHttpProxyAgent(opts)
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://opts.example.com:8080/')
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://opts.example.com:8443/')
  return dispatcher.close()
})

test('prefers lowercase over uppercase env vars', async (t) => {
  t.plan(2)
  process.env.HTTP_PROXY = 'http://upper.example.com:8080'
  process.env.HTTPS_PROXY = 'http://upper.example.com:8443'
  process.env.http_proxy = 'http://lower.example.com:8080'
  process.env.https_proxy = 'http://lower.example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.equal(dispatcher[kHttpProxyAgent][kProxy].uri, 'http://lower.example.com:8080/')
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://lower.example.com:8443/')
  return dispatcher.close()
})

test('prefers lowercase over uppercase env vars even when empty', async (t) => {
  t.plan(2)
  process.env.HTTP_PROXY = 'http://upper.example.com:8080'
  process.env.HTTP_PROXY = 'http://upper.example.com:8443'
  process.env.http_proxy = ''
  process.env.https_proxy = ''
  const dispatcher = new EnvHttpProxyAgent()

  t.assert.deepStrictEqual(dispatcher[kHttpProxyAgent], dispatcher[kNoProxyAgent])
  t.assert.deepStrictEqual(dispatcher[kHttpsProxyAgent], dispatcher[kNoProxyAgent])
  return dispatcher.close()
})

test('creates a proxy agent only for https when only https_proxy is set', async (t) => {
  t.plan(5)
  process.env.https_proxy = 'http://example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  t.assert.ok(dispatcher[kNoProxyAgent] instanceof Agent)
  t.assert.ok(!(dispatcher[kNoProxyAgent] instanceof ProxyAgent))
  t.assert.deepStrictEqual(dispatcher[kHttpProxyAgent], dispatcher[kNoProxyAgent])
  t.assert.ok(dispatcher[kHttpsProxyAgent] instanceof ProxyAgent)
  t.assert.equal(dispatcher[kHttpsProxyAgent][kProxy].uri, 'http://example.com:8443/')
  return dispatcher.close()
})

test('closes all agents', async (t) => {
  t.plan(3)
  process.env.http_proxy = 'http://example.com:8080'
  process.env.https_proxy = 'http://example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  await dispatcher.close()
  t.assert.ok(dispatcher[kNoProxyAgent][kClosed])
  t.assert.ok(dispatcher[kHttpProxyAgent][kClosed])
  t.assert.ok(dispatcher[kHttpsProxyAgent][kClosed])
})

test('destroys all agents', async (t) => {
  t.plan(3)
  process.env.http_proxy = 'http://example.com:8080'
  process.env.https_proxy = 'http://example.com:8443'
  const dispatcher = new EnvHttpProxyAgent()
  await dispatcher.destroy()
  t.assert.ok(dispatcher[kNoProxyAgent][kDestroyed])
  t.assert.ok(dispatcher[kHttpProxyAgent][kDestroyed])
  t.assert.ok(dispatcher[kHttpsProxyAgent][kDestroyed])
})

test('defaults to non-tunneled HTTP proxying for HTTP endpoints - #5093', async (t) => {
  t.plan(3)

  const server = await buildServer()
  const proxy = await buildProxy()

  process.env.http_proxy = `http://localhost:${proxy.address().port}`

  const dispatcher = new EnvHttpProxyAgent()
  const serverUrl = `http://localhost:${server.address().port}`

  try {
    proxy.on('connect', () => {
      t.assert.fail('should not tunnel plain HTTP over an HTTP proxy by default')
    })

    proxy.on('request', (req) => {
      t.assert.strictEqual(req.url, `${serverUrl}/`)
    })

    server.on('request', (req, res) => {
      t.assert.strictEqual(req.url, '/')
      res.end('ok')
    })

    const response = await fetch(serverUrl, { dispatcher })
    t.assert.strictEqual(await response.text(), 'ok')
  } finally {
    await new Promise((resolve) => proxy.close(resolve))
    await new Promise((resolve) => server.close(resolve))
    await dispatcher.close()
  }
})

function buildServer () {
  return new Promise((resolve) => {
    const server = createServer({ joinDuplicateHeaders: true })
    server.listen(0, () => resolve(server))
  })
}

function buildProxy () {
  return new Promise((resolve) => {
    const server = createProxy(createServer({ joinDuplicateHeaders: true }))
    server.listen(0, () => resolve(server))
  })
}

const createEnvHttpProxyAgentWithMocks = (plan = 1, opts = {}) => {
  const factory = (origin) => {
    const mockAgent = new MockAgent()
    const mockPool = mockAgent.get(origin)
    let i = 0
    while (i < plan) {
      mockPool.intercept({ path: /.*/ }).reply(200, 'OK')
      i++
    }
    return mockPool
  }
  process.env.http_proxy = 'http://localhost:8080'
  process.env.https_proxy = 'http://localhost:8443'
  const dispatcher = new EnvHttpProxyAgent({ proxyTunnel: true, ...opts, factory })
  const agentSymbols = [kNoProxyAgent, kHttpProxyAgent, kHttpsProxyAgent]
  agentSymbols.forEach((agentSymbol) => {
    const originalDispatch = dispatcher[agentSymbol].dispatch
    dispatcher[agentSymbol].dispatch = function () {
      dispatcher[agentSymbol].dispatch.called = true
      return originalDispatch.apply(this, arguments)
    }
    dispatcher[agentSymbol].dispatch.called = false
  })
  const usesProxyAgent = async (agent, url) => {
    await fetch(url, { dispatcher })
    const result = agentSymbols.every((agentSymbol) => agent === agentSymbol
      ? dispatcher[agentSymbol].dispatch.called === true
      : dispatcher[agentSymbol].dispatch.called === false)

    agentSymbols.forEach((agentSymbol) => {
      dispatcher[agentSymbol].dispatch.called = false
    })
    return result
  }
  const doesNotProxy = usesProxyAgent.bind(this, kNoProxyAgent)
  return {
    dispatcher,
    doesNotProxy,
    usesProxyAgent
  }
}

test('uses the appropriate proxy for the protocol', async (t) => {
  t.plan(2)
  const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
  t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com/'))
  t.assert.ok(await usesProxyAgent(kHttpsProxyAgent, 'https://example.com/'))
  return dispatcher.close()
})

describe('no_proxy', () => {
  test('set to *', async (t) => {
    t.plan(2)
    process.env.no_proxy = '*'
    const { dispatcher, doesNotProxy } = createEnvHttpProxyAgentWithMocks(2)
    t.assert.ok(await doesNotProxy('https://example.com'))
    t.assert.ok(await doesNotProxy('http://example.com'))
    return dispatcher.close()
  })

  test('wildcard * with surrounding whitespace matches all hosts', async (t) => {
    t.plan(2)
    process.env.no_proxy = ' * '
    const { dispatcher, doesNotProxy } = createEnvHttpProxyAgentWithMocks(2)
    t.assert.ok(await doesNotProxy('https://example.com'))
    t.assert.ok(await doesNotProxy('http://example.com'))
    return dispatcher.close()
  })

  test('wildcard * among other entries matches all hosts', async (t) => {
    t.plan(2)
    process.env.no_proxy = 'none.invalid,*'
    const { dispatcher, doesNotProxy } = createEnvHttpProxyAgentWithMocks(2)
    t.assert.ok(await doesNotProxy('https://example.com'))
    t.assert.ok(await doesNotProxy('http://example.com'))
    return dispatcher.close()
  })

  test('set but empty', async (t) => {
    t.plan(1)
    process.env.no_proxy = ''
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    return dispatcher.close()
  })

  test('no entries (comma)', async (t) => {
    t.plan(1)
    process.env.no_proxy = ','
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    return dispatcher.close()
  })

  test('no entries (whitespace)', async (t) => {
    t.plan(1)
    process.env.no_proxy = ' '
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    return dispatcher.close()
  })

  test('no entries (multiple whitespace / commas)', async (t) => {
    t.plan(1)
    process.env.no_proxy = ',\t,,,\n,  ,\r'
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    return dispatcher.close()
  })

  test('single host', async (t) => {
    t.plan(9)
    process.env.no_proxy = 'example'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(9)
    t.assert.ok(await doesNotProxy('http://example'))
    t.assert.ok(await doesNotProxy('http://example:80'))
    t.assert.ok(await doesNotProxy('http://example:0'))
    t.assert.ok(await doesNotProxy('http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.no'))
    t.assert.ok(await doesNotProxy('http://a.b.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://host/example'))
    return dispatcher.close()
  })

  test('as an option', async (t) => {
    t.plan(9)
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(9, { noProxy: 'example' })
    t.assert.ok(await doesNotProxy('http://example'))
    t.assert.ok(await doesNotProxy('http://example:80'))
    t.assert.ok(await doesNotProxy('http://example:0'))
    t.assert.ok(await doesNotProxy('http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.no'))
    t.assert.ok(await doesNotProxy('http://a.b.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://host/example'))
    return dispatcher.close()
  })

  test('subdomain', async (t) => {
    t.plan(8)
    process.env.no_proxy = 'sub.example'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(8)
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:80'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:0'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await doesNotProxy('http://no.sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://sub-example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.sub'))
    return dispatcher.close()
  })

  test('host + port', async (t) => {
    t.plan(13)
    process.env.no_proxy = 'example:80, localhost:3000'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(13)
    t.assert.ok(await doesNotProxy('http://example'))
    t.assert.ok(await doesNotProxy('http://example:80'))
    t.assert.ok(await doesNotProxy('http://sub.example:80'))
    t.assert.ok(await doesNotProxy('http://example:0'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.no'))
    t.assert.ok(await doesNotProxy('http://a.b.example'))
    t.assert.ok(await doesNotProxy('http://localhost:3000/'))
    t.assert.ok(await doesNotProxy('https://localhost:3000/'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://localhost:3001/'))
    t.assert.ok(await usesProxyAgent(kHttpsProxyAgent, 'https://localhost:3001/'))
    return dispatcher.close()
  })

  test('host suffix - leading dot stripped', async (t) => {
    t.plan(9)
    process.env.no_proxy = '.example'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(9)
    t.assert.ok(await doesNotProxy('http://example'))
    t.assert.ok(await doesNotProxy('http://example:80'))
    t.assert.ok(await doesNotProxy('http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await doesNotProxy('http://sub.example:80'))
    t.assert.ok(await doesNotProxy('http://sub.example:1337'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.no'))
    t.assert.ok(await doesNotProxy('http://a.b.example'))
    return dispatcher.close()
  })

  test('host suffix with *. - subdomain wildcard does NOT match the apex', async (t) => {
    // `*.example` is a subdomain wildcard: it must bypass the proxy for
    // `sub.example` and `a.b.example`, but NOT for the apex `example` itself.
    // This matches node:http and the usual `*.domain` convention.
    t.plan(9)
    process.env.no_proxy = '*.example'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(9)
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:80'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example:1337'))
    t.assert.ok(await doesNotProxy('http://sub.example'))
    t.assert.ok(await doesNotProxy('http://sub.example:80'))
    t.assert.ok(await doesNotProxy('http://sub.example:1337'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.no'))
    t.assert.ok(await doesNotProxy('http://a.b.example'))
    return dispatcher.close()
  })

  test('trailing dot is ignored on both sides', async (t) => {
    // `example.com.` is the fully qualified form of `example.com` (the RFC 1034
    // root label). curl ignores a trailing dot on the request host and on the
    // no_proxy entry alike (lib/proxy.c).
    t.plan(7)
    process.env.no_proxy = 'example.com,other.com.'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(7)
    t.assert.ok(await doesNotProxy('http://example.com./'))
    t.assert.ok(await doesNotProxy('https://example.com./'))
    t.assert.ok(await doesNotProxy('http://example.com.:1337/'))
    t.assert.ok(await doesNotProxy('http://sub.example.com./'))
    t.assert.ok(await doesNotProxy('http://other.com/'))
    t.assert.ok(await doesNotProxy('http://other.com./'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://notexample.com./'))
    return dispatcher.close()
  })

  test('substring suffix are NOT supported', async (t) => {
    t.plan(6)
    process.env.no_proxy = '*example'
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(6)
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://x.prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://a.b.example'))
    return dispatcher.close()
  })

  test('arbitrary wildcards are NOT supported', async (t) => {
    t.plan(6)
    process.env.no_proxy = '.*example'
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(6)
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://sub.example'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://x.prefexample'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://a.b.example'))
    return dispatcher.close()
  })

  test('IP addresses', async (t) => {
    t.plan(12)
    process.env.no_proxy = '[::1],[::2]:80,10.0.0.1,10.0.0.2:80'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(12)
    t.assert.ok(await doesNotProxy('http://[::1]/'))
    t.assert.ok(await doesNotProxy('http://[::1]:80/'))
    t.assert.ok(await doesNotProxy('http://[::1]:1337/'))
    t.assert.ok(await doesNotProxy('http://[::2]/'))
    t.assert.ok(await doesNotProxy('http://[::2]:80/'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://[::2]:1337/'))
    t.assert.ok(await doesNotProxy('http://10.0.0.1/'))
    t.assert.ok(await doesNotProxy('http://10.0.0.1:80/'))
    t.assert.ok(await doesNotProxy('http://10.0.0.1:1337/'))
    t.assert.ok(await doesNotProxy('http://10.0.0.2/'))
    t.assert.ok(await doesNotProxy('http://10.0.0.2:80/'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://10.0.0.2:1337/'))
    return dispatcher.close()
  })

  test('bare IPv6 addresses in no_proxy are matched (issue #5616)', async (t) => {
    // A bare IPv6 address like ::1 is valid in no_proxy (curl and most tools
    // accept it), but the old regex confused the last colon as a port separator.
    t.plan(8)
    process.env.no_proxy = '::1,[::2]:80,::3'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(8)
    // ::1 without brackets – must be matched
    t.assert.ok(await doesNotProxy('http://[::1]/'))
    t.assert.ok(await doesNotProxy('http://[::1]:80/'))
    t.assert.ok(await doesNotProxy('http://[::1]:1337/'))
    // [::2]:80 – only port 80 bypasses proxy
    t.assert.ok(await doesNotProxy('http://[::2]:80/'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://[::2]:1337/'))
    // ::3 without brackets – must be matched
    t.assert.ok(await doesNotProxy('http://[::3]/'))
    t.assert.ok(await doesNotProxy('http://[::3]:443/'))
    // unrelated address must still proxy
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://[::4]/'))
    return dispatcher.close()
  })

  test('CIDR is NOT supported', async (t) => {
    t.plan(2)
    process.env.no_proxy = '127.0.0.1/32'
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(2)
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://127.0.0.1'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://127.0.0.1/32'))
    return dispatcher.close()
  })

  test('127.0.0.1 does NOT match localhost', async (t) => {
    t.plan(2)
    process.env.no_proxy = '127.0.0.1'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(2)
    t.assert.ok(await doesNotProxy('http://127.0.0.1'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://localhost'))
    return dispatcher.close()
  })

  test('protocols that have a default port', async (t) => {
    t.plan(6)
    process.env.no_proxy = 'xxx:21,xxx:70,xxx:80,xxx:443'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(6)
    t.assert.ok(await doesNotProxy('http://xxx'))
    t.assert.ok(await doesNotProxy('http://xxx:80'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://xxx:1337'))
    t.assert.ok(await doesNotProxy('https://xxx'))
    t.assert.ok(await doesNotProxy('https://xxx:443'))
    t.assert.ok(await usesProxyAgent(kHttpsProxyAgent, 'https://xxx:1337'))
    return dispatcher.close()
  })

  test('should not be case sensitive', async (t) => {
    t.plan(6)
    process.env.NO_PROXY = 'XXX YYY ZzZ'
    const { dispatcher, doesNotProxy } = createEnvHttpProxyAgentWithMocks(6)
    t.assert.ok(await doesNotProxy('http://xxx'))
    t.assert.ok(await doesNotProxy('http://XXX'))
    t.assert.ok(await doesNotProxy('http://yyy'))
    t.assert.ok(await doesNotProxy('http://YYY'))
    t.assert.ok(await doesNotProxy('http://ZzZ'))
    t.assert.ok(await doesNotProxy('http://zZz'))
    return dispatcher.close()
  })

  test('prefers lowercase over uppercase', async (t) => {
    t.plan(2)
    process.env.NO_PROXY = 'another.com'
    process.env.no_proxy = 'example.com'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(6)
    t.assert.ok(await doesNotProxy('http://example.com'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://another.com'))
    return dispatcher.close()
  })

  test('prefers lowercase over uppercase even when it is empty', async (t) => {
    t.plan(1)
    process.env.NO_PROXY = 'example.com'
    process.env.no_proxy = ''
    const { dispatcher, usesProxyAgent } = createEnvHttpProxyAgentWithMocks()
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    return dispatcher.close()
  })

  test('handles env var changes', async (t) => {
    t.plan(4)
    process.env.no_proxy = 'example.com'
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(4)
    t.assert.ok(await doesNotProxy('http://example.com'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://another.com'))
    process.env.no_proxy = 'another.com'
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://example.com'))
    t.assert.ok(await doesNotProxy('http://another.com'))
    return dispatcher.close()
  })

  test('ignores env var changes when set via config', async (t) => {
    t.plan(4)
    const { dispatcher, doesNotProxy, usesProxyAgent } = createEnvHttpProxyAgentWithMocks(4, { noProxy: 'example.com' })
    t.assert.ok(await doesNotProxy('http://example.com'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://another.com'))
    process.env.no_proxy = 'another.com'
    t.assert.ok(await doesNotProxy('http://example.com'))
    t.assert.ok(await usesProxyAgent(kHttpProxyAgent, 'http://another.com'))
    return dispatcher.close()
  })
})

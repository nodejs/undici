'use strict'

const { test } = require('node:test')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { closeServerAsPromise } = require('../utils/node-http')
const undiciFetch = require('../../undici-fetch')

test('EnvHttpProxyAgent should be part of Node.js bundle', (t) => {
  t.assert.strictEqual(typeof undiciFetch.EnvHttpProxyAgent, 'function')
  t.assert.strictEqual(typeof undiciFetch.getGlobalDispatcher, 'function')
  t.assert.strictEqual(typeof undiciFetch.setGlobalDispatcher, 'function')

  const agent = new undiciFetch.EnvHttpProxyAgent()
  const previousDispatcher = undiciFetch.getGlobalDispatcher()
  undiciFetch.setGlobalDispatcher(agent)
  t.after(() => {
    undiciFetch.setGlobalDispatcher(previousDispatcher)
  })
  t.assert.strictEqual(undiciFetch.getGlobalDispatcher(), agent)
})

test('Agent and ProxyAgent should be part of Node.js bundle', async (t) => {
  const { Agent, ProxyAgent, fetch } = undiciFetch

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    // Requests sent through a proxy use the absolute URL.
    res.end(req.url)
  })
  server.listen(0)
  await once(server, 'listening')
  t.after(closeServerAsPromise(server))

  const origin = `http://localhost:${server.address().port}`

  const agent = new Agent()
  t.after(() => agent.close())
  const direct = await fetch(`${origin}/direct`, { dispatcher: agent })
  t.assert.strictEqual(await direct.text(), '/direct')

  const proxyAgent = new ProxyAgent(origin)
  t.after(() => proxyAgent.close())
  const proxied = await fetch('http://example.test/proxied', { dispatcher: proxyAgent })
  t.assert.strictEqual(await proxied.text(), 'http://example.test/proxied')
})

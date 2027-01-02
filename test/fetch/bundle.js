'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { test } = require('node:test')

const indexFetch = require('../../index-fetch')
const bundle = require('../../undici-fetch')
const {
  fetch,
  Response,
  Request,
  FormData,
  Headers,
  WebSocket,
  MessageEvent,
  CloseEvent,
  ErrorEvent,
  createFastMessageEvent,
  EventSource,
  Agent,
  ProxyAgent,
  EnvHttpProxyAgent,
  getGlobalDispatcher,
  setGlobalDispatcher
} = bundle

test('bundle sets constructor.name and .name properly', (t) => {
  t.assert.strictEqual(new Response().constructor.name, 'Response')
  t.assert.strictEqual(Response.name, 'Response')

  t.assert.strictEqual(new Request('http://a').constructor.name, 'Request')
  t.assert.strictEqual(Request.name, 'Request')

  t.assert.strictEqual(new Headers().constructor.name, 'Headers')
  t.assert.strictEqual(Headers.name, 'Headers')

  t.assert.strictEqual(new FormData().constructor.name, 'FormData')
  t.assert.strictEqual(FormData.name, 'FormData')

  t.assert.strictEqual(fetch.name, 'fetch')
  t.assert.strictEqual(WebSocket.name, 'WebSocket')
  t.assert.strictEqual(MessageEvent.name, 'MessageEvent')
  t.assert.strictEqual(CloseEvent.name, 'CloseEvent')
  t.assert.strictEqual(ErrorEvent.name, 'ErrorEvent')
  t.assert.strictEqual(createFastMessageEvent.name, 'createFastMessageEvent')
  t.assert.strictEqual(EventSource.name, 'EventSource')
  t.assert.strictEqual(Agent.name, 'Agent')
  t.assert.strictEqual(ProxyAgent.name, 'ProxyAgent')
  t.assert.strictEqual(EnvHttpProxyAgent.name, 'EnvHttpProxyAgent')
  t.assert.strictEqual(getGlobalDispatcher.name, 'getGlobalDispatcher')
  t.assert.strictEqual(setGlobalDispatcher.name, 'setGlobalDispatcher')
})

test('regression test for https://github.com/nodejs/node/issues/50263', (t) => {
  const request = new Request('https://a', {
    headers: {
      test: 'abc'
    },
    method: 'POST'
  })

  const request1 = new Request(request, { body: 'does not matter' })

  t.assert.strictEqual(request1.headers.get('test'), 'abc')
})

test('WebSocket related events are exported', (t) => {
  t.assert.deepStrictEqual(typeof CloseEvent, 'function')
  t.assert.deepStrictEqual(typeof MessageEvent, 'function')
  t.assert.deepStrictEqual(typeof ErrorEvent, 'function')
})

test('bundle exports and descriptors match index-fetch', (t) => {
  const expectedKeys = Reflect.ownKeys(indexFetch)
  const actualKeys = Reflect.ownKeys(bundle)
  t.assert.deepStrictEqual(actualKeys, expectedKeys)

  for (const key of expectedKeys) {
    const expectedDesc = Object.getOwnPropertyDescriptor(indexFetch, key)
    const actualDesc = Object.getOwnPropertyDescriptor(bundle, key)
    t.assert.strictEqual(actualDesc.writable, expectedDesc.writable)
    t.assert.strictEqual(actualDesc.enumerable, expectedDesc.enumerable)
    t.assert.strictEqual(actualDesc.configurable, expectedDesc.configurable)
    t.assert.strictEqual(typeof actualDesc.value, typeof expectedDesc.value)

    if (typeof expectedDesc.value === 'function') {
      t.assert.deepStrictEqual(
        Object.getOwnPropertyDescriptor(actualDesc.value, 'name'),
        Object.getOwnPropertyDescriptor(expectedDesc.value, 'name')
      )
    }
  }
})

test('bundle preserves legal comments, latin1 encoding, and avoids __name helper', (t) => {
  const source = readFileSync(join(__dirname, '../../undici-fetch.js'), 'utf8')

  t.assert.ok(source.includes('/*! formdata-polyfill.'))
  t.assert.ok(source.includes('/*! ws.'))
  t.assert.ok(!source.includes('__name('))

  for (let i = 0; i < source.length; i++) {
    t.assert.ok(source.charCodeAt(i) <= 0xff, `non-Latin1 char at index ${i}`)
  }
})

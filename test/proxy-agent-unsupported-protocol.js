'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const ProxyAgent = require('../lib/dispatcher/proxy-agent')
const { InvalidArgumentError } = require('../lib/core/errors')

test('ProxyAgent rejects unsupported proxy protocols with a descriptive error', () => {
  for (const uri of ['socks5h://127.0.0.1:1080', 'socks4://127.0.0.1:1080']) {
    assert.throws(
      () => new ProxyAgent(uri),
      new InvalidArgumentError(`Unsupported proxy protocol '${new URL(uri).protocol}'. Supported: http:, https:, socks5:, socks:`)
    )
  }
})

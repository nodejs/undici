'use strict'

const { test } = require('node:test')
const diagnosticsChannel = require('node:diagnostics_channel')
const { Client } = require('../../..')

test('Diagnostics channel - connect error', (t) => {
  const connectError = new Error('custom error')
  t.plan(16)

  let _connector
  diagnosticsChannel.channel('undici:client:beforeConnect').subscribe(({ connectParams, connector }) => {
    _connector = connector

    t.assert.equal(typeof _connector, 'function')
    t.assert.equal(Object.keys(connectParams).length, 7)

    const { host, hostname, protocol, port, servername } = connectParams

    t.assert.equal(host, 'localhost:1234')
    t.assert.equal(hostname, 'localhost')
    t.assert.equal(port, '1234')
    t.assert.equal(protocol, 'http:')
    t.assert.equal(servername, null)
  })

  diagnosticsChannel.channel('undici:client:connectError').subscribe(({ error, connectParams, connector }) => {
    t.assert.equal(Object.keys(connectParams).length, 7)
    t.assert.equal(_connector, connector)

    const { host, hostname, protocol, port, servername } = connectParams

    t.assert.equal(error, connectError)
    t.assert.equal(host, 'localhost:1234')
    t.assert.equal(hostname, 'localhost')
    t.assert.equal(port, '1234')
    t.assert.equal(protocol, 'http:')
    t.assert.equal(servername, null)
  })

  const client = new Client('http://localhost:1234', {
    connect: (_, cb) => { cb(connectError, null) }
  })

  return new Promise((resolve) => {
    client.request({
      path: '/',
      method: 'GET'
    }, (err, data) => {
      t.assert.equal(err, connectError)
      client.close()
      resolve()
    })
  })
})

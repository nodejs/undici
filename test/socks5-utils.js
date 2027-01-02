'use strict'

const { test } = require('node:test')
const {
  stripIPv6Brackets,
  parseAddress,
  parseIPv6,
  buildAddressBuffer,
  parseResponseAddress,
  createReplyError
} = require('../lib/core/socks5-utils')
const { InvalidArgumentError } = require('../lib/core/errors')

test('parseAddress - IPv4', async (t) => {
  t.plan(3, { wait: true })

  const result = parseAddress('192.168.1.1')
  t.assert.equal(result.type, 0x01, 'should return IPv4 type')
  t.assert.equal(result.buffer.length, 4, 'should return 4-byte buffer')
  t.assert.deepEqual(Array.from(result.buffer), [192, 168, 1, 1], 'should parse IPv4 correctly')
})

test('parseAddress - IPv6', async (t) => {
  t.plan(10, { wait: true })

  const result = parseAddress('2001:db8::1')
  t.assert.equal(result.type, 0x04, 'should return IPv6 type')
  t.assert.equal(result.buffer.length, 16, 'should return 16-byte buffer')

  const bracketedLoopback = parseAddress('[::1]')
  t.assert.equal(bracketedLoopback.type, 0x04, 'should return IPv6 type for bracketed loopback')
  t.assert.equal(bracketedLoopback.buffer.toString('hex'), '00000000000000000000000000000001')

  const bracketedIpv4Mapped = parseAddress('[::ffff:192.0.2.128]')
  t.assert.equal(bracketedIpv4Mapped.type, 0x04, 'should return IPv6 type for bracketed IPv4-mapped IPv6')
  t.assert.equal(bracketedIpv4Mapped.buffer.toString('hex'), '00000000000000000000ffffc0000280')

  const invalidBracketed = parseAddress('[not-an-ipv6]')
  t.assert.equal(invalidBracketed.type, 0x03, 'should leave non-IPv6 bracketed strings as domain')
  t.assert.equal(invalidBracketed.buffer.subarray(1).toString(), '[not-an-ipv6]')

  t.assert.equal(stripIPv6Brackets('[2001:db8::1]'), '2001:db8::1')
  t.assert.equal(stripIPv6Brackets('[127.0.0.1]'), '[127.0.0.1]')
})

test('parseAddress - Domain', async (t) => {
  t.plan(4, { wait: true })

  const result = parseAddress('example.com')
  t.assert.equal(result.type, 0x03, 'should return domain type')
  t.assert.equal(result.buffer[0], 11, 'should have correct length byte')
  t.assert.equal(result.buffer.subarray(1).toString(), 'example.com', 'should contain domain name')

  // Test domain too long
  const longDomain = 'a'.repeat(256)
  t.assert.throws(() => parseAddress(longDomain), InvalidArgumentError, 'should throw for domain > 255 bytes')
})

test('parseIPv6', async (t) => {
  t.plan(10, { wait: true })

  // Test full IPv6
  const buffer1 = parseIPv6('2001:0db8:0000:0042:0000:8a2e:0370:7334')
  t.assert.equal(buffer1.length, 16, 'should return 16-byte buffer')
  t.assert.equal(buffer1.toString('hex'), '20010db80000004200008a2e03707334', 'should parse full IPv6 correctly')

  // Test compressed IPv6 (zero-fill gap must land in the middle, not after `db8`)
  const buffer2 = parseIPv6('2001:db8::1')
  t.assert.equal(buffer2.length, 16, 'should return 16-byte buffer for compressed')
  t.assert.equal(buffer2.toString('hex'), '20010db8000000000000000000000001', 'should expand :: correctly for 2001:db8::1')

  // Test loopback
  const buffer3 = parseIPv6('::1')
  t.assert.equal(buffer3.length, 16, 'should return 16-byte buffer for loopback')
  t.assert.equal(buffer3.toString('hex'), '00000000000000000000000000000001', 'should expand ::1 correctly')

  // Test :: in the middle with short groups on both sides
  t.assert.equal(parseIPv6('1::2').toString('hex'), '00010000000000000000000000000002', 'should expand 1::2 correctly')

  // Test link-local with single group after ::
  t.assert.equal(parseIPv6('fe80::1').toString('hex'), 'fe800000000000000000000000000001', 'should expand fe80::1 correctly')

  // Test trailing ::
  t.assert.equal(parseIPv6('fe80::').toString('hex'), 'fe800000000000000000000000000000', 'should expand fe80:: correctly')

  // Test IPv4-mapped IPv6
  t.assert.equal(parseIPv6('::ffff:192.0.2.128').toString('hex'), '00000000000000000000ffffc0000280', 'should encode embedded IPv4 tail correctly')
})

test('buildAddressBuffer', async (t) => {
  t.plan(5, { wait: true })

  // IPv4 address
  const ipv4Buffer = buildAddressBuffer(0x01, Buffer.from([192, 168, 1, 1]), 80)
  t.assert.equal(ipv4Buffer[0], 0x01, 'should have IPv4 type')
  t.assert.deepEqual(Array.from(ipv4Buffer.subarray(1, 5)), [192, 168, 1, 1], 'should have IPv4 address')
  t.assert.equal(ipv4Buffer.readUInt16BE(5), 80, 'should have correct port')

  // Domain address
  const domainBuffer = Buffer.concat([Buffer.from([11]), Buffer.from('example.com')])
  const result = buildAddressBuffer(0x03, domainBuffer, 443)
  t.assert.equal(result[0], 0x03, 'should have domain type')
  t.assert.equal(result.readUInt16BE(result.length - 2), 443, 'should have correct port')
})

test('parseResponseAddress - IPv4', async (t) => {
  t.plan(4, { wait: true })

  const buffer = Buffer.from([
    0x01, // IPv4 type
    192, 168, 1, 1, // IP address
    0x00, 0x50 // Port 80
  ])

  const result = parseResponseAddress(buffer)
  t.assert.equal(result.address, '192.168.1.1', 'should parse IPv4 address')
  t.assert.equal(result.port, 80, 'should parse port')
  t.assert.equal(result.bytesRead, 7, 'should read 7 bytes')

  // Test with offset
  const bufferWithOffset = Buffer.concat([Buffer.from([0, 0]), buffer])
  const resultWithOffset = parseResponseAddress(bufferWithOffset, 2)
  t.assert.equal(resultWithOffset.address, '192.168.1.1', 'should parse with offset')
})

test('parseResponseAddress - Domain', async (t) => {
  t.plan(3, { wait: true })

  const buffer = Buffer.from([
    0x03, // Domain type
    11, // Length
    ...Buffer.from('example.com'),
    0x01, 0xBB // Port 443
  ])

  const result = parseResponseAddress(buffer)
  t.assert.equal(result.address, 'example.com', 'should parse domain')
  t.assert.equal(result.port, 443, 'should parse port')
  t.assert.equal(result.bytesRead, 15, 'should read correct bytes')
})

test('parseResponseAddress - IPv6', async (t) => {
  t.plan(3, { wait: true })

  const buffer = Buffer.alloc(19)
  buffer[0] = 0x04 // IPv6 type
  // Simple IPv6 address (all zeros except last byte)
  buffer[17] = 1
  buffer[17] = 0x00
  buffer[18] = 0x50 // Port 80

  const result = parseResponseAddress(buffer)
  t.assert.match(result.address, /:/, 'should return IPv6 format')
  t.assert.equal(result.port, 80, 'should parse port')
  t.assert.equal(result.bytesRead, 19, 'should read 19 bytes')
})

test('parseResponseAddress - errors', async (t) => {
  t.plan(5, { wait: true })

  // Buffer too small for type
  t.assert.throws(() => parseResponseAddress(Buffer.alloc(0)), InvalidArgumentError)

  // Buffer too small for IPv4
  t.assert.throws(() => parseResponseAddress(Buffer.from([0x01, 192])), InvalidArgumentError)

  // Buffer too small for domain length
  t.assert.throws(() => parseResponseAddress(Buffer.from([0x03])), InvalidArgumentError)

  // Buffer too small for domain
  t.assert.throws(() => parseResponseAddress(Buffer.from([0x03, 10, 65])), InvalidArgumentError)

  // Invalid address type
  t.assert.throws(() => parseResponseAddress(Buffer.from([0x99, 0, 0, 0, 0, 0, 0])), InvalidArgumentError)
})

test('createReplyError', async (t) => {
  t.plan(6, { wait: true })

  const err1 = createReplyError(0x01)
  t.assert.equal(err1.message, 'General SOCKS server failure')
  t.assert.equal(err1.code, 'SOCKS5_1')

  const err2 = createReplyError(0x05)
  t.assert.equal(err2.message, 'Connection refused')
  t.assert.equal(err2.code, 'SOCKS5_5')

  const err3 = createReplyError(0x99)
  t.assert.equal(err3.message, 'Unknown SOCKS5 error code: 153')
  t.assert.equal(err3.code, 'SOCKS5_153')
})

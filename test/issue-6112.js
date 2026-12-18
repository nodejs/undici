'use strict'

const { test } = require('node:test')
const assert = require('node:assert')
const { Request, Response } = require('../')

// https://github.com/nodejs/undici/issues/6112
//
// RFC 2046 Section 5.1.1: a boundary delimiter is a CRLF followed by the
// dash-boundary ("delimiter line" starts at the beginning of a line), so
// boundary text that does not start a line is body content and must not end
// a part early.

const boundary = 'xBOUNDARYx'
const headers = { 'content-type': `multipart/form-data; boundary=${boundary}` }

function makeRequest (body) {
  return new Request('http://localhost/', { method: 'POST', headers, body })
    .formData()
}

function makeResponse (body) {
  return new Response(body, { headers }).formData()
}

function fieldBody (value) {
  return `--${boundary}\r\nContent-Disposition: form-data; name="field"\r\n\r\n${value}\r\n--${boundary}--\r\n`
}

for (const [Type, parse] of [['Request', makeRequest], ['Response', makeResponse]]) {
  test(`${Type}.formData() keeps boundary text that is not at the start of a line`, async () => {
    for (const value of [
      `text with ${boundary} inside`,
      `text with --${boundary} inside`,
      `${boundary} at the beginning of the value`,
      `ending with the boundary text${boundary}`,
      'a line with the boundary text\r\nand more text'
    ]) {
      const form = await parse(fieldBody(value))
      assert.strictEqual(form.get('field'), value)
    }
  })

  test(`${Type}.formData() keeps boundary text after a bare LF`, async () => {
    // A bare LF does not start a delimiter line, which requires a CRLF.
    const value = `first line\n${boundary} right after a LF\nlast line`
    const form = await parse(fieldBody(value))
    assert.strictEqual(form.get('field'), value)
  })

  test(`${Type}.formData() parses the next part after content containing boundary text`, async () => {
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="first"\r\n\r\ntext with ${boundary} inside\r\n--${boundary}\r\nContent-Disposition: form-data; name="second"\r\n\r\ngood\r\n--${boundary}--\r\n`
    const form = await parse(body)
    assert.strictEqual(form.get('first'), `text with ${boundary} inside`)
    assert.strictEqual(form.get('second'), 'good')
  })

  test(`${Type}.formData() preserves binary file bytes containing boundary text`, async () => {
    const content = Buffer.concat([
      Buffer.from([0x00, 0xff, 0x0d]),
      Buffer.from(`text with --${boundary} inside\r\n${boundary}`),
      Buffer.from([0x0a, 0x00, 0xff])
    ])
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="data.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      content,
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="after"\r\n\r\nrest\r\n--${boundary}--\r\n`)
    ])
    const form = await parse(body)
    const file = form.get('file')
    assert.strictEqual(file.name, 'data.bin')
    assert.strictEqual(file.type, 'application/octet-stream')
    assert.deepStrictEqual(Buffer.from(await file.arrayBuffer()), content)
    assert.strictEqual(form.get('after'), 'rest')
  })

  test(`${Type}.formData() parses an empty field value`, async () => {
    const form = await parse(fieldBody(''))
    assert.strictEqual(form.get('field'), '')
  })

  test(`${Type}.formData() rejects a body whose boundary text never starts a line`, async () => {
    // The content contains the boundary text, but the body has no delimiter
    // line at all, so parsing must fail.
    await assert.rejects(
      parse(`--${boundary}\r\nContent-Disposition: form-data; name="field"\r\n\r\nno delimiter, only ${boundary} mid-line`),
      TypeError
    )
  })
}

'use strict'

const { test, after } = require('node:test')
const { Client, errors } = require('..')
const EE = require('node:events')
const { createServer } = require('node:http')
const {
  pipeline,
  Readable,
  Transform,
  Writable,
  PassThrough
} = require('node:stream')

test('pipeline get', async (t) => {
  t.plan(17, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    t.assert.strictEqual('/', req.url)
    t.assert.strictEqual('GET', req.method)
    t.assert.strictEqual(`localhost:${server.address().port}`, req.headers.host)
    t.assert.strictEqual(undefined, req.headers['content-length'])
    res.setHeader('Content-Type', 'text/plain')
    res.end('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    {
      const bufs = []
      const signal = new EE()
      client.pipeline({ signal, path: '/', method: 'GET' }, ({ statusCode, headers, body }) => {
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['content-type'], 'text/plain')
        t.assert.strictEqual(signal.listenerCount('abort'), 1)
        return body
      })
        .end()
        .on('data', (buf) => {
          bufs.push(buf)
        })
        .on('end', () => {
          t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
        })
        .on('close', () => {
          t.assert.strictEqual(signal.listenerCount('abort'), 0)
        })
      t.assert.strictEqual(signal.listenerCount('abort'), 1)
    }

    {
      const bufs = []
      client.pipeline({ path: '/', method: 'GET' }, ({ statusCode, headers, body }) => {
        t.assert.strictEqual(statusCode, 200)
        t.assert.strictEqual(headers['content-type'], 'text/plain')
        return body
      })
        .end()
        .on('data', (buf) => {
          bufs.push(buf)
        })
        .on('end', () => {
          t.assert.strictEqual('hello', Buffer.concat(bufs).toString('utf8'))
        })
    }
  })
})

test('pipeline echo', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    let res = ''
    const buf1 = Buffer.alloc(1e3).toString()
    const buf2 = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf1)
          this.push(buf2)
          this.push(null)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, ({ body }) => {
        return pipeline(body, new PassThrough(), () => {})
      }),
      new Writable({
        write (chunk, encoding, callback) {
          res += chunk.toString()
          callback()
        },
        final (callback) {
          t.assert.strictEqual(res, buf1 + buf2)
          callback()
        }
      }),
      (err) => {
        t.assert.ifError(err)
      }
    )
  })
})

test('pipeline ignore request body', async (t) => {
  t.plan(2, { wait: true })

  let done
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
    res.end()
    done()
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    let res = ''
    const buf1 = Buffer.alloc(1e3).toString()
    const buf2 = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf1)
          this.push(buf2)
          done = () => this.push(null)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, ({ body }) => {
        return pipeline(body, new PassThrough(), () => {})
      }),
      new Writable({
        write (chunk, encoding, callback) {
          res += chunk.toString()
          callback()
        },
        final (callback) {
          t.assert.strictEqual(res, 'asd')
          callback()
        }
      }),
      (err) => {
        t.assert.ifError(err)
      }
    )
  })
})

test('pipeline invalid handler', async (t) => {
  t.plan(1, { wait: true })

  const client = new Client('http://localhost:5000')
  client.pipeline({}, null).on('error', (err) => {
    t.assert.ok(/handler/.test(err))
  })
})

test('pipeline invalid handler return after destroy should not error', async (t) => {
  t.plan(3, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`, {
      pipelining: 3
    })
    after(() => client.destroy())

    const dup = client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      body.on('error', (err) => {
        t.assert.strictEqual(err.message, 'asd')
      })
      dup.destroy(new Error('asd'))
      return {}
    })
      .on('error', (err) => {
        t.assert.strictEqual(err.message, 'asd')
      })
      .on('close', () => {
        t.assert.ok(true, 'pass')
      })
      .end()
  })
})

test('pipeline error body', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    const buf = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, ({ body }) => {
        const pt = new PassThrough()
        process.nextTick(() => {
          pt.destroy(new Error('asd'))
        })
        body.on('error', (err) => {
          t.assert.ok(err)
        })
        return pipeline(body, pt, () => {})
      }),
      new PassThrough(),
      (err) => {
        t.assert.ok(err)
      }
    )
  })
})

test('pipeline destroy body', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    const buf = Buffer.alloc(1e6).toString()
    pipeline(
      new Readable({
        read () {
          this.push(buf)
        }
      }),
      client.pipeline({
        path: '/',
        method: 'PUT'
      }, ({ body }) => {
        const pt = new PassThrough()
        process.nextTick(() => {
          pt.destroy()
        })
        body.on('error', (err) => {
          t.assert.ok(err)
        })
        return pipeline(body, pt, () => {})
      }),
      new PassThrough(),
      (err) => {
        t.assert.ok(err)
      }
    )
  })
})

test('pipeline backpressure', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    const buf = Buffer.alloc(1e6).toString()
    const duplex = client.pipeline({
      path: '/',
      method: 'PUT'
    }, ({ body }) => {
      const pt = new PassThrough()
      return pipeline(body, pt, () => {})
    })

    duplex.end(buf)
    duplex.on('data', () => {
      duplex.pause()
      setImmediate(() => {
        duplex.resume()
      })
    }).on('end', () => {
      t.assert.ok(true, 'pass')
    })
  })
})

test('pipeline invalid handler return', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      // TODO: Should body cause unhandled exception?
      body.on('error', () => {})
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.InvalidReturnValueError)
      })
      .end()

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      // TODO: Should body cause unhandled exception?
      body.on('error', () => {})
      return {}
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.InvalidReturnValueError)
      })
      .end()
  })
})

test('pipeline throw handler', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      // TODO: Should body cause unhandled exception?
      body.on('error', () => {})
      throw new Error('asd')
    })
      .on('error', (err) => {
        t.assert.strictEqual(err.message, 'asd')
      })
      .end()
  })
})

test('pipeline destroy and throw handler', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    const dup = client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      dup.destroy()
      // TODO: Should body cause unhandled exception?
      body.on('error', () => {})
      throw new Error('asd')
    })
      .end()
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
      .on('close', () => {
        t.assert.ok(true, 'pass')
      })
  })
})

test('pipeline abort res', async (t) => {
  t.plan(2, { wait: true })

  let _res
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
    _res = res
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      setImmediate(() => {
        body.destroy()
        _res.write('asdasdadasd')
        const timeout = setTimeout(() => {
          t.assert.fail()
        }, 100)
        client.on('disconnect', () => {
          clearTimeout(timeout)
          t.assert.ok(true, 'pass')
        })
      })
      return body
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
      .end()
  })
})

test('pipeline abort server res', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.destroy()
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, () => {
      t.assert.fail()
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.SocketError)
      })
      .end()
  })
})

test('pipeline abort duplex', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end()
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.request({
      path: '/',
      method: 'PUT'
    }, (err, data) => {
      t.assert.ifError(err)
      data.body.resume()

      client.pipeline({
        path: '/',
        method: 'PUT'
      }, () => {
        t.assert.fail()
      }).destroy().on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
    })
  })
})

test('pipeline abort piped res', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      const pt = new PassThrough()
      setImmediate(() => {
        pt.destroy()
      })
      return pipeline(body, pt, () => {})
    })
      .on('error', (err) => {
        t.assert.strictEqual(err.code, 'UND_ERR_ABORTED')
      })
      .end()
  })
})

test('pipeline abort piped res 2', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      const pt = new PassThrough()
      body.on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
      setImmediate(() => {
        pt.destroy()
      })
      body.pipe(pt)
      return pt
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
      .end()
  })
})

test('pipeline abort piped res 3', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      const pt = new PassThrough()
      body.on('error', (err) => {
        t.assert.strictEqual(err.message, 'asd')
      })
      setImmediate(() => {
        pt.destroy(new Error('asd'))
      })
      body.pipe(pt)
      return pt
    })
      .on('error', (err) => {
        t.assert.strictEqual(err.message, 'asd')
      })
      .end()
  })
})

test('pipeline abort server res after headers', async (t) => {
  t.plan(1, { wait: true })

  let _res
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
    _res = res
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, (data) => {
      _res.destroy()
      return data.body
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.SocketError)
      })
      .end()
  })
})

test('pipeline w/ write abort server res after headers', async (t) => {
  t.plan(1, { wait: true })

  let _res
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    req.pipe(res)
    _res = res
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'PUT'
    }, (data) => {
      _res.destroy()
      return data.body
    })
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.SocketError)
      })
      .resume()
      .write('asd')
  })
})

test('destroy in push', async (t) => {
  t.plan(3, { wait: true })

  let _res
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
    _res = res
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client.pipeline({ path: '/', method: 'GET' }, ({ body }) => {
      body.once('data', () => {
        _res.write('asd')
        body.on('data', (buf) => {
          body.destroy()
          _res.end()
        }).on('error', (err) => {
          t.assert.ok(err)
        })
      })
      return body
    }).on('error', (err) => {
      t.assert.ok(err)
    }).resume().end()

    client.pipeline({ path: '/', method: 'GET' }, ({ body }) => {
      let buf = ''
      body.on('data', (chunk) => {
        buf = chunk.toString()
        _res.end()
      }).on('end', () => {
        t.assert.strictEqual('asd', buf)
      })
      return body
    }).resume().end()
  })
})

test('pipeline args validation', async (t) => {
  t.plan(2, { wait: true })

  const client = new Client('http://localhost:5000')

  const ret = client.pipeline(null, () => {})
  ret.on('error', (err) => {
    t.assert.ok(/opts/.test(err.message))
    t.assert.ok(err instanceof errors.InvalidArgumentError)
  })
})

test('pipeline factory throw not unhandled', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, (data) => {
      throw new Error('asd')
    })
      .on('error', (err) => {
        t.assert.ok(err)
      })
      .end()
  })
})

test('pipeline destroy before dispatch', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client
      .pipeline({ path: '/', method: 'GET' }, ({ body }) => {
        return body
      })
      .on('error', (err) => {
        t.assert.ok(err)
      })
      .end()
      .destroy()
  })
})

test('pipeline legacy stream', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.write(Buffer.alloc(16e3))
    setImmediate(() => {
      res.end(Buffer.alloc(16e3))
    })
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client
      .pipeline({ path: '/', method: 'GET' }, ({ body }) => {
        const pt = new PassThrough()
        pt.pause = null
        return body.pipe(pt)
      })
      .resume()
      .on('end', () => {
        t.assert.ok(true, 'pass')
      })
      .end()
  })
})

test('pipeline objectMode', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end(JSON.stringify({ asd: 1 }))
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    client
      .pipeline({ path: '/', method: 'GET', objectMode: true }, ({ body }) => {
        return pipeline(body, new Transform({
          readableObjectMode: true,
          transform (chunk, encoding, callback) {
            callback(null, JSON.parse(chunk))
          }
        }), () => {})
      })
      .on('data', data => {
        t.assert.deepStrictEqual(data, { asd: 1 })
      })
      .end()
  })
})

test('pipeline invalid opts', async (t) => {
  t.plan(2, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end(JSON.stringify({ asd: 1 }))
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.close((err) => {
      t.assert.ifError(err)
    })
    client
      .pipeline({ path: '/', method: 'GET', objectMode: true }, ({ body }) => {
        t.assert.fail()
      })
      .on('error', (err) => {
        t.assert.ok(err)
      })
  })
})

test('pipeline CONNECT throw', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'CONNECT'
    }, () => {
      t.assert.fail()
    }).on('error', (err) => {
      t.assert.ok(err instanceof errors.InvalidArgumentError)
    })
    client.on('disconnect', () => {
      t.assert.fail()
    })
  })
})

test('pipeline body without destroy', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.end('asd')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => {
      const pt = new PassThrough({ autoDestroy: false })
      pt.destroy = null
      return body.pipe(pt)
    })
      .end()
      .on('end', () => {
        t.assert.ok(true, 'pass')
      })
      .resume()
  })
})

test('pipeline ignore 1xx', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    res.end('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    let buf = ''
    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => body)
      .on('data', (chunk) => {
        buf += chunk
      })
      .on('end', () => {
        t.assert.strictEqual(buf, 'hello')
      })
      .end()
  })
})

test('pipeline ignore 1xx and use onInfo', async (t) => {
  t.plan(3, { wait: true })

  const infos = []
  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    res.end('hello')
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    let buf = ''
    client.pipeline({
      path: '/',
      method: 'GET',
      onInfo: (x) => {
        infos.push(x)
      }
    }, ({ body }) => body)
      .on('data', (chunk) => {
        buf += chunk
      })
      .on('end', () => {
        t.assert.strictEqual(buf, 'hello')
        t.assert.strictEqual(infos.length, 1)
        t.assert.strictEqual(infos[0].statusCode, 102)
      })
      .end()
  })
})

test('pipeline backpressure', async (t) => {
  t.plan(1, { wait: true })

  const expected = Buffer.alloc(1e6).toString()

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    res.end(expected)
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.close())

    let buf = ''
    client.pipeline({
      path: '/',
      method: 'GET'
    }, ({ body }) => body)
      .end()
      .pipe(new Transform({
        highWaterMark: 1,
        transform (chunk, encoding, callback) {
          setImmediate(() => {
            callback(null, chunk)
          })
        }
      }))
      .on('data', chunk => {
        buf += chunk
      })
      .on('end', () => {
        t.assert.strictEqual(buf, expected)
      })
  })
})

test('pipeline abort after headers', async (t) => {
  t.plan(1, { wait: true })

  const server = createServer({ joinDuplicateHeaders: true }, (req, res) => {
    res.writeProcessing()
    res.write('asd')
    setImmediate(() => {
      res.write('asd')
    })
  })
  after(() => server.close())

  server.listen(0, () => {
    const client = new Client(`http://localhost:${server.address().port}`)
    after(() => client.destroy())

    const signal = new EE()
    client.pipeline({
      path: '/',
      method: 'GET',
      signal
    }, ({ body }) => {
      process.nextTick(() => {
        signal.emit('abort')
      })
      return body
    })
      .end()
      .on('error', (err) => {
        t.assert.ok(err instanceof errors.RequestAbortedError)
      })
  })
})

for (const pipelining of [1, 2]) {
  test(`pipeline does not hang the connection when body is dropped early (pipelining: ${pipelining})`, async (t) => {
    const server = createServer((req, res) => {
      if (req.url === '/big') {
        res.end(Buffer.alloc(1024 * 1024))
      } else {
        res.end('ok')
      }
    })
    t.after(() => server.close())

    await new Promise(resolve => server.listen(0, resolve))

    const client = new Client(`http://localhost:${server.address().port}`, { pipelining })
    t.after(() => client.destroy())

    const ret = client.pipeline({ path: '/big', method: 'GET' }, ({ body }) => body.take(1)).end()
    const next = client.request({ path: '/small', method: 'GET', signal: AbortSignal.timeout(3000) })

    let bytes = 0
    let running
    for await (const chunk of ret) {
      bytes += chunk.length
      running = client.stats.running
    }
    t.assert.ok(bytes > 0)
    t.assert.strictEqual(running, pipelining)

    const { statusCode, body } = await next
    t.assert.strictEqual(statusCode, 200)
    t.assert.strictEqual(await body.text(), 'ok')
  })
}

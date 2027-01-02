'use strict'

const net = require('node:net')
const assert = require('node:assert')
const util = require('./util')
const { InvalidArgumentError, ConnectTimeoutError } = require('./errors')

let tls // include tls conditionally since it is not always available

// TODO: session re-use does not wait for the first
// connection to resolve the session and might therefore
// resolve the same servername multiple times even when
// re-use is enabled.

// https://github.com/nodejs/undici/issues/236
//
// buildConnector() used to forward every unknown key straight to
// tls.connect()/net.connect(): dangerous options (allowHalfOpen),
// silently-overridden ones and plain typos were accepted without any
// error. The options are now validated at build time:
//
// 1. a narrow reject list for the keys undici never honours
//    (harmful or provably ignored), and
// 2. an allowlist of every option node:tls/node:net accept
//    (taken from the Node.js typings tls.d.ts + net.d.ts), plus the
//    options undici documents for buildConnector().
//
// An allowlist is used so a misspelled key fails fast instead of being
// forwarded and silently ignored by Node. To keep it maintainable as
// Node grows new options, this module re-derives the list at load time
// from the available Node typings when they are installed (dev
// dependency); the literal below is the committed fallback.

// Options undici overrides on every connection: the per-connection value
// always wins, so a value passed to buildConnector() is never applied.
// The value explains where the same behaviour is configured instead.
const kOverriddenOptions = new Map([
  ['ALPNProtocols', 'the allowH2/preferH2 options (undici derives ALPN itself)'],
  ['port', 'the origin passed to the dispatcher'],
  ['host', 'the origin passed to the dispatcher'],
  ['socket', 'the httpSocket provided per connection by undici'],
  ['localAddress', 'the localAddress option of the dispatcher']
])

// Option keys accepted by tls.connect()/net.connect() in the Node.js
// typings (tls.d.ts + net.d.ts) plus the options undici documents for
// buildConnector().
const kSupportedConnectOptions = new Set([
  // node:tls — SecureContextOptions + CommonConnectionOptions + TlsOptions
  'ALPNCallback', 'ALPNProtocols', 'SNICallback', 'allowPartialTrustChain',
  'ca', 'cert', 'checkServerIdentity', 'ciphers', 'clientCertEngine', 'crl',
  'dhparam', 'ecdhCurve', 'enableTrace', 'honorCipherOrder', 'key',
  'maxVersion', 'minDHSize', 'minVersion', 'passphrase', 'privateKeyEngine',
  'privateKeyIdentifier', 'pskCallback', 'pskIdentityHint', 'rejectUnauthorized',
  'secureContext', 'secureOptions', 'secureProtocol', 'sigalgs', 'ticketKeys',
  'sessionTimeout', 'sessionIdContext', 'requestCert', 'servername',
  'session', 'handshakeTimeout',
  // node:net — SocketConstructorOpts + Tcp/Ipc connect options
  'autoSelectFamily', 'autoSelectFamilyAttemptTimeout', 'blockList', 'family',
  'fd', 'hints', 'host', 'keepAlive', 'keepAliveInitialDelay', 'localAddress',
  'localPort', 'lookup', 'noDelay', 'onread', 'path', 'port',
  'readable', 'signal', 'timeout', 'writable',
  // honoured by tls.connect() at runtime but absent from the typings
  'highWaterMark',
  // undici-specific options documented for buildConnector()
  'typeOfService'
])

// Best effort: pick up new tls.connect()/net.connect() options from the
// Node.js typings when they are available (they are present in this
// repository's dev dependencies, so contributors and CI track new
// Node options automatically). Never throws.
try {
  const fs = require('node:fs')
  const path = require('node:path')
  const typings = require.resolve('@types/node/package.json')
  const dir = path.dirname(typings)
  const interfaceKeys = (file, names) => {
    const src = fs.readFileSync(path.join(dir, file), 'utf8')
    const found = new Set()
    for (const name of names) {
      const match = new RegExp(`interface\\s+${name}[^{]*\\{`).exec(src)
      if (match === null) continue
      let depth = 0
      let end = -1
      for (let i = match.index; i < src.length; i++) {
        if (src[i] === '{') depth++
        else if (src[i] === '}' && --depth === 0) { end = i; break }
      }
      if (end === -1) continue
      const body = src.slice(match.index, end)
      for (const key of body.matchAll(/^\s*(?:readonly\s+)?([A-Za-z_][\w]*)\??\s*:/gm)) {
        found.add(key[1])
      }
    }
    return found
  }
  for (const key of interfaceKeys('tls.d.ts', [
    'SecureContextOptions', 'CommonConnectionOptions', 'ConnectionOptions', 'TlsOptions'
  ])) kSupportedConnectOptions.add(key)
  for (const key of interfaceKeys('net.d.ts', [
    'SocketConstructorOpts', 'TcpSocketConnectOpts', 'IpcSocketConnectOpts',
    'TcpNetConnectOpts', 'IpcNetConnectOpts'
  ])) kSupportedConnectOptions.add(key)
} catch {
  // Typings not available: the committed list above is used.
}

/**
 * Validate the connect options that are forwarded to
 * `tls.connect()`/`net.connect()` by buildConnector().
 *
 * @param {object} opts connect options after undici's own options were
 *   destructured out
 * @throws {InvalidArgumentError} for options that are harmful, silently
 *   overridden or unknown to Node
 */
function filterTLSOptions (opts) {
  for (const key of Object.keys(opts)) {
    // allowHalfOpen: true is not inert. The HTTP/1 path attaches
    // onHttpSocketEnd to 'end' and onSocketClose to 'close'
    // (lib/dispatcher/client-h1.js), so with half-open enabled 'close'
    // does not follow 'end' until the writable side is closed explicitly
    // and the socket can linger in the pool.
    if (key === 'allowHalfOpen') {
      throw new InvalidArgumentError(
        "connect option 'allowHalfOpen' is not supported by undici and would be forwarded to tls.connect/net.connect unnoticed. Set it on the socket instead if needed."
      )
    }
    const overriddenBy = kOverriddenOptions.get(key)
    if (overriddenBy !== undefined) {
      throw new InvalidArgumentError(
        `connect option '${key}' would be silently overridden on every connection. Use ${overriddenBy} instead.`
      )
    }
    if (!kSupportedConnectOptions.has(key)) {
      throw new InvalidArgumentError(
        `unknown connect option '${key}' would be forwarded to tls.connect unnoticed. Check the option name against the tls.connect() and buildConnector() documentation.`
      )
    }
  }
}

const SessionCache = class WeakSessionCache {
  constructor (maxCachedSessions) {
    this._maxCachedSessions = maxCachedSessions
    this._sessionCache = new Map()
    this._sessionRegistry = new FinalizationRegistry((key) => {
      if (this._sessionCache.size < this._maxCachedSessions) {
        return
      }

      const ref = this._sessionCache.get(key)
      if (ref !== undefined && ref.deref() === undefined) {
        this._sessionCache.delete(key)
      }
    })
  }

  get (sessionKey) {
    const ref = this._sessionCache.get(sessionKey)
    return ref ? ref.deref() : null
  }

  set (sessionKey, session) {
    if (this._maxCachedSessions === 0) {
      return
    }

    if (this._sessionCache.has(sessionKey)) {
      this._sessionCache.delete(sessionKey)
    } else if (this._sessionCache.size >= this._maxCachedSessions) {
      // Make room for the new session: prefer an entry whose session has
      // already been collected, otherwise evict the oldest one.
      let evicted = false
      for (const [key, ref] of this._sessionCache) {
        if (ref.deref() === undefined) {
          this._sessionCache.delete(key)
          evicted = true
          break
        }
      }

      if (!evicted) {
        const oldest = this._sessionCache.keys().next()
        if (!oldest.done) {
          this._sessionCache.delete(oldest.value)
        }
      }
    }

    this._sessionCache.set(sessionKey, new WeakRef(session))
    this._sessionRegistry.register(session, sessionKey)
  }
}

function buildConnector ({ allowH2, preferH2, useH2c, maxCachedSessions, socketPath, timeout, session: customSession, ...opts }) {
  if (maxCachedSessions != null && (!Number.isInteger(maxCachedSessions) || maxCachedSessions < 0)) {
    throw new InvalidArgumentError('maxCachedSessions must be a positive integer or zero')
  }

  filterTLSOptions(opts)

  const options = { path: socketPath, ...opts }
  const sessionCache = new SessionCache(maxCachedSessions == null ? 100 : maxCachedSessions)
  timeout = timeout == null ? 10e3 : timeout
  allowH2 = allowH2 != null ? allowH2 : true
  return function connect ({ hostname, host, protocol, port, servername, localAddress, httpSocket }, callback) {
    let socket
    if (protocol === 'https:') {
      if (!tls) {
        tls = require('node:tls')
      }
      servername = servername || options.servername || util.getServerName(host) || null

      const sessionKey = servername || hostname
      assert(sessionKey)

      const session = customSession || sessionCache.get(sessionKey) || null

      port = port || 443

      socket = tls.connect({
        highWaterMark: 16384, // TLS in node can't have bigger HWM anyway...
        ...options,
        servername,
        session,
        localAddress,
        ALPNProtocols: allowH2 ? (preferH2 ? ['h2', 'http/1.1'] : ['http/1.1', 'h2']) : ['http/1.1'],
        socket: httpSocket, // upgrade socket connection
        port,
        host: hostname
      })

      socket
        .on('session', function (session) {
          // TODO (fix): Can a session become invalid once established? Don't think so?
          sessionCache.set(sessionKey, session)
        })
    } else {
      assert(!httpSocket, 'httpSocket can only be sent on TLS update')

      port = port || 80

      const connectOptions = {
        highWaterMark: 64 * 1024, // Same as nodejs fs streams.
        ...options,
        localAddress,
        port,
        host: hostname
      }

      const family = net.isIP(hostname)
      if (family !== 0 && servername && servername !== hostname) {
        connectOptions.host = servername
        connectOptions.lookup = (_hostname, lookupOptions, cb) => {
          if (lookupOptions.all) {
            cb(null, [{ address: hostname, family }])
          } else {
            cb(null, hostname, family)
          }
        }
      }

      socket = net.connect(connectOptions)
      if (useH2c === true) {
        socket.alpnProtocol = 'h2'
      }
    }

    // Set TCP keep alive options on the socket here instead of in connect() for the case of assigning the socket
    if (options.keepAlive == null || options.keepAlive) {
      const keepAliveInitialDelay = options.keepAliveInitialDelay === undefined ? 60e3 : options.keepAliveInitialDelay
      socket.setKeepAlive(true, keepAliveInitialDelay)
    }

    const clearConnectTimeout = util.setupConnectTimeout(new WeakRef(socket), { timeout, hostname, port })

    socket
      .setNoDelay(true)
      .once(protocol === 'https:' ? 'secureConnect' : 'connect', function () {
        queueMicrotask(clearConnectTimeout)

        if (callback) {
          const cb = callback
          callback = null
          cb(null, this)
        }
      })
      .on('error', function (err) {
        queueMicrotask(clearConnectTimeout)

        if (callback) {
          const cb = callback
          callback = null
          cb(maybeNormalizeConnectError(err, this, { timeout, hostname, port }))
        }
      })

    return socket
  }
}

// `net.connect` with `autoSelectFamily` raises an `AggregateError` when every
// attempted address fails. If any of those failures is a timeout, surface the
// error as a `ConnectTimeoutError` so callers see the same error regardless of
// which timer (Node's internal one or undici's `connectTimeout`) wins the race.
// The original `AggregateError` is preserved on `.cause`.
function maybeNormalizeConnectError (err, socket, opts) {
  if (
    err instanceof AggregateError &&
    (err.code === 'ETIMEDOUT' || err.errors.some((e) => e != null && e.code === 'ETIMEDOUT'))
  ) {
    let message = 'Connect Timeout Error'
    if (Array.isArray(socket.autoSelectFamilyAttemptedAddresses)) {
      message += ` (attempted addresses: ${socket.autoSelectFamilyAttemptedAddresses.join(', ')},`
    } else {
      message += ` (attempted address: ${opts.hostname}:${opts.port},`
    }
    message += ` timeout: ${opts.timeout}ms)`

    const wrapped = new ConnectTimeoutError(message)
    wrapped.cause = err
    return wrapped
  }
  return err
}

module.exports = buildConnector

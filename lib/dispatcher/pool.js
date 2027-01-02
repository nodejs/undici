'use strict'

const {
  PoolBase,
  kClients,
  kNeedDrain,
  kAddClient,
  kDrainQueue,
  kOnClientBusy,
  kOnClientDrain,
  kGetDispatcher,
  kHasDispatcher,
  kRemoveClient,
  kRetireClient
} = require('./pool-base')
const Client = require('./client')
const {
  InvalidArgumentError
} = require('../core/errors')
const util = require('../core/util')
const { kConnecting, kHTTPContext, kHTTP2Session, kRemoteSettings, kUrl, kQueued } = require('../core/symbols')
const buildConnector = require('../core/connect')

const kOptions = Symbol('options')
const kConnections = Symbol('connections')
const kFactory = Symbol('factory')
const kProtocol = Symbol('protocol')
const kProtocolProbe = Symbol('protocol probe')
const kAvailableClients = Symbol('available clients')
const kAvailableIndex = Symbol('available index')
const kClientOrder = Symbol('client order')
const kClientOrderSeq = Symbol('client order seq')
const kRetired = Symbol('retired')

function availableHeapPush (heap, client) {
  if (client[kAvailableIndex] !== -1) {
    return
  }
  let idx = heap.length
  heap.push(client)
  const order = client[kClientOrder]
  while (idx > 0) {
    const parentIdx = (idx - 1) >> 1
    const parent = heap[parentIdx]
    if (parent[kClientOrder] <= order) {
      break
    }
    heap[idx] = parent
    parent[kAvailableIndex] = idx
    idx = parentIdx
  }
  heap[idx] = client
  client[kAvailableIndex] = idx
}

function availableHeapRemove (heap, client) {
  const idx = client[kAvailableIndex]
  if (idx === undefined || idx === -1) {
    return
  }
  client[kAvailableIndex] = -1
  const last = heap.pop()
  if (idx === heap.length) {
    return
  }
  const order = last[kClientOrder]
  let cur = idx
  while (cur > 0) {
    const parentIdx = (cur - 1) >> 1
    const parent = heap[parentIdx]
    if (parent[kClientOrder] <= order) {
      break
    }
    heap[cur] = parent
    parent[kAvailableIndex] = cur
    cur = parentIdx
  }
  if (cur === idx) {
    const len = heap.length
    while (true) {
      const left = (cur << 1) + 1
      if (left >= len) {
        break
      }
      const right = left + 1
      const smallest = right < len && heap[right][kClientOrder] < heap[left][kClientOrder]
        ? right
        : left
      if (heap[smallest][kClientOrder] >= order) {
        break
      }
      heap[cur] = heap[smallest]
      heap[cur][kAvailableIndex] = cur
      cur = smallest
    }
  }
  heap[cur] = last
  last[kAvailableIndex] = cur
}

function getAvailableClient (heap) {
  if (heap.length === 0) {
    return null
  }
  const first = heap[0]
  if (!first[kNeedDrain]) {
    return first
  }
  let best = null
  for (let i = 1; i < heap.length; i++) {
    const client = heap[i]
    if (!client[kNeedDrain] && (best === null || client[kClientOrder] < best[kClientOrder])) {
      best = client
    }
  }
  return best
}

function defaultFactory (origin, opts) {
  return new Client(origin, opts)
}

function shouldCreateProtocolProbe (pool, dispatcher) {
  return dispatcher instanceof Client &&
    pool[kProtocol] !== 'h1' &&
    (pool[kOptions].useH2c === true || (pool[kUrl].protocol === 'https:' && pool[kOptions].allowH2 !== false))
}

function createClient (pool) {
  const dispatcher = pool[kFactory](pool[kUrl], pool[kOptions])

  // HTTPS does not reveal whether the peer selected h1 or h2 until ALPN
  // completes. While h2 is still possible, let one Client probe the protocol
  // and keep later requests in the Pool queue instead of opening one TLS
  // connection per request. A confirmed h1 connection disables this gate and
  // restores the usual Pool fan-out.
  if (shouldCreateProtocolProbe(pool, dispatcher)) {
    pool[kProtocolProbe] = dispatcher
  }

  pool[kAddClient](dispatcher)
  return dispatcher
}

class Pool extends PoolBase {
  constructor (origin, {
    connections,
    factory = defaultFactory,
    connect,
    connectTimeout,
    tls,
    maxCachedSessions,
    socketPath,
    autoSelectFamily,
    autoSelectFamilyAttemptTimeout,
    allowH2,
    useH2c,
    clientTtl,
    ...options
  } = {}) {
    if (connections != null && (!Number.isFinite(connections) || connections < 0)) {
      throw new InvalidArgumentError('invalid connections')
    }

    if (typeof factory !== 'function') {
      throw new InvalidArgumentError('factory must be a function.')
    }

    if (connect != null && typeof connect !== 'function' && typeof connect !== 'object') {
      throw new InvalidArgumentError('connect must be a function or an object')
    }

    if (typeof connect !== 'function') {
      connect = buildConnector({
        ...tls,
        maxCachedSessions,
        allowH2,
        useH2c,
        socketPath,
        timeout: connectTimeout,
        ...(typeof autoSelectFamily === 'boolean' ? { autoSelectFamily, autoSelectFamilyAttemptTimeout } : undefined),
        ...connect
      })
    }

    super(options)

    this[kConnections] = connections || null
    this[kUrl] = util.parseOrigin(origin)
    this[kOptions] = { ...util.deepClone(options), connect, allowH2, useH2c, clientTtl, socketPath }
    this[kFactory] = factory
    this[kProtocol] = null
    this[kProtocolProbe] = null
    this[kAvailableClients] = []
    this[kClientOrderSeq] = 0

    this.on('connect', (origin, targets) => {
      if (clientTtl != null && clientTtl > 0) {
        for (const target of targets) {
          Object.assign(target, { ttl: Date.now() })
        }
      }

      const client = targets[targets.length - 1]
      if (client instanceof Client) {
        this[kProtocol] = client[kHTTPContext]?.version
      }

      if (client === this[kProtocolProbe]) {
        const releaseProbe = () => {
          if (client === this[kProtocolProbe]) {
            this[kProtocolProbe] = null
            // An empty queue must not release backpressure when this client
            // is still saturated and the connection limit prevents fan-out.
            // Check capacity without invoking a factory for unused capacity.
            if (!this.destroyed && (this[kQueued] > 0 || (!this.closed && this[kHasDispatcher](false)))) {
              this[kDrainQueue](origin, targets.slice(1))
            }
          }
        }
        const session = client[kHTTP2Session]
        // A peer's stream limit can keep the probe busy indefinitely. Once
        // SETTINGS arrive, queued work may need another connection without
        // waiting for this client's drain event.
        if (this[kProtocol] !== 'h2' || session[kRemoteSettings]) {
          releaseProbe()
        } else {
          session.once('remoteSettings', releaseProbe)
        }
      }
    })

    this.on('disconnect', (origin, targets) => {
      if (targets.includes(this[kProtocolProbe])) {
        this[kProtocolProbe] = null
        this[kDrainQueue](origin, targets.slice(1))
      }
    })

    this.on('connectionError', (origin, targets) => {
      let resumeQueued = false

      // If a connection error occurs, we remove the client from the pool,
      // and emit a connectionError event. They will not be re-used.
      // Fixes https://github.com/nodejs/undici/issues/3895
      for (const target of targets) {
        if (target === this[kProtocolProbe]) {
          this[kProtocolProbe] = null
          resumeQueued = true
        }

        // Retire (close) the client rather than only dropping it from
        // kClients: otherwise its drain listener keeps pulling requests from
        // the pool queue onto a client that pool.destroy() can't reach.
        if (this[kClients].includes(target)) {
          this[kRetireClient](target)
        }
      }

      // The retired client no longer drains the pool queue, so hand any
      // queued requests to another (possibly new) client.
      if (resumeQueued || this[kQueued] > 0) {
        this[kDrainQueue](origin, targets.slice(1))
      }
    })
  }

  [kAddClient] (client) {
    client[kClientOrder] = ++this[kClientOrderSeq]
    client[kAvailableIndex] = -1
    super[kAddClient](client)
    if (!client[kNeedDrain]) {
      availableHeapPush(this[kAvailableClients], client)
    }
    return this
  }

  [kRetireClient] (client) {
    client[kRetired] = true
    availableHeapRemove(this[kAvailableClients], client)
    return super[kRetireClient](client)
  }

  [kOnClientBusy] (client) {
    availableHeapRemove(this[kAvailableClients], client)
    if (
      this[kProtocolProbe] === null &&
      client[kConnecting] &&
      shouldCreateProtocolProbe(this, client)
    ) {
      this[kProtocolProbe] = client
    }
  }

  [kOnClientDrain] (client) {
    if (client === this[kProtocolProbe]) {
      this[kProtocolProbe] = null
    }
    if (!client[kRetired]) {
      availableHeapPush(this[kAvailableClients], client)
    }
  }

  [kGetDispatcher] () {
    const clientTtlOption = this[kOptions].clientTtl
    if (clientTtlOption != null && clientTtlOption > 0) {
      const now = Date.now()
      for (let i = 0; i < this[kClients].length; i++) {
        const client = this[kClients][i]

        // check ttl of client and if it's stale, remove it from the pool
        if (client.ttl && ((now - client.ttl) > clientTtlOption)) {
          this[kRemoveClient](client)
          i--
        } else if (!client[kNeedDrain]) {
          return client
        }
      }
    } else {
      const client = getAvailableClient(this[kAvailableClients])
      if (client !== null) {
        return client
      }
    }

    if (this[kProtocolProbe] !== null) {
      return
    }

    if (!this[kConnections] || this[kClients].length < this[kConnections]) {
      return createClient(this)
    }
  }

  [kHasDispatcher] (create = true) {
    const clientTtlOption = this[kOptions].clientTtl
    if (clientTtlOption != null && clientTtlOption > 0) {
      const now = Date.now()
      for (let i = 0; i < this[kClients].length; i++) {
        const client = this[kClients][i]

        if (client.ttl && ((now - client.ttl) > clientTtlOption)) {
          this[kRemoveClient](client)
          i--
        } else if (!client[kNeedDrain]) {
          return true
        }
      }
    } else if (getAvailableClient(this[kAvailableClients]) !== null) {
      return true
    }

    if (this[kProtocolProbe] !== null) {
      return false
    }

    if (!this[kConnections] || this[kClients].length < this[kConnections]) {
      if (create) createClient(this)
      return true
    }

    return false
  }
}

module.exports = Pool

'use strict'

const dns = require('node:dns')
const { isIP } = require('node:net')
const { InvalidArgumentError, SSRFError } = require('../core/errors')
const { kRequestOrigin, kInterceptorKind } = require('../core/symbols')

const kAllowed = 'allowed'
const kBlocked = 'blocked'
const kPublic = 'public'

function parseIPv4 (address) {
  const octets = address.split('.')
  if (octets.length !== 4) {
    return null
  }

  const bytes = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    if (!/^\d{1,3}$/.test(octets[i])) {
      return null
    }
    const value = Number(octets[i])
    if (value > 255) {
      return null
    }
    bytes[i] = value
  }
  return bytes
}

function classifyIPv4 (bytes, allowed) {
  const b0 = bytes[0]
  const b1 = bytes[1]
  const b2 = bytes[2]
  const b3 = bytes[3]

  if (allowed.has(`${b0}.${b1}.${b2}.${b3}`)) return kAllowed

  // 0.0.0.0/8: "this network" (RFC 1122), incl. 0.0.0.0 itself.
  if (b0 === 0) return kBlocked
  // 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16: private (RFC 1918).
  if (b0 === 10) return kBlocked
  if (b0 === 172 && (b1 & 0xf0) === 16) return kBlocked
  if (b0 === 192 && b1 === 168) return kBlocked
  // 127.0.0.0/8: loopback (RFC 1122).
  if (b0 === 127) return kBlocked
  // 169.254.0.0/16: link-local, includes cloud metadata endpoints
  // (e.g. 169.254.169.254 on AWS/GCP/Azure; RFC 2544/3927).
  if (b0 === 169 && b1 === 254) return kBlocked
  // 100.64.0.0/10: carrier-grade NAT (RFC 6598).
  if (b0 === 100 && (b1 & 0xc0) === 64) return kBlocked
  // 192.0.0.0/24, 192.0.2.0/24, 198.51.100.0/24 and 203.0.113.0/24:
  // IETF protocol assignments and documentation ranges (RFC 6890/5737).
  if (b0 === 192 && b1 === 0 && b2 === 0) return kBlocked
  if (b0 === 192 && b1 === 0 && b2 === 2) return kBlocked
  if (b0 === 198 && b1 === 51 && b2 === 100) return kBlocked
  if (b0 === 203 && b1 === 0 && b2 === 113) return kBlocked
  // 198.18.0.0/15: benchmarking (RFC 2544).
  if (b0 === 198 && (b1 & 0xfe) === 18) return kBlocked
  // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast.
  if (b0 >= 224) return kBlocked

  return kPublic
}

// Normalizes an IPv6 address for classification: strips any zone id,
// lowercases and expands hextets. Returns null when the input is not a valid
// IPv6 address. Only canonical textual forms are accepted, so "::c0a8:101"
// (embedded-IPv4 notation for 192.168.1.1) cannot smuggle an internal address
// past the classifier as pure IPv6 text: such forms are rejected outright.
function normalizeIPv6 (address) {
  let text = address
  const zone = text.indexOf('%')
  if (zone !== -1) {
    text = text.slice(0, zone)
  }
  text = text.toLowerCase()

  if (/^\d+(\.\d+){3}$/.test(text)) {
    return null
  }

  const doubleColon = text.indexOf('::')
  if (doubleColon !== text.lastIndexOf('::')) {
    return null
  }

  let head
  let tail
  if (doubleColon === -1) {
    head = text.split(':')
    tail = []
  } else {
    head = text.slice(0, doubleColon).split(':')
    tail = text.slice(doubleColon + 2).split(':')
    if (text.startsWith('::')) {
      head = []
    }
    if (text.endsWith('::')) {
      tail = []
    }
  }

  // Counts the 16-bit groups each textual part expands to (an embedded
  // IPv4 tail counts as two), independent of pushing them.
  const countGroups = (parts) => {
    let count = 0
    for (const part of parts) {
      if (part.includes('.')) {
        if (parseIPv4(part) == null) {
          return -1
        }
        count += 2
      } else {
        count += 1
      }
    }
    return count
  }

  const headCount = countGroups(head)
  const tailCount = countGroups(tail)
  if (headCount === -1 || tailCount === -1) {
    return null
  }

  const missing = 8 - headCount - tailCount
  if (doubleColon === -1 && missing !== 0) {
    return null
  }
  if (doubleColon !== -1 && (missing < 1 || missing > 8)) {
    // `::` must compress at least one group; a bare `::` (8 groups) is valid.
    return null
  }

  const groups = []
  const push = (parts) => {
    for (const part of parts) {
      if (part.includes('.')) {
        const bytes = parseIPv4(part)
        if (bytes == null) {
          return false
        }
        groups.push(((bytes[0] << 8) | bytes[1]).toString(16))
        groups.push(((bytes[2] << 8) | bytes[3]).toString(16))
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return false
      }
      groups.push(parseInt(part, 16).toString(16))
    }
    return true
  }

  if (!push(head)) {
    return null
  }
  if (doubleColon !== -1) {
    for (let i = 0; i < missing; i++) {
      groups.push('0')
    }
  }
  if (!push(tail)) {
    return null
  }

  if (groups.length !== 8) {
    return null
  }

  return groups.map((group) => group.replace(/^0+(?=.)/, '')).join(':')
}

function classifyIPv6 (normalized, allowed) {
  if (allowed.has(normalized)) {
    return kAllowed
  }

  const groups = normalized.split(':').map((group) => parseInt(group, 16))

  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96): classify the
  // embedded IPv4 address, which is what a connection would target.
  const isMapped = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff
  const isCompatible = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 &&
    groups[3] === 0 && groups[4] === 0 && groups[5] === 0
  if (isMapped || isCompatible) {
    if (isCompatible && groups[6] === 0 && groups[7] === 0) {
      // :: unspecified address.
      return kBlocked
    }
    const bytes = new Uint8Array(4)
    bytes[0] = (groups[6] >> 8) & 0xff
    bytes[1] = groups[6] & 0xff
    bytes[2] = (groups[7] >> 8) & 0xff
    bytes[3] = groups[7] & 0xff
    return classifyIPv4(bytes, allowed)
  }

  if (allowed.has(normalized)) {
    return kAllowed
  }

  // ::1 loopback.
  if (normalized === '::1') return kBlocked
  // fc00::/7 unique local addresses (RFC 4193).
  if ((groups[0] & 0xfe00) === 0xfc00) return kBlocked
  // fe80::/10 link-local (RFC 4291).
  if ((groups[0] & 0xffc0) === 0xfe80) return kBlocked
  // ff00::/8 multicast (RFC 4291).
  if ((groups[0] & 0xff00) === 0xff00) return kBlocked
  // 100::/64 discard-only (RFC 6666).
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return kBlocked
  // 2001:db8::/32 documentation (RFC 3849).
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return kBlocked
  // 2001:2::/48 benchmarking (RFC 5180).
  if (groups[0] === 0x2001 && groups[1] === 0 && groups[2] === 0x0002) return kBlocked
  // 2002::/16 6to4, may embed private IPv4 (deprecated by RFC 7529).
  if (groups[0] === 0x2002) return kBlocked
  // 64:ff9b::/96 NAT64 (RFC 6052), may embed private IPv4.
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) return kBlocked

  return kPublic
}

/**
 * Classifies a destination address for SSRF protection.
 *
 * @param {string} address A literal IPv4 or IPv6 address (zone ids allowed).
 * @param {Set<string>} [allowed] Addresses explicitly allowed by policy.
 * @returns {'allowed'|'blocked'|'public'}
 */
function classifyAddress (address, allowed) {
  if (allowed === undefined) {
    allowed = new Set()
  }

  const family = isIP(address)
  if (family === 0) {
    throw new InvalidArgumentError(`ssrf: not an IP address: ${address}`)
  }

  if (family === 4) {
    if (allowed.has(address)) {
      return kAllowed
    }
    const bytes = parseIPv4(address)
    if (bytes == null) {
      throw new InvalidArgumentError(`ssrf: invalid IPv4 address: ${address}`)
    }
    return classifyIPv4(bytes, allowed)
  }

  const normalized = normalizeIPv6(address)
  if (normalized == null) {
    throw new InvalidArgumentError(`ssrf: invalid IPv6 address: ${address}`)
  }
  return classifyIPv6(normalized, allowed)
}

function hostMatches (hostname, pattern) {
  if (hostname === pattern) {
    return true
  }
  return pattern.startsWith('.') && hostname.endsWith(pattern)
}

function checkHostname (hostname, policy) {
  const lower = hostname.toLowerCase()

  for (const pattern of policy.denyHosts) {
    if (hostMatches(lower, pattern)) {
      throw new SSRFError(`SSRF protection: destination host ${hostname} is denied`)
    }
  }

  if (policy.allowHosts !== null) {
    for (const pattern of policy.allowHosts) {
      if (hostMatches(lower, pattern)) {
        return
      }
    }
    throw new SSRFError(`SSRF protection: destination host ${hostname} is not in the allowlist`)
  }
}

function checkOrigin (origin, policy) {
  if (origin.protocol !== 'http:' && origin.protocol !== 'https:') {
    if (policy.allowProtocols !== null && policy.allowProtocols.has(origin.protocol)) {
      return
    }
    throw new SSRFError(`SSRF protection: protocol ${origin.protocol} is not allowed`)
  }

  if (policy.denyProtocols !== null && policy.denyProtocols.has(origin.protocol)) {
    throw new SSRFError(`SSRF protection: protocol ${origin.protocol} is denied`)
  }

  if (policy.allowProtocols !== null && !policy.allowProtocols.has(origin.protocol)) {
    throw new SSRFError(`SSRF protection: protocol ${origin.protocol} is not allowed`)
  }

  const hostname = origin.hostname.startsWith('[')
    ? origin.hostname.slice(1, -1)
    : origin.hostname

  checkHostname(hostname, policy)

  if (isIP(hostname) !== 0) {
    // A literal IP in the URL needs no DNS: classify it directly, which is
    // what makes http://[::1]/ and http://169.254.169.254/ safe to reject.
    const verdict = classifyAddress(hostname, policy.allowAddresses)
    if (verdict === kBlocked) {
      throw new SSRFError(`SSRF protection: destination address ${hostname} is blocked`)
    }
  }
}

// Keeps only addresses the policy accepts. Every answer is classified, not
// just the one a picker would choose, so a round-robin record mixing public
// and internal addresses cannot smuggle the internal one past the check.
function filterAddresses (addresses, policy) {
  const kept = []
  for (const record of addresses) {
    const verdict = classifyAddress(record.address, policy.allowAddresses)
    if (verdict !== kBlocked) {
      kept.push(record)
    }
  }

  if (kept.length === 0) {
    throw new SSRFError('SSRF protection: DNS lookup returned no acceptable address')
  }

  return kept
}

// undici supports two handler dialects: the dispatcher v2 protocol
// (`onResponseError`) used by `Client#request`/`pipeline`/fetch-with-a-v2-agent,
// and the legacy dialect (`onError`) used by dispatcher v1 handlers (e.g. the
// global fetch when a v2 dispatcher is passed through it). Report errors on
// whichever the handler implements.
function reportError (handler, err) {
  if (typeof handler.onResponseError === 'function') {
    handler.onResponseError(null, err)
  } else if (typeof handler.onError === 'function') {
    handler.onError(err)
  } else {
    throw err
  }
}

function withHostHeader (host, headers) {
  if (headers == null) {
    return { host }
  }
  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) {
      if (typeof headers[i] === 'string' && headers[i].toLowerCase() === 'host') {
        return headers
      }
    }
    return ['host', host, ...headers]
  }
  if (typeof headers === 'object') {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === 'host') {
        return headers
      }
    }
    return { host, ...headers }
  }
  return { host }
}

module.exports = ssrf
module.exports.classifyAddress = classifyAddress

function ssrf (interceptorOpts = {}) {
  const policy = {
    allowProtocols: null,
    denyProtocols: null,
    allowHosts: null,
    denyHosts: [],
    allowAddresses: new Set(),
    lookup: dns.lookup
  }

  if (interceptorOpts.lookup != null) {
    if (typeof interceptorOpts.lookup !== 'function') {
      throw new InvalidArgumentError('ssrf: lookup must be a function')
    }
    policy.lookup = interceptorOpts.lookup
  }

  if (interceptorOpts.allowProtocols != null) {
    if (!Array.isArray(interceptorOpts.allowProtocols)) {
      throw new InvalidArgumentError('ssrf: allowProtocols must be an array of protocol strings')
    }
    for (const protocol of interceptorOpts.allowProtocols) {
      if (typeof protocol !== 'string' || !protocol.endsWith(':')) {
        throw new InvalidArgumentError('ssrf: allowProtocols entries must be protocol strings such as "https:"')
      }
    }
    policy.allowProtocols = new Set(interceptorOpts.allowProtocols)
  }

  if (interceptorOpts.denyProtocols != null) {
    if (!Array.isArray(interceptorOpts.denyProtocols)) {
      throw new InvalidArgumentError('ssrf: denyProtocols must be an array of protocol strings')
    }
    for (const protocol of interceptorOpts.denyProtocols) {
      if (typeof protocol !== 'string' || !protocol.endsWith(':')) {
        throw new InvalidArgumentError('ssrf: denyProtocols entries must be protocol strings such as "http:"')
      }
    }
    policy.denyProtocols = new Set(interceptorOpts.denyProtocols)
  }

  if (interceptorOpts.allowHosts != null) {
    if (!Array.isArray(interceptorOpts.allowHosts)) {
      throw new InvalidArgumentError('ssrf: allowHosts must be an array of hostnames')
    }
    policy.allowHosts = []
    for (const pattern of interceptorOpts.allowHosts) {
      if (typeof pattern !== 'string' || pattern.length === 0) {
        throw new InvalidArgumentError('ssrf: allowHosts entries must be non-empty strings')
      }
      policy.allowHosts.push(pattern.toLowerCase())
    }
  }

  if (interceptorOpts.denyHosts != null) {
    if (!Array.isArray(interceptorOpts.denyHosts)) {
      throw new InvalidArgumentError('ssrf: denyHosts must be an array of hostnames')
    }
    for (const pattern of interceptorOpts.denyHosts) {
      if (typeof pattern !== 'string' || pattern.length === 0) {
        throw new InvalidArgumentError('ssrf: denyHosts entries must be non-empty strings')
      }
      policy.denyHosts.push(pattern.toLowerCase())
    }
  }

  if (interceptorOpts.allowAddresses != null) {
    if (!Array.isArray(interceptorOpts.allowAddresses)) {
      throw new InvalidArgumentError('ssrf: allowAddresses must be an array of IP addresses')
    }
    for (const address of interceptorOpts.allowAddresses) {
      if (typeof address !== 'string' || isIP(address) === 0 || address.includes('%')) {
        throw new InvalidArgumentError('ssrf: allowAddresses entries must be IP addresses without a zone id')
      }
      const normalized = isIP(address) === 6 ? normalizeIPv6(address) : address
      if (normalized == null) {
        throw new InvalidArgumentError(`ssrf: invalid allowAddresses entry ${address}`)
      }
      policy.allowAddresses.add(normalized)
    }
  }

  const interceptor = (dispatch) => {
    return function ssrfInterceptor (ssrfDispatchOpts, handler) {
      if (ssrfDispatchOpts.origin == null) {
        return dispatch(ssrfDispatchOpts, handler)
      }

      const origin = ssrfDispatchOpts.origin.constructor === URL
        ? ssrfDispatchOpts.origin
        : new URL(ssrfDispatchOpts.origin)

      try {
        checkOrigin(origin, policy)
      } catch (err) {
        reportError(handler, err)
        return true
      }

      const hostname = origin.hostname.startsWith('[')
        ? origin.hostname.slice(1, -1)
        : origin.hostname

      if (isIP(hostname) !== 0) {
        // The policy already accepted this literal address: connect to it as-is.
        return dispatch(ssrfDispatchOpts, handler)
      }

      // Hostname origin: resolve now and connect to an address the policy
      // accepted. Pinning the validated address as the connection origin is
      // what closes the TOCTOU/DNS-rebinding window — a later re-resolution in
      // the attacker's favor cannot happen, because there is no later
      // resolution: this is the address undici will connect to. A composed
      // `dns()` interceptor therefore has nothing left to resolve: the origin
      // it receives is already a validated literal address.
      policy.lookup(
        hostname,
        { all: true, family: 0, order: 'ipv4first' },
        (lookupErr, addresses) => {
          if (lookupErr) {
            reportError(handler, lookupErr)
            return
          }

          let kept
          try {
            kept = filterAddresses(addresses ?? [], policy)
          } catch (err) {
            reportError(handler, err)
            return
          }

          const address = kept[0].address
          const family = kept[0].family
          const port = origin.port !== '' ? `:${origin.port}` : ''

          dispatch(
            {
              ...ssrfDispatchOpts,
              // Connect to the validated address...
              origin: `${origin.protocol}//${family === 6 ? `[${address}]` : address}${port}`,
              // ...while the request keeps speaking to the original host
              // (Host header, TLS servername/SNI, redirect history).
              servername: origin.hostname,
              [kRequestOrigin]: ssrfDispatchOpts[kRequestOrigin] === undefined
                ? origin
                : ssrfDispatchOpts[kRequestOrigin],
              headers: withHostHeader(origin.host, ssrfDispatchOpts.headers)
            },
            handler
          )
        }
      )

      return true
    }
  }
  interceptor[kInterceptorKind] = 'ssrf'
  return interceptor
}

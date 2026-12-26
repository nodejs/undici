// https://github.com/Ethan-Arrowood/undici-fetch

'use strict'

const { kConstruct } = require('../../core/symbols')
const { headerNameLowerCasedRecord } = require('../../core/constants')
const { kEnumerableProperty, setHeader } = require('../../core/util')
const { iteratorMixin } = require('./util')
const { webidl } = require('../webidl')
const assert = require('node:assert')
const util = require('node:util')

// Map of well-known HTTP header names (both Title-Case and lowercase) to lowercase.
// Every key in headerNameLowerCasedRecord is an ASCII HTTP token (hence a valid ByteString).
const wellKnownHeaderNames = new Map(Object.entries(headerNameLowerCasedRecord))

// ASCII [0..127] lookup table for HTTP token validation + uppercase detection:
//   0 = valid lowercase or non-alpha HTTP token char
//   1 = valid uppercase ASCII letter (A-Z)
//   2 = invalid HTTP token char
const TOKEN_FLAGS = new Uint8Array(128)
TOKEN_FLAGS.fill(2)
for (const c of "!#$%&'*+-.^_`|~0123456789abcdefghijklmnopqrstuvwxyz") {
  TOKEN_FLAGS[c.charCodeAt(0)] = 0
}
for (let c = 65; c <= 90; ++c) {
  TOKEN_FLAGS[c] = 1
}

const nonByteStringRegex = /[^\x00-\xff]/ // eslint-disable-line no-control-regex
const invalidHeaderValueRegex = /[\x00\n\r]/ // eslint-disable-line no-control-regex
const invalidValueOrNonByteRegex = /[\x00\n\r\u0100-\uffff]/ // eslint-disable-line no-control-regex
const ArrayPrototypeSymbolIterator = Array.prototype[Symbol.iterator]

/**
 * Validates and lowercases a string already known to be a ByteString.
 * Returns the lowercased name, or `null` if not a valid HTTP header name.
 *
 * @param {string} name
 * @returns {string | null}
 */
function lowercaseValidHeaderName (name) {
  const known = wellKnownHeaderNames.get(name)
  if (known !== undefined) {
    return known
  }

  const len = name.length
  if (len === 0) {
    return null
  }

  let flags = 0
  for (let i = 0; i < len; ++i) {
    const c = name.charCodeAt(i)
    flags |= c < 128 ? TOKEN_FLAGS[c] : 2
  }

  if (flags === 0) {
    return name
  }
  if (flags === 1) {
    return name.toLowerCase()
  }
  return null
}

/**
 * Converts `name` via WebIDL ByteString, validates it as an HTTP header name,
 * and returns its lowercased form in a single pass.
 *
 * @param {unknown} name
 * @param {string} prefix
 * @returns {string}
 */
function convertAndLowercaseHeaderName (name, prefix) {
  if (typeof name === 'string') {
    const known = wellKnownHeaderNames.get(name)
    if (known !== undefined) {
      return known
    }
  } else {
    name = webidl.converters.ByteString(name, prefix, 'name')
    const known = wellKnownHeaderNames.get(name)
    if (known !== undefined) {
      return known
    }
  }

  const len = name.length
  if (len === 0) {
    throw webidl.errors.invalidArgument({
      prefix,
      value: name,
      type: 'header name'
    })
  }

  let flags = 0
  for (let i = 0; i < len; ++i) {
    const c = name.charCodeAt(i)
    flags |= c < 128 ? TOKEN_FLAGS[c] : (c > 255 ? 4 : 2)
  }

  if (flags === 0) {
    return name
  }
  if (flags === 1) {
    return name.toLowerCase()
  }
  if ((flags & 4) !== 0) {
    webidl.converters.ByteString(name, prefix, 'name')
  }
  throw webidl.errors.invalidArgument({
    prefix,
    value: name,
    type: 'header name'
  })
}

/**
 * @param {number} code
 * @returns {code is (0x0a | 0x0d | 0x09 | 0x20)}
 */
function isHTTPWhiteSpaceCharCode (code) {
  return code === 0x0a || code === 0x0d || code === 0x09 || code === 0x20
}

/**
 * @see https://fetch.spec.whatwg.org/#concept-header-value-normalize
 * @param {string} potentialValue
 * @returns {string}
 */
function headerValueNormalize (potentialValue) {
  //  To normalize a byte sequence potentialValue, remove
  //  any leading and trailing HTTP whitespace bytes from
  //  potentialValue.
  let i = 0; let j = potentialValue.length

  while (j > i && isHTTPWhiteSpaceCharCode(potentialValue.charCodeAt(j - 1))) --j
  while (j > i && isHTTPWhiteSpaceCharCode(potentialValue.charCodeAt(i))) ++i

  return i === 0 && j === potentialValue.length ? potentialValue : potentialValue.substring(i, j)
}

/**
 * @param {Headers} headers
 * @param {Array|Object} object
 */
function fill (headers, object) {
  // To fill a Headers object headers with a given object object, run these steps:

  // 1. If object is a sequence, then for each header in object:
  // Note: webidl conversion to array has already been done.
  if (Array.isArray(object)) {
    for (let i = 0; i < object.length; ++i) {
      const header = object[i]
      // 1. If header does not contain exactly two items, then throw a TypeError.
      if (header.length !== 2) {
        throw webidl.errors.exception({
          header: 'Headers constructor',
          message: `expected name/value pair to be length 2, found ${header.length}.`
        })
      }

      // 2. Append (header’s first item, header’s second item) to headers.
      appendHeader(headers, header[0], header[1])
    }
  } else if (typeof object === 'object' && object !== null) {
    // Note: null should throw

    // 2. Otherwise, object is a record, then for each key → value in object,
    //    append (key, value) to headers
    const keys = Object.keys(object)
    for (let i = 0; i < keys.length; ++i) {
      appendHeader(headers, keys[i], object[keys[i]])
    }
  } else {
    throw webidl.errors.conversionFailed({
      prefix: 'Headers constructor',
      argument: 'Argument 1',
      types: ['sequence<sequence<ByteString>>', 'record<ByteString, ByteString>']
    })
  }
}

/**
 * @see https://fetch.spec.whatwg.org/#concept-headers-append
 * @param {Headers} headers
 * @param {string} name
 * @param {string} value
 */
function appendHeader (headers, name, value) {
  // 1. Normalize value.
  value = headerValueNormalize(value)

  // 2. If name is not a header name or value is not a
  //    header value, then throw a TypeError.
  const lowercaseName = lowercaseValidHeaderName(name)
  if (lowercaseName === null) {
    throw webidl.errors.invalidArgument({
      prefix: 'Headers.append',
      value: name,
      type: 'header name'
    })
  } else if (invalidHeaderValueRegex.test(value)) {
    throw webidl.errors.invalidArgument({
      prefix: 'Headers.append',
      value,
      type: 'header value'
    })
  }

  // 3. If headers’s guard is "immutable", then throw a TypeError.
  // 4. Otherwise, if headers’s guard is "request" and name is a
  //    forbidden header name, return.
  // 5. Otherwise, if headers’s guard is "request-no-cors":
  //    TODO
  // Note: undici does not implement forbidden header names
  if (getHeadersGuard(headers) === 'immutable') {
    throw new TypeError('immutable')
  }

  // 6. Otherwise, if headers’s guard is "response" and name is a
  //    forbidden response-header name, return.

  // 7. Append (name, value) to headers’s header list.
  return getHeadersList(headers).appendNormalized(name, lowercaseName, value)

  // 8. If headers’s guard is "request-no-cors", then remove
  //    privileged no-CORS request headers from headers
}

/**
 * Converts `name` and `value` in WebIDL order (both ByteString conversions before
 * header name/value validation), normalizes `value`, validates both, checks the
 * immutable guard, and mutates `headers`.
 *
 * @param {Headers} headers
 * @param {unknown} name
 * @param {unknown} value
 * @param {boolean} isSet
 * @param {string} prefix
 */
function mutateHeader (headers, name, value, isSet, prefix) {
  let lowercaseName
  if (typeof name === 'string') {
    lowercaseName = wellKnownHeaderNames.get(name)
    if (lowercaseName === undefined) {
      const len = name.length
      if (len === 0) {
        lowercaseName = null
      } else {
        let flags = 0
        for (let i = 0; i < len; ++i) {
          const c = name.charCodeAt(i)
          flags |= c < 128 ? TOKEN_FLAGS[c] : (c > 255 ? 4 : 2)
        }
        if (flags === 0) {
          lowercaseName = name
        } else if (flags === 1) {
          lowercaseName = name.toLowerCase()
        } else if ((flags & 4) !== 0) {
          webidl.converters.ByteString(name, prefix, 'name')
        } else {
          lowercaseName = null
        }
      }
    }
  } else {
    name = webidl.converters.ByteString(name, prefix, 'name')
    lowercaseName = lowercaseValidHeaderName(name)
  }

  if (typeof value !== 'string') {
    value = webidl.converters.ByteString(value, prefix, 'value')
  }

  const normalizedValue = headerValueNormalize(value)
  let badValue = false
  if (invalidValueOrNonByteRegex.test(normalizedValue)) {
    if (nonByteStringRegex.test(value)) {
      webidl.converters.ByteString(value, prefix, 'value')
    }
    badValue = true
  }

  if (lowercaseName === null) {
    throw webidl.errors.invalidArgument({
      prefix,
      value: name,
      type: 'header name'
    })
  }
  if (badValue) {
    throw webidl.errors.invalidArgument({
      prefix,
      value: normalizedValue,
      type: 'header value'
    })
  }

  if (getHeadersGuard(headers) === 'immutable') {
    throw new TypeError('immutable')
  }

  if (isSet) {
    getHeadersList(headers).setNormalized(name, lowercaseName, normalizedValue)
  } else {
    getHeadersList(headers).appendNormalized(name, lowercaseName, normalizedValue)
  }
}

// https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
/**
 * @param {Headers} target
 */
function headersListSortAndCombine (target) {
  const headersList = getHeadersList(target)

  if (!headersList) {
    return []
  }

  if (headersList.sortedMap) {
    return headersList.sortedMap
  }

  // 1. Let headers be an empty list of headers with the key being the name
  //    and value the value.
  const headers = []

  // 2. Let names be the result of convert header names to a sorted-lowercase
  //    set with all the names of the headers in list.
  const names = headersList.toSortedArray()

  const cookies = headersList.cookies

  // fast-path
  if (cookies === null || cookies.length === 1) {
    // Note: The non-null assertion of value has already been done by `HeadersList#toSortedArray`
    return (headersList.sortedMap = names)
  }

  // 3. For each name of names:
  for (let i = 0; i < names.length; ++i) {
    const { 0: name, 1: value } = names[i]
    // 1. If name is `set-cookie`, then:
    if (name === 'set-cookie') {
      // 1. Let values be a list of all values of headers in list whose name
      //    is a byte-case-insensitive match for name, in order.

      // 2. For each value of values:
      // 1. Append (name, value) to headers.
      for (let j = 0; j < cookies.length; ++j) {
        headers.push([name, cookies[j]])
      }
    } else {
      // 2. Otherwise:

      // 1. Let value be the result of getting name from list.

      // 2. Assert: value is non-null.
      // Note: This operation was done by `HeadersList#toSortedArray`.

      // 3. Append (name, value) to headers.
      headers.push([name, value])
    }
  }

  // 4. Return headers.
  return (headersList.sortedMap = headers)
}

function compareHeaderName (a, b) {
  return a[0] < b[0] ? -1 : 1
}

class HeadersList {
  constructor (init) {
    if (init instanceof HeadersList) {
      this.headersMap = new Map(init.headersMap)
      this.sortedMap = init.sortedMap
      this.cookies = init.cookies === null ? null : [...init.cookies]
      this.originalNames = init.originalNames === null ? null : new Map(init.originalNames)
    } else {
      this.headersMap = new Map(init)
      this.sortedMap = null
      this.cookies = null
      this.originalNames = null
    }
  }

  /**
   * @see https://fetch.spec.whatwg.org/#header-list-contains
   * @param {string} name
   * @param {boolean} isLowerCase
   */
  contains (name, isLowerCase) {
    // A header list list contains a header name name if list
    // contains a header whose name is a byte-case-insensitive
    // match for name.

    return this.headersMap.has(isLowerCase ? name : (wellKnownHeaderNames.get(name) ?? name.toLowerCase()))
  }

  clear () {
    this.headersMap.clear()
    this.sortedMap = null
    this.cookies = null
    this.originalNames = null
  }

  /**
   * @param {string} name
   * @param {string} lowercaseName
   * @param {string} value
   */
  appendNormalized (name, lowercaseName, value) {
    this.sortedMap = null

    // 1. If list contains name, then set name to the first such
    //    header’s name.
    const exists = this.headersMap.get(lowercaseName)

    // 2. Append (name, value) to list.
    if (exists !== undefined) {
      const delimiter = lowercaseName === 'cookie' ? '; ' : ', '
      this.headersMap.set(lowercaseName, `${exists}${delimiter}${value}`)
    } else {
      this.headersMap.set(lowercaseName, value)
      if (name !== lowercaseName) {
        (this.originalNames ??= new Map()).set(lowercaseName, name)
      }
    }

    if (lowercaseName === 'set-cookie') {
      (this.cookies ??= []).push(value)
    }
  }

  /**
   * @see https://fetch.spec.whatwg.org/#concept-header-list-append
   * @param {string} name
   * @param {string} value
   * @param {boolean} isLowerCase
   */
  append (name, value, isLowerCase) {
    const lowercaseName = isLowerCase ? name : (wellKnownHeaderNames.get(name) ?? name.toLowerCase())
    this.appendNormalized(name, lowercaseName, value)
  }

  /**
   * @param {string} name
   * @param {string} lowercaseName
   * @param {string} value
   */
  setNormalized (name, lowercaseName, value) {
    this.sortedMap = null

    if (lowercaseName === 'set-cookie') {
      this.cookies = [value]
    }

    // 1. If list contains name, then set the value of
    //    the first such header to value and remove the
    //    others.
    // 2. Otherwise, append header (name, value) to list.
    this.headersMap.set(lowercaseName, value)
    if (name !== lowercaseName) {
      (this.originalNames ??= new Map()).set(lowercaseName, name)
    } else if (this.originalNames !== null) {
      this.originalNames.delete(lowercaseName)
    }
  }

  /**
   * @see https://fetch.spec.whatwg.org/#concept-header-list-set
   * @param {string} name
   * @param {string} value
   * @param {boolean} isLowerCase
   */
  set (name, value, isLowerCase) {
    const lowercaseName = isLowerCase ? name : (wellKnownHeaderNames.get(name) ?? name.toLowerCase())
    this.setNormalized(name, lowercaseName, value)
  }

  /**
   * @see https://fetch.spec.whatwg.org/#concept-header-list-delete
   * @param {string} name
   * @param {boolean} isLowerCase
   */
  delete (name, isLowerCase) {
    this.sortedMap = null
    if (!isLowerCase) name = wellKnownHeaderNames.get(name) ?? name.toLowerCase()

    if (name === 'set-cookie') {
      this.cookies = null
    }

    this.headersMap.delete(name)
    if (this.originalNames !== null) {
      this.originalNames.delete(name)
    }
  }

  /**
   * @see https://fetch.spec.whatwg.org/#concept-header-list-get
   * @param {string} name
   * @param {boolean} isLowerCase
   * @returns {string | null}
   */
  get (name, isLowerCase) {
    // 1. If list does not contain name, then return null.
    // 2. Return the values of all headers in list whose name
    //    is a byte-case-insensitive match for name,
    //    separated from each other by 0x2C 0x20, in order.
    return this.headersMap.get(isLowerCase ? name : (wellKnownHeaderNames.get(name) ?? name.toLowerCase())) ?? null
  }

  [Symbol.iterator] () {
    // use the lowercased name
    return this.headersMap[Symbol.iterator]()
  }

  get entries () {
    const headers = {}

    if (this.headersMap.size !== 0) {
      const originalNames = this.originalNames
      if (originalNames === null || originalNames.size === 0) {
        for (const [name, value] of this.headersMap) {
          setHeader(headers, name, value)
        }
      } else {
        for (const [lowerName, value] of this.headersMap) {
          setHeader(headers, originalNames.get(lowerName) ?? lowerName, value)
        }
      }
    }

    return headers
  }

  * rawValues () {
    const originalNames = this.originalNames
    if (originalNames === null || originalNames.size === 0) {
      for (const [name, value] of this.headersMap) {
        yield { name, value }
      }
    } else {
      for (const [lowerName, value] of this.headersMap) {
        yield { name: originalNames.get(lowerName) ?? lowerName, value }
      }
    }
  }

  get entriesList () {
    const headers = []

    if (this.headersMap.size !== 0) {
      const originalNames = this.originalNames
      const hasOriginalNames = originalNames !== null && originalNames.size !== 0
      for (const [lowerName, value] of this.headersMap) {
        const name = hasOriginalNames ? (originalNames.get(lowerName) ?? lowerName) : lowerName
        if (lowerName === 'set-cookie') {
          for (const cookie of this.cookies) {
            headers.push([name, cookie])
          }
        } else {
          headers.push([name, value])
        }
      }
    }

    return headers
  }

  // https://fetch.spec.whatwg.org/#convert-header-names-to-a-sorted-lowercase-set
  toSortedArray () {
    const size = this.headersMap.size
    const array = new Array(size)
    // In most cases, you will use the fast-path.
    // fast-path: Use binary insertion sort for small arrays.
    if (size <= 32) {
      if (size === 0) {
        // If empty, it is an empty array. To avoid the first index assignment.
        return array
      }
      // Improve performance by unrolling loop and avoiding double-loop.
      // Double-loop-less version of the binary insertion sort.
      const iterator = this.headersMap[Symbol.iterator]()
      const firstValue = iterator.next().value
      // set [name, value] to first index.
      array[0] = firstValue
      // https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
      // 3.2.2. Assert: value is non-null.
      assert(firstValue[1] !== null)
      for (
        let i = 1, j = 0, right = 0, left = 0, pivot = 0, x;
        i < size;
        ++i
      ) {
        // get next value
        // set [name, value] to current index.
        x = array[i] = iterator.next().value
        // https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
        // 3.2.2. Assert: value is non-null.
        assert(x[1] !== null)
        left = 0
        right = i
        // binary search
        while (left < right) {
          // middle index
          pivot = left + ((right - left) >> 1)
          // compare header name
          if (array[pivot][0] <= x[0]) {
            left = pivot + 1
          } else {
            right = pivot
          }
        }
        if (i !== pivot) {
          j = i
          while (j > left) {
            array[j] = array[--j]
          }
          array[left] = x
        }
      }
      /* c8 ignore next 4 */
      if (!iterator.next().done) {
        // This is for debugging and will never be called.
        throw new TypeError('Unreachable')
      }
      return array
    } else {
      // This case would be a rare occurrence.
      // slow-path: fallback
      let i = 0
      for (const pair of this.headersMap) {
        array[i++] = pair
        // https://fetch.spec.whatwg.org/#concept-header-list-sort-and-combine
        // 3.2.2. Assert: value is non-null.
        assert(pair[1] !== null)
      }
      return array.sort(compareHeaderName)
    }
  }
}

let getHeadersGuard, setHeadersGuard, getHeadersList, setHeadersList

/**
 * @param {Headers} headers
 * @param {HeadersInit} init
 */
function initHeaders (headers, init) {
  if (webidl.is.Headers(init) && !util.types.isProxy(init)) {
    const iterator = Reflect.get(init, Symbol.iterator)
    if (iterator === Headers.prototype.entries) {
      setHeadersList(headers, new HeadersList(getHeadersList(init)))
      return
    }
    setHeadersList(headers, new HeadersList())
    const converted = typeof iterator === 'function'
      ? webidl.converters['sequence<sequence<ByteString>>'](init, 'Headers constructor', 'init', iterator.bind(init))
      : webidl.converters['record<ByteString, ByteString>'](init, 'Headers constructor', 'init')
    fill(headers, converted)
    return
  }
  setHeadersList(headers, new HeadersList())
  init = webidl.converters.HeadersInit(init, 'Headers constructor', 'init')
  fill(headers, init)
}

// https://fetch.spec.whatwg.org/#headers-class
class Headers {
  #guard
  /**
   * @type {HeadersList}
   */
  #headersList

  /**
   * @param {HeadersInit|Symbol} [init]
   * @returns
   */
  constructor (init = undefined) {
    webidl.util.markAsUncloneable(this)

    if (init === kConstruct) {
      return
    }

    // The new Headers(init) constructor steps are:

    // 1. Set this’s guard to "none".
    this.#guard = 'none'

    // 2. If init is given, then fill this with init.
    if (init !== undefined) {
      initHeaders(this, init)
    } else {
      this.#headersList = new HeadersList()
    }
  }

  // https://fetch.spec.whatwg.org/#dom-headers-append
  append (name, value) {
    webidl.brandCheck(this, webidl.is.Headers)

    webidl.argumentLengthCheck(arguments, 2, 'Headers.append')

    mutateHeader(this, name, value, false, 'Headers.append')
  }

  // https://fetch.spec.whatwg.org/#dom-headers-delete
  delete (name) {
    webidl.brandCheck(this, webidl.is.Headers)

    webidl.argumentLengthCheck(arguments, 1, 'Headers.delete')

    // 1. If name is not a header name, then throw a TypeError.
    const lowercaseName = convertAndLowercaseHeaderName(name, 'Headers.delete')

    // 2. If this’s guard is "immutable", then throw a TypeError.
    // 3. Otherwise, if this’s guard is "request" and name is a
    //    forbidden header name, return.
    // 4. Otherwise, if this’s guard is "request-no-cors", name
    //    is not a no-CORS-safelisted request-header name, and
    //    name is not a privileged no-CORS request-header name,
    //    return.
    // 5. Otherwise, if this’s guard is "response" and name is
    //    a forbidden response-header name, return.
    // Note: undici does not implement forbidden header names
    if (this.#guard === 'immutable') {
      throw new TypeError('immutable')
    }

    // 6. If this’s header list does not contain name, then
    //    return.
    if (!this.#headersList.contains(lowercaseName, true)) {
      return
    }

    // 7. Delete name from this’s header list.
    // 8. If this’s guard is "request-no-cors", then remove
    //    privileged no-CORS request headers from this.
    this.#headersList.delete(lowercaseName, true)
  }

  // https://fetch.spec.whatwg.org/#dom-headers-get
  get (name) {
    webidl.brandCheck(this, webidl.is.Headers)

    webidl.argumentLengthCheck(arguments, 1, 'Headers.get')

    // 1. If name is not a header name, then throw a TypeError.
    // 2. Return the result of getting name from this’s header
    //    list.
    return this.#headersList.get(convertAndLowercaseHeaderName(name, 'Headers.get'), true)
  }

  // https://fetch.spec.whatwg.org/#dom-headers-has
  has (name) {
    webidl.brandCheck(this, webidl.is.Headers)

    webidl.argumentLengthCheck(arguments, 1, 'Headers.has')

    // 1. If name is not a header name, then throw a TypeError.
    // 2. Return true if this’s header list contains name;
    //    otherwise false.
    return this.#headersList.contains(convertAndLowercaseHeaderName(name, 'Headers.has'), true)
  }

  // https://fetch.spec.whatwg.org/#dom-headers-set
  set (name, value) {
    webidl.brandCheck(this, webidl.is.Headers)

    webidl.argumentLengthCheck(arguments, 2, 'Headers.set')

    mutateHeader(this, name, value, true, 'Headers.set')
  }

  // https://fetch.spec.whatwg.org/#dom-headers-getsetcookie
  getSetCookie () {
    webidl.brandCheck(this, webidl.is.Headers)

    // 1. If this’s header list does not contain `Set-Cookie`, then return « ».
    // 2. Return the values of all headers in this’s header list whose name is
    //    a byte-case-insensitive match for `Set-Cookie`, in order.

    const list = this.#headersList.cookies

    if (list) {
      return [...list]
    }

    return []
  }

  [util.inspect.custom] (depth, options) {
    options.depth ??= depth

    return `Headers ${util.formatWithOptions(options, this.#headersList.entries)}`
  }

  static {
    /** @param {Headers} headers */
    getHeadersGuard = (headers) => headers.#guard

    /**
     * @param {Headers} headers
     * @param {string} guard
     */
    setHeadersGuard = (headers, guard) => {
      headers.#guard = guard
    }

    /**
     * @param {Headers} headers
     */
    getHeadersList = (headers) => headers.#headersList

    /**
     * @param {Headers} target
     * @param {HeadersList} list
     */
    setHeadersList = (target, list) => {
      target.#headersList = list
    }

    webidl.is.Headers = (arg) => {
      return arg != null && typeof arg === 'object' && #guard in arg
    }
  }
}

iteratorMixin('Headers', Headers, headersListSortAndCombine, 0, 1, webidl.is.Headers)

Object.defineProperties(Headers.prototype, {
  append: kEnumerableProperty,
  delete: kEnumerableProperty,
  get: kEnumerableProperty,
  has: kEnumerableProperty,
  set: kEnumerableProperty,
  getSetCookie: kEnumerableProperty,
  [Symbol.toStringTag]: {
    value: 'Headers',
    configurable: true
  },
  [util.inspect.custom]: {
    enumerable: false
  }
})

webidl.converters.HeadersInit = function (V, prefix, argument) {
  if (webidl.util.Type(V) === webidl.util.Types.OBJECT) {
    const iterator = Reflect.get(V, Symbol.iterator)

    // A work-around to ensure we send the properly-cased Headers when V is a Headers object.
    // Read https://github.com/nodejs/undici/pull/3159#issuecomment-2075537226 before touching, please.
    if (webidl.is.Headers(V) && !util.types.isProxy(V) && iterator === Headers.prototype.entries) { // Headers object
      return getHeadersList(V).entriesList
    }

    if (typeof iterator === 'function') {
      return webidl.converters['sequence<sequence<ByteString>>'](
        V,
        prefix,
        argument,
        Array.isArray(V) && !util.types.isProxy(V) && iterator === ArrayPrototypeSymbolIterator
          ? ArrayPrototypeSymbolIterator
          : iterator.bind(V)
      )
    }

    return webidl.converters['record<ByteString, ByteString>'](V, prefix, argument)
  }

  throw webidl.errors.conversionFailed({
    prefix: 'Headers constructor',
    argument: 'Argument 1',
    types: ['sequence<sequence<ByteString>>', 'record<ByteString, ByteString>']
  })
}

module.exports = {
  fill,
  // for test.
  compareHeaderName,
  Headers,
  HeadersList,
  getHeadersGuard,
  setHeadersGuard,
  setHeadersList,
  getHeadersList
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

function log (logger, raw) {
  const len = Number(BigInt.asUintN(32, raw))
  const ptr = Number(raw >> 32n)

  logger(textDecoder.decode(new Uint8Array(this.memory.buffer, ptr, len)))
}

function alloc (len) {
  return this.alloc(len) >>> 0
}

function dealloc (ptr, len) {
  return this.dealloc(ptr, len)
}

function create () {
  return this.create() >>> 0
}

function destroy (onDestroy, parser) {
  if (this.destroy(parser) && onDestroy) {
    onDestroy(parser)
  }
}

function parse (parser, data, limit) {
  return this.parse(parser, data, limit) >>> 0
}

function fail (parser, code, description) {
  const bytes = textEncoder.encode(description)
  const len = bytes.byteLength
  const ptr = this.alloc(len)

  try {
    new Uint8Array(this.memory.buffer, ptr, len).set(bytes)
    this.fail(parser, code, ptr, len)
  } finally {
    this.dealloc(ptr, len)
  }
}

function hasDebug () {
  return this.milo_has_debug() !== 0
}

function wrapOnHeaders (callback) {
  return (parser, at, methodOrStatus, keepAlive, shouldUpgrade, hasTrailers, bodyKind, contentLength) => {
    callback(
      parser,
      at,
      methodOrStatus,
      keepAlive !== 0,
      shouldUpgrade !== 0,
      hasTrailers !== 0,
      bodyKind,
      BigInt.asUintN(64, contentLength)
    )
  }
}

const Errors = Object.freeze({
  NONE: 0,
  USER: 1,
  CALLBACK_ERROR: 2,
  UNEXPECTED_STATE: 3,
  UNEXPECTED_DATA: 4,
  UNEXPECTED_EOF: 5,
  UNEXPECTED_CHARACTER: 6,
  UNEXPECTED_CONTENT_LENGTH: 7,
  UNEXPECTED_TRANSFER_ENCODING: 8,
  UNEXPECTED_CONTENT: 9,
  UNEXPECTED_TRAILERS: 10,
  INVALID_VERSION: 11,
  INVALID_STATUS: 12,
  INVALID_CONTENT_LENGTH: 13,
  INVALID_TRANSFER_ENCODING: 14,
  INVALID_CHUNK_SIZE: 15,
  MISSING_CONNECTION_UPGRADE: 16,
  UNSUPPORTED_HTTP_VERSION: 17,
  INPUT_TOO_LARGE: 18,
  0: 'NONE',
  1: 'USER',
  2: 'CALLBACK_ERROR',
  3: 'UNEXPECTED_STATE',
  4: 'UNEXPECTED_DATA',
  5: 'UNEXPECTED_EOF',
  6: 'UNEXPECTED_CHARACTER',
  7: 'UNEXPECTED_CONTENT_LENGTH',
  8: 'UNEXPECTED_TRANSFER_ENCODING',
  9: 'UNEXPECTED_CONTENT',
  10: 'UNEXPECTED_TRAILERS',
  11: 'INVALID_VERSION',
  12: 'INVALID_STATUS',
  13: 'INVALID_CONTENT_LENGTH',
  14: 'INVALID_TRANSFER_ENCODING',
  15: 'INVALID_CHUNK_SIZE',
  16: 'MISSING_CONNECTION_UPGRADE',
  17: 'UNSUPPORTED_HTTP_VERSION',
  18: 'INPUT_TOO_LARGE'
})

const Methods = Object.freeze({
  OTHER: 0,
  GET: 1,
  HEAD: 2,
  POST: 3,
  PUT: 4,
  DELETE: 5,
  CONNECT: 6,
  OPTIONS: 7,
  TRACE: 8,
  PATCH: 9,
  PRI: 10,
  0: 'OTHER',
  1: 'GET',
  2: 'HEAD',
  3: 'POST',
  4: 'PUT',
  5: 'DELETE',
  6: 'CONNECT',
  7: 'OPTIONS',
  8: 'TRACE',
  9: 'PATCH',
  10: 'PRI'
})

const Callbacks = Object.freeze({
  ON_ERROR: 0,
  ON_FINISH: 1,
  ON_MESSAGE_START: 2,
  ON_MESSAGE_COMPLETE: 3,
  ON_REQUEST: 4,
  ON_RESPONSE: 5,
  ON_RESET: 6,
  ON_METHOD: 7,
  ON_URL: 8,
  ON_PROTOCOL: 9,
  ON_VERSION: 10,
  ON_STATUS: 11,
  ON_REASON: 12,
  ON_HEADER_NAME: 13,
  ON_HEADER_VALUE: 14,
  ON_HEADERS: 15,
  ON_CONNECT: 16,
  ON_UPGRADE: 17,
  ON_CHUNK_LENGTH: 18,
  ON_CHUNK_EXTENSION_NAME: 19,
  ON_CHUNK_EXTENSION_VALUE: 20,
  ON_CHUNK: 21,
  ON_BODY: 22,
  ON_DATA: 23,
  ON_TRAILER_NAME: 24,
  ON_TRAILER_VALUE: 25,
  ON_TRAILERS: 26,
  ON_STATE_CHANGE: 27,
  0: 'ON_ERROR',
  1: 'ON_FINISH',
  2: 'ON_MESSAGE_START',
  3: 'ON_MESSAGE_COMPLETE',
  4: 'ON_REQUEST',
  5: 'ON_RESPONSE',
  6: 'ON_RESET',
  7: 'ON_METHOD',
  8: 'ON_URL',
  9: 'ON_PROTOCOL',
  10: 'ON_VERSION',
  11: 'ON_STATUS',
  12: 'ON_REASON',
  13: 'ON_HEADER_NAME',
  14: 'ON_HEADER_VALUE',
  15: 'ON_HEADERS',
  16: 'ON_CONNECT',
  17: 'ON_UPGRADE',
  18: 'ON_CHUNK_LENGTH',
  19: 'ON_CHUNK_EXTENSION_NAME',
  20: 'ON_CHUNK_EXTENSION_VALUE',
  21: 'ON_CHUNK',
  22: 'ON_BODY',
  23: 'ON_DATA',
  24: 'ON_TRAILER_NAME',
  25: 'ON_TRAILER_VALUE',
  26: 'ON_TRAILERS',
  27: 'ON_STATE_CHANGE'
})

const CallbackActives = Object.freeze({
  NONE: 0n,
  ON_ERROR: 1n,
  ON_FINISH: 2n,
  ON_MESSAGE_START: 4n,
  ON_MESSAGE_COMPLETE: 8n,
  ON_REQUEST: 16n,
  ON_RESPONSE: 32n,
  ON_RESET: 64n,
  ON_METHOD: 128n,
  ON_URL: 256n,
  ON_PROTOCOL: 512n,
  ON_VERSION: 1024n,
  ON_STATUS: 2048n,
  ON_REASON: 4096n,
  ON_HEADER_NAME: 8192n,
  ON_HEADER_VALUE: 16384n,
  ON_HEADERS: 32768n,
  ON_CONNECT: 65536n,
  ON_UPGRADE: 131072n,
  ON_CHUNK_LENGTH: 262144n,
  ON_CHUNK_EXTENSION_NAME: 524288n,
  ON_CHUNK_EXTENSION_VALUE: 1048576n,
  ON_CHUNK: 2097152n,
  ON_BODY: 4194304n,
  ON_DATA: 8388608n,
  ON_TRAILER_NAME: 16777216n,
  ON_TRAILER_VALUE: 33554432n,
  ON_TRAILERS: 67108864n,
  ON_STATE_CHANGE: 134217728n,
  ALL: 268435455n,
  0n: 'NONE',
  1n: 'ON_ERROR',
  2n: 'ON_FINISH',
  4n: 'ON_MESSAGE_START',
  8n: 'ON_MESSAGE_COMPLETE',
  16n: 'ON_REQUEST',
  32n: 'ON_RESPONSE',
  64n: 'ON_RESET',
  128n: 'ON_METHOD',
  256n: 'ON_URL',
  512n: 'ON_PROTOCOL',
  1024n: 'ON_VERSION',
  2048n: 'ON_STATUS',
  4096n: 'ON_REASON',
  8192n: 'ON_HEADER_NAME',
  16384n: 'ON_HEADER_VALUE',
  32768n: 'ON_HEADERS',
  65536n: 'ON_CONNECT',
  131072n: 'ON_UPGRADE',
  262144n: 'ON_CHUNK_LENGTH',
  524288n: 'ON_CHUNK_EXTENSION_NAME',
  1048576n: 'ON_CHUNK_EXTENSION_VALUE',
  2097152n: 'ON_CHUNK',
  4194304n: 'ON_BODY',
  8388608n: 'ON_DATA',
  16777216n: 'ON_TRAILER_NAME',
  33554432n: 'ON_TRAILER_VALUE',
  67108864n: 'ON_TRAILERS',
  134217728n: 'ON_STATE_CHANGE',
  268435455n: 'ALL'
})

const Events = Object.freeze({
  END: 0,
  ERROR: 1,
  FINISH: 2,
  MESSAGE_START: 3,
  MESSAGE_COMPLETE: 4,
  REQUEST: 5,
  RESPONSE: 6,
  RESET: 7,
  METHOD: 8,
  URL: 9,
  PROTOCOL: 10,
  VERSION: 11,
  STATUS: 12,
  REASON: 13,
  HEADER_NAME: 14,
  HEADER_VALUE: 15,
  HEADERS: 16,
  CONNECT: 17,
  UPGRADE: 18,
  CHUNK_LENGTH: 19,
  CHUNK_EXTENSION_NAME: 20,
  CHUNK_EXTENSION_VALUE: 21,
  CHUNK: 22,
  BODY: 23,
  DATA: 24,
  TRAILER_NAME: 25,
  TRAILER_VALUE: 26,
  TRAILERS: 27,
  STATE_CHANGE: 28,
  0: 'END',
  1: 'ERROR',
  2: 'FINISH',
  3: 'MESSAGE_START',
  4: 'MESSAGE_COMPLETE',
  5: 'REQUEST',
  6: 'RESPONSE',
  7: 'RESET',
  8: 'METHOD',
  9: 'URL',
  10: 'PROTOCOL',
  11: 'VERSION',
  12: 'STATUS',
  13: 'REASON',
  14: 'HEADER_NAME',
  15: 'HEADER_VALUE',
  16: 'HEADERS',
  17: 'CONNECT',
  18: 'UPGRADE',
  19: 'CHUNK_LENGTH',
  20: 'CHUNK_EXTENSION_NAME',
  21: 'CHUNK_EXTENSION_VALUE',
  22: 'CHUNK',
  23: 'BODY',
  24: 'DATA',
  25: 'TRAILER_NAME',
  26: 'TRAILER_VALUE',
  27: 'TRAILERS',
  28: 'STATE_CHANGE'
})

const EventActives = Object.freeze({
  NONE: 0n,
  ON_ERROR: 1n,
  ON_FINISH: 2n,
  ON_MESSAGE_START: 4n,
  ON_MESSAGE_COMPLETE: 8n,
  ON_REQUEST: 16n,
  ON_RESPONSE: 32n,
  ON_RESET: 64n,
  ON_METHOD: 128n,
  ON_URL: 256n,
  ON_PROTOCOL: 512n,
  ON_VERSION: 1024n,
  ON_STATUS: 2048n,
  ON_REASON: 4096n,
  ON_HEADER_NAME: 8192n,
  ON_HEADER_VALUE: 16384n,
  ON_HEADERS: 32768n,
  ON_CONNECT: 65536n,
  ON_UPGRADE: 131072n,
  ON_CHUNK_LENGTH: 262144n,
  ON_CHUNK_EXTENSION_NAME: 524288n,
  ON_CHUNK_EXTENSION_VALUE: 1048576n,
  ON_CHUNK: 2097152n,
  ON_BODY: 4194304n,
  ON_DATA: 8388608n,
  ON_TRAILER_NAME: 16777216n,
  ON_TRAILER_VALUE: 33554432n,
  ON_TRAILERS: 67108864n,
  ON_STATE_CHANGE: 134217728n,
  ALL: 268435455n,
  0n: 'NONE',
  1n: 'ON_ERROR',
  2n: 'ON_FINISH',
  4n: 'ON_MESSAGE_START',
  8n: 'ON_MESSAGE_COMPLETE',
  16n: 'ON_REQUEST',
  32n: 'ON_RESPONSE',
  64n: 'ON_RESET',
  128n: 'ON_METHOD',
  256n: 'ON_URL',
  512n: 'ON_PROTOCOL',
  1024n: 'ON_VERSION',
  2048n: 'ON_STATUS',
  4096n: 'ON_REASON',
  8192n: 'ON_HEADER_NAME',
  16384n: 'ON_HEADER_VALUE',
  32768n: 'ON_HEADERS',
  65536n: 'ON_CONNECT',
  131072n: 'ON_UPGRADE',
  262144n: 'ON_CHUNK_LENGTH',
  524288n: 'ON_CHUNK_EXTENSION_NAME',
  1048576n: 'ON_CHUNK_EXTENSION_VALUE',
  2097152n: 'ON_CHUNK',
  4194304n: 'ON_BODY',
  8388608n: 'ON_DATA',
  16777216n: 'ON_TRAILER_NAME',
  33554432n: 'ON_TRAILER_VALUE',
  67108864n: 'ON_TRAILERS',
  134217728n: 'ON_STATE_CHANGE',
  268435455n: 'ALL'
})

const States = Object.freeze({
  START: 0,
  FINISH: 1,
  ERROR: 2,
  REQUEST_LINE: 3,
  STATUS_LINE: 4,
  HTTP2_PREFACE: 5,
  HEADER: 6,
  BODY_DECISION: 7,
  BODY_VIA_CONTENT_LENGTH: 8,
  BODY_WITH_NO_LENGTH: 9,
  CHUNK_HEADER: 10,
  CHUNK_EXTENSIONS: 11,
  CHUNK_DATA: 12,
  TRAILER: 13,
  TUNNEL: 14,
  0: 'START',
  1: 'FINISH',
  2: 'ERROR',
  3: 'REQUEST_LINE',
  4: 'STATUS_LINE',
  5: 'HTTP2_PREFACE',
  6: 'HEADER',
  7: 'BODY_DECISION',
  8: 'BODY_VIA_CONTENT_LENGTH',
  9: 'BODY_WITH_NO_LENGTH',
  10: 'CHUNK_HEADER',
  11: 'CHUNK_EXTENSIONS',
  12: 'CHUNK_DATA',
  13: 'TRAILER',
  14: 'TUNNEL'
})

const ParserFields = Object.freeze({
  MAX_START_LINE_LENGTH: 0,
  MAX_FIELD_LENGTH: 4,
  MAX_FIELDS_BYTES: 8,
  MAX_FIELDS_COUNT: 12,
  MAX_BODY_PAYLOAD: 16,
  AUTODETECT: 24,
  IS_REQUEST: 25,
  SUSPEND_AFTER_HEADERS: 26,
  MANAGE_UNCONSUMED: 27,
  CONTINUE_WITHOUT_DATA: 28,
  IS_CONNECT: 29,
  SKIP_BODY: 30,
  DEBUG: 31,
  PARSED: 32,
  POSITION: 40,
  STATE: 44,
  PAUSED: 45,
  ERROR_CODE: 46,
  REQUIRE_HOST: 47,
  CONTENT_LENGTH: 48,
  CHUNK_SIZE: 56,
  REMAINING_CONTENT_LENGTH: 64,
  REMAINING_CHUNK_SIZE: 72,
  STATUS: 80,
  METHOD: 84,
  HAS_CONTENT_LENGTH: 85,
  HAS_TRANSFER_ENCODING: 86,
  HAS_CHUNKED_TRANSFER_ENCODING: 87,
  HAS_CONNECTION_CLOSE: 88,
  HAS_CONNECTION_UPGRADE: 89,
  HAS_UPGRADE: 90,
  HAS_TRAILERS: 91,
  ACTIVE_CALLBACKS: 96,
  ACTIVE_EVENTS: 104,
  PTR: 112,
  ERROR_DESCRIPTION: 116,
  UNCONSUMED: 372,
  UNCONSUMED_LEN: 376,
  ERROR_DESCRIPTION_LEN: 380,
  CURRENT_INPUT: 408,
  CURRENT_INPUT_LEN: 412,
  EVENTS: 420,
  0: 'MAX_START_LINE_LENGTH',
  4: 'MAX_FIELD_LENGTH',
  8: 'MAX_FIELDS_BYTES',
  12: 'MAX_FIELDS_COUNT',
  16: 'MAX_BODY_PAYLOAD',
  24: 'AUTODETECT',
  25: 'IS_REQUEST',
  26: 'SUSPEND_AFTER_HEADERS',
  27: 'MANAGE_UNCONSUMED',
  28: 'CONTINUE_WITHOUT_DATA',
  29: 'IS_CONNECT',
  30: 'SKIP_BODY',
  31: 'DEBUG',
  32: 'PARSED',
  40: 'POSITION',
  44: 'STATE',
  45: 'PAUSED',
  46: 'ERROR_CODE',
  47: 'REQUIRE_HOST',
  48: 'CONTENT_LENGTH',
  56: 'CHUNK_SIZE',
  64: 'REMAINING_CONTENT_LENGTH',
  72: 'REMAINING_CHUNK_SIZE',
  80: 'STATUS',
  84: 'METHOD',
  85: 'HAS_CONTENT_LENGTH',
  86: 'HAS_TRANSFER_ENCODING',
  87: 'HAS_CHUNKED_TRANSFER_ENCODING',
  88: 'HAS_CONNECTION_CLOSE',
  89: 'HAS_CONNECTION_UPGRADE',
  90: 'HAS_UPGRADE',
  91: 'HAS_TRAILERS',
  96: 'ACTIVE_CALLBACKS',
  104: 'ACTIVE_EVENTS',
  112: 'PTR',
  116: 'ERROR_DESCRIPTION',
  372: 'UNCONSUMED',
  376: 'UNCONSUMED_LEN',
  380: 'ERROR_DESCRIPTION_LEN',
  408: 'CURRENT_INPUT',
  412: 'CURRENT_INPUT_LEN',
  420: 'EVENTS'
})

function isAutodetect (parser) {
  return this.is_autodetect(parser) !== 0
}

function isRequest (parser) {
  return this.is_request(parser) !== 0
}

function isPaused (parser) {
  return this.is_paused(parser) !== 0
}

function shouldManageUnconsumed (parser) {
  return this.should_manage_unconsumed(parser) !== 0
}

function shouldSuspendAfterHeaders (parser) {
  return this.should_suspend_after_headers(parser) !== 0
}

function getMaxStartLineLength (parser) {
  return this.get_max_start_line_length(parser) >>> 0
}

function shouldRequireHost (parser) {
  return this.should_require_host(parser) !== 0
}

function getMaxFieldLength (parser) {
  return this.get_max_field_length(parser) >>> 0
}

function getMaxFieldsBytes (parser) {
  return this.get_max_fields_bytes(parser) >>> 0
}

function getMaxFieldsCount (parser) {
  return this.get_max_fields_count(parser) >>> 0
}

function getMaxBodyPayload (parser) {
  return BigInt.asUintN(64, this.get_max_body_payload(parser))
}

function shouldContinueWithoutData (parser) {
  return this.should_continue_without_data(parser) !== 0
}

function isConnect (parser) {
  return this.is_connect(parser) !== 0
}

function isDebug (parser) {
  return this.is_debug(parser) !== 0
}

function shouldSkipBody (parser) {
  return this.should_skip_body(parser) !== 0
}

function getState (parser) {
  return this.get_state(parser) >>> 0
}

function getPosition (parser) {
  return this.get_position(parser) >>> 0
}

function getParsed (parser) {
  return BigInt.asUintN(64, this.get_parsed(parser))
}

function getErrorCode (parser) {
  return this.get_error_code(parser) >>> 0
}

function getMethod (parser) {
  return this.get_method(parser) >>> 0
}

function getStatus (parser) {
  return this.get_status(parser) >>> 0
}

function hasConnectionClose (parser) {
  return this.has_connection_close(parser) !== 0
}

function hasConnectionUpgrade (parser) {
  return this.has_connection_upgrade(parser) !== 0
}

function getContentLength (parser) {
  return BigInt.asUintN(64, this.get_content_length(parser))
}

function getChunkSize (parser) {
  return BigInt.asUintN(64, this.get_chunk_size(parser))
}

function getRemainingContentLength (parser) {
  return BigInt.asUintN(64, this.get_remaining_content_length(parser))
}

function getRemainingChunkSize (parser) {
  return BigInt.asUintN(64, this.get_remaining_chunk_size(parser))
}

function hasContentLength (parser) {
  return this.has_content_length(parser) !== 0
}

function hasTransferEncoding (parser) {
  return this.has_transfer_encoding(parser) !== 0
}

function hasChunkedTransferEncoding (parser) {
  return this.has_chunked_transfer_encoding(parser) !== 0
}

function hasUpgrade (parser) {
  return this.has_upgrade(parser) !== 0
}

function hasTrailers (parser) {
  return this.has_trailers(parser) !== 0
}

function getErrorDescription (parser) {
  const raw = this.get_error_description_raw(parser)
  const len = Number(BigInt.asUintN(32, raw))
  const ptr = Number(raw >> 32n)
  return textDecoder.decode(new Uint8Array(this.memory.buffer, ptr, len))
}

function setShouldAutodetect (parser, value) {
  this.set_should_autodetect(parser, value)
}

function setShouldContinueWithoutData (parser, value) {
  this.set_should_continue_without_data(parser, value)
}

function setIsRequest (parser, value) {
  this.set_is_request(parser, value)
}

function setIsConnect (parser, value) {
  this.set_is_connect(parser, value)
}

function setDebug (parser, value) {
  this.set_debug(parser, value)
}

function setShouldManageUnconsumed (parser, value) {
  this.set_should_manage_unconsumed(parser, value)
}

function setShouldSuspendAfterHeaders (parser, value) {
  this.set_should_suspend_after_headers(parser, value)
}

function setShouldRequireHost (parser, value) {
  this.set_should_require_host(parser, value)
}

function setMaxStartLineLength (parser, value) {
  this.set_max_start_line_length(parser, value)
}

function setMaxFieldLength (parser, value) {
  this.set_max_field_length(parser, value)
}

function setMaxFieldsBytes (parser, value) {
  this.set_max_fields_bytes(parser, value)
}

function setMaxFieldsCount (parser, value) {
  this.set_max_fields_count(parser, value)
}

function setMaxBodyPayload (parser, value) {
  this.set_max_body_payload(parser, value)
}

function setShouldSkipBody (parser, value) {
  this.set_should_skip_body(parser, value)
}

function setActiveCallbacks (parser, value) {
  this.set_active_callbacks(parser, value)
}

function setActiveEvents (parser, value) {
  this.set_active_events(parser, value)
}

// The postbuild step injects generated callback references.
// eslint-disable-next-line no-unused-vars
function collectSpan (spans, spanOverflow, maxSpans, parser, type, at, len) {
  const batch = spans[parser]
  if (batch.length >= maxSpans) {
    spanOverflow[parser] = true
    return
  }

  batch.push([type, at, len])
}

function simpleCreate (spans, spanOverflow, create) {
  const parser = create()
  spans[parser] = []
  spanOverflow[parser] = false
  this.setActiveCallbacks(parser, this.CALLBACK_ACTIVE_ALL)
  return parser
}

function clearSpans (spans, spanOverflow, parser) {
  delete spans[parser]
  delete spanOverflow[parser]
}

function simpleDrain (spans, spanOverflow, parser) {
  const drained = spans[parser] ?? []
  const truncated = spanOverflow[parser] ?? false

  if (spans[parser] !== undefined) {
    spans[parser] = []
    spanOverflow[parser] = false
  }

  return { spans: drained, truncated }
}

function noop () {}

function setupModule (wasmModule, env = {}) {
  return setupInstance(wasmModule, env)
}

function setupInstance (wasmModule, env, onDestroy) {
  let { logger: logOption, ...instanceEnvironment } = env
  let logger = noop
  const context = {}

  if (logOption) {
    if (typeof logOption !== 'function') {
      logOption = console.log
    }

    logger = log.bind(context, logOption)
  }

  if (instanceEnvironment.on_headers) {
    instanceEnvironment.on_headers = wrapOnHeaders(instanceEnvironment.on_headers)
  }

  // Create the WASM instance
  const instance = new WebAssembly.Instance(wasmModule, {
    env: {
      logger,
      on_error: noop,
      on_finish: noop,
      on_message_start: noop,
      on_message_complete: noop,
      on_request: noop,
      on_response: noop,
      on_reset: noop,
      on_method: noop,
      on_url: noop,
      on_protocol: noop,
      on_version: noop,
      on_status: noop,
      on_reason: noop,
      on_header_name: noop,
      on_header_value: noop,
      on_headers: noop,
      on_connect: noop,
      on_upgrade: noop,
      on_chunk_length: noop,
      on_chunk_extension_name: noop,
      on_chunk_extension_value: noop,
      on_chunk: noop,
      on_body: noop,
      on_data: noop,
      on_trailer_name: noop,
      on_trailer_value: noop,
      on_trailers: noop,
      on_state_change: noop,
      ...instanceEnvironment
    }
  })

  const wasm = instance.exports
  context.memory = wasm.memory

  const milo = {
    version: {
      raw: '0.12.0',
      major: 0,
      minor: 12,
      patch: 0,
      prerelease: ''
    },
    METHOD_OTHER: 0,
    METHOD_GET: 1,
    METHOD_HEAD: 2,
    METHOD_POST: 3,
    METHOD_PUT: 4,
    METHOD_DELETE: 5,
    METHOD_CONNECT: 6,
    METHOD_OPTIONS: 7,
    METHOD_TRACE: 8,
    METHOD_PATCH: 9,
    METHOD_PRI: 10,
    CALLBACK_ON_ERROR: 0,
    CALLBACK_ON_FINISH: 1,
    CALLBACK_ON_MESSAGE_START: 2,
    CALLBACK_ON_MESSAGE_COMPLETE: 3,
    CALLBACK_ON_REQUEST: 4,
    CALLBACK_ON_RESPONSE: 5,
    CALLBACK_ON_RESET: 6,
    CALLBACK_ON_METHOD: 7,
    CALLBACK_ON_URL: 8,
    CALLBACK_ON_PROTOCOL: 9,
    CALLBACK_ON_VERSION: 10,
    CALLBACK_ON_STATUS: 11,
    CALLBACK_ON_REASON: 12,
    CALLBACK_ON_HEADER_NAME: 13,
    CALLBACK_ON_HEADER_VALUE: 14,
    CALLBACK_ON_HEADERS: 15,
    CALLBACK_ON_CONNECT: 16,
    CALLBACK_ON_UPGRADE: 17,
    CALLBACK_ON_CHUNK_LENGTH: 18,
    CALLBACK_ON_CHUNK_EXTENSION_NAME: 19,
    CALLBACK_ON_CHUNK_EXTENSION_VALUE: 20,
    CALLBACK_ON_CHUNK: 21,
    CALLBACK_ON_BODY: 22,
    CALLBACK_ON_DATA: 23,
    CALLBACK_ON_TRAILER_NAME: 24,
    CALLBACK_ON_TRAILER_VALUE: 25,
    CALLBACK_ON_TRAILERS: 26,
    CALLBACK_ON_STATE_CHANGE: 27,
    EVENT_END: 0,
    EVENT_ERROR: 1,
    EVENT_FINISH: 2,
    EVENT_MESSAGE_START: 3,
    EVENT_MESSAGE_COMPLETE: 4,
    EVENT_REQUEST: 5,
    EVENT_RESPONSE: 6,
    EVENT_RESET: 7,
    EVENT_METHOD: 8,
    EVENT_URL: 9,
    EVENT_PROTOCOL: 10,
    EVENT_VERSION: 11,
    EVENT_STATUS: 12,
    EVENT_REASON: 13,
    EVENT_HEADER_NAME: 14,
    EVENT_HEADER_VALUE: 15,
    EVENT_HEADERS: 16,
    EVENT_CONNECT: 17,
    EVENT_UPGRADE: 18,
    EVENT_CHUNK_LENGTH: 19,
    EVENT_CHUNK_EXTENSION_NAME: 20,
    EVENT_CHUNK_EXTENSION_VALUE: 21,
    EVENT_CHUNK: 22,
    EVENT_BODY: 23,
    EVENT_DATA: 24,
    EVENT_TRAILER_NAME: 25,
    EVENT_TRAILER_VALUE: 26,
    EVENT_TRAILERS: 27,
    EVENT_STATE_CHANGE: 28,
    CALLBACK_ACTIVE_NONE: 0n,
    EVENT_ACTIVE_NONE: 0n,
    CALLBACK_ACTIVE_ON_ERROR: 1n,
    EVENT_ACTIVE_ON_ERROR: 1n,
    CALLBACK_ACTIVE_ON_FINISH: 2n,
    EVENT_ACTIVE_ON_FINISH: 2n,
    CALLBACK_ACTIVE_ON_MESSAGE_START: 4n,
    EVENT_ACTIVE_ON_MESSAGE_START: 4n,
    CALLBACK_ACTIVE_ON_MESSAGE_COMPLETE: 8n,
    EVENT_ACTIVE_ON_MESSAGE_COMPLETE: 8n,
    CALLBACK_ACTIVE_ON_REQUEST: 16n,
    EVENT_ACTIVE_ON_REQUEST: 16n,
    CALLBACK_ACTIVE_ON_RESPONSE: 32n,
    EVENT_ACTIVE_ON_RESPONSE: 32n,
    CALLBACK_ACTIVE_ON_RESET: 64n,
    EVENT_ACTIVE_ON_RESET: 64n,
    CALLBACK_ACTIVE_ON_METHOD: 128n,
    EVENT_ACTIVE_ON_METHOD: 128n,
    CALLBACK_ACTIVE_ON_URL: 256n,
    EVENT_ACTIVE_ON_URL: 256n,
    CALLBACK_ACTIVE_ON_PROTOCOL: 512n,
    EVENT_ACTIVE_ON_PROTOCOL: 512n,
    CALLBACK_ACTIVE_ON_VERSION: 1024n,
    EVENT_ACTIVE_ON_VERSION: 1024n,
    CALLBACK_ACTIVE_ON_STATUS: 2048n,
    EVENT_ACTIVE_ON_STATUS: 2048n,
    CALLBACK_ACTIVE_ON_REASON: 4096n,
    EVENT_ACTIVE_ON_REASON: 4096n,
    CALLBACK_ACTIVE_ON_HEADER_NAME: 8192n,
    EVENT_ACTIVE_ON_HEADER_NAME: 8192n,
    CALLBACK_ACTIVE_ON_HEADER_VALUE: 16384n,
    EVENT_ACTIVE_ON_HEADER_VALUE: 16384n,
    CALLBACK_ACTIVE_ON_HEADERS: 32768n,
    EVENT_ACTIVE_ON_HEADERS: 32768n,
    CALLBACK_ACTIVE_ON_CONNECT: 65536n,
    EVENT_ACTIVE_ON_CONNECT: 65536n,
    CALLBACK_ACTIVE_ON_UPGRADE: 131072n,
    EVENT_ACTIVE_ON_UPGRADE: 131072n,
    CALLBACK_ACTIVE_ON_CHUNK_LENGTH: 262144n,
    EVENT_ACTIVE_ON_CHUNK_LENGTH: 262144n,
    CALLBACK_ACTIVE_ON_CHUNK_EXTENSION_NAME: 524288n,
    EVENT_ACTIVE_ON_CHUNK_EXTENSION_NAME: 524288n,
    CALLBACK_ACTIVE_ON_CHUNK_EXTENSION_VALUE: 1048576n,
    EVENT_ACTIVE_ON_CHUNK_EXTENSION_VALUE: 1048576n,
    CALLBACK_ACTIVE_ON_CHUNK: 2097152n,
    EVENT_ACTIVE_ON_CHUNK: 2097152n,
    CALLBACK_ACTIVE_ON_BODY: 4194304n,
    EVENT_ACTIVE_ON_BODY: 4194304n,
    CALLBACK_ACTIVE_ON_DATA: 8388608n,
    EVENT_ACTIVE_ON_DATA: 8388608n,
    CALLBACK_ACTIVE_ON_TRAILER_NAME: 16777216n,
    EVENT_ACTIVE_ON_TRAILER_NAME: 16777216n,
    CALLBACK_ACTIVE_ON_TRAILER_VALUE: 33554432n,
    EVENT_ACTIVE_ON_TRAILER_VALUE: 33554432n,
    CALLBACK_ACTIVE_ON_TRAILERS: 67108864n,
    EVENT_ACTIVE_ON_TRAILERS: 67108864n,
    CALLBACK_ACTIVE_ON_STATE_CHANGE: 134217728n,
    EVENT_ACTIVE_ON_STATE_CHANGE: 134217728n,
    CALLBACK_ACTIVE_ALL: 268435455n,
    EVENT_ACTIVE_ALL: 268435455n,
    ERROR_NONE: 0,
    ERROR_USER: 1,
    ERROR_CALLBACK_ERROR: 2,
    ERROR_UNEXPECTED_STATE: 3,
    ERROR_UNEXPECTED_DATA: 4,
    ERROR_UNEXPECTED_EOF: 5,
    ERROR_UNEXPECTED_CHARACTER: 6,
    ERROR_UNEXPECTED_CONTENT_LENGTH: 7,
    ERROR_UNEXPECTED_TRANSFER_ENCODING: 8,
    ERROR_UNEXPECTED_CONTENT: 9,
    ERROR_UNEXPECTED_TRAILERS: 10,
    ERROR_INVALID_VERSION: 11,
    ERROR_INVALID_STATUS: 12,
    ERROR_INVALID_CONTENT_LENGTH: 13,
    ERROR_INVALID_TRANSFER_ENCODING: 14,
    ERROR_INVALID_CHUNK_SIZE: 15,
    ERROR_MISSING_CONNECTION_UPGRADE: 16,
    ERROR_UNSUPPORTED_HTTP_VERSION: 17,
    ERROR_INPUT_TOO_LARGE: 18,
    STATE_START: 0,
    STATE_FINISH: 1,
    STATE_ERROR: 2,
    STATE_REQUEST_LINE: 3,
    STATE_STATUS_LINE: 4,
    STATE_HTTP2_PREFACE: 5,
    STATE_HEADER: 6,
    STATE_BODY_DECISION: 7,
    STATE_BODY_VIA_CONTENT_LENGTH: 8,
    STATE_BODY_WITH_NO_LENGTH: 9,
    STATE_CHUNK_HEADER: 10,
    STATE_CHUNK_EXTENSIONS: 11,
    STATE_CHUNK_DATA: 12,
    STATE_TRAILER: 13,
    STATE_TUNNEL: 14,
    PARSER_FIELD_MAX_START_LINE_LENGTH: 0,
    PARSER_FIELD_MAX_FIELD_LENGTH: 4,
    PARSER_FIELD_MAX_FIELDS_BYTES: 8,
    PARSER_FIELD_MAX_FIELDS_COUNT: 12,
    PARSER_FIELD_MAX_BODY_PAYLOAD: 16,
    PARSER_FIELD_AUTODETECT: 24,
    PARSER_FIELD_IS_REQUEST: 25,
    PARSER_FIELD_SUSPEND_AFTER_HEADERS: 26,
    PARSER_FIELD_MANAGE_UNCONSUMED: 27,
    PARSER_FIELD_CONTINUE_WITHOUT_DATA: 28,
    PARSER_FIELD_IS_CONNECT: 29,
    PARSER_FIELD_SKIP_BODY: 30,
    PARSER_FIELD_DEBUG: 31,
    PARSER_FIELD_PARSED: 32,
    PARSER_FIELD_POSITION: 40,
    PARSER_FIELD_STATE: 44,
    PARSER_FIELD_PAUSED: 45,
    PARSER_FIELD_ERROR_CODE: 46,
    PARSER_FIELD_REQUIRE_HOST: 47,
    PARSER_FIELD_CONTENT_LENGTH: 48,
    PARSER_FIELD_CHUNK_SIZE: 56,
    PARSER_FIELD_REMAINING_CONTENT_LENGTH: 64,
    PARSER_FIELD_REMAINING_CHUNK_SIZE: 72,
    PARSER_FIELD_STATUS: 80,
    PARSER_FIELD_METHOD: 84,
    PARSER_FIELD_HAS_CONTENT_LENGTH: 85,
    PARSER_FIELD_HAS_TRANSFER_ENCODING: 86,
    PARSER_FIELD_HAS_CHUNKED_TRANSFER_ENCODING: 87,
    PARSER_FIELD_HAS_CONNECTION_CLOSE: 88,
    PARSER_FIELD_HAS_CONNECTION_UPGRADE: 89,
    PARSER_FIELD_HAS_UPGRADE: 90,
    PARSER_FIELD_HAS_TRAILERS: 91,
    PARSER_FIELD_ACTIVE_CALLBACKS: 96,
    PARSER_FIELD_ACTIVE_EVENTS: 104,
    PARSER_FIELD_PTR: 112,
    PARSER_FIELD_ERROR_DESCRIPTION: 116,
    PARSER_FIELD_UNCONSUMED: 372,
    PARSER_FIELD_UNCONSUMED_LEN: 376,
    PARSER_FIELD_ERROR_DESCRIPTION_LEN: 380,
    PARSER_FIELD_CURRENT_INPUT: 408,
    PARSER_FIELD_CURRENT_INPUT_LEN: 412,
    PARSER_FIELD_EVENTS: 420,
    Errors,
    Methods,
    Callbacks,
    CallbackActives,
    Events,
    EventActives,
    States,
    ParserFields,
    isAutodetect: isAutodetect.bind(wasm),
    isRequest: isRequest.bind(wasm),
    isPaused: isPaused.bind(wasm),
    shouldManageUnconsumed: shouldManageUnconsumed.bind(wasm),
    shouldSuspendAfterHeaders: shouldSuspendAfterHeaders.bind(wasm),
    getMaxStartLineLength: getMaxStartLineLength.bind(wasm),
    shouldRequireHost: shouldRequireHost.bind(wasm),
    getMaxFieldLength: getMaxFieldLength.bind(wasm),
    getMaxFieldsBytes: getMaxFieldsBytes.bind(wasm),
    getMaxFieldsCount: getMaxFieldsCount.bind(wasm),
    getMaxBodyPayload: getMaxBodyPayload.bind(wasm),
    shouldContinueWithoutData: shouldContinueWithoutData.bind(wasm),
    isConnect: isConnect.bind(wasm),
    isDebug: isDebug.bind(wasm),
    shouldSkipBody: shouldSkipBody.bind(wasm),
    getState: getState.bind(wasm),
    getPosition: getPosition.bind(wasm),
    getParsed: getParsed.bind(wasm),
    getErrorCode: getErrorCode.bind(wasm),
    getMethod: getMethod.bind(wasm),
    getStatus: getStatus.bind(wasm),
    hasConnectionClose: hasConnectionClose.bind(wasm),
    hasConnectionUpgrade: hasConnectionUpgrade.bind(wasm),
    getContentLength: getContentLength.bind(wasm),
    getChunkSize: getChunkSize.bind(wasm),
    getRemainingContentLength: getRemainingContentLength.bind(wasm),
    getRemainingChunkSize: getRemainingChunkSize.bind(wasm),
    hasContentLength: hasContentLength.bind(wasm),
    hasTransferEncoding: hasTransferEncoding.bind(wasm),
    hasChunkedTransferEncoding: hasChunkedTransferEncoding.bind(wasm),
    hasUpgrade: hasUpgrade.bind(wasm),
    hasTrailers: hasTrailers.bind(wasm),
    getErrorDescription: getErrorDescription.bind(wasm),
    setShouldAutodetect: setShouldAutodetect.bind(wasm),
    setShouldContinueWithoutData: setShouldContinueWithoutData.bind(wasm),
    setIsRequest: setIsRequest.bind(wasm),
    setIsConnect: setIsConnect.bind(wasm),
    setDebug: setDebug.bind(wasm),
    setShouldManageUnconsumed: setShouldManageUnconsumed.bind(wasm),
    setShouldSuspendAfterHeaders: setShouldSuspendAfterHeaders.bind(wasm),
    setShouldRequireHost: setShouldRequireHost.bind(wasm),
    setMaxStartLineLength: setMaxStartLineLength.bind(wasm),
    setMaxFieldLength: setMaxFieldLength.bind(wasm),
    setMaxFieldsBytes: setMaxFieldsBytes.bind(wasm),
    setMaxFieldsCount: setMaxFieldsCount.bind(wasm),
    setMaxBodyPayload: setMaxBodyPayload.bind(wasm),
    setShouldSkipBody: setShouldSkipBody.bind(wasm),
    setActiveCallbacks: setActiveCallbacks.bind(wasm),
    setActiveEvents: setActiveEvents.bind(wasm),
    memory: wasm.memory,
    alloc: alloc.bind(wasm),
    dealloc: dealloc.bind(wasm),
    create: create.bind(wasm),
    destroy: destroy.bind(wasm, onDestroy),
    parse: parse.bind(wasm),
    getCurrentInput: parser =>
      new DataView(wasm.memory.buffer).getUint32(parser + milo.ParserFields.CURRENT_INPUT, true),
    getCurrentInputLength: parser =>
      new DataView(wasm.memory.buffer).getUint32(parser + milo.ParserFields.CURRENT_INPUT_LEN, true),
    fail: fail.bind(wasm),
    hasDebug: hasDebug.bind(wasm),
    clear: wasm.clear,
    complete: wasm.complete,
    finish: wasm.finish,
    pause: wasm.pause,
    reset: wasm.reset,
    resume: wasm.resume
  }

  return milo
}

function simpleModule (wasmModule, { maxSpans = 65536 } = {}) {
  if (!Number.isSafeInteger(maxSpans) || maxSpans < 0) {
    throw new RangeError('maxSpans must be a non-negative safe integer')
  }

  const spans = Object.create(null)
  const spanOverflow = Object.create(null)

  /* prettier-ignore */
  const env = {
    on_error (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 0, at, len)
    },
    on_finish (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 1, at, len)
    },
    on_message_start (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 2, at, len)
    },
    on_message_complete (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 3, at, len)
    },
    on_request (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 4, at, len)
    },
    on_response (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 5, at, len)
    },
    on_reset (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 6, at, len)
    },
    on_method (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 7, at, len)
    },
    on_url (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 8, at, len)
    },
    on_protocol (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 9, at, len)
    },
    on_version (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 10, at, len)
    },
    on_status (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 11, at, len)
    },
    on_reason (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 12, at, len)
    },
    on_header_name (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 13, at, len)
    },
    on_header_value (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 14, at, len)
    },
    on_headers (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 15, at, len)
    },
    on_connect (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 16, at, len)
    },
    on_upgrade (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 17, at, len)
    },
    on_chunk_length (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 18, at, len)
    },
    on_chunk_extension_name (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 19, at, len)
    },
    on_chunk_extension_value (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 20, at, len)
    },
    on_chunk (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 21, at, len)
    },
    on_body (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 22, at, len)
    },
    on_data (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 23, at, len)
    },
    on_trailer_name (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 24, at, len)
    },
    on_trailer_value (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 25, at, len)
    },
    on_trailers (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 26, at, len)
    },
    on_state_change (parser, at, len) {
      collectSpan(spans, spanOverflow, maxSpans, parser, 27, at, len)
    }
  }
  const milo = setupInstance(wasmModule, env, clearSpans.bind(undefined, spans, spanOverflow))

  milo.spans = spans
  milo.spanOverflow = spanOverflow
  milo.maxSpans = maxSpans
  milo.create = simpleCreate.bind(milo, spans, spanOverflow, milo.create)
  milo.drain = simpleDrain.bind(undefined, spans, spanOverflow)

  return milo
}

module.exports = { noop, setup: setupModule, simple: simpleModule }

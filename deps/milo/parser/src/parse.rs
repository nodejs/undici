#![allow(clippy::not_unsafe_ptr_arg_deref)]

extern crate alloc;

use alloc::format;
use core::cell::{Cell, RefCell};
use core::ffi::{c_char, c_uchar, c_void};
use core::fmt::Debug;
use core::ptr;
use core::slice::from_raw_parts;
use core::str;

use milo_macros::*;

use crate::Methods::CONNECT;
use crate::matchers::*;
use crate::*;

enum RetainedLine {
  Unchecked,
  Incomplete,
  Cr(usize),
}

#[cfg(all(unix, any(debug_assertions, feature = "debug")))]
fn now_ns() -> u128 {
  let mut time = libc::timespec { tv_sec: 0, tv_nsec: 0 };
  // SAFETY: time is writable for the entire call.
  if unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut time) } != 0 {
    return 0;
  }

  time.tv_sec as u128 * 1_000_000_000 + time.tv_nsec as u128
}

#[cfg(any(debug_assertions, feature = "debug"))]
fn trace(message: core::fmt::Arguments<'_>) {
  #[cfg(target_family = "wasm")]
  debug(format!("{message}"));

  #[cfg(unix)]
  {
    use core::fmt::{self, Write};

    // Keep diagnostics independent of the heap and the unwinding runtime.
    struct Stderr;

    impl Write for Stderr {
      fn write_str(&mut self, text: &str) -> fmt::Result {
        // SAFETY: The borrowed bytes remain valid until write returns.
        let written = unsafe { libc::write(libc::STDERR_FILENO, text.as_ptr().cast(), text.len()) };
        if written != text.len() as isize {
          return Err(fmt::Error);
        }

        Ok(())
      }
    }

    let _ = writeln!(Stderr, "{message}");
  }
}

impl Parser {
  /// Parses a byte slice.
  ///
  /// It returns the number of consumed bytes.
  ///
  /// Raw pointers cannot be passed through this safe API:
  ///
  /// ```compile_fail
  /// use milo_parser::Parser;
  ///
  /// let mut parser = Parser::new();
  /// let input = b"GET / HTTP/1.1\r\n\r\n";
  /// parser.parse(input.as_ptr(), input.len());
  /// ```
  pub fn parse(&mut self, input: &[u8]) -> usize {
    if self.parsing {
      return 0;
    }
    self.parse_body(input)
  }

  // Keep the entry checks out of the compiled parsing loop. Callers must
  // check the replay guard before entering this method.
  #[inline(never)]
  pub(crate) fn parse_body(&mut self, input: &[u8]) -> usize {
    let mut event_cursor = 0usize;
    let mut failed = false;
    let active_events = self.active_events | self.active_callbacks;
    if !self.current_input.is_null() {
      self.clear_current_input();
    }

    // Error states cannot resume without reset. Do not aggregate or retain new
    // input on retries, which would otherwise grow the pending buffer forever.
    if self.state == STATE_ERROR {
      self.position = 0;
    }

    // Paused and failed parsers consume nothing and produce an empty event batch.
    if self.paused || self.state == STATE_ERROR {
      if active_events != 0 {
        // SAFETY: The live parser owns the event buffer and its first byte.
        unsafe {
          *self.events = EVENT_END;
        }
      }

      return 0;
    }

    // Event offsets and lengths are encoded as u32.
    if input.len() > u32::MAX as usize {
      return self.reject_oversized_input("Input exceeds the 32-bit event coordinate limit");
    }

    let mut cached_cr = None;
    let retained_len = self.unconsumed_len;
    let mut data = if self.manage_unconsumed && retained_len > 0 {
      let Some(aggregate_limit) = checked_event_input_len(input.len(), retained_len) else {
        return self.reject_oversized_input("Managed input exceeds the 32-bit event coordinate limit");
      };

      self.append_retained_input(input);
      // SAFETY: The parser owns the contiguous aggregate of the checked length.
      let aggregate = unsafe { from_raw_parts(self.unconsumed, aggregate_limit) };
      self.current_input = self.unconsumed;
      self.current_input_len = aggregate_limit;
      match self.scan_retained_line(aggregate, retained_len) {
        RetainedLine::Unchecked => {}
        RetainedLine::Incomplete => {
          self.position = 0;
          if active_events != 0 {
            // SAFETY: No events were produced and the parser owns the event buffer.
            unsafe { *self.events = EVENT_END };
          }
          return 0;
        }
        RetainedLine::Cr(cr) => cached_cr = Some(cr),
      }
      aggregate
    } else {
      input
    };

    let limit = data.len();
    let mut available = limit;
    let mut incomplete_line = false;

    #[cfg(all(unix, any(debug_assertions, feature = "debug")))]
    let start = now_ns();
    #[cfg(all(unix, any(debug_assertions, feature = "debug")))]
    let mut last = start;

    #[cfg(any(debug_assertions, feature = "debug"))]
    let mut previous_state = self.state;

    #[cfg(any(debug_assertions, feature = "debug"))]
    let previous_position = self.position;

    // Event offsets are relative to the validated input. Position starts at
    // zero, and state handlers derive event coordinates from the remaining data.
    self.position = 0;
    let mut advanced: usize;
    let mut parsing = true;
    let max_body_payload = self.max_body_payload;
    let mut body_payload_read = 0u64;
    let has_active_events = active_events != 0;
    let (
      has_request_start_events,
      has_response_start_events,
      has_request_line_events,
      has_response_line_events,
      has_metadata_event,
      has_header_name_event,
      has_header_value_event,
      has_trailer_name_event,
      has_trailer_value_event,
      has_complete_events,
      has_finish_event,
    ) = if has_active_events {
      (
        active_events & (EVENT_ACTIVE_ON_REQUEST | EVENT_ACTIVE_ON_MESSAGE_START) != 0,
        active_events & (EVENT_ACTIVE_ON_RESPONSE | EVENT_ACTIVE_ON_MESSAGE_START) != 0,
        active_events
          & (EVENT_ACTIVE_ON_METHOD | EVENT_ACTIVE_ON_URL | EVENT_ACTIVE_ON_PROTOCOL | EVENT_ACTIVE_ON_VERSION)
          != 0,
        active_events
          & (EVENT_ACTIVE_ON_PROTOCOL | EVENT_ACTIVE_ON_VERSION | EVENT_ACTIVE_ON_STATUS | EVENT_ACTIVE_ON_REASON)
          != 0,
        active_events & EVENT_ACTIVE_ON_HEADERS != 0,
        active_events & EVENT_ACTIVE_ON_HEADER_NAME != 0,
        active_events & EVENT_ACTIVE_ON_HEADER_VALUE != 0,
        active_events & EVENT_ACTIVE_ON_TRAILER_NAME != 0,
        active_events & EVENT_ACTIVE_ON_TRAILER_VALUE != 0,
        active_events & (EVENT_ACTIVE_ON_MESSAGE_COMPLETE | EVENT_ACTIVE_ON_RESET) != 0,
        active_events & EVENT_ACTIVE_ON_FINISH != 0,
      )
    } else {
      (
        false, false, false, false, false, false, false, false, false, false, false,
      )
    };

    #[cfg(any(debug_assertions, feature = "debug"))]
    if self.debug {
      trace(format_args!("[milo_parser::debug] loop enter"));
    }

    // Until there is data or there is a request to continue
    'parser: while parsing && (!self.paused) && (available != 0 || self.continue_without_data) {
      #[cfg(any(debug_assertions, feature = "debug"))]
      if self.debug {
        trace(format_args!(
          "[milo_parser::debug] loop before processing: previous_position={}, position={}, available={}, \
           continue_without_data={}",
          previous_position, self.position, available, self.continue_without_data
        ));
      }

      // Reset the flag before processing; states set it again when they need another
      // zero-byte turn.
      self.continue_without_data = false;
      advanced = 0;

      'state: {
        match self.state {
          // If the parser has finished and it receives more data, error
          STATE_FINISH => {
            fail!(UNEXPECTED_CHARACTER, "Unexpected data");
          }

          // The error state is a no-op
          STATE_ERROR => {
            suspend!();
          }

          // Choose the initial state depending on the configured message type.
          STATE_START => {
            if !self.autodetect && self.is_request {
              if has_request_start_events {
                event_with_range!(on_request, 0, 0);
                event_with_range!(on_message_start, 0, 0);
              }
              move_to!(request_line);
            } else if !self.autodetect {
              if has_response_start_events {
                event_with_range!(on_response, 0, 0);
                event_with_range!(on_message_start, 0, 0);
              }
              move_to!(status_line);
            } else if data == b"\r" || (data.len() < 5 && b"HTTP".starts_with(data)) {
              // Keep autodetection undecided until a fragmented response prefix or
              // leading CRLF can be distinguished from a request.
              suspend!();
            } else if data.len() >= 5 && data[4] == b'/' && data.starts_with(b"HTTP") {
              self.is_request = false;
              if has_response_start_events {
                event_with_range!(on_response, 0, 0);
                event_with_range!(on_message_start, 0, 0);
              }
              move_to!(status_line);
            } else if data.len() >= 2 && data.starts_with(b"\r\n") {
              // RFC 9112 section 2.2
              advance!(2);
            } else {
              // For performance reason, we assume it's a request so we don't lookup the
              // method twice
              self.is_request = true;
              if has_request_start_events {
                event_with_range!(on_request, 0, 0);
                event_with_range!(on_message_start, 0, 0);
              }
              move_to!(request_line);
            }
          }

          STATE_REQUEST_LINE => {
            match cached_cr.take().or_else(|| find_cr(data, available)) {
              // // RFC 9112 section 3
              Some(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                // RFC 9112 section 2.2 - Repeated
                if cr == 0 {
                  advance!(2);
                  next!();
                } else if cr < 14
                // Length of "GET / HTTP/1.1"
                {
                  fail!(UNEXPECTED_CHARACTER, "Request line too short");
                }

                // The line is potentially valid, clear the parser
                self.clear_message();

                // RFC 9112 section 3.1
                let method_start = 0;
                let method_end = match find_char(data, method_start, cr, b' ') {
                  Some(index) if index > method_start => index,
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Expected space after method");
                  }
                };

                // RFC 9112 section 3.2
                let url_start = method_end + 1;
                let url_end = match find_char(data, url_start, cr, b' ') {
                  Some(index) if index > url_start => index,
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Expected space after URL");
                  }
                };

                // RFC 9112 section 2.3
                let protocol_start = url_end + 1;
                let protocol_end = match find_char(data, protocol_start, cr, b'/') {
                  Some(index) if index > protocol_start => index,
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Expected / after the protocol name");
                  }
                };

                let method_slice = &data[method_start..method_end];
                self.method = match method_slice.len() {
                  3 => {
                    match method_slice {
                      b"GET" => METHOD_GET,
                      b"PUT" => METHOD_PUT,
                      b"PRI" => METHOD_PRI,
                      _ => METHOD_OTHER,
                    }
                  }
                  4 => {
                    match method_slice {
                      b"HEAD" => METHOD_HEAD,
                      b"POST" => METHOD_POST,
                      _ => METHOD_OTHER,
                    }
                  }
                  5 => {
                    match method_slice {
                      b"PATCH" => METHOD_PATCH,
                      b"TRACE" => METHOD_TRACE,
                      _ => METHOD_OTHER,
                    }
                  }
                  6 => {
                    match method_slice {
                      b"DELETE" => METHOD_DELETE,
                      _ => METHOD_OTHER,
                    }
                  }
                  7 => {
                    match method_slice {
                      b"CONNECT" => {
                        self.is_connect = true;
                        METHOD_CONNECT
                      }
                      b"OPTIONS" => METHOD_OPTIONS,
                      _ => METHOD_OTHER,
                    }
                  }
                  _ => METHOD_OTHER,
                };

                if self.method == METHOD_OTHER && !validate_token(data, method_start, method_end) {
                  fail!(UNEXPECTED_CHARACTER, "Invalid method character");
                }

                if !validate_url(data, url_start, url_end) {
                  fail!(UNEXPECTED_CHARACTER, "Invalid URL character");
                }

                let version_start = protocol_end + 1;
                if cr != protocol_start + 8 {
                  fail!(UNEXPECTED_CHARACTER, "Invalid protocol name");
                }

                if &data[protocol_start..cr] == b"HTTP/1.1" {
                  if self.method == METHOD_PRI {
                    fail!(UNSUPPORTED_HTTP_VERSION, "PRI is only valid with HTTP/2.0");
                  }
                } else if &data[protocol_start..cr] == b"HTTP/2.0" {
                  if self.method != METHOD_PRI {
                    fail!(UNSUPPORTED_HTTP_VERSION, "Unsupported HTTP version");
                  }
                } else {
                  fail!(UNEXPECTED_CHARACTER, "Invalid protocol");
                }

                if has_request_line_events {
                  event_with_range!(on_method, method_start, method_end - method_start);
                  event_with_range!(on_url, url_start, url_end - url_start);
                  event_with_range!(on_protocol, protocol_start, protocol_end - protocol_start);
                  event_with_range!(on_version, version_start, 3);
                }

                advance!(cr + 2);

                if self.method == METHOD_PRI {
                  move_to!(http2_preface);
                } else {
                  move_to!(header);
                }
              }
              None => {
                if available >= self.max_start_line_length {
                  fail!(UNEXPECTED_CHARACTER, "Request line too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          // RFC 9112 section 4
          STATE_STATUS_LINE => {
            match cached_cr.take().or_else(|| find_cr(data, available)) {
              Some(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                // RFC 9112 section 2.2 - Repeated
                if cr == 0 {
                  advance!(2);
                  next!();
                } else if cr < 13
                // Length of "HTTP/1.1 200 "
                {
                  fail!(UNEXPECTED_CHARACTER, "Status line too short");
                }

                // The line is potentially valid, clear the parser
                self.clear_message();

                let protocol_start = 0;
                let protocol_end = 4;
                let version_start = protocol_end + 1;
                let version_end = protocol_start + 8;

                if cr < version_end || data[version_end] != b' ' {
                  fail!(UNEXPECTED_CHARACTER, "Expected space after protocol");
                }

                match &data[protocol_start..version_end] {
                  b"HTTP/1.1" => {}
                  [b'H', b'T', b'T', b'P', b'/', ..] => {
                    fail!(UNSUPPORTED_HTTP_VERSION, "Unsupported HTTP version");
                  }
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid protocol");
                  }
                }

                let status_start = version_end + 1;
                // Even if the reason is empty, there must be at least a space after the status
                // code. So three digits plus a space
                let status_end = version_end + 5;
                if status_end > cr {
                  fail!(INVALID_STATUS, "Expected HTTP response status");
                }

                if !is_digit(data[status_start])
                  || !is_digit(data[status_start + 1])
                  || !is_digit(data[status_start + 2])
                {
                  fail!(INVALID_STATUS, "Invalid HTTP response status");
                }

                if data[status_start + 3] != b' ' {
                  fail!(INVALID_STATUS, "Expected a space after HTTP response status");
                }

                let reason_start = status_start + 4;
                let reason_end = cr;
                if reason_start != reason_end
                  && unsafe { !validate_token_value(data.as_ptr().add(reason_start), reason_end - reason_start) }
                {
                  fail!(UNEXPECTED_CHARACTER, "Invalid status reason character");
                }

                self.status = ((data[status_start] - b'0') as u32) * 100
                  + ((data[status_start + 1] - b'0') as u32) * 10
                  + (data[status_start + 2] - b'0') as u32;

                if has_response_line_events {
                  event_with_range!(on_protocol, protocol_start, 4);
                  event_with_range!(on_version, version_start, 3);
                  event_with_range!(on_status, status_start, 3);
                  if reason_end > reason_start {
                    event_with_range!(on_reason, reason_start, reason_end - reason_start);
                  }
                }

                advance!(cr + 2);
                move_to!(header);
              }
              None => {
                if available >= self.max_start_line_length {
                  fail!(UNEXPECTED_CHARACTER, "Status line too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          STATE_HTTP2_PREFACE => {
            if available < 8 {
              suspend!();
            } else if &data[..8] == b"\r\nSM\r\n\r\n" {
              advance!(8);
              move_to!(tunnel);
            } else {
              fail!(UNEXPECTED_CHARACTER, "Malformed HTTP/2.0 preface");
            }
          }

          STATE_HEADER => {
            match cached_cr.take().map_or_else(
              || find_header_line_end(data.as_ptr(), available),
              HeaderLineScanResult::Cr,
            ) {
              HeaderLineScanResult::Cr(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                // No more headers or no headers at all, move to the headers state
                if cr == 0 {
                  if self.require_host && self.is_request && !self.has_host {
                    fail!(UNEXPECTED_CHARACTER, "Expected Host header");
                  }

                  advance!(2);
                  if has_metadata_event {
                    event_with_metadata!(on_headers, 2);
                  }
                  move_to!(body_decision);
                  self.continue_without_data = true;

                  if self.suspend_after_headers {
                    suspend!();
                  } else {
                    next!();
                  }
                }

                // Reserve the whole header's event batch before validating or
                // committing any semantic effects. Otherwise a full event buffer
                // can suspend between the name and value events after state such
                // as Content-Length has already been updated.
                if event_cursor > EVENTS_BUFFER_SIZE - EVENT_ERROR_RESERVE - 2 * EVENT_RANGE_SIZE
                  && !header_events_fit(event_cursor, has_header_name_event, has_header_value_event)
                {
                  suspend!();
                }

                let field_len = cr + 2;
                if self.fields_count >= self.max_fields_count || field_len > self.max_fields_bytes - self.fields_bytes {
                  fail!(UNEXPECTED_CHARACTER, "Field limit exceeded");
                }

                // RFC 9112 section.4
                // RFC 9110 section 5.5 and 5.6
                let header_name_start = 0;
                let header_name_end = match find_char(data, header_name_start, cr, b':') {
                  Some(index) if index > header_name_start => index,
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid header field name character");
                  }
                };
                let mut header_value_start = header_name_end + 1;
                let mut header_value_end = cr;

                let status = self.status;
                let first_header_byte = data[header_name_start];
                if !matches!(first_header_byte, b'c' | b'C' | b't' | b'T' | b'u' | b'U') {
                  if !validate_token(data, header_name_start, header_name_end) {
                    fail!(UNEXPECTED_CHARACTER, "Invalid header field name character");
                  }

                  if self.require_host
                    && self.is_request
                    && header_name_end - header_name_start == 4
                    && matches!(
                      &data[header_name_start..header_name_end],
                      case_insensitive_string!("host")
                    )
                  {
                    if self.has_host {
                      fail!(UNEXPECTED_CHARACTER, "Duplicate Host header");
                    }

                    if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                      fail!(UNEXPECTED_CHARACTER, "Expected Host header value");
                    }

                    self.has_host = true;
                  }

                  if has_header_value_event {
                    strip_ows_fast(data, &mut header_value_start, &mut header_value_end, true);
                  }
                } else {
                  let header_name_len = header_name_end - header_name_start;
                  match (header_name_len, &data[header_name_start..header_name_end]) {
                    // RFC 9112 section 6.2
                    (14, case_insensitive_string!("content-length")) => {
                      if self.has_transfer_encoding {
                        fail!(
                          UNEXPECTED_CONTENT_LENGTH,
                          "Unexpected Content-Length header when Transfer-Encoding header is present"
                        );
                      } else if status == 205 || status / 100 == 1 {
                        fail!(
                          UNEXPECTED_CONTENT_LENGTH,
                          "Unexpected Content-Length header for a response without body"
                        );
                      } else if self.has_content_length {
                        fail!(INVALID_CONTENT_LENGTH, "Invalid duplicate Content-Length header");
                      }

                      if header_value_start < cr && !is_ws(data[cr - 1]) {
                        let value_start = if data[header_value_start] == b' ' {
                          header_value_start + 1
                        } else {
                          header_value_start
                        };

                        if value_start < cr && !is_ws(data[value_start]) {
                          header_value_start = value_start;
                        } else if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                          fail!(UNEXPECTED_CHARACTER, "Expected Content-Length header value");
                        }
                      } else if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                        fail!(UNEXPECTED_CHARACTER, "Expected Content-Length header value");
                      }

                      let mut i = header_value_start;
                      let mut content_length = 0u64;

                      if header_value_end - header_value_start > 19 {
                        // Milo caps Content-Length at 19 digits as a practical limit. This keeps
                        // parsing overflow-safe while allowing values far
                        // beyond realistic message sizes.
                        fail!(INVALID_CONTENT_LENGTH, "Invalid Content-Length header");
                      }

                      while i < header_value_end {
                        let current = data[i];
                        if !is_digit(current) {
                          fail!(INVALID_CONTENT_LENGTH, "Invalid Content-Length header");
                        }

                        content_length = content_length * 10 + (current - b'0') as u64;
                        i += 1;
                      }

                      self.has_content_length = true;
                      self.content_length = content_length;
                      self.remaining_content_length = content_length;
                    }
                    // RFC 9112 section 6.1
                    (17, case_insensitive_string!("transfer-encoding")) => {
                      if self.has_content_length {
                        fail!(
                          UNEXPECTED_TRANSFER_ENCODING,
                          "Unexpected Transfer-Encoding header when Content-Length header is present"
                        );
                      } else if status == 205 || status / 100 == 1 {
                        fail!(
                          UNEXPECTED_TRANSFER_ENCODING,
                          "Unexpected Transfer-Encoding header for a response without body"
                        );
                      }

                      if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                        fail!(UNEXPECTED_CHARACTER, "Expected Transfer-Encoding header value");
                      }

                      let header_has_chunked = if &data[header_value_start..header_value_end] == b"chunked" {
                        true
                      } else {
                        match validate_transfer_encoding(data, header_value_start, header_value_end) {
                          Some(has_chunked) => has_chunked,
                          None => {
                            fail!(INVALID_TRANSFER_ENCODING, "Invalid Transfer-Encoding header value");
                          }
                        }
                      };

                      // A later field value would make a previously observed chunked coding
                      // non-final.
                      if self.has_chunked_transfer_encoding {
                        fail!(
                          INVALID_TRANSFER_ENCODING,
                          "The value \"chunked\" in the Transfer-Encoding header must be the last provided and can be \
                           provided only once"
                        );
                      }

                      // Do not update framing state until every coding and parameter in this field
                      // value has been validated.
                      self.has_transfer_encoding = true;
                      self.has_chunked_transfer_encoding = header_has_chunked;
                    }
                    // RFC 9112 section 9.6
                    (10, case_insensitive_string!("connection")) => {
                      if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                        fail!(UNEXPECTED_CHARACTER, "Expected Connection header value");
                      }

                      match data[header_value_start..header_value_end] {
                        case_insensitive_string!("close") => {
                          self.has_connection_close = true;
                        }
                        case_insensitive_string!("keep-alive") => {
                          // Keep-alive is implicit unless Connection: close is
                          // present.
                        }
                        case_insensitive_string!("upgrade") => {
                          self.has_connection_upgrade = true;
                        }
                        _ => {
                          // Comma separated values
                          let mut token_start = header_value_start;
                          loop {
                            while token_start < header_value_end && is_ws(data[token_start]) {
                              token_start += 1;
                            }

                            if token_start == header_value_end {
                              break;
                            }

                            let token_end_raw = match find_char(data, token_start, header_value_end, b',') {
                              Some(comma) => comma,
                              None => header_value_end,
                            };
                            let mut token_end = token_end_raw;

                            if !strip_ows_fast(data, &mut token_start, &mut token_end, false) {
                              fail!(UNEXPECTED_CHARACTER, "Expected Connection header value");
                            }

                            match data[token_start..token_end] {
                              case_insensitive_string!("close") => {
                                self.has_connection_close = true;
                              }
                              case_insensitive_string!("upgrade") => {
                                self.has_connection_upgrade = true;
                              }
                              case_insensitive_string!("keep-alive") => {}
                              _ => {
                                if !validate_token(data, token_start, token_end) {
                                  fail!(UNEXPECTED_CHARACTER, "Invalid Connection header value");
                                }
                              }
                            }

                            if token_end_raw == header_value_end {
                              break;
                            } else {
                              token_start = token_end_raw + 1;
                            }
                          }
                        }
                      }
                    }
                    (7, case_insensitive_string!("trailer")) => {
                      self.has_trailers = true;

                      if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                        fail!(UNEXPECTED_CHARACTER, "Expected Trailer header value");
                      }
                    }
                    (7, case_insensitive_string!("upgrade")) => {
                      if !strip_ows_fast(data, &mut header_value_start, &mut header_value_end, false) {
                        fail!(UNEXPECTED_CHARACTER, "Expected Upgrade header value");
                      }

                      let mut token_start = header_value_start;
                      loop {
                        while token_start < header_value_end && is_ws(data[token_start]) {
                          token_start += 1;
                        }

                        if token_start == header_value_end {
                          break;
                        }

                        let token_end_raw = match find_char(data, token_start, header_value_end, b',') {
                          Some(comma) => comma,
                          None => header_value_end,
                        };
                        let mut token_end = token_end_raw;

                        if !strip_ows_fast(data, &mut token_start, &mut token_end, false) {
                          fail!(UNEXPECTED_CHARACTER, "Expected Upgrade header value");
                        }

                        let protocol_name_end = find_char(data, token_start, token_end, b'/').unwrap_or(token_end);
                        if !validate_token(data, token_start, protocol_name_end) {
                          fail!(UNEXPECTED_CHARACTER, "Invalid Upgrade header value");
                        }

                        if protocol_name_end < token_end {
                          let protocol_version_start = protocol_name_end + 1;
                          if find_char(data, protocol_version_start, token_end, b'/').is_some()
                            || !validate_token(data, protocol_version_start, token_end)
                          {
                            fail!(UNEXPECTED_CHARACTER, "Invalid Upgrade header value");
                          }
                        }

                        if token_end_raw == header_value_end {
                          break;
                        } else {
                          token_start = token_end_raw + 1;
                        }
                      }

                      self.has_upgrade = true;
                    }
                    _ => {
                      if !validate_token(data, header_name_start, header_name_end) {
                        fail!(UNEXPECTED_CHARACTER, "Invalid header field name character");
                      }

                      if has_header_value_event {
                        strip_ows_fast(data, &mut header_value_start, &mut header_value_end, true);
                      }
                    }
                  }
                }

                if has_header_name_event {
                  event_with_range!(on_header_name, header_name_start, header_name_end - header_name_start);
                }

                if has_header_value_event {
                  event_with_range!(
                    on_header_value,
                    header_value_start,
                    header_value_end - header_value_start
                  );
                }

                self.fields_bytes += field_len;
                self.fields_count += 1;
                advance!(field_len);
              }
              HeaderLineScanResult::Invalid(invalid) => {
                match find_char(data, 0, invalid, b':') {
                  Some(_) => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid header field value character");
                  }
                  None => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid header field name character");
                  }
                }
              }
              HeaderLineScanResult::Incomplete => {
                if available >= self.max_field_length {
                  fail!(UNEXPECTED_CHARACTER, "Header line too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          // RFC 9110 section 9.3.6 and 7.8 - Headers have finished, check if the
          // connection must be upgraded or a body is expected.
          STATE_BODY_DECISION => {
            let method = self.method;
            let status = self.status;

            if self.has_upgrade && !self.has_connection_upgrade {
              fail!(
                MISSING_CONNECTION_UPGRADE,
                "Missing Connection header set to \"upgrade\" when using the Upgrade header"
              );
            }

            if self.has_trailers && !self.has_chunked_transfer_encoding {
              fail!(
                UNEXPECTED_TRAILERS,
                "Trailers are not allowed when not using chunked transfer encoding"
              );
            } else if self.is_request && self.is_connect && (self.has_content_length || self.has_transfer_encoding) {
              fail!(UNEXPECTED_CONTENT, "Body framing is not allowed for CONNECT requests");
            } else if self.is_request
              && (method == METHOD_GET || method == METHOD_HEAD)
              && (self.content_length > 0 || self.has_transfer_encoding)
            {
              fail!(UNEXPECTED_CONTENT, "Unexpected content for the request (GET or HEAD)");
            }

            // In case of Connection: Upgrade or a CONNECT method
            if self.is_connect {
              // In case of CONNECT method
              event_with_range!(on_connect, 0, 0);
              move_to!(tunnel);
            } else if self.has_upgrade && !self.is_request && status == 101 {
              event_with_range!(on_upgrade, 0, 0);
              move_to!(tunnel);
            } else if self.is_request {
              if self.has_transfer_encoding && !self.has_chunked_transfer_encoding {
                fail!(
                  UNEXPECTED_CONTENT_LENGTH,
                  "Transfer-Encoding last header value must be \"chunked\" if the header is present"
                );
              } else if self.skip_body {
                self.continue_without_data = true;
                if !self.complete_message::<true>(
                  0,
                  active_events,
                  has_complete_events,
                  has_finish_event,
                  &mut event_cursor,
                ) {
                  suspend!();
                }
              } else if self.has_content_length {
                // RFC 9110 section 6.3
                if self.content_length == 0 {
                  self.continue_without_data = true;
                  if !self.complete_message::<true>(
                    0,
                    active_events,
                    has_complete_events,
                    has_finish_event,
                    &mut event_cursor,
                  ) {
                    suspend!();
                  }
                } else {
                  move_to!(body_via_content_length);
                }
              } else if !self.has_chunked_transfer_encoding {
                self.continue_without_data = true;
                if !self.complete_message::<true>(
                  0,
                  active_events,
                  has_complete_events,
                  has_finish_event,
                  &mut event_cursor,
                ) {
                  suspend!();
                }
              } else {
                move_to!(chunk_header);
              }
            } else {
              // Response
              // RFC 9112 section 6.3: framing headers do not give 204 or 304 a body.
              if self.skip_body || (status < 200 && status != 101) || status == 204 || status == 205 || status == 304 {
                self.continue_without_data = true;
                if !self.complete_message::<true>(
                  0,
                  active_events,
                  has_complete_events,
                  has_finish_event,
                  &mut event_cursor,
                ) {
                  suspend!();
                }
              } else if self.has_content_length {
                if self.content_length == 0 {
                  self.continue_without_data = true;
                  if !self.complete_message::<true>(
                    0,
                    active_events,
                    has_complete_events,
                    has_finish_event,
                    &mut event_cursor,
                  ) {
                    suspend!();
                  }
                } else {
                  move_to!(body_via_content_length);
                }
              } else if self.has_chunked_transfer_encoding {
                move_to!(chunk_header);
              } else {
                move_to!(body_with_no_length);
              }
            }
          }

          // RFC 9112 section 6.2
          STATE_BODY_VIA_CONTENT_LENGTH => {
            let expected = self.remaining_content_length;
            let mut to_consume = expected.min(available as u64);

            if max_body_payload != 0 {
              if body_payload_read >= max_body_payload {
                suspend!();
              }

              to_consume = to_consume.min(max_body_payload - body_payload_read);
            }

            if to_consume == 0 {
              suspend!();
            }

            let to_consume_usize = to_consume as usize;
            body_payload_read += to_consume;

            if to_consume < expected {
              event_with_range!(on_data, 0, to_consume_usize);
              self.remaining_content_length -= to_consume;
              advance!(to_consume_usize);
            } else {
              // Suspend before emitting or consuming any part of the final body segment.
              if event_cursor + EVENT_BODY_COMPLETION_SIZE + EVENT_ERROR_RESERVE > EVENTS_BUFFER_SIZE {
                suspend!();
              }
              event_with_range!(on_data, 0, to_consume_usize);
              event_with_range!(on_body, to_consume_usize, 0);

              self.remaining_content_length = 0;

              self.continue_without_data = true;

              if !self.complete_message::<true>(
                to_consume_usize,
                active_events,
                has_complete_events,
                has_finish_event,
                &mut event_cursor,
              ) {
                suspend!();
              }
              advance!(to_consume_usize);
            }
          }

          // RFC 9110 section 6.3 - Body with no length nor chunked encoding.
          // This is only allowed in responses.
          // Note that on_body can't and will not be called here as there is no way to
          // know when the response finishes.
          STATE_BODY_WITH_NO_LENGTH => {
            let mut to_consume = available as u64;

            if max_body_payload != 0 {
              if body_payload_read >= max_body_payload {
                suspend!();
              }

              to_consume = to_consume.min(max_body_payload - body_payload_read);
            }

            if to_consume == 0 {
              suspend!();
            }

            let to_consume_usize = to_consume as usize;
            body_payload_read += to_consume;

            event_with_range!(on_data, 0, to_consume_usize);
            advance!(to_consume_usize);
          }

          // RFC 9112 section 7.1
          STATE_CHUNK_HEADER => {
            match cached_cr.take().or_else(|| find_cr(data, available)) {
              Some(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                let chunk_length_start = 0;
                // Note, the character is optional since chunk extensions are not required
                let chunk_length_end = match find_char(data, chunk_length_start, cr, b';') {
                  Some(index) => index,
                  None => cr,
                };

                if chunk_length_end == 0 {
                  fail!(UNEXPECTED_CHARACTER, "Invalid chunk length character");
                } else if chunk_length_end - chunk_length_start > 16 {
                  fail!(INVALID_CHUNK_SIZE, "Invalid chunk length size");
                }

                let mut i = chunk_length_start;
                let mut chunk_length = 0u64;
                while i < chunk_length_end {
                  let b = data[i];

                  let hex = if b.is_ascii_digit() {
                    (b - b'0') as u64
                  } else if (b'a'..=b'f').contains(&b) {
                    (b - b'a' + 10) as u64
                  } else if (b'A'..=b'F').contains(&b) {
                    (b - b'A' + 10) as u64
                  } else {
                    fail!(UNEXPECTED_CHARACTER, "Invalid chunk length character");
                  };

                  chunk_length = chunk_length * 16 + hex;
                  i += 1;
                }

                self.chunk_size = chunk_length;
                self.remaining_chunk_size = chunk_length;

                event_with_range!(
                  on_chunk_length,
                  chunk_length_start,
                  chunk_length_end - chunk_length_start
                );

                // There are extensions
                if chunk_length_end < cr {
                  advance!(chunk_length_end + 1);
                  move_to!(chunk_extensions);
                } else {
                  self.continue_without_data = true;

                  if self.chunk_size == 0 {
                    event_with_range!(on_chunk, 3, 0);
                    event_with_range!(on_body, 3, 0);
                    advance!(cr + 2);
                    self.fields_bytes = 0;
                    self.fields_count = 0;
                    move_to!(trailer);
                  } else {
                    advance!(cr + 2);
                    move_to!(chunk_data);
                  }
                }
              }
              None => {
                if available >= self.max_field_length {
                  fail!(UNEXPECTED_CHARACTER, "Chunk header too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          STATE_CHUNK_EXTENSIONS => {
            match cached_cr.take().or_else(|| find_cr(data, available)) {
              Some(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                let mut name_start = 0;
                // Find the first between = or ;
                let name_end_raw = find_char2(data, name_start, cr, b'=', b';').unwrap_or(cr);
                let mut name_end = name_end_raw;

                if !strip_ows(data, &mut name_start, &mut name_end, false) {
                  fail!(UNEXPECTED_CHARACTER, "Expected chunk extension name");
                }

                if !validate_token(data, name_start, name_end) {
                  fail!(UNEXPECTED_CHARACTER, "Invalid chunk extension name character");
                }

                // No value
                if name_end == cr || data[name_end_raw] == b';' {
                  event_with_range!(on_chunk_extension_name, name_start, name_end - name_start);

                  if name_end_raw == cr {
                    if self.chunk_size == 0 {
                      event_with_range!(on_body, 0, 0);
                      advance!(cr + 2);
                      self.fields_bytes = 0;
                      self.fields_count = 0;
                      move_to!(trailer);
                    } else {
                      advance!(cr + 2);
                      move_to!(chunk_data);
                    }
                  } else {
                    advance!(name_end_raw + 1);
                    move_to!(chunk_extensions);
                  }
                } else {
                  // Get the value
                  let mut value_start = name_end_raw + 1;
                  let mut value_end: usize;
                  let next_extension: usize;

                  // Strip OWS before the value
                  while value_start < cr && is_ws(data[value_start]) {
                    value_start += 1;
                  }

                  if value_start == cr {
                    fail!(UNEXPECTED_CHARACTER, "Expected chunk extension value");
                  }

                  // Quoted string
                  // RFC 9110 section 5.6.4
                  let mut quoted = false;
                  let quote_start = value_start;
                  if data[value_start] == b'"' {
                    quoted = true;
                    value_start += 1;
                    let mut quote_start = value_start;

                    loop {
                      match find_char(data, quote_start, cr, b'"') {
                        Some(index) => {
                          // Count consecutive backslashes immediately before the quote
                          let mut backslash_count = 0usize;
                          let mut i = index;

                          while i > quote_start && data[i - 1] == b'\\' {
                            backslash_count += 1;
                            i -= 1;
                          }

                          if backslash_count.is_multiple_of(2) {
                            // quote is not escaped
                            value_end = index;
                            break;
                          } else {
                            // quote is escaped, continue searching after it
                            quote_start = index + 1;
                          }
                        }
                        None => {
                          fail!(UNEXPECTED_CHARACTER, "Expected closing quote for chunk extension value");
                        }
                      };
                    }

                    if !validate_quoted_string(data, value_start, value_end) {
                      fail!(UNEXPECTED_CHARACTER, "Invalid chunk extension quoted value character");
                    }

                    next_extension = value_end + 1;
                  } else {
                    value_end = find_char(data, value_start, cr, b';').unwrap_or(cr);
                    next_extension = if value_end == cr { cr } else { value_end };

                    if !strip_ows(data, &mut value_start, &mut value_end, false) {
                      fail!(UNEXPECTED_CHARACTER, "Expected chunk extension value");
                    }

                    if value_start != value_end && !validate_token(data, value_start, value_end) {
                      fail!(UNEXPECTED_CHARACTER, "Invalid chunk extension value character");
                    }
                  }

                  event_with_range!(on_chunk_extension_name, name_start, name_end - name_start);

                  if quoted {
                    event_with_range!(on_chunk_extension_value, quote_start, value_end - quote_start + 1);
                  } else {
                    event_with_range!(on_chunk_extension_value, value_start, value_end - value_start);
                  }

                  let next_semicolon = find_char(data, next_extension, cr, b';').unwrap_or(cr);

                  let mut i = next_extension;
                  while i < next_semicolon {
                    if !is_ws(data[i]) {
                      fail!(UNEXPECTED_CHARACTER, "Invalid chunk extension character after value");
                    }
                    i += 1;
                  }

                  if next_semicolon < cr {
                    advance!(next_semicolon + 1);
                  } else {
                    if self.chunk_size == 0 {
                      event_with_range!(on_body, 0, 0);
                      advance!(cr + 2);
                      self.fields_bytes = 0;
                      self.fields_count = 0;
                      move_to!(trailer);
                    } else {
                      advance!(cr + 2);
                      move_to!(chunk_data);
                    }
                  }
                }
              }
              None => {
                // Given in chunk_header we already validated this, this should not happen.
                if available >= self.max_field_length {
                  fail!(UNEXPECTED_CHARACTER, "Chunk header too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          STATE_CHUNK_DATA => {
            let expected = self.remaining_chunk_size;

            // No more data for this chunk, just wait for the CRLF
            if expected == 0 {
              if available < 2 {
                suspend!();
              } else if data[0] != b'\r' || data[1] != b'\n' {
                fail!(UNEXPECTED_CHARACTER, "Expected CRLF after chunk data");
              } else {
                advance!(2);
                move_to!(chunk_header);
              }
            } else {
              let mut to_consume = expected.min(available as u64);

              if max_body_payload != 0 {
                if body_payload_read >= max_body_payload {
                  suspend!();
                }

                to_consume = to_consume.min(max_body_payload - body_payload_read);
              }

              if to_consume == 0 {
                suspend!();
              }

              let to_consume_usize = to_consume as usize;
              body_payload_read += to_consume;

              event_with_range!(on_chunk, 0, to_consume_usize);
              event_with_range!(on_data, 0, to_consume_usize);

              if to_consume < expected {
                self.remaining_chunk_size -= to_consume;
              } else {
                self.remaining_chunk_size = 0;
              }

              advance!(to_consume_usize);
            }
          }

          // RFC 9112 section 7.1.2
          STATE_TRAILER => {
            match cached_cr.take().map_or_else(
              || find_header_line_end(data.as_ptr(), available),
              HeaderLineScanResult::Cr,
            ) {
              HeaderLineScanResult::Cr(cr) => {
                match ensure_valid_line(data, cr, available) {
                  MatchResult::Continue => {}
                  MatchResult::Suspend => {
                    incomplete_line = true;
                    suspend!();
                  }
                  MatchResult::Stop => {
                    fail!(UNEXPECTED_CHARACTER, "Expected CRLF");
                  }
                }

                // No more trailers or no trailers at all, message completed
                if cr == 0 {
                  // Keep the trailer notification and completion in the same batch.
                  if event_cursor + EVENT_TRAILER_COMPLETION_SIZE + EVENT_ERROR_RESERVE > EVENTS_BUFFER_SIZE {
                    suspend!();
                  }
                  event_with_range!(on_trailers, 2, 0);
                  self.continue_without_data = true;
                  if !self.complete_message::<true>(
                    2,
                    active_events,
                    has_complete_events,
                    has_finish_event,
                    &mut event_cursor,
                  ) {
                    suspend!();
                  }
                  advance!(2);
                  next!();
                }

                let field_len = cr + 2;
                if self.fields_count >= self.max_fields_count || field_len > self.max_fields_bytes - self.fields_bytes {
                  fail!(UNEXPECTED_CHARACTER, "Field limit exceeded");
                }

                let trailer_name_start = 0;
                let trailer_name_end = match find_char(data, trailer_name_start, cr, b':') {
                  Some(index) if index > trailer_name_start => index,
                  _ => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid trailer field name character");
                  }
                };

                let mut trailer_value_start = trailer_name_end + 1;
                let mut trailer_value_end = cr;
                if has_trailer_value_event {
                  strip_ows_fast(data, &mut trailer_value_start, &mut trailer_value_end, true);
                }

                // Validate
                if !validate_token(data, trailer_name_start, trailer_name_end) {
                  fail!(UNEXPECTED_CHARACTER, "Invalid trailer field name character");
                }

                if is_forbidden_trailer_name(&data[trailer_name_start..trailer_name_end]) {
                  fail!(UNEXPECTED_TRAILERS, "Forbidden trailer field");
                }

                if has_trailer_name_event {
                  event_with_range!(
                    on_trailer_name,
                    trailer_name_start,
                    trailer_name_end - trailer_name_start
                  );
                }

                if has_trailer_value_event {
                  event_with_range!(
                    on_trailer_value,
                    trailer_value_start,
                    trailer_value_end - trailer_value_start
                  );
                }
                self.fields_bytes += field_len;
                self.fields_count += 1;
                advance!(field_len);
              }
              HeaderLineScanResult::Invalid(invalid) => {
                match find_char(data, 0, invalid, b':') {
                  Some(_) => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid trailer field value character");
                  }
                  None => {
                    fail!(UNEXPECTED_CHARACTER, "Invalid trailer field name character");
                  }
                }
              }
              HeaderLineScanResult::Incomplete => {
                if available >= self.max_field_length {
                  fail!(UNEXPECTED_CHARACTER, "Trailer line too long");
                } else {
                  incomplete_line = true;
                  suspend!();
                }
              }
            }
          }

          // Return PAUSE makes this method idempotent without failing - In this state
          // all data is ignored since the connection is not in HTTP anymore
          STATE_TUNNEL => {
            suspend!();
          }

          _ => {
            fail!(UNEXPECTED_STATE, "Invalid state");
          }
        }
      }

      // Update the parser position
      if advanced > 0 {
        self.position += advanced;
        data = &data[advanced..];
        available -= advanced;

        #[cfg(any(debug_assertions, feature = "debug"))]
        if self.debug {
          trace(format_args!(
            "[milo_parser::debug] loop before processing: position={}, advanced={}, available={}, \
             continue_without_data={}",
            self.position, advanced, available, self.continue_without_data
          ));
        }
      }

      // Notify the status change
      #[cfg(any(debug_assertions, feature = "debug"))]
      if previous_state != self.state {
        if active_events & EVENT_ACTIVE_ON_STATE_CHANGE != 0
          && !self.try_emit_event_range(
            &mut event_cursor,
            EVENT_STATE_CHANGE,
            self.position as u32,
            self.state as u32,
          )
        {
          parsing = false;
          continue 'parser;
        }
        previous_state = self.state;
      }

      // Show the duration of the operation
      #[cfg(all(unix, any(debug_assertions, feature = "debug")))]
      if self.debug {
        let duration = now_ns().saturating_sub(last);

        if duration > 0 {
          trace(format_args!(
            "[milo_parser::debug] loop iteration ({:?}) completed in {} ns",
            self.state_str(),
            duration
          ));
        }

        last = now_ns();
      }
    }

    #[cfg(any(debug_assertions, feature = "debug"))]
    if self.debug {
      trace(format_args!("[milo_parser::debug] loop exit"));
    }

    let consumed = self.position;
    if consumed < limit && self.state == STATE_START {
      self.remember_pending_start(data);
    }
    self.parsed += consumed as u64;

    #[cfg(all(unix, any(debug_assertions, feature = "debug")))]
    if self.debug {
      let duration = now_ns().saturating_sub(start);

      if duration > 0 {
        trace(format_args!(
          "[milo_parser::debug] parse ({:?}, consumed {} of {}) completed in {} ns",
          self.state_str(),
          consumed,
          limit,
          duration
        ));
      }
    }

    // Append only errors raised by this call, after all preceding events.
    if failed && active_events & EVENT_ACTIVE_ON_ERROR != 0 {
      self.try_emit_event_error(&mut event_cursor, consumed as u32);
    }

    if has_active_events {
      unsafe {
        *self.events.add(event_cursor) = EVENT_END;
      }
    }

    // Decide retention before callbacks, but leave their input intact during replay.
    let manage_unconsumed = self.manage_unconsumed;
    let state = self.state;
    if self.active_callbacks != 0 {
      let events = self.events;
      self.parsing = true;
      self.invoke_callbacks();
      self.parsing = false;

      // A Rust callback can replace the parser.
      if self.events != events {
        return consumed;
      }
    }

    if manage_unconsumed {
      // Tunnel bytes belong to the upgraded protocol and must remain with the caller.
      let retain = state != STATE_TUNNEL && consumed < limit;
      let incomplete_line_state = if incomplete_line { state } else { NO_INCOMPLETE_LINE };
      if retained_len != 0 {
        self.retain_event_aggregate(retain, consumed, incomplete_line_state);
      } else if retain {
        self.keep_retained_suffix(input, consumed, incomplete_line_state);
      } else {
        self.clear_unconsumed();
      }
    }

    consumed
  }

  #[cold]
  fn scan_retained_line(&self, data: &[u8], retained_len: usize) -> RetainedLine {
    if self.incomplete_line_state != self.state {
      return RetainedLine::Unchecked;
    }

    // The previous scan reached the end, or stopped on a final CR.
    let start = retained_len - usize::from(data[retained_len - 1] == b'\r');
    let tail = &data[start..];
    let limit = if matches!(self.state, STATE_REQUEST_LINE | STATE_STATUS_LINE) {
      self.max_start_line_length
    } else {
      self.max_field_length
    };

    let result = if matches!(self.state, STATE_HEADER | STATE_TRAILER) {
      find_header_line_end(tail.as_ptr(), tail.len())
    } else {
      find_cr(tail, tail.len()).map_or(HeaderLineScanResult::Incomplete, HeaderLineScanResult::Cr)
    };

    // Only the CR search has finished. The parse loop still validates LF and
    // processes the whole line, or handles an error in the usual way.
    match result {
      HeaderLineScanResult::Cr(cr) if cr + 1 == tail.len() => RetainedLine::Incomplete,
      HeaderLineScanResult::Cr(cr) => RetainedLine::Cr(start + cr),
      HeaderLineScanResult::Incomplete if data.len() < limit => RetainedLine::Incomplete,
      _ => RetainedLine::Unchecked,
    }
  }

  #[cold]
  pub(crate) fn reject_oversized_input(&mut self, description: &str) -> usize {
    if self.parsing {
      return 0;
    }

    self.position = 0;
    self.fail(ERROR_INPUT_TOO_LARGE, description);
    0
  }

  /// Completes the current message without consuming more input.
  ///
  /// This is intended for integrations that consume opaque body bytes outside
  /// Milo after headers were parsed, then need Milo to perform the normal
  /// completion transition and emit completion events.
  pub fn complete(&mut self) {
    if self.parsing {
      return;
    }

    self.clear_current_input();
    match self.state {
      STATE_BODY_DECISION
      | STATE_TUNNEL
      | STATE_BODY_VIA_CONTENT_LENGTH
      | STATE_BODY_WITH_NO_LENGTH
      | STATE_CHUNK_HEADER
      | STATE_TRAILER => {}
      _ => {
        self.fail(ERROR_UNEXPECTED_STATE, "Invalid state");
        return;
      }
    }

    let active_events = self.active_events | self.active_callbacks;
    let has_complete_events = active_events & (EVENT_ACTIVE_ON_MESSAGE_COMPLETE | EVENT_ACTIVE_ON_RESET) != 0;
    let has_finish_event = active_events & EVENT_ACTIVE_ON_FINISH != 0;
    let mut event_cursor = 0usize;

    // Standalone calls can observe a position set by the caller.
    if !self.complete_message::<false>(
      0,
      active_events,
      has_complete_events,
      has_finish_event,
      &mut event_cursor,
    ) {
      self.paused = true;
    } else if self.state == STATE_TUNNEL {
      self.clear_unconsumed();
    }

    unsafe {
      *self.events.add(event_cursor) = EVENT_END;
    }
    self.replay_control_callbacks();
  }

  // RFC 9110 section 6.4.1 - Message completed.
  #[inline(always)]
  fn complete_message<const VALIDATED: bool>(
    &mut self,
    offset: usize,
    active_events: u64,
    has_complete_events: bool,
    has_finish_event: bool,
    event_cursor: &mut usize,
  ) -> bool {
    // Never publish a partial completion group that would be replayed on retry.
    if *event_cursor + EVENT_COMPLETION_SIZE + EVENT_ERROR_RESERVE > EVENTS_BUFFER_SIZE {
      return false;
    }
    if has_complete_events {
      let at = self.position + offset;
      if !VALIDATED && at > u32::MAX as usize {
        return false;
      }
      if (active_events & EVENT_ACTIVE_ON_MESSAGE_COMPLETE != 0
        && !self.try_emit_event_range(event_cursor, EVENT_MESSAGE_COMPLETE, at as u32, 0))
        || (active_events & EVENT_ACTIVE_ON_RESET != 0
          && !self.try_emit_event_range(event_cursor, EVENT_RESET, at as u32, 0))
      {
        return false;
      }
    }

    self.continue_without_data = false;
    self.skip_body = false;

    if self.has_upgrade && self.is_request {
      move_to!(tunnel);
    } else if self.has_connection_close {
      if has_finish_event
        && ((!VALIDATED && self.position > u32::MAX as usize)
          || !self.try_emit_event_range(event_cursor, EVENT_FINISH, self.position as u32, 0))
      {
        return false;
      }
      move_to!(finish);
    } else {
      move_to!(start);
    }

    true
  }
}

#[inline]
fn checked_event_input_len(input: usize, retained: usize) -> Option<usize> {
  input.checked_add(retained).filter(|size| *size <= u32::MAX as usize)
}

#[cold]
#[inline(never)]
fn header_events_fit(event_cursor: usize, has_name: bool, has_value: bool) -> bool {
  let size = (has_name as usize + has_value as usize) * EVENT_RANGE_SIZE;
  size == 0 || event_cursor + size + EVENT_ERROR_RESERVE <= EVENTS_BUFFER_SIZE
}

#[cfg(all(test, target_pointer_width = "64"))]
mod tests {
  use core::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

  use super::*;

  #[test]
  fn event_coordinate_limit() {
    let max = u32::MAX as usize;
    assert_eq!(checked_event_input_len(max, 0), Some(max));
    assert_eq!(checked_event_input_len(max + 1, 0), None);
    assert_eq!(checked_event_input_len(max - 1, 1), Some(max));
    assert_eq!(checked_event_input_len(1, max), None);
    assert_eq!(checked_event_input_len(usize::MAX, 1), None);
  }

  #[test]
  fn event_writers_preserve_the_coordinate_limit() {
    let max = u32::MAX as usize;
    let mut parser = Parser::new();
    parser.active_events = EVENT_ACTIVE_ON_MESSAGE_COMPLETE;
    parser.state = STATE_BODY_WITH_NO_LENGTH;
    parser.position = max;
    parser.finish();
    assert_eq!(&parser.events()[1..5], &u32::MAX.to_le_bytes());

    parser.state = STATE_BODY_WITH_NO_LENGTH;
    parser.position = max + 1;
    parser.finish();
    assert_eq!(parser.events()[0], EVENT_END);
  }

  #[test]
  fn oversized_input_error_is_delivered_once() {
    static CALLS: AtomicUsize = AtomicUsize::new(0);
    static GUARDED: AtomicBool = AtomicBool::new(false);
    extern "C" fn count_error(parser: &mut Parser, _: usize, _: usize) {
      CALLS.fetch_add(1, Ordering::Relaxed);
      GUARDED.store(parser.parsing, Ordering::Relaxed);
    }

    let mut parser = Parser::new();
    parser.active_callbacks = CALLBACK_ACTIVE_ON_ERROR;
    parser.callbacks.on_error = count_error;
    assert_eq!(
      parser.reject_oversized_input("Input exceeds the event coordinate limit"),
      0
    );
    assert_eq!(parser.state, STATE_ERROR);
    assert_eq!(parser.error_code, ERROR_INPUT_TOO_LARGE);
    assert_eq!(CALLS.load(Ordering::Relaxed), 1);
    assert!(GUARDED.load(Ordering::Relaxed));
    assert!(!parser.parsing);
  }
}

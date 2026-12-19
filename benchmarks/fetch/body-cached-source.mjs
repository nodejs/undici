import { group, bench, run } from 'mitata'
import { Response } from '../../lib/web/fetch/response.js'

// Measures the cached-source fast-path in consumeBody.
// When a Response is constructed with a string or Uint8Array body in-process,
// its `body.source` is populated. The fast-path uses that source directly
// instead of routing it through the WHATWG ReadableStream reader.
//
// Compare against Deno/Bun fetch to see the remaining headroom:
//   Deno 2.9.9 Response.text("ok") ~ 507 ns/iter
//   Bun  1.5.0 Response.text("ok") ~ 420 ns/iter

const sizes = {
  tiny: 2,
  small: 2 << 8,
  middle: 2 << 12,
  long: 2 << 16
}

for (const [name, length] of Object.entries(sizes)) {
  const str = 'x'.repeat(length)
  const buf = Buffer.allocUnsafe(length).map(() => (Math.random() * 100) | 0)
  group(`${name} (length ${length})`, () => {
    bench('new Response(str).text()', async () => {
      return await new Response(str).text()
    })

    bench('new Response(buf).text()', async () => {
      return await new Response(buf).text()
    })

    bench('new Response(str).arrayBuffer()', async () => {
      return await new Response(str).arrayBuffer()
    })

    bench('new Response(buf).arrayBuffer()', async () => {
      return await new Response(buf).arrayBuffer()
    })

    bench('new Response(str).bytes()', async () => {
      return await new Response(str).bytes()
    })

    bench('new Response(str)', () => {
      return new Response(str)
    })

    bench('new Response(buf)', () => {
      return new Response(buf)
    })
  })
}

await run()

/**
 * Compress text responses on the way out.
 *
 * Nothing in stx did. Every page, stylesheet, script and JSON payload it has
 * ever served went out uncompressed, in development and in production alike,
 * which is a factor of ten or more on the wire for exactly the content type
 * that compresses best. A dispensary menu of six hundred products measured
 * 1.25 MB as HTML and 89 KB brotli'd — the page was not too big, it was
 * unsqueezed.
 *
 * Quality 5, not the default 11. On that same page q11 reached 78 KB and took
 * 1.4 seconds of CPU to do it; q5 gives 89 KB in 8.5 ms. Per-request
 * compression is a latency budget, not an archive, and 11 KB is not worth a
 * second and a half of a core.
 */

import zlib from 'node:zlib'
import { promisify } from 'node:util'
import { renderMemo } from './render-memo'

const brotliCompressAsync = promisify(zlib.brotliCompress)
const gzipAsync = promisify(zlib.gzip)
const Q_PARAM_RE = /^\s*q\s*=\s*([\d.]+)\s*$/i
const NEGOTIATE_CACHE_MAX = 64
const negotiateCache = new Map<string, 'br' | 'gzip' | null>()

/**
 * Content types worth compressing.
 *
 * Matched by prefix so parameters (`; charset=utf-8`) do not have to be
 * enumerated. Everything absent is either already compressed — images, video,
 * fonts, archives — or so small that the header costs more than the saving.
 * Compressing a PNG again reliably makes it bigger.
 */
const COMPRESSIBLE = [
  'text/',
  'application/json',
  'application/javascript',
  'application/xml',
  'application/xhtml+xml',
  'application/rss+xml',
  'application/atom+xml',
  'application/manifest+json',
  'image/svg+xml',
]

/**
 * Text types that must never be buffered.
 *
 * Compressing means reading the whole body first, and these do not have a
 * whole body: an event stream stays open for the life of the page, so awaiting
 * it waits forever and the request never completes. Hot reload is delivered
 * over exactly this content type, so getting it wrong hangs every dev server
 * on its first page load.
 */
const NEVER_BUFFER = [
  'text/event-stream',
  'multipart/x-mixed-replace',
]

/**
 * Below this, compression is not worth it.
 *
 * A single TCP segment is about 1.4 KB, so anything under it arrives in one
 * packet either way and the only effect of compressing is CPU plus a header.
 * Small payloads also routinely come out *larger* — gzip's own framing is
 * around 20 bytes.
 */
const MIN_BYTES = 1024

export interface CompressionOptions {
  /** Skip payloads smaller than this. Defaults to 1 KB. */
  threshold?: number
  /** Brotli quality, 0–11. Defaults to 5. */
  quality?: number
}

/** Whether this content type is worth compressing. */
export function isCompressible(contentType: string | null): boolean {
  if (!contentType)
    return false

  const type = contentType.toLowerCase()

  for (let i = 0; i < NEVER_BUFFER.length; i++) {
    if (type.startsWith(NEVER_BUFFER[i]!))
      return false
  }

  for (let i = 0; i < COMPRESSIBLE.length; i++) {
    if (type.startsWith(COMPRESSIBLE[i]!))
      return true
  }

  return false
}

/**
 * Parse `Accept-Encoding` into coding -> quality.
 *
 * Only the q-values matter here, and only really one of them: `q=0` is not a
 * preference, it is a refusal. RFC 9110 spells it "not acceptable".
 */
function parseAcceptEncoding(header: string): Map<string, number> {
  const weights = new Map<string, number>()

  for (const part of header.split(',')) {
    const semi = part.indexOf(';')
    const name = (semi === -1 ? part : part.slice(0, semi)).trim().toLowerCase()
    if (!name)
      continue

    let quality = 1
    if (semi !== -1) {
      const params = part.slice(semi + 1).split(';')
      for (let i = 0; i < params.length; i++) {
        const match = Q_PARAM_RE.exec(params[i]!)
        if (!match)
          continue
        const parsed = Number.parseFloat(match[1])
        if (Number.isFinite(parsed))
          quality = parsed
      }
    }

    weights.set(name, quality)
  }

  return weights
}

/**
 * The best encoding both sides support, or `null` for none.
 *
 * This used to be `accepted.includes('br')` on the raw header, on the argument
 * that q-values are only ever sent by testing tools. The substring is the
 * problem: `br;q=0` contains `br`, and it is the one string in the header that
 * means *do not send me brotli*. Answering that with a brotli body is not a
 * missed optimisation, it is a response the client cannot read — the failure
 * this function's `Vary` sibling exists to prevent, arrived at from the other
 * direction.
 *
 * Brotli is still preferred when both are genuinely on offer: ~20% smaller
 * than gzip on HTML at comparable cost, and every browser without it predates
 * 2017.
 */
export function negotiateEncoding(acceptEncoding: string | null): 'br' | 'gzip' | null {
  if (!acceptEncoding)
    return null

  const cached = negotiateCache.get(acceptEncoding)
  if (cached !== undefined)
    return cached

  const weights = parseAcceptEncoding(acceptEncoding)
  // `*` stands in for anything not named — including a `*;q=0` that refuses
  // everything the client did not explicitly allow.
  const wildcard = weights.get('*')
  const brQuality = weights.get('br') ?? wildcard ?? 0
  const gzipQuality = weights.get('gzip') ?? wildcard ?? 0

  const result: 'br' | 'gzip' | null = brQuality > 0
    ? 'br'
    : gzipQuality > 0
      ? 'gzip'
      : null

  if (acceptEncoding.length <= 128) {
    if (negotiateCache.size >= NEGOTIATE_CACHE_MAX) {
      const oldest = negotiateCache.keys().next().value
      if (oldest !== undefined)
        negotiateCache.delete(oldest)
    }
    negotiateCache.set(acceptEncoding, result)
  }

  return result
}

/**
 * Compressed bodies by the bytes they were made from.
 *
 * A server-rendered page is the same bytes on every request until something
 * it depends on changes (#1945), and brotli over a ~500KB page is real CPU
 * each time it is redone. The key is the body's hash and length plus the
 * encoding and quality, so a different answer can never be served for it.
 * Bounded by bytes kept, oldest first out, so a site of many distinct pages
 * holds a working set rather than everything it ever sent.
 */
const COMPRESSED_CACHE_BYTES = 8 * 1024 * 1024
const compressedByBody = renderMemo<Uint8Array<ArrayBuffer>>(Infinity, {
  maxBytes: COMPRESSED_CACHE_BYTES,
  sizeOf: value => value.byteLength,
})
function rememberCompressed(key: string, value: Uint8Array<ArrayBuffer>): void {
  if (value.byteLength > COMPRESSED_CACHE_BYTES / 4)
    return
  compressedByBody.set(key, value)
}

/**
 * Return `response` compressed, or unchanged when it should not be.
 *
 * Never throws and never drops a body: a failed compress logs nothing and
 * returns the original, because shipping bytes uncompressed is a slower
 * success and a broken compress step is an outage.
 */
export async function compressResponse(
  request: Request,
  response: Response,
  options: CompressionOptions = {},
): Promise<Response> {
  // Someone upstream already encoded it; re-encoding would corrupt it.
  if (response.headers.get('content-encoding'))
    return response

  // 204 and 304 carry no body, and a body on either is a protocol error.
  if (response.status === 204 || response.status === 304 || !response.body)
    return response

  if (!isCompressible(response.headers.get('content-type')))
    return response

  const encoding = negotiateEncoding(request.headers.get('accept-encoding'))
  if (!encoding)
    return response

  // `Uint8Array<ArrayBuffer>`, not `Buffer`: the DOM lib's `BodyInit` does not
  // accept a Node Buffer, and zlib is happy with either.
  let body: Uint8Array<ArrayBuffer>
  try {
    // Read once, not `clone().arrayBuffer()`. Cloning tees the stream, so the
    // branch nobody reads is buffered too and a 1.25 MB page costs 2.5 MB of
    // resident memory to compress.
    body = new Uint8Array(await response.arrayBuffer())
  }
  catch {
    // Nothing was successfully read, so the original is still the best answer.
    return response
  }

  /*
   * The body is consumed from here on, so every remaining exit has to rebuild
   * a response rather than return the original — handing back a Response whose
   * body has already been read yields an empty one, which is the silent
   * truncation this module is otherwise trying to avoid.
   *
   * `Vary` goes on the uncompressed answer too. The same URL is compressed for
   * the next client, so the representation genuinely does vary by
   * `Accept-Encoding` whether or not this particular reply was squeezed.
   */
  const passthrough = (): Response => new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: varyByAcceptEncoding(response.headers),
  })

  if (body.length < (options.threshold ?? MIN_BYTES))
    return passthrough()

  try {
    const quality = options.quality ?? 5
    const key = `${encoding}:${quality}:${body.length}:${Bun.hash(body)}`
    let compressed = compressedByBody.get(key)
    if (!compressed) {
      compressed = encoding === 'br'
        ? await brotliCompressAsync(body, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
              // Lets brotli size its window to the input instead of assuming a
              // large one, which is free and helps small payloads.
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length,
            },
          })
        : await gzipAsync(body)
      rememberCompressed(key, compressed)
    }

    // Rare, but real for already-dense payloads. Sending the larger of the two
    // would be a strict loss.
    if (compressed.length >= body.length)
      return passthrough()

    const headers = varyByAcceptEncoding(response.headers)
    headers.set('Content-Encoding', encoding)
    headers.set('Content-Length', String(compressed.length))

    return new Response(compressed, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
  catch {
    return passthrough()
  }
}

/**
 * A copy of `headers` that declares `Accept-Encoding` as a cache key.
 *
 * Without it a shared cache can hand a brotli body to a client that asked for
 * none, which is unreadable rather than merely slow. Appended only when it is
 * not already listed, because `Vary: Accept-Encoding, Accept-Encoding` is
 * legal, pointless, and confusing to read in a response.
 */
function varyByAcceptEncoding(source: Headers): Headers {
  const headers = new Headers(source)
  const existing = headers.get('Vary')

  if (!existing) {
    headers.set('Vary', 'Accept-Encoding')
    return headers
  }

  const listed = existing.split(',').some(field => field.trim().toLowerCase() === 'accept-encoding')
  if (!listed)
    headers.set('Vary', `${existing}, Accept-Encoding`)

  return headers
}

import zlib from 'node:zlib'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { compressResponse, isCompressible, negotiateEncoding } from '../../src/compression'
import { clearSourceSignatures, readSigned, sourceSignature, writeSigned } from '../../src/source-signature'
import { DEFAULT_STATE_DIR, rebaseOntoStateDir, setStateDir, STATE_DIR_ENV_VAR, stateDir, stateDirName } from '../../src/state-dir'
import { findUnresolvedIdentifiers, reportUnresolvedIdentifiers, SERVER_ONLY_COMPOSABLES } from '../../src/unresolved-identifiers'

describe('compression edge cases', () => {
  it('classifies compressible vs non-compressible and never-buffer streaming content types', () => {
    expect(isCompressible(null)).toBe(false)
    expect(isCompressible('')).toBe(false)
    expect(isCompressible('text/html; charset=utf-8')).toBe(true)
    expect(isCompressible('TEXT/CSS')).toBe(true)
    expect(isCompressible('application/json; charset=utf-8')).toBe(true)
    expect(isCompressible('application/javascript')).toBe(true)
    expect(isCompressible('image/svg+xml')).toBe(true)
    expect(isCompressible('application/manifest+json')).toBe(true)

    // Streaming types must never be buffered
    expect(isCompressible('text/event-stream')).toBe(false)
    expect(isCompressible('text/event-stream; charset=utf-8')).toBe(false)
    expect(isCompressible('multipart/x-mixed-replace; boundary=frame')).toBe(false)

    // Already compressed binary types
    expect(isCompressible('image/png')).toBe(false)
    expect(isCompressible('video/mp4')).toBe(false)
    expect(isCompressible('font/woff2')).toBe(false)
    expect(isCompressible('application/octet-stream')).toBe(false)
  })

  it('negotiates Accept-Encoding respecting q=0 refusals, wildcards, and brotli preference', () => {
    expect(negotiateEncoding(null)).toBeNull()
    expect(negotiateEncoding('')).toBeNull()
    expect(negotiateEncoding('gzip, deflate, br')).toBe('br')
    expect(negotiateEncoding('gzip, deflate')).toBe('gzip')
    expect(negotiateEncoding('br;q=0, gzip;q=0.8')).toBe('gzip')
    expect(negotiateEncoding('br;q=0, gzip;q=0')).toBeNull()
    expect(negotiateEncoding('br;q=0, *;q=1')).toBe('gzip')
    expect(negotiateEncoding('*;q=0')).toBeNull()
    expect(negotiateEncoding('*')).toBe('br')
    expect(negotiateEncoding('BR;Q=0.5')).toBe('br')
    expect(negotiateEncoding('deflate, identity')).toBeNull()
  })

  it('compresses large HTML with brotli and gzip, sets Vary cleanly, and skips ineligible responses', async () => {
    const bigHtml = '<div>hello world repetitive content </div>'.repeat(200)

    // Brotli compression round-trip
    const brRes = await compressResponse(
      new Request('http://localhost/', { headers: { 'Accept-Encoding': 'gzip, br' } }),
      new Response(bigHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    )
    expect(brRes.headers.get('Content-Encoding')).toBe('br')
    expect(brRes.headers.get('Vary')).toBe('Accept-Encoding')
    const decompressedBr = zlib.brotliDecompressSync(Buffer.from(await brRes.arrayBuffer())).toString('utf8')
    expect(decompressedBr).toBe(bigHtml)

    // Gzip compression round-trip with existing Vary header preserved without duplication
    const gzRes = await compressResponse(
      new Request('http://localhost/', { headers: { 'Accept-Encoding': 'gzip' } }),
      new Response(bigHtml, { headers: { 'Content-Type': 'text/html', 'Vary': 'Origin' } }),
    )
    expect(gzRes.headers.get('Content-Encoding')).toBe('gzip')
    expect(gzRes.headers.get('Vary')).toBe('Origin, Accept-Encoding')
    const decompressedGz = zlib.gunzipSync(Buffer.from(await gzRes.arrayBuffer())).toString('utf8')
    expect(decompressedGz).toBe(bigHtml)

    // Already has Vary: Accept-Encoding -> not duplicated
    const varyRes = await compressResponse(
      new Request('http://localhost/', { headers: { 'Accept-Encoding': 'gzip' } }),
      new Response(bigHtml, { headers: { 'Content-Type': 'text/html', 'Vary': 'accept-encoding' } }),
    )
    expect(varyRes.headers.get('Vary')).toBe('accept-encoding')

    // Below threshold -> passthrough uncompressed with Vary set
    const smallRes = await compressResponse(
      new Request('http://localhost/', { headers: { 'Accept-Encoding': 'br' } }),
      new Response('<p>tiny</p>', { headers: { 'Content-Type': 'text/html' } }),
    )
    expect(smallRes.headers.get('Content-Encoding')).toBeNull()
    expect(smallRes.headers.get('Vary')).toBe('Accept-Encoding')
    expect(await smallRes.text()).toBe('<p>tiny</p>')

    // Already encoded, 204, 304, SSE, and no Accept-Encoding are returned untouched
    const alreadyEncoded = new Response('raw', { headers: { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' } })
    expect(await compressResponse(new Request('http://localhost/', { headers: { 'Accept-Encoding': 'br' } }), alreadyEncoded)).toBe(alreadyEncoded)

    const noContent = new Response(null, { status: 204, headers: { 'Content-Type': 'text/html' } })
    expect(await compressResponse(new Request('http://localhost/', { headers: { 'Accept-Encoding': 'br' } }), noContent)).toBe(noContent)

    const sse = new Response('data: hi\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    expect(await compressResponse(new Request('http://localhost/', { headers: { 'Accept-Encoding': 'br' } }), sse)).toBe(sse)
  })
})

describe('state-dir edge cases', () => {
  const origEnv = process.env[STATE_DIR_ENV_VAR]

  afterEach(() => {
    setStateDir(null)
    if (origEnv === undefined)
      delete process.env[STATE_DIR_ENV_VAR]
    else
      process.env[STATE_DIR_ENV_VAR] = origEnv
  })

  it('resolves priority STX_DIR > setStateDir > default and rebases default .stx paths', () => {
    delete process.env[STATE_DIR_ENV_VAR]
    expect(stateDirName()).toBe(DEFAULT_STATE_DIR)
    expect(stateDir('/project', 'cache')).toBe(join('/project', '.stx', 'cache'))

    setStateDir('  storage/framework/stx  ')
    expect(stateDirName()).toBe('storage/framework/stx')
    expect(stateDir('/project', 'routes.ts')).toBe(join('/project', 'storage/framework/stx', 'routes.ts'))
    expect(rebaseOntoStateDir('.stx')).toBe('storage/framework/stx')
    expect(rebaseOntoStateDir('.stx/cache/pages')).toBe(join('storage/framework/stx', 'cache/pages'))
    expect(rebaseOntoStateDir('.stx\\cache')).toBe(join('storage/framework/stx', 'cache'))
    // Non-.stx and absolute paths are left alone
    expect(rebaseOntoStateDir('custom/cache')).toBe('custom/cache')
    expect(rebaseOntoStateDir('/abs/.stx/cache')).toBe('/abs/.stx/cache')
    expect(rebaseOntoStateDir(undefined)).toBeUndefined()

    // Env var overrides config; absolute dir overrides root
    process.env[STATE_DIR_ENV_VAR] = '/var/cache/stx'
    expect(stateDirName()).toBe('/var/cache/stx')
    expect(stateDir('/other/root', 'media')).toBe(join('/var/cache/stx', 'media'))

    // Blank setStateDir resets to null
    delete process.env[STATE_DIR_ENV_VAR]
    setStateDir('   ')
    expect(stateDirName()).toBe(DEFAULT_STATE_DIR)
  })
})

describe('source-signature edge cases', () => {
  const dirs: string[] = []
  afterEach(() => {
    clearSourceSignatures()
    while (dirs.length)
      rmSync(dirs.pop()!, { recursive: true, force: true })
  })

  it('fingerprints files order-independently, handles missing files, and invalidates signed cache on edit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stx-sig-'))
    dirs.push(dir)
    const a = join(dir, 'a.ts')
    const b = join(dir, 'b.ts')
    const missing = join(dir, 'nope.ts')
    writeFileSync(a, 'export const a = 1\n')
    writeFileSync(b, 'export const b = 2\n')

    const sig1 = sourceSignature([a, b, missing])
    const sig2 = sourceSignature([missing, b, a])
    expect(sig1).toBe(sig2)
    expect(sig1).toContain(':missing')

    const cache = new Map()
    writeSigned(cache, 'bundle', sig1, 'compiled-v1')
    expect(readSigned(cache, 'bundle', sig1)).toBe('compiled-v1')

    writeFileSync(a, 'export const a = 100000\n')
    const sig3 = sourceSignature([a, b, missing])
    expect(sig3).not.toBe(sig1)
    expect(readSigned(cache, 'bundle', sig3)).toBeUndefined()
  })
})

describe('unresolved-identifiers edge cases', () => {
  it('flags unimported server-only composable calls and ignores shadowed, imported, or non-called names', () => {
    expect(SERVER_ONLY_COMPOSABLES.length).toBeGreaterThan(50)

    const src = `
      const b = useBattery()
      const b2 = useBattery() // deduplicated
      const ok = useClipboard()
      const local = useMouse()
      const mentioned = 'useFullscreen'
      function useMouse() { return {} }
      import { useClipboard } from '@stacksjs/stx/composables'
    `
    const found = findUnresolvedIdentifiers(src, ['state', 'useNetwork'])
    expect(found.map(f => f.name)).toEqual(['useBattery'])
    expect(found[0].message).toContain('ReferenceError')

    // Provided set suppresses warning
    expect(findUnresolvedIdentifiers('useBattery()', new Set(['useBattery']))).toEqual([])

    const warns: string[] = []
    const origWarn = console.warn
    console.warn = mock((m: string) => warns.push(m))
    try {
      const reported = reportUnresolvedIdentifiers('useWakeLock()', [], 'pages/demo.stx')
      expect(reported.length).toBe(1)
      expect(warns.length).toBe(1)
      expect(warns[0]).toContain('pages/demo.stx')
    }
    finally {
      console.warn = origWarn
    }
  })
})

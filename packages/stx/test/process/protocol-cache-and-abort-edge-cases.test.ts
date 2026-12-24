import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { cacheEngineFingerprint } from '../../src/engine-fingerprint'
import {
  deferredDocumentHeader,
  deferredFragmentHeader,
  deferredFragmentKey,
} from '../../src/fragment-protocol'
import { canReuseDataResponse } from '../../src/http-cache-policy'
import {
  createPublicAssetFingerprinter,
  fingerprintBuiltPages,
} from '../../src/public-asset-fingerprints'
import { getPublicEnv, getPublicEnvDefine } from '../../src/public-env'
import { linkRequestAbort } from '../../src/request-abort'
import { createRequestFragmentStore } from '../../src/request-fragment-store'

describe('http-cache-policy edge cases', () => {
  it('disallows reuse when request.cache is no-store and allows other cache modes', () => {
    const ok = new Response('ok')
    expect(canReuseDataResponse(ok)).toBe(true)
    expect(canReuseDataResponse(ok, { cache: 'default' })).toBe(true)
    expect(canReuseDataResponse(ok, { cache: 'force-cache' })).toBe(true)
    expect(canReuseDataResponse(ok, { cache: 'no-store' })).toBe(false)
  })

  it('rejects no-store and no-cache directives in response or request Cache-Control headers', () => {
    for (const cc of [
      'no-store',
      'no-cache',
      'NO-STORE',
      'public, no-cache',
      'private, no-cache="Set-Cookie"',
      'max-age=60, no-store, must-revalidate',
    ]) {
      expect(canReuseDataResponse(new Response('x', { headers: { 'Cache-Control': cc } }))).toBe(false)
      expect(canReuseDataResponse(new Response('x'), { headers: { 'Cache-Control': cc } })).toBe(false)
    }

    // Non-matching directives and substrings containing no-cache/no-store are allowed
    expect(canReuseDataResponse(new Response('x', { headers: { 'Cache-Control': 'public, max-age=3600' } }))).toBe(true)
    expect(canReuseDataResponse(new Response('x', { headers: { 'Cache-Control': 'my-no-cache, no-store-ext' } }))).toBe(true)
  })

  it('enforces Vary header matching across Headers, plain objects, and tuple arrays', () => {
    expect(canReuseDataResponse(new Response('x', { headers: { Vary: '*' } }))).toBe(false)
    expect(canReuseDataResponse(new Response('x', { headers: { Vary: 'Accept, *' } }), {
      headers: { Accept: 'application/json' },
    })).toBe(false)

    const varyRes = new Response('x', { headers: { Vary: 'Accept-Language, X-Tenant' } })
    expect(canReuseDataResponse(varyRes)).toBe(false)
    expect(canReuseDataResponse(varyRes, { headers: { 'Accept-Language': 'en' } })).toBe(false)
    expect(canReuseDataResponse(varyRes, { headers: { 'accept-language': 'en', 'x-tenant': 'acme' } })).toBe(true)
    expect(canReuseDataResponse(varyRes, { headers: new Headers([['Accept-Language', 'en'], ['X-Tenant', 'acme']]) })).toBe(true)
    expect(canReuseDataResponse(varyRes, { headers: [['Accept-Language', 'en'], ['X-Tenant', 'acme']] })).toBe(true)

    // Empty / trailing comma Vary tokens are ignored
    expect(canReuseDataResponse(new Response('x', { headers: { Vary: 'Accept, , ' } }), {
      headers: { Accept: 'text/html' },
    })).toBe(true)
  })
})

describe('fragment-protocol edge cases', () => {
  it('exports exact header constants and validates fragment key boundaries', () => {
    expect(deferredFragmentHeader).toBe('X-STX-Deferred-Fragment')
    expect(deferredDocumentHeader).toBe('X-STX-Deferred-Document')

    // Valid keys: 1 to 64 chars, lowercase start, lowercase/digits/hyphens
    expect(deferredFragmentKey.test('a')).toBe(true)
    expect(deferredFragmentKey.test('a0-b9-z')).toBe(true)
    expect(deferredFragmentKey.test(`a${'b'.repeat(63)}`)).toBe(true)

    // Invalid keys: empty, 65 chars, leading digit/hyphen, uppercase, underscore, whitespace, unicode
    expect(deferredFragmentKey.test('')).toBe(false)
    expect(deferredFragmentKey.test(`a${'b'.repeat(64)}`)).toBe(false)
    expect(deferredFragmentKey.test('1abc')).toBe(false)
    expect(deferredFragmentKey.test('-abc')).toBe(false)
    expect(deferredFragmentKey.test('Abc')).toBe(false)
    expect(deferredFragmentKey.test('a_b')).toBe(false)
    expect(deferredFragmentKey.test('a b')).toBe(false)
    expect(deferredFragmentKey.test('a\n')).toBe(false)
    expect(deferredFragmentKey.test('café')).toBe(false)
  })
})

describe('request-abort edge cases', () => {
  it('forwards upstream abort reason to controller and invokes onAbort exactly once', () => {
    const controller = new AbortController()
    const upstream = new AbortController()
    let calls = 0

    linkRequestAbort(controller, upstream.signal, () => {
      calls++
    })

    const reason = new Error('client disconnected')
    upstream.abort(reason)
    expect(controller.signal.aborted).toBe(true)
    expect(controller.signal.reason).toBe(reason)
    expect(calls).toBe(1)
  })

  it('cleans up upstream listener when controller aborts first', () => {
    const controller = new AbortController()
    const upstream = new AbortController()
    let calls = 0

    linkRequestAbort(controller, upstream.signal, () => {
      calls++
    })

    controller.abort('local timeout')
    upstream.abort('later upstream')
    expect(calls).toBe(1)
    expect(controller.signal.reason).toBe('local timeout')
  })

  it('handles null controller, null/undefined upstream, and both null', () => {
    const upstream = new AbortController()
    let calls = 0
    linkRequestAbort(null, upstream.signal, () => {
      calls++
    })
    upstream.abort()
    expect(calls).toBe(1)

    const controller = new AbortController()
    let calls2 = 0
    linkRequestAbort(controller, undefined, () => {
      calls2++
    })
    controller.abort()
    expect(calls2).toBe(1)

    let calls3 = 0
    const unlinkBothNull = linkRequestAbort(null, null, () => {
      calls3++
    })
    unlinkBothNull()
    expect(calls3).toBe(0)
  })

  it('handles already-aborted controller or already-aborted upstream synchronously', () => {
    const abortedController = new AbortController()
    abortedController.abort('pre-aborted')
    let calls1 = 0
    linkRequestAbort(abortedController, undefined, () => {
      calls1++
    })
    expect(calls1).toBe(1)

    const freshController = new AbortController()
    const abortedUpstream = new AbortController()
    abortedUpstream.abort('upstream-done')
    let calls2 = 0
    linkRequestAbort(freshController, abortedUpstream.signal, () => {
      calls2++
    })
    expect(freshController.signal.aborted).toBe(true)
    expect(freshController.signal.reason).toBe('upstream-done')
    expect(calls2).toBe(1)

    let calls3 = 0
    linkRequestAbort(null, abortedUpstream.signal, () => {
      calls3++
    })
    expect(calls3).toBe(1)
  })

  it('prevents forwarding and callback after unlink(), and unlink() is idempotent', () => {
    const controller = new AbortController()
    const upstream = new AbortController()
    let calls = 0

    const unlink = linkRequestAbort(controller, upstream.signal, () => {
      calls++
    })
    unlink()
    unlink()

    upstream.abort('ignored')
    controller.abort('also ignored')
    expect(calls).toBe(0)
  })
})

describe('request-fragment-store edge cases', () => {
  const realDateNow = Date.now

  afterEach(() => {
    Date.now = realDateNow
  })

  it('stores and serves deferred fragments with private, no-store caching', async () => {
    const store = createRequestFragmentStore('stx_csrf')
    const url = new URL('https://example.test/dashboard?tab=1')
    const initialReq = new Request(url, {
      headers: { Cookie: 'session=abc; stx_csrf=tok1', Authorization: 'Bearer xyz' },
    })

    const docId = store.remember(initialReq, url, new Map([['feed', '<p>Loaded 🎉</p>']]))
    expect(docId).toBeDefined()

    // CSRF cookie can change or appear without breaking scope
    const followUp = new Request(url, {
      headers: {
        Cookie: 'stx_csrf=tok2; session=abc',
        Authorization: 'Bearer xyz',
        [deferredDocumentHeader]: docId!,
        [deferredFragmentHeader]: 'feed',
      },
    })
    const res = store.respond(followUp, url)
    expect(res).toBeDefined()
    expect(res!.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await res!.json()).toEqual({ html: '<p>Loaded 🎉</p>' })
  })

  it('rejects empty fragments, oversized payloads, non-GET methods, missing headers, and scope mismatches', () => {
    const store = createRequestFragmentStore('csrf')
    const url = new URL('https://example.test/items')
    const req = new Request(url, { headers: { Cookie: 'sid=1; csrf_other=keep' } })

    // Empty or zero-byte fragments
    expect(store.remember(req, url, new Map())).toBeUndefined()
    expect(store.remember(req, url, new Map([['a', '']]))).toBeUndefined()

    // Exceeding 16MB capacity (16 * 1024 * 1024 bytes = 8_388_608 UTF-16 chars)
    expect(store.remember(req, url, new Map([['big', 'a'.repeat(8_388_609)]]))).toBeUndefined()

    const id = store.remember(req, url, new Map([['frag', '<b>ok</b>']]))!
    expect(id).toBeDefined()

    // Non-GET
    expect(store.respond(new Request(url, {
      method: 'POST',
      headers: { Cookie: 'sid=1; csrf_other=keep', [deferredDocumentHeader]: id, [deferredFragmentHeader]: 'frag' },
    }), url)).toBeUndefined()

    // Missing headers or unknown key/id
    expect(store.respond(new Request(url, { headers: { [deferredDocumentHeader]: id } }), url)).toBeUndefined()
    expect(store.respond(new Request(url, { headers: { [deferredFragmentHeader]: 'frag' } }), url)).toBeUndefined()
    expect(store.respond(new Request(url, {
      headers: { Cookie: 'sid=1; csrf_other=keep', [deferredDocumentHeader]: 'missing', [deferredFragmentHeader]: 'frag' },
    }), url)).toBeUndefined()
    expect(store.respond(new Request(url, {
      headers: { Cookie: 'sid=1; csrf_other=keep', [deferredDocumentHeader]: id, [deferredFragmentHeader]: 'nope' },
    }), url)).toBeUndefined()

    // Scope mismatches: different URL, different Authorization, changed non-CSRF cookie
    expect(store.respond(new Request(url, {
      headers: { Cookie: 'sid=1; csrf_other=keep', [deferredDocumentHeader]: id, [deferredFragmentHeader]: 'frag' },
    }), new URL('https://example.test/other'))).toBeUndefined()

    expect(store.respond(new Request(url, {
      headers: { Cookie: 'sid=1; csrf_other=keep', Authorization: 'Bearer new', [deferredDocumentHeader]: id, [deferredFragmentHeader]: 'frag' },
    }), url)).toBeUndefined()

    // `csrf_other=` must NOT be treated as `csrf=`
    expect(store.respond(new Request(url, {
      headers: { Cookie: 'sid=1; csrf_other=changed', [deferredDocumentHeader]: id, [deferredFragmentHeader]: 'frag' },
    }), url)).toBeUndefined()
  })

  it('expires entries after 5 minutes, enforces 128-document cap, and clears cleanly', () => {
    let now = 1_000_000
    Date.now = () => now

    const store = createRequestFragmentStore('csrf')
    const url = new URL('https://example.test/page')
    const req = new Request(url)

    const expId = store.remember(req, url, new Map([['k', '<p>temp</p>']]))!
    // Still valid just before 5 min
    now += 5 * 60_000 - 1
    expect(store.respond(new Request(url, {
      headers: { [deferredDocumentHeader]: expId, [deferredFragmentHeader]: 'k' },
    }), url)).toBeDefined()

    // Expired at exactly 5 min
    now += 1
    expect(store.respond(new Request(url, {
      headers: { [deferredDocumentHeader]: expId, [deferredFragmentHeader]: 'k' },
    }), url)).toBeUndefined()

    // Fill past maxDocuments (128) -> oldest is evicted
    const ids: string[] = []
    for (let i = 0; i < 130; i++) {
      ids.push(store.remember(req, url, new Map([['k', `<p>${i}</p>`]]))!)
    }
    expect(store.respond(new Request(url, {
      headers: { [deferredDocumentHeader]: ids[0]!, [deferredFragmentHeader]: 'k' },
    }), url)).toBeUndefined()
    expect(store.respond(new Request(url, {
      headers: { [deferredDocumentHeader]: ids[129]!, [deferredFragmentHeader]: 'k' },
    }), url)).toBeDefined()

    // Clear resets everything
    store.clear()
    expect(store.respond(new Request(url, {
      headers: { [deferredDocumentHeader]: ids[129]!, [deferredFragmentHeader]: 'k' },
    }), url)).toBeUndefined()
  })
})

describe('public-env edge cases', () => {
  const addedKeys: string[] = []

  function setEnv(key: string, value: string): void {
    addedKeys.push(key)
    process.env[key] = value
  }

  afterEach(() => {
    while (addedKeys.length > 0) {
      delete process.env[addedKeys.pop()!]
    }
  })

  it('exposes only matching prefixed vars and JSON-stringifies special characters in define map', () => {
    setEnv('STX_PUBLIC_TEST_URL', 'https://api.example.com?a=1&b=2')
    setEnv('STX_PUBLIC_TEST_EMPTY', '')
    setEnv('STX_PUBLIC_TEST_SPECIAL', 'quote"line\nemoji🚀\\slash')
    setEnv('STX_PRIVATE_SECRET_TEST', 'do-not-leak')
    setEnv('stx_public_lowercase_test', 'case-sensitive')

    const raw = getPublicEnv('STX_PUBLIC_TEST_')
    expect(raw).toEqual({
      STX_PUBLIC_TEST_URL: 'https://api.example.com?a=1&b=2',
      STX_PUBLIC_TEST_EMPTY: '',
      STX_PUBLIC_TEST_SPECIAL: 'quote"line\nemoji🚀\\slash',
    })

    const define = getPublicEnvDefine('STX_PUBLIC_TEST_')
    expect(define['import.meta.env.STX_PUBLIC_TEST_URL']).toBe(JSON.stringify('https://api.example.com?a=1&b=2'))
    expect(define['import.meta.env.STX_PUBLIC_TEST_EMPTY']).toBe('""')
    expect(define['import.meta.env.STX_PUBLIC_TEST_SPECIAL']).toBe(JSON.stringify('quote"line\nemoji🚀\\slash'))
    expect(define['import.meta.env.STX_PRIVATE_SECRET_TEST']).toBeUndefined()
    expect(JSON.parse(define['import.meta.env']!)).toEqual(raw)
  })

  it('returns empty env object when no variables match a custom prefix', () => {
    const prefix = 'NONEXISTENT_STX_TEST_PREFIX_99999_'
    expect(getPublicEnv(prefix)).toEqual({})
    expect(getPublicEnvDefine(prefix)).toEqual({ 'import.meta.env': '{}' })
  })
})

describe('public-asset-fingerprints edge cases', () => {
  const tempDirs: string[] = []

  function makeTempDir(prefix = 'stx-fp-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('rewrites local assets across img, srcset, script, audio, video, and eligible link elements while skipping ineligible ones', async () => {
    const dir = makeTempDir()
    const outsideDir = makeTempDir('stx-fp-outside-')
    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)')
    fs.writeFileSync(path.join(dir, 'style.css'), 'body{color:red}')
    fs.writeFileSync(path.join(dir, 'hero.png'), Buffer.from([137, 80, 78, 71]))
    fs.writeFileSync(path.join(dir, 'hero2x.png'), Buffer.from([137, 80, 78, 72]))
    fs.writeFileSync(path.join(dir, 'poster.webp'), Buffer.from('RIFF'))
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'plain text')
    fs.writeFileSync(path.join(dir, 'app.12345678.js'), 'already hashed')
    fs.writeFileSync(path.join(outsideDir, 'escape.js'), 'secret')
    fs.symlinkSync(path.join(outsideDir, 'escape.js'), path.join(dir, 'escape.js'))

    const published: string[] = []
    const fp = createPublicAssetFingerprinter(
      [
        { directory: path.join(dir, 'does-not-exist') },
        { directory: dir },
      ],
      pathname => published.push(pathname),
    )

    const html = [
      '<link rel="stylesheet" href="/style.css">',
      '<link rel="canonical" href="/style.css">',
      '<link rel="preload" as="image" href="/hero.png" imagesrcset="data:image/png;base64,AAA,BBB 1x, /hero2x.png 2x">',
      '<link rel="preload" as="font" href="/style.css">',
      '<script src="/app.js"></script>',
      '<script src="/app.js" data-stx-no-fingerprint></script>',
      '<script src="/app.js?v=1"></script>',
      '<script src="/app.12345678.js"></script>',
      '<script src="/escape.js"></script>',
      '<script src="https://cdn.example.com/app.js"></script>',
      '<script src="//cdn.example.com/app.js"></script>',
      '<script src="/_stx/app.js"></script>',
      '<script src="/%2e%2e/app.js"></script>',
      '<script src="/%E0%A4%A.js"></script>',
      '<img src="/hero.png" srcset="/hero.png, /hero2x.png 2x">',
      '<video poster="/poster.webp" src="/notes.txt"></video>',
    ].join('\n')

    const res = fp.rewrite(new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(html.length),
        ETag: '"v1"',
      },
    }))
    expect(res.headers.get('Content-Length')).toBeNull()
    expect(res.headers.get('ETag')).toBeNull()

    const out = await res.text()
    expect(out).toMatch(/rel="stylesheet" href="\/style\.stx-[a-f0-9]{16}\.css"/)
    expect(out).toContain('rel="canonical" href="/style.css"')
    expect(out).toContain('rel="preload" as="font" href="/style.css"')
    expect(out).toContain('data:image/png;base64,AAA,BBB 1x')
    expect(out).toMatch(/\/hero2x\.stx-[a-f0-9]{16}\.png 2x/)
    expect(out).toMatch(/<script src="\/app\.stx-[a-f0-9]{16}\.js"><\/script>/)
    expect(out).toContain('<script src="/app.js" data-stx-no-fingerprint></script>')
    expect(out).toContain('<script src="/app.js?v=1"></script>')
    expect(out).toContain('<script src="/app.12345678.js"></script>')
    expect(out).toContain('<script src="/escape.js"></script>')
    expect(out).toContain('<script src="https://cdn.example.com/app.js"></script>')
    expect(out).toContain('<script src="//cdn.example.com/app.js"></script>')
    expect(out).toContain('<script src="/_stx/app.js"></script>')
    expect(out).toContain('<script src="/%2e%2e/app.js"></script>')
    expect(out).toContain('<script src="/%E0%A4%A.js"></script>')
    expect(out).toMatch(/poster="\/poster\.stx-[a-f0-9]{16}\.webp"/)
    expect(out).toContain('src="/notes.txt"')

    // Caching avoids re-publishing unchanged files on second rewrite
    const countAfterFirst = published.length
    expect(countAfterFirst).toBe(5)
    await fp.rewrite(new Response('<script src="/app.js"></script>', { headers: { 'Content-Type': 'text/html' } })).text()
    expect(published.length).toBe(countAfterFirst)

    // Respond serves fingerprinted asset with immutable cache header and supports HEAD
    const hashedApp = out.match(/\/app\.stx-[a-f0-9]{16}\.js/)![0]
    const served = await fp.respond(hashedApp, false)!
    expect(served.status).toBe(200)
    expect(served.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
    expect(await served.text()).toBe('console.log(1)')

    const headRes = await fp.respond(hashedApp, true)!
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Content-Length')).toBe(String('console.log(1)'.length))
    expect(await headRes.text()).toBe('')

    // Modifying the underlying file makes the old hash return 404 no-store
    fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(2)')
    const staleRes = await fp.respond(hashedApp, false)!
    expect(staleRes.status).toBe(404)
    expect(staleRes.headers.get('Cache-Control')).toBe('no-store')

    // Non-fingerprinted or unsafe paths return undefined from respond
    expect(fp.respond('/app.js', false)).toBeUndefined()
    expect(fp.respond('/../app.stx-0123456789abcdef.js', false)).toBeUndefined()
    expect(fp.respond('/missing.stx-0123456789abcdef.txt', false)).toBeUndefined()
  })

  it('passes through 206, non-HTML, Content-Encoding, null-body, and already-used responses', async () => {
    const dir = makeTempDir()
    const fp = createPublicAssetFingerprinter([{ directory: dir }])

    const partial = new Response('part', { status: 206, headers: { 'Content-Type': 'text/html' } })
    expect(fp.rewrite(partial)).toBe(partial)

    const json = new Response('{}', { headers: { 'Content-Type': 'application/json' } })
    expect(fp.rewrite(json)).toBe(json)

    const encoded = new Response('gz', { headers: { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' } })
    expect(fp.rewrite(encoded)).toBe(encoded)

    const empty = new Response(null, { headers: { 'Content-Type': 'text/html' } })
    expect(fp.rewrite(empty)).toBe(empty)

    const used = new Response('<p>hi</p>', { headers: { 'Content-Type': 'text/html' } })
    await used.text()
    expect(fp.rewrite(used)).toBe(used)
  })

  it('versions the assets of an error page and keeps its status', async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, 'style.css'), 'body{}')
    const fp = createPublicAssetFingerprinter([{ directory: dir }])
    for (const status of [404, 500]) {
      const page = fp.rewrite(new Response('<link rel="stylesheet" href="/style.css">', { status, headers: { 'Content-Type': 'text/html' } }))
      expect(page.status).toBe(status)
      expect(await page.text()).toMatch(/href="\/style\.stx-[a-f0-9]{16}\.css"/)
    }
  })

  it('fingerprints the social image a page names by its own full address', async () => {
    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, 'og-image.png'), Buffer.from([137, 80, 78, 71]))
    const fp = createPublicAssetFingerprinter([{ directory: dir }])
    const page = (html: string, host?: string) =>
      fp.rewrite(new Response(html, { headers: { 'Content-Type': 'text/html' } }), host).text()

    // A link preview is cached under the URL the tag gave, and the tag has to
    // carry a full address, so the same name hid a redesigned image.
    const html = [
      '<meta property="og:image" content="https://example.com/og-image.png">',
      '<meta name="twitter:image" content="https://EXAMPLE.com/og-image.png">',
      '<meta property="og:image:secure_url" content="/og-image.png">',
    ].join('')
    const out = await page(html, 'example.com')
    expect(out.match(/https:\/\/example\.com\/og-image\.stx-[a-f0-9]{16}\.png/gi)).toHaveLength(2)
    expect(out).toMatch(/content="\/og-image\.stx-[a-f0-9]{16}\.png"/)

    // A forwarded host may carry a port; the page's own address need not.
    expect(await page('<meta property="og:image" content="https://example.com/og-image.png">', 'example.com:8443'))
      .toMatch(/og-image\.stx-[a-f0-9]{16}\.png/)

    // Another site's image is theirs, whatever file of ours shares its path,
    // and without a host no full address can be known to be this site's.
    const untouched = [
      '<meta property="og:image" content="https://cdn.example.net/og-image.png">',
      '<meta property="og:image" content="https://user@example.com/og-image.png">',
      '<meta property="og:image" content="https://example.com/og-image.png?v=2">',
      '<meta property="og:image" content="https://example.com/missing.png">',
      '<meta property="og:image" content="https://example.com">',
      '<meta property="og:image" content="//example.com/og-image.png">',
      '<meta property="og:image" data-stx-no-fingerprint content="/og-image.png">',
      '<meta property="og:url" content="https://example.com/og-image.png">',
      '<meta name="description" content="/og-image.png">',
    ].join('')
    expect(await page(untouched, 'example.com')).toBe(untouched)
    const absolute = '<meta property="og:image" content="https://example.com/og-image.png">'
    expect(await page(absolute)).toBe(absolute)

    // The name it was given is one the server answers.
    const versioned = out.match(/\/og-image\.stx-[a-f0-9]{16}\.png/)![0]
    const served = await fp.respond(versioned, false)
    expect(served?.status).toBe(200)
    expect(served?.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable')
  })

  it('supports custom root prefixes and fingerprintBuiltPages writes fingerprinted copies on disk', async () => {
    const dir = makeTempDir()
    fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'assets/main.css'), 'h1{margin:0}')
    const page1 = path.join(dir, 'index.html')
    const page2 = path.join(dir, 'plain.html')
    fs.writeFileSync(page1, '<link rel="stylesheet" href="/assets/main.css">')
    fs.writeFileSync(page2, '<p>No assets</p>')

    await fingerprintBuiltPages(dir, [page1, page2])

    const rewritten = fs.readFileSync(page1, 'utf8')
    const match = rewritten.match(/\/assets\/main\.stx-([a-f0-9]{16})\.css/)
    expect(match).not.toBeNull()
    const fingerprintedFile = path.join(dir, 'assets', `main.stx-${match![1]}.css`)
    expect(fs.existsSync(fingerprintedFile)).toBe(true)
    expect(fs.readFileSync(fingerprintedFile, 'utf8')).toBe('h1{margin:0}')
    expect(fs.readFileSync(page2, 'utf8')).toBe('<p>No assets</p>')
  })
})

describe('engine-fingerprint edge cases', () => {
  it('returns a stable, memoized version+source fingerprint when running from TypeScript source', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dir, '../../package.json'), 'utf8'),
    ) as { version: string }

    const first = cacheEngineFingerprint()
    const second = cacheEngineFingerprint()
    expect(first).toBe(second)
    expect(first.startsWith(`${pkg.version}+src.`)).toBe(true)
    expect(first).toMatch(/^\d+\.\d+\.\d+.*\+src\.\d+$/)
  })
})

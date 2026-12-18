import { describe, expect, test } from 'bun:test'
import { compactSvgMarkup } from '../../stx/src/build-optimizer'
import {
  anonymousPublicCacheControl,
  boundedCache,
  computeWeakEtag,
  dedupeRouterConfigScript,
  expandLocalePrewarmPaths,
  extractSitemapPaths,
  ifNoneMatchMatches,
  resolveHtmlCorsHeaders,
  stxDynamicRouteToRegex,
} from '../src/serve'

/**
 * The cache behind the generated Css CSS.
 *
 * It is keyed by the *rendered page's* class set, not by the template's - a
 * page carrying `search-state-open` and one carrying `search-state-closed` are
 * two entries. On a public site being walked by a crawler that is effectively
 * an unlimited number of keys, each holding a stylesheet, and the map that
 * held them only ever grew: one deployed server went from 230MB to 2.1GB in an
 * hour of ordinary traffic and was throttled by the kernel into answering
 * nothing while still reporting itself healthy.
 *
 * So what is pinned here is that it forgets, and that it forgets the right
 * one: an LRU that evicts something still in use is a cache that costs memory
 * and never hits.
 */
describe('a cache that forgets', () => {
  test('keeps what it is given, up to its limit', () => {
    const cache = boundedCache<string>(3)

    for (const key of ['a', 'b', 'c'])
      cache.remember(key, `css:${key}`)

    expect(cache.size).toBe(3)
    expect(cache.read('a')).toBe('css:a')
  })

  test('evicts the coldest entry rather than growing', () => {
    const cache = boundedCache<string>(3)

    for (const key of ['a', 'b', 'c', 'd'])
      cache.remember(key, `css:${key}`)

    expect(cache.size).toBe(3)
    expect(cache.read('a')).toBeUndefined()
    expect(cache.read('d')).toBe('css:d')
  })

  test('a read is what keeps an entry warm', () => {
    // The difference between an LRU and a queue, and the difference between a
    // cache that hits on a busy site and one that does not: the page rendered
    // on every request must not be evicted by the long tail behind it.
    const cache = boundedCache<string>(3)

    for (const key of ['a', 'b', 'c'])
      cache.remember(key, `css:${key}`)

    expect(cache.read('a')).toBe('css:a')
    cache.remember('d', 'css:d')

    expect(cache.read('a')).toBe('css:a')
    expect(cache.read('b')).toBeUndefined()
  })

  test('holds no more than it was asked to, however much is written', () => {
    const cache = boundedCache<string>(50)

    for (let i = 0; i < 5000; i++)
      cache.remember(`class-set-${i}`, 'x'.repeat(64))

    expect(cache.size).toBe(50)
  })

  test('a nonsense limit still holds something', () => {
    // Zero would evict what was just written, so every read misses and the
    // cache costs memory and time to hold nothing.
    const cache = boundedCache<string>(0)

    cache.remember('a', 'css:a')

    expect(cache.read('a')).toBe('css:a')
  })

  test('and it can still be emptied, which is what the watcher does', () => {
    const cache = boundedCache<string>(10)

    cache.remember('a', 'css:a')
    cache.clear()

    expect(cache.size).toBe(0)
    expect(cache.read('a')).toBeUndefined()
  })

  test('evicts coldest entries when maxBytes ceiling is exceeded', () => {
    const cache = boundedCache<string>(100, {
      maxBytes: 250,
      sizeOf: s => s.length,
    })

    cache.remember('a', 'x'.repeat(100))
    cache.remember('b', 'y'.repeat(100))
    expect(cache.size).toBe(2)
    expect(cache.bytes).toBe(200)

    // Reading 'a' keeps it warmer than 'b'.
    expect(cache.read('a')).toBe('x'.repeat(100))
    cache.remember('c', 'z'.repeat(100))

    expect(cache.size).toBe(2)
    expect(cache.bytes).toBe(200)
    expect(cache.read('b')).toBeUndefined()
    expect(cache.read('a')).toBe('x'.repeat(100))
    expect(cache.read('c')).toBe('z'.repeat(100))
  })
})

describe('dynamic route regex for i18n link localization', () => {
  test('matches single-segment and catch-all dynamic view patterns', () => {
    const single = stxDynamicRouteToRegex('features/[slug]')
    expect(single?.test('/features/automated-herding')).toBe(true)
    expect(single?.test('/features/a/b')).toBe(false)
    expect(single?.test('/features')).toBe(false)

    const nested = stxDynamicRouteToRegex('playground/herding/[scenario]')
    expect(nested?.test('/playground/herding/rolling-ridge-chain')).toBe(true)
    expect(nested?.test('/playground/herding')).toBe(false)

    const catchAll = stxDynamicRouteToRegex('docs/[...path]')
    expect(catchAll?.test('/docs/guide/getting-started')).toBe(true)
    expect(stxDynamicRouteToRegex('about')).toBeNull()
  })
})

describe('SVG markup compaction and multi-locale sitemap prewarming', () => {
  test('compactSvgMarkup trims comments and inter-tag whitespace while keeping text nodes intact', () => {
    const input = `<div class="wrap"><svg viewBox="0 0 100 100">
      <!-- decorative grid -->
      <rect   x="0"   y="0" width="100" height="100" />
      <text x="10" y="20">Keep   spaced   label</text>
    </svg></div>`
    const out = compactSvgMarkup(input)
    expect(out).not.toContain('decorative grid')
    expect(out).toContain('<rect x="0" y="0" width="100" height="100"/><text x="10" y="20">Keep   spaced   label</text></svg>')
  })

  test('extractSitemapPaths distinguishes sitemapindex child sitemaps from urlset paths', () => {
    const indexXml = `<sitemapindex><sitemap><loc>https://openfarm.ing/sitemap-de.xml</loc></sitemap></sitemapindex>`
    const idx = extractSitemapPaths(indexXml)
    expect(idx.childSitemaps).toEqual(['/sitemap-de.xml'])
    expect(idx.paths).toEqual([])

    const urlsetXml = `<urlset><url><loc>https://openfarm.ing/playground/herding/rotation</loc></url></urlset>`
    const urls = extractSitemapPaths(urlsetXml)
    expect(urls.paths).toEqual(['/playground/herding/rotation'])
    expect(urls.childSitemaps).toEqual([])
  })

  test('expandLocalePrewarmPaths expands routes across configured non-default locales', () => {
    const expanded = expandLocalePrewarmPaths(['/', '/playground/herding'], ['en', 'de', 'nl'], 'en')
    expect(expanded).toEqual([
      '/',
      '/de',
      '/nl',
      '/playground/herding',
      '/de/playground/herding',
      '/nl/playground/herding',
    ])
  })

  test('dedupeRouterConfigScript replaces existing or duplicate semicolon-terminated router configs with a single block', () => {
    const dup = '<html><body><script>window.__stxRouterConfig={"container":"main"};</script><script>window.__stxRouterConfig={"container":"main","interceptAllLinks":true};</script></body></html>'
    const canonical = '<script>window.__stxRouterConfig={"container":"main","interceptAllLinks":true};</script>\n'
    const out = dedupeRouterConfigScript(dup, canonical)
    expect((out.match(/window\.__stxRouterConfig=/g) ?? []).length).toBe(1)
    expect(out).toContain(canonical)
  })

  test('anonymousPublicCacheControl caches anonymous requests publicly and forces private no-store on session cookies', () => {
    const anon = new Request('https://openfarm.ing/')
    expect(anonymousPublicCacheControl(anon)).toContain('s-maxage=86400')

    const authed = new Request('https://openfarm.ing/', { headers: { cookie: 'theme=dark; stacks_session=abc123' } })
    expect(anonymousPublicCacheControl(authed)).toBe('private, no-store')
  })

  test('computeWeakEtag and ifNoneMatchMatches implement RFC 9110 weak ETag matching', () => {
    const html = '<!doctype html><html><body><h1>Open Farming</h1></body></html>'
    const etag = computeWeakEtag(html)
    expect(etag.startsWith('W/"')).toBe(true)
    expect(computeWeakEtag(html)).toBe(etag)
    expect(computeWeakEtag(`${html} `)).not.toBe(etag)

    expect(ifNoneMatchMatches(etag, etag)).toBe(true)
    expect(ifNoneMatchMatches(etag.replace(/^W\//, ''), etag)).toBe(true)
    expect(ifNoneMatchMatches(`W/"other", ${etag}`, etag)).toBe(true)
    expect(ifNoneMatchMatches('*', etag)).toBe(true)
    expect(ifNoneMatchMatches('W/"different"', etag)).toBe(false)
    expect(ifNoneMatchMatches(null, etag)).toBe(false)
  })

  test('resolveHtmlCorsHeaders omits wildcard CORS on production HTML by default and allows explicit override', () => {
    const defaults = { 'Access-Control-Allow-Origin': '*' }
    expect(resolveHtmlCorsHeaders(undefined, true, defaults)).toEqual({})
    expect(resolveHtmlCorsHeaders(undefined, false, defaults)).toEqual(defaults)
    expect(resolveHtmlCorsHeaders(true, true, defaults)).toEqual(defaults)
    expect(resolveHtmlCorsHeaders(false, false, defaults)).toEqual({})
    expect(resolveHtmlCorsHeaders({ 'Access-Control-Allow-Origin': 'https://openfarm.ing' }, true, defaults)).toEqual({
      'Access-Control-Allow-Origin': 'https://openfarm.ing',
    })
  })
})

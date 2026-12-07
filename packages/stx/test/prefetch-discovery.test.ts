import { describe, expect, it } from 'bun:test'
import { pageHeadFragment } from '../src/page-head'
import { discoverPrefetchEndpoints, injectPrefetchEndpoints } from '../src/prefetch-discovery'

describe('smart automatic data prefetch discovery', () => {
  it('discovers GET and static-body POST endpoints in x-data init() and page scripts in order', () => {
    const html = `
      <html>
        <head><title>Apps</title></head>
        <body>
          <div x-data="{
            init() {
              fetch('/api/system-disk-info', { method: 'POST' })
              fetch('/api/installed-apps', { method: 'POST', body: JSON.stringify({}) })
              fetch('/api/installed-apps', { method: 'POST', body: JSON.stringify({ sizes: true }) })
            }
          }"></div>
          <script data-stx-scoped>
            const summary = useFetch('/api/updates-summary')
            const list = useQuery('/api/orphaned-data')
            function doClean(path) {
              return fetch('/api/clean-targets', { method: 'POST', body: JSON.stringify({ path }) })
            }
            async function doToggle(id) {
              return fetch('/api/startup-items', { method: 'POST', body: JSON.stringify({ id }) })
            }
          </script>
        </body>
      </html>
    `

    expect(discoverPrefetchEndpoints(html)).toEqual([
      { url: '/api/system-disk-info', method: 'POST' },
      { url: '/api/installed-apps', method: 'POST', body: {} },
      { url: '/api/installed-apps', method: 'POST', body: { sizes: true } },
      { url: '/api/updates-summary' },
      { url: '/api/orphaned-data' },
    ])
  })

  it('skips external URLs, mutating endpoints, dynamic URLs, immediate:false, and @no-prefetch', () => {
    const html = `
      <html>
        <head></head>
        <body>
          <script>
            fetch('https://api.github.com/repos/stacksjs/stx/releases/latest')
            fetch('//cdn.example.com/api/data')
            fetch('/api/delete-item', { method: 'POST' })
            fetch('/api/kill-process', { method: 'POST' })
            fetch('/api/self-update/check', { method: 'POST' })
            fetch('/api/items/' + id)
            fetch(\`/api/items/\${id}\`)
            useFetch('/api/deferred', { immediate: false })
            // @no-prefetch
            fetch('/api/online-updates', { method: 'POST' })
            fetch('/api/safe-to-clean', { method: 'POST' })
          </script>
        </body>
      </html>
    `

    expect(discoverPrefetchEndpoints(html)).toEqual([
      { url: '/api/safe-to-clean', method: 'POST' },
    ])
  })

  it('respects data-stx-no-prefetch-data opt-out', () => {
    const html = `
      <html data-stx-no-prefetch-data>
        <head></head>
        <body><script>fetch('/api/dashboard-stats')</script></body>
      </html>
    `
    expect(discoverPrefetchEndpoints(html)).toEqual([])
  })

  it('reads declarative link[rel=prefetch][as=fetch] and data-stx-prefetch-data', () => {
    const html = `
      <html>
        <head>
          <link rel="prefetch" as="fetch" href="/api/schedule" data-method="POST" data-body='{"scope":"all"}'>
        </head>
        <body>
          <main data-stx-prefetch-data="/api/cleanup-history, /api/safe-to-clean"></main>
        </body>
      </html>
    `

    expect(discoverPrefetchEndpoints(html)).toEqual([
      { url: '/api/schedule', method: 'POST', body: { scope: 'all' } },
      { url: '/api/cleanup-history' },
      { url: '/api/safe-to-clean' },
    ])
  })

  it('injects <meta name="stx-prefetch-data"> into <head> and forwards it in pageHeadFragment', () => {
    const html = `<html><head><title>Startup</title></head><body><script>fetch('/api/startup-items', { method: 'POST' })</script></body></html>`
    const injected = injectPrefetchEndpoints(html)
    expect(injected).toContain('<meta name="stx-prefetch-data"')
    expect(injected).toContain('/api/startup-items')

    const frag = pageHeadFragment(injected)
    expect(frag).toContain('name="stx-prefetch-data"')
    expect(frag).toContain('/api/startup-items')
  })

  it('does not inject a meta tag when no endpoints are discovered or one already exists', () => {
    const plain = `<html><head><title>Static</title></head><body><p>Hello</p></body></html>`
    expect(injectPrefetchEndpoints(plain)).toBe(plain)

    const manual = `<html><head><meta name="stx-prefetch-data" content="[]"></head><body><script>fetch('/api/stats')</script></body></html>`
    expect(injectPrefetchEndpoints(manual)).toBe(manual)
  })
})

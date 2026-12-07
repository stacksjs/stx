import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { getRouterScript } from '../src/client'

const names = ['window', 'document', 'location', 'history', 'fetch', 'navigator', 'performance', 'CustomEvent', 'Event', 'DOMParser', 'sessionStorage'] as const
const originals = Object.fromEntries(names.map(name => [name, (globalThis as any)[name]]))
afterEach(() => { Object.assign(globalThis, originals) })

function install(html: string, fetchImpl: typeof fetch, config: Record<string, unknown> = {}) {
  const window: any = new Window({ url: 'http://localhost/app' })
  window.document.write(html)
  window.stx = {}
  window.__stxRouterConfig = {
    cache: true,
    prefetch: true,
    prefetchVisible: false,
    progress: false,
    viewTransitions: false,
    revalidate: false,
    keepOpening: false,
    announceRoute: false,
    cssLoadTimeout: 20,
    ...config,
  }

  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: fetchImpl,
    navigator: window.navigator,
    performance: { now: () => Date.now(), mark() {}, measure() {}, getEntriesByName: () => [], getEntriesByType: () => [] },
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    DOMParser: window.DOMParser,
    sessionStorage: window.sessionStorage,
  })

  new Function(getRouterScript())()
  return window as Window & { stxRouter: any }
}

const SHELL = `
  <html>
    <head>
      <meta name="stx-layout" content="layouts/app">
      <meta name="stx-layout-group" content="app">
      <link data-css="generated" rel="stylesheet" href="/_stx/generated.css">
    </head>
    <body>
      <nav>
        <a id="link-dev" href="/app/developer" data-stx-link>Developer</a>
        <a id="link-apps" href="/app/apps" data-stx-link data-stx-prefetch="idle">Apps</a>
      </nav>
      <main>Overview</main>
    </body>
  </html>
`

describe('stx-router smart data prefetch, WebKit fixes, history & lifecycle', () => {
  it('warms discovered route data endpoints sequentially on hover and focusin intent with freshness dedupe', async () => {
    const calls: Array<{ url: string, method: string, body?: string, prefetchHeader?: string | null }> = []
    const window = install(SHELL, async (input, init) => {
      const url = String(input)
      const method = (init?.method || 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? init.body : undefined,
        prefetchHeader: headers.get('X-STX-Prefetch'),
      })
      if (url === '/app/developer') {
        const meta = JSON.stringify([
          { url: '/api/project-artifacts', method: 'POST', body: {} },
          { url: '/api/safe-to-clean' },
        ]).replace(/"/g, '&quot;')
        return new Response(
          `<!--stx-fragment--><template data-stx-page-head="1"><meta name="stx-prefetch-data" content="${meta}"></template>\n<section>Dev</section>`,
          { headers: { 'Content-Type': 'text/html', 'X-STX-Fragment': 'true', 'X-STX-Layout': 'layouts/app', 'X-STX-Layout-Group': 'app' } },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } })
    })

    const link = window.document.getElementById('link-dev')!
    link.dispatchEvent(new window.Event('mouseover', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))

    const apiCalls = calls.filter(c => c.url.startsWith('/api/'))
    expect(apiCalls).toEqual([
      { url: '/api/project-artifacts', method: 'POST', body: '{}', prefetchHeader: '1' },
      { url: '/api/safe-to-clean', method: 'GET', body: undefined, prefetchHeader: '1' },
    ])

    // Second focusin within freshness TTL does not re-warm
    link.dispatchEvent(new window.Event('focusin', { bubbles: true }))
    await new Promise(r => setTimeout(r, 40))
    expect(calls.filter(c => c.url.startsWith('/api/'))).toHaveLength(2)

    // Invalidating allows re-warming on next intent
    window.stxRouter.invalidateData('/app/developer')
    link.dispatchEvent(new window.Event('focusin', { bubbles: true }))
    await new Promise(r => setTimeout(r, 60))
    expect(calls.filter(c => c.url.startsWith('/api/'))).toHaveLength(4)
  })

  it('does not detach/re-append an already-last generated stylesheet in <head> (WebKit no-flash)', async () => {
    const window = install(SHELL, async () => {
      return new Response(
        `<link data-css="generated" rel="stylesheet" href="/_stx/generated.css"><section>Developer</section>`,
        { headers: { 'Content-Type': 'text/html', 'X-STX-Fragment': 'true', 'X-STX-Layout': 'layouts/app', 'X-STX-Layout-Group': 'app' } },
      )
    })

    const existingLink = window.document.querySelector('head link[data-css="generated"]')!
    let appendCount = 0
    const origAppend = window.document.head.appendChild.bind(window.document.head)
    window.document.head.appendChild = ((node: any) => {
      if (node === existingLink) appendCount++
      return origAppend(node)
    }) as any

    await window.stxRouter.navigate('/app/developer')
    await new Promise(r => setTimeout(r, 80))

    expect(window.document.querySelector('main')?.textContent).toContain('Developer')
    expect(appendCount).toBe(0)
  })

  it('omits cursor:progress and progress-bar CSS when progress is false', () => {
    const window = install(SHELL, async () => new Response('<section>ok</section>'), { progress: false })
    const style = window.document.getElementById('stx-r-css')?.textContent || ''
    expect(style).not.toContain('cursor:progress')
    expect(style).not.toContain('#stx-router-progress')
  })

  it('tracks history stack position (canGoBack / canGoForward) and fires onLeave + onSwap lifecycle hooks', async () => {
    const window = install(SHELL, async (input) => {
      const url = String(input)
      return new Response(`<section data-page="${url}">Page ${url}</section>`, {
        headers: { 'Content-Type': 'text/html', 'X-STX-Fragment': 'true', 'X-STX-Layout': 'layouts/app', 'X-STX-Layout-Group': 'app' },
      })
    })

    expect(window.stxRouter.canGoBack()).toBe(false)
    expect(window.stxRouter.canGoForward()).toBe(false)

    const events: string[] = []
    window.stxRouter.onLeave(() => events.push('leave-home'))
    const unsubSwap = window.stxRouter.onSwap((detail: any) => {
      const domText = window.document.querySelector('main')?.textContent || ''
      events.push(`swap:${detail.url}:${domText.includes(detail.url)}`)
    })

    await window.stxRouter.navigate('/app/developer')
    await new Promise(r => setTimeout(r, 60))

    expect(window.stxRouter.canGoBack()).toBe(true)
    expect(window.stxRouter.canGoForward()).toBe(false)
    expect(window.stxRouter.historyState()).toEqual({ index: 1, max: 1, canGoBack: true, canGoForward: false })
    expect(events).toEqual(['leave-home', 'swap:/app/developer:true'])

    // Second navigation does NOT re-run one-shot onLeave
    await window.stxRouter.navigate('/app/apps')
    await new Promise(r => setTimeout(r, 60))
    expect(events.filter(e => e === 'leave-home')).toHaveLength(1)
    expect(window.stxRouter.historyState().index).toBe(2)

    unsubSwap()
  })

  it('warmRoute preloads HTML assets and discovered data for secondary windows', async () => {
    const fetched: string[] = []
    const window = install(SHELL, async (input) => {
      const url = String(input)
      fetched.push(url)
      if (url === '/app/settings') {
        const meta = JSON.stringify([{ url: '/api/user-profile', method: 'POST' }]).replace(/"/g, '&quot;')
        return new Response(
          `<html><head><meta name="stx-prefetch-data" content="${meta}"><link data-css="generated" rel="stylesheet" href="/_stx/settings.css"></head><body>Settings</body></html>`,
          { headers: { 'Content-Type': 'text/html' } },
        )
      }
      return new Response('{}', { headers: { 'Content-Type': 'application/json' } })
    })

    await window.stxRouter.warmRoute('/app/settings')
    expect(fetched).toContain('/app/settings')
    expect(fetched).toContain('/api/user-profile')
  })

  it('caches prefetched JSON responses for one-shot consumption and coalesces in-flight calls', async () => {
    let apiCalls = 0
    let resolveSlow: ((res: Response) => void) | null = null
    const window = install(SHELL, async (input) => {
      const url = String(input)
      if (url === '/api/apps') {
        apiCalls++
        return new Response(JSON.stringify({ apps: ['Safari', 'Xcode'], count: apiCalls }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === '/api/slow') {
        apiCalls++
        return await new Promise<Response>((resolve) => {
          resolveSlow = resolve
        })
      }
      if (url === '/app/apps') {
        const meta = JSON.stringify([{ url: '/api/apps', method: 'GET' }]).replace(/"/g, '&quot;')
        return new Response(`<html><head><meta name="stx-prefetch-data" content="${meta}"></head><body>Apps</body></html>`, {
          headers: { 'Content-Type': 'text/html' },
        })
      }
      return new Response('<html><body>ok</body></html>', { headers: { 'Content-Type': 'text/html' } })
    })

    // 1. Prefetch warms /api/apps and caches the response for one-shot consumption.
    await window.stxRouter.warmRoute('/app/apps')
    expect(apiCalls).toBe(1)

    const hitPromise = window.__stxPrefetchData.take('/api/apps', { method: 'GET' })
    expect(hitPromise).not.toBeNull()
    const hitRes = await hitPromise
    expect(hitRes.ok).toBe(true)
    expect(await hitRes.json()).toEqual({ apps: ['Safari', 'Xcode'], count: 1 })

    // One-shot: second take returns null so manual refreshes hit the network.
    expect(window.__stxPrefetchData.take('/api/apps', { method: 'GET' })).toBeNull()

    // cache: 'no-store' bypasses cached responses even when warmed.
    window.stxRouter.invalidateData()
    await window.stxRouter.warmRoute('/app/apps')
    expect(window.__stxPrefetchData.take('/api/apps', { method: 'GET', cache: 'no-store' })).toBeNull()

    // invalidateData() clears the response store.
    window.stxRouter.invalidateData('/api/apps')
    expect(window.__stxPrefetchData.take('/api/apps', { method: 'GET' })).toBeNull()

    // 2. In-flight coalescing: take() joins an already-running prefetch without a 2nd fetch.
    const slowPrefetch = window.stxRouter.prefetchData({ url: '/api/slow', method: 'GET' })
    const joined = window.__stxPrefetchData.take('/api/slow', { method: 'GET' })
    expect(joined).not.toBeNull()
    expect(apiCalls).toBe(3) // 2x /api/apps + 1x /api/slow (NOT 2x /api/slow)
    resolveSlow!(new Response(JSON.stringify({ slow: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    await slowPrefetch
    const joinedRes = await joined
    expect(await joinedRes.json()).toEqual({ slow: true })
  })

  it('automatically navigates on same-origin craft:window:reopen unless cancelled via stx:window-reopen', async () => {
    const window = install(SHELL, async (input) => {
      const url = String(input)
      return new Response(`<section data-page="${url}">Page ${url}</section>`, {
        headers: { 'Content-Type': 'text/html', 'X-STX-Fragment': 'true', 'X-STX-Layout': 'layouts/app', 'X-STX-Layout-Group': 'app' },
      })
    }, { navDuration: 0 })

    // Cross-origin URLs are safely ignored.
    window.dispatchEvent(new window.CustomEvent('craft:window:reopen', {
      detail: { name: 'dashboard', url: 'https://other.example/app/apps' },
    }))
    await new Promise(r => setTimeout(r, 40))
    expect(window.location.pathname).toBe('/app')

    // Reopening with a new same-origin route navigates automatically.
    const swapped = new Promise<void>(resolve => window.addEventListener('stx:after-swap', () => resolve(), { once: true }))
    window.dispatchEvent(new window.CustomEvent('craft:window:reopen', {
      detail: { name: 'dashboard', url: 'http://localhost/app/apps?filter=unused' },
    }))
    await Promise.race([swapped, new Promise(r => setTimeout(r, 400))])
    expect(window.location.pathname + window.location.search).toBe('/app/apps?filter=unused')

    // A page can cancel automatic navigation by calling preventDefault() on stx:window-reopen.
    let intercepted = ''
    window.addEventListener('stx:window-reopen', (e: any) => {
      intercepted = e.detail?.url || ''
      e.preventDefault()
    })
    window.dispatchEvent(new window.CustomEvent('craft:window:reopen', {
      detail: { name: 'dashboard', url: 'http://localhost/app/developer' },
    }))
    await new Promise(r => setTimeout(r, 80))
    expect(intercepted).toBe('/app/developer')
    expect(window.location.pathname).toBe('/app/apps')
  })
})

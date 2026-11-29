/**
 * The router's half of a native-feeling app, on a page without retained
 * screens (no tab links, no signals runtime): the behaviours every stx page
 * gets.
 *
 *   - the newest navigation wins: one already loading when another starts is
 *     aborted and its answer ignored, where the later one used to be dropped
 *   - a failed load shows a retry in the container instead of a document
 *     load, which offline is the offline page or nothing
 *   - a page served from the router's cache is asked for again behind the
 *     swap, and stx:updated says when it changed
 *   - the offline worker's { type: 'stx:updated' } message is heard as a
 *     window event
 *   - a build skew noticed in the background waits for the page to be hidden
 *   - links are prefetched as they scroll into view, with their stylesheet
 *   - inner scrollers (data-stx-scroll) return to where they were on Back
 *   - data-nav-direction says push, pop or replace while a navigation runs
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { getRouterScript } from '../src/client'

const originalGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  location: globalThis.location,
  history: globalThis.history,
  fetch: globalThis.fetch,
  CustomEvent: globalThis.CustomEvent,
  Event: globalThis.Event,
  MouseEvent: (globalThis as any).MouseEvent,
  DOMParser: globalThis.DOMParser,
}
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')

afterEach(() => {
  Object.assign(globalThis, originalGlobals)
  if (originalNavigator)
    Object.defineProperty(globalThis, 'navigator', originalNavigator)
  if (originalObserver)
    Object.defineProperty(globalThis, 'IntersectionObserver', originalObserver)
  else
    delete (globalThis as any).IntersectionObserver
})

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

function page(main: string, head = ''): string {
  return `<html><head>
    <meta name="stx-build" content="b1">
    <meta name="stx-layout" content="layouts/app.stx">
    <meta name="stx-layout-group" content="app">${head}
  </head><body>
    <nav><a id="to-b" href="/b" data-stx-link>B</a></nav>
    <main>${main}</main>
  </body></html>`
}

type Answer = (path: string) => Promise<Response> | Response

function fragment(body: string, build = 'b1'): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/html',
      'X-STX-Fragment': 'true',
      'X-STX-Layout': 'layouts/app.stx',
      'X-STX-Layout-Group': 'app',
      'X-STX-Build': build,
    },
  })
}

interface Installed {
  window: any
  calls: string[]
  navigations: string[]
  reloads: number
}

/**
 * location is stood in so a document load (href assignment, reload) is
 * recorded rather than performed: very-happy-dom's own is not configurable.
 */
function install(html: string, answer: Answer, config: Record<string, unknown> = {}, globals: Record<string, unknown> = {}): Installed {
  const window: any = new Window({ url: 'http://localhost/' })
  window.document.write(html)
  window.history.pushState(null, '', 'http://localhost/')
  window.__stxRouterConfig = { cache: true, prefetch: false, progress: false, viewTransitions: false, revalidate: false, prefetchVisible: false, ...config }
  const installed: Installed = { window, calls: [], navigations: [], reloads: 0 }

  const real = window.location
  const locationStub: any = {
    get href() { return real.href },
    set href(v: string) { installed.navigations.push(v) },
    reload() { installed.reloads++ },
    assign(v: string) { installed.navigations.push(v) },
    replace(v: string) { installed.navigations.push(v) },
    toString() { return real.href },
  }
  for (const key of ['pathname', 'search', 'hash', 'origin', 'protocol', 'host', 'hostname', 'port'])
    Object.defineProperty(locationStub, key, { get: () => real[key], configurable: true })

  Object.assign(globalThis, {
    window,
    document: window.document,
    location: locationStub,
    history: window.history,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    DOMParser: window.DOMParser,
    fetch: async (url: string, init?: { signal?: AbortSignal }) => {
      const path = String(url)
      installed.calls.push(path)
      const response = await answer(path)
      if (init?.signal?.aborted)
        throw new DOMException('The operation was aborted.', 'AbortError')
      return response
    },
  })
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })

  new Function(getRouterScript())()
  return installed
}

const main = (window: any): string => (window.document.querySelector('main')?.textContent ?? '').trim()

describe('the newest navigation wins', () => {
  it('ignores a slow page once a later navigation has started', async () => {
    const { window, navigations } = install(page('Home'), async (path) => {
      if (path === '/slow')
        await sleep(120)
      return fragment(`<p>${path}</p>`)
    })
    const slow = window.stxRouter.navigate('/slow')
    await sleep(10)
    expect(await window.stxRouter.navigate('/fast')).toBe(true)
    expect(await slow).toBe(false)
    await sleep(150)
    expect(main(window)).toBe('/fast')
    expect(window.location.pathname).toBe('/fast')
    expect(navigations).toEqual([])
  })

  it('does not commit a superseded swap when its fallback fade finishes', async () => {
    const { window } = install(page('Home'), path => fragment(`<h1>${path}</h1>`), { screens: false })
    const outgoing = window.document.querySelector('main')
    const old = window.stxRouter.navigate('/fade')
    for (let i = 0; i < 40 && outgoing.style.opacity !== '0'; i++) await sleep(1)
    expect(outgoing.style.opacity).toBe('0')
    expect(await window.stxRouter.navigate('/instant', { instant: true })).toBe(true)
    await old
    expect(window.location.pathname).toBe('/instant')
    expect(main(window)).toBe('/instant')
  })

  it('lets Back during a load win over the load', async () => {
    const { window } = install(page('Home'), async (path) => {
      if (path === '/slow')
        await sleep(120)
      return fragment(`<p>${path}</p>`)
    })
    await window.stxRouter.navigate('/a')
    const slow = window.stxRouter.navigate('/slow')
    await sleep(10)
    window.history.back()
    await sleep(40)
    expect(await slow).toBe(false)
    await sleep(150)
    expect(window.location.pathname).toBe('/')
    expect(main(window)).toBe('/')
  })

  it('lets Forward during a load win over the load', async () => {
    const { window } = install(page('Home'), async (path) => {
      if (path === '/slow')
        await sleep(120)
      return fragment(`<p>${path}</p>`)
    })
    await window.stxRouter.navigate('/a')
    window.history.back()
    // Back swaps behind the 120ms fallback fade.
    await sleep(250)
    expect(main(window)).toBe('/')
    const slow = window.stxRouter.navigate('/slow')
    await sleep(10)
    window.history.forward()
    await sleep(40)
    expect(await slow).toBe(false)
    await sleep(150)
    expect(window.location.pathname).toBe('/a')
    expect(main(window)).toBe('/a')
  })

  it('draws no retry over the newer page when the superseded load fails late', async () => {
    const errors: unknown[] = []
    const { window, navigations } = install(page('Home'), async (path) => {
      if (path === '/slow') {
        await sleep(120)
        throw new TypeError('Failed to fetch')
      }
      return fragment(`<p>${path}</p>`)
    })
    window.addEventListener('stx:navigate-error', (e: any) => errors.push(e.detail))
    const slow = window.stxRouter.navigate('/slow')
    await sleep(10)
    expect(await window.stxRouter.navigate('/fast')).toBe(true)
    expect(await slow).toBe(false)
    await sleep(50)
    expect(main(window)).toBe('/fast')
    expect(window.document.querySelector('[data-stx-retry]')).toBeNull()
    expect(window.location.pathname).toBe('/fast')
    expect(errors).toEqual([])
    expect(navigations).toEqual([])
  })

  it('leaves the title and the announcement to the page that won', async () => {
    const titled = (path: string, title: string): Response => {
      const response = fragment(`<h1>${title} heading</h1>`)
      response.headers.set('X-STX-Title', encodeURIComponent(title))
      return response
    }
    const { window } = install(page('Home'), async (path) => {
      if (path === '/slow') {
        await sleep(120)
        return titled(path, 'Slow')
      }
      return titled(path, 'Fast')
    })
    const slow = window.stxRouter.navigate('/slow')
    await sleep(10)
    expect(await window.stxRouter.navigate('/fast')).toBe(true)
    expect(await slow).toBe(false)
    await sleep(250)
    expect(window.document.title).toBe('Fast')
    expect(window.document.getElementById('stx-route-announcer')?.textContent).toBe('Fast heading')
    expect(main(window)).toBe('Fast heading')
  })
})

describe('a page that cannot be loaded', () => {
  it('shows a retry in the container and never loads a document', async () => {
    let up = false
    const { window, navigations } = install(page('Home'), async (path) => {
      if (!up)
        throw new TypeError('Failed to fetch')
      return fragment(`<p>${path} again</p>`)
    })
    expect(await window.stxRouter.navigate('/b')).toBe(false)
    expect(navigations).toEqual([])
    expect(window.location.pathname).toBe('/b')
    expect(window.document.querySelector('main [data-stx-retry]')?.getAttribute('data-stx-retry')).toBe('/b')
    expect(main(window)).toContain('Try again')

    up = true
    window.document.querySelector('.stx-retry-button').dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }))
    // The plain container's cross-fade takes 120ms.
    await sleep(200)
    expect(main(window)).toBe('/b again')
    expect(navigations).toEqual([])
  })

  it('says so for a server error too, with the status', async () => {
    const seen: any[] = []
    const { window, navigations } = install(page('Home'), () => new Response('boom', { status: 503 }))
    window.addEventListener('stx:navigate-error', (e: any) => seen.push(e.detail.status))
    await window.stxRouter.navigate('/b')
    expect(seen).toEqual([503])
    expect(navigations).toEqual([])
    expect(window.document.querySelector('main [data-stx-retry]')).not.toBeNull()
  })

  it('shows the page the server answered a missing address with, and keeps it out of the cache', async () => {
    const seen: any[] = []
    let asked = 0
    const { window, navigations } = install(page('Home'), () => {
      asked++
      const answer = fragment('<h1>Nothing lives here</h1>')
      return new Response(answer.body, { status: 404, headers: answer.headers })
    })
    window.addEventListener('stx:navigate-error', (e: any) => seen.push(e.detail.status))
    await window.stxRouter.navigate('/b')
    await sleep(200)
    expect(main(window)).toBe('Nothing lives here')
    expect(window.location.pathname).toBe('/b')
    expect(window.document.querySelector('[data-stx-retry]')).toBeNull()
    expect(seen).toEqual([])
    expect(navigations).toEqual([])

    // A page that is missing now may exist a moment later: ask again.
    await window.stxRouter.navigate('/')
    await window.stxRouter.navigate('/b')
    expect(asked).toBe(3)
  })

  it('hands a missing address the server answered without an stx page to the browser', async () => {
    const { window, navigations } = install(page('Home'), () => new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain' } }))
    await window.stxRouter.navigate('/b')
    expect(navigations).toEqual(['/b'])
    expect(window.document.querySelector('[data-stx-retry]')).toBeNull()
  })

  it('still offers a retry when the server asks to be asked again', async () => {
    for (const status of [408, 429, 500, 502]) {
      const { window } = install(page('Home'), () => new Response('<h1>later</h1>', { status, headers: { 'Content-Type': 'text/html', 'X-STX-Fragment': 'true' } }))
      await window.stxRouter.navigate('/b')
      expect(window.document.querySelector('main [data-stx-retry]')).not.toBeNull()
    }
  })

  it('leaves the drawing to a page that cancels stx:navigate-error', async () => {
    const { window } = install(page('Home'), () => { throw new TypeError('offline') })
    window.addEventListener('stx:navigate-error', (e: any) => e.preventDefault())
    await window.stxRouter.navigate('/b')
    expect(main(window)).toBe('Home')
  })
})

describe('build skew noticed in the background', () => {
  it('never reloads the screen in use, and reloads once the page is hidden', async () => {
    let build = 'b1'
    const installed = install(page('Home'), path => fragment(`<p>${path}</p>`, build), { revalidate: true, revalidateAfter: 0 })
    const { window, navigations } = installed
    await window.stxRouter.navigate('/b')
    await window.stxRouter.navigate('/')
    build = 'b2'
    // A cache hit, revalidated behind the swap: the newer build answers.
    expect(await window.stxRouter.navigate('/b')).toBe(true)
    await sleep(30)
    expect(main(window)).toBe('/b')
    expect(navigations).toEqual([])
    expect(installed.reloads).toBe(0)

    window.document.dispatchEvent(new window.Event('visibilitychange'))
    expect(installed.reloads).toBe(0)
    Object.defineProperty(window.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    window.document.dispatchEvent(new window.Event('visibilitychange'))
    expect(installed.reloads).toBe(1)
    expect(navigations).toEqual([])
  })
})

describe('revalidation', () => {
  it('serves the cached page at once and says stx:updated when it changed', async () => {
    let version = 1
    const updated: any[] = []
    const { window, calls } = install(page('Home'), path => fragment(`<p>${path} v${version}</p>`), { revalidate: true, revalidateAfter: 0 })
    window.addEventListener('stx:updated', (e: any) => updated.push(e.detail))
    await window.stxRouter.navigate('/b')
    await window.stxRouter.navigate('/')
    version = 2
    calls.length = 0
    await window.stxRouter.navigate('/b')
    // Shown from the cache, the old copy.
    expect(main(window)).toBe('/b v1')
    await sleep(30)
    expect(calls).toEqual(['/b'])
    expect(updated).toEqual([{ url: '/b', kind: 'page' }])
    // The cache has the new copy for the next visit.
    expect(window.stxRouter.cache['/b']).toContain('v2')
  })

  it('stays quiet when nothing changed', async () => {
    const updated: any[] = []
    const { window } = install(page('Home'), path => fragment(`<p>${path}</p>`), { revalidate: true, revalidateAfter: 0 })
    window.addEventListener('stx:updated', (e: any) => updated.push(e.detail))
    await window.stxRouter.navigate('/b')
    await window.stxRouter.navigate('/')
    await window.stxRouter.navigate('/b')
    await sleep(30)
    expect(updated).toEqual([])
  })
})

describe('the offline worker\'s update message', () => {
  function withWorker() {
    let onMessage: ((e: any) => void) | null = null
    const serviceWorker = { addEventListener: (type: string, fn: (e: any) => void) => { if (type === 'message') onMessage = fn } }
    const installed = install(page('Home'), path => fragment(`<p>${path}</p>`), {}, {
      navigator: { serviceWorker, onLine: true, userAgent: 'test' },
    })
    const updated: any[] = []
    installed.window.addEventListener('stx:updated', (e: any) => updated.push(e.detail))
    return { ...installed, updated, post: (data: unknown) => onMessage!({ data }) }
  }

  it('is heard as a window event and drops the cached page', async () => {
    const { window, updated, post } = withWorker()
    await window.stxRouter.navigate('/b')
    expect(window.stxRouter.cache['/b']).toBeDefined()

    post({ type: 'stx:updated', url: 'http://localhost/b', kind: 'page' })
    expect(updated).toEqual([{ url: 'http://localhost/b', kind: 'page' }])
    expect(window.stxRouter.cache['/b']).toBeUndefined()

    post({ type: 'something-else' })
    expect(updated.length).toBe(1)
  })

  it('is left to the offline register script when it is on the page, so it is heard once', async () => {
    const { window, updated, post } = withWorker()
    await window.stxRouter.navigate('/b')
    window.stxOffline = {}
    post({ type: 'stx:updated', url: 'http://localhost/b', kind: 'page' })
    expect(updated).toEqual([])
    // The register script's own event still drops the cached page.
    window.dispatchEvent(new window.CustomEvent('stx:updated', { detail: { url: 'http://localhost/b', kind: 'page', fragment: true } }))
    expect(window.stxRouter.cache['/b']).toBeUndefined()
  })

  it('keeps the cached page for an API update', async () => {
    const { window } = withWorker()
    await window.stxRouter.navigate('/b')
    window.dispatchEvent(new window.CustomEvent('stx:updated', { detail: { url: 'http://localhost/b', kind: 'api' } }))
    expect(window.stxRouter.cache['/b']).toBeDefined()
  })
})

describe('prefetch on sight', () => {
  class FakeObserver {
    static last: FakeObserver | null = null
    observed: any[] = []
    constructor(public callback: (entries: any[]) => void) { FakeObserver.last = this }
    observe(el: any) { this.observed.push(el) }
    unobserve(el: any) { this.observed = this.observed.filter(x => x !== el) }
    disconnect() {}
  }

  const LINKS = '<a id="one" href="/one" data-stx-link>One</a><a id="two" href="/two" data-stx-link data-stx-prefetch="hover">Two</a>'

  it('fetches a link once it scrolls into view, with its stylesheet', async () => {
    FakeObserver.last = null
    const { window, calls } = install(page(LINKS), path => fragment(`<link data-css="generated" rel="stylesheet" href="/css${path}.css"><p>${path}</p>`), { prefetch: true, prefetchVisible: true }, {
      IntersectionObserver: FakeObserver,
    })
    await sleep(20)
    const observer = FakeObserver.last!
    expect(observer.observed.map((a: any) => a.id)).toEqual(['one'])

    observer.callback([{ isIntersecting: true, target: window.document.getElementById('one') }])
    await sleep(20)
    expect(calls).toEqual(['/one'])
    expect(window.stxRouter.cache['/one']).toBeDefined()
    // Its utility sheet is already on its way, unapplied, so the tap never
    // waits for it.
    const sheet = window.document.querySelector('head link[href="/css/one.css"]')
    expect(sheet?.hasAttribute('data-stx-css-pending')).toBe(true)
  })

  it('leaves a sighted page\'s module bundles for an intent to follow it', async () => {
    // Each page links its own bundles (megabytes of script on hq.training);
    // loading one for every link that scrolled into view competed with the
    // page being read. A hover, a touch or the tap loads them.
    FakeObserver.last = null
    const bundle = (path: string) => `/_stx/modules.${path === '/one' ? '0123456789abcdef' : 'fedcba9876543210'}.js`
    const { window } = install(page(LINKS), path => fragment(`<p>${path}</p><script data-stx-scoped data-stx-run="always" data-stx-modules src="${bundle(path)}"><\/script>`), { prefetch: true, prefetchVisible: true }, {
      IntersectionObserver: FakeObserver,
    })
    await sleep(20)
    FakeObserver.last!.callback([{ isIntersecting: true, target: window.document.getElementById('one') }])
    await sleep(20)
    expect(window.stxRouter.cache['/one']).toBeDefined()
    const loading = () => [...window.document.querySelectorAll('head script[src]')].map((el: any) => new URL(el.getAttribute('src'), 'http://localhost').pathname)
    expect(loading()).not.toContain('/_stx/modules.0123456789abcdef.js')

    window.document.getElementById('one').dispatchEvent(new window.Event('mouseover', { bubbles: true }))
    await sleep(20)
    expect(loading()).toContain('/_stx/modules.0123456789abcdef.js')
  })

  it('bounds speculative fetches and starts a tapped queued page immediately without a duplicate', async () => {
    const releases = new Map<string, () => void>()
    const links = Array.from({ length: 6 }, (_, i) => `<a id="page-${i}" href="/page-${i}" data-stx-link>Page ${i}</a>`).join('')
    const { window, calls } = install(page(links), async (path) => {
      await new Promise<void>(resolve => releases.set(path, resolve))
      if (path === '/page-0') throw new TypeError('offline')
      return fragment(`<p>${path}</p>`)
    }, { prefetch: true, prefetchVisible: true }, { IntersectionObserver: FakeObserver })
    await sleep(20)
    FakeObserver.last!.callback([...window.document.querySelectorAll('[data-stx-link][id^="page-"]')].map(target => ({ isIntersecting: true, target })))
    await sleep(20)
    expect(calls).toEqual(['/page-0', '/page-1'])

    // The destination must not wait behind other speculative requests.
    const navigation = window.stxRouter.navigate('/page-5')
    await sleep(20)
    expect(calls).toEqual(['/page-0', '/page-1', '/page-5'])
    releases.get('/page-5')!()
    expect(await navigation).toBe(true)
    expect(window.location.pathname).toBe('/page-5')
    expect(calls.filter(path => path === '/page-5')).toHaveLength(1)

    // Failed responses release their slots too and the remaining queue drains.
    for (let i = 0; i < 6; i++) {
      for (const release of releases.values()) release()
      await sleep(20)
    }
    expect(new Set(calls)).toEqual(new Set(Array.from({ length: 6 }, (_, i) => `/page-${i}`)))
    expect(calls).toHaveLength(6)
    expect(window.stxRouter.cache['/page-0']).toBeUndefined()
  })

  it('puts a hovered queued page ahead of pages only seen in the viewport', async () => {
    const releases = new Map<string, () => void>()
    const links = Array.from({ length: 5 }, (_, i) => `<a id="page-${i}" href="/page-${i}" data-stx-link>Page ${i}</a>`).join('')
    const { window, calls } = install(page(links), async (path) => {
      await new Promise<void>(resolve => releases.set(path, resolve))
      return fragment(`<p>${path}</p>`)
    }, { prefetch: true, prefetchVisible: true }, { IntersectionObserver: FakeObserver })
    await sleep(20)
    FakeObserver.last!.callback([...window.document.querySelectorAll('[id^="page-"]')].map(target => ({ isIntersecting: true, target })))
    await sleep(20)
    window.document.getElementById('page-4').dispatchEvent(new window.Event('mouseover', { bubbles: true }))
    releases.get('/page-0')!()
    await sleep(20)
    expect(calls).toEqual(['/page-0', '/page-1', '/page-4'])
    for (let i = 0; i < 5; i++) {
      for (const release of releases.values()) release()
      await sleep(20)
    }
    expect(calls).toHaveLength(5)
  })

  it('does nothing on a connection that asked to save data', async () => {
    FakeObserver.last = null
    install(page(LINKS), path => fragment(`<p>${path}</p>`), { prefetch: true, prefetchVisible: true }, {
      IntersectionObserver: FakeObserver,
      navigator: { connection: { saveData: true }, onLine: true, userAgent: 'test' },
    })
    await sleep(20)
    expect(FakeObserver.last).toBeNull()
  })
})

describe('inner scrollers', () => {
  it('return to where they were left on Back', async () => {
    const { window } = install(page('<div data-stx-scroll="feed">feed</div>'), path => fragment(path === '/' ? '<div data-stx-scroll="feed">feed</div>' : `<p>${path}</p>`))
    await window.stxRouter.navigate('/')
    window.document.querySelector('[data-stx-scroll]').scrollTop = 240
    await window.stxRouter.navigate('/b')
    window.history.back()
    // The cross-fade (120ms), then the second pass once the page has bound.
    await sleep(300)
    expect(window.document.querySelector('[data-stx-scroll]').scrollTop).toBe(240)
  })

  it('does not restore a previous entry’s inner scroll on a newer page', async () => {
    const scroller = '<div data-stx-scroll="feed">feed</div>'
    const { window } = install(page(scroller), () => fragment(scroller), { screens: false })
    await window.stxRouter.navigate('/list')
    window.document.querySelector('[data-stx-scroll]').scrollTop = 240
    await window.stxRouter.navigate('/detail')

    const returned = new Promise<void>((resolve) => {
      window.addEventListener('stx:navigate', () => resolve(), { once: true })
    })
    window.history.back()
    await returned
    expect(window.document.querySelector('[data-stx-scroll]').scrollTop).toBe(240)
    await window.stxRouter.navigate('/another-list', { instant: true })
    await sleep(100)
    expect(window.document.querySelector('[data-stx-scroll]').scrollTop).toBe(0)
  })

})

describe('data-nav-direction', () => {
  it('says push, pop and replace while each runs', async () => {
    const { window } = install(page('Home'), path => fragment(`<p>${path}</p>`))
    const seen: string[] = []
    window.addEventListener('stx:navigate', (e: any) => seen.push(`${e.detail.direction}:${window.document.documentElement.getAttribute('data-nav-direction')}`))
    await window.stxRouter.navigate('/b')
    const returned = new Promise<void>((resolve) => {
      window.addEventListener('stx:navigate', () => resolve(), { once: true })
    })
    window.history.back()
    await returned
    await window.stxRouter.refresh()
    expect(seen).toEqual(['push:push', 'pop:pop', 'replace:replace'])
    expect(window.document.documentElement.hasAttribute('data-nav-direction')).toBe(false)
  })
})


it('lets a stx:before-navigate listener refuse a navigation', async () => {
  const app = install(page('<p>Home</p>'), () => fragment('<p>Elsewhere</p>'))
  app.window.addEventListener('stx:before-navigate', (event: any) => event.preventDefault())
  const result = await app.window.stxRouter.navigate('/b')
  await sleep(50)
  expect(result).toBe(false)
  expect(app.calls.some(url => url.includes('/b'))).toBe(false)
  expect(app.window.location.pathname).not.toBe('/b')
})

it('scopes navigation before choosing the request and history URL', async () => {
  const app = install(page('<p>Home</p>'), () => fragment('<p>Scoped</p>'))
  app.window.addEventListener('stx:before-navigate', (event: any) => { event.detail.url += '?brand=example' })
  await app.window.stxRouter.navigate('/b')
  await sleep(50)
  expect(app.calls.some(url => url.includes('/b?brand=example'))).toBe(true)
  expect(app.window.location.search).toBe('?brand=example')
})

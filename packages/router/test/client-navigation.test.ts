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
  DOMParser: globalThis.DOMParser,
}

afterEach(() => {
  Object.assign(globalThis, originalGlobals)
})

function installRouter(html: string, fetchImpl: typeof fetch, config: Record<string, unknown> = {}) {
  const window = new Window({ url: 'http://localhost/' })
  window.document.write(html)
  ;(window as any).stx = {}
  ;(window as any).__stxRouterConfig = { keepOpening: false,
    cache: true,
    prefetch: true,
    progress: false,
    viewTransitions: false,
    ...config,
  }

  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: fetchImpl,
    CustomEvent: window.CustomEvent,
    Event: window.Event,
    DOMParser: window.DOMParser,
  })

  new Function(getRouterScript())()

  return window as Window & { stxRouter: any }
}

function response(html: string, headers: Record<string, string> = {}) {
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html',
      ...headers,
    },
  })
}

async function waitForRouterSwap() {
  await new Promise(resolve => setTimeout(resolve, 180))
}

it('hands off a same-layout document that opts out of the client router', async () => {
  const initial = '<html><head><meta name="stx-layout" content="layouts/app"></head><body><main>Home</main></body></html>'
  const destination = '<html><head><meta name="stx-layout" content="layouts/app"><meta name="stx-router" content="off"></head><body><main>Settings</main></body></html>'
  const window = installRouter(initial, async () => response(destination), { screens: false })
  expect(await window.stxRouter.navigate('/settings?tab=payments#details')).toBe(false)
  expect(window.location.href).toBe('http://localhost/settings?tab=payments#details')
  expect(window.document.querySelector('main')?.textContent).toBe('Home')
})

describe('bounded page metadata navigation (#2121)', () => {
  const initial = `<html><head><title>Home</title><meta name="description" content="Home">
<meta property="og:title" content="Home"><link rel="canonical" href="/">
<link rel="alternate" hreflang="en" href="/en"><meta name="csrf-token" content="secret">
<meta name="theme-color" content="red"><link rel="stylesheet" href="/app.css"></head><body><main>Home</main></body></html>`
  const metadata = `<title>Detail &amp; &amp;lt;</title><meta name="description" content="Grüß &quot;你好&quot; &amp; &lt;literal&gt;">
<meta property="og:title" content="Detail"><meta name="twitter:card" content="summary">
<link rel="canonical" href="/detail?x=1&amp;y=2"><link rel="alternate" hreflang="de" href="/de/detail">`
  const payload = (head: string) => `<template data-stx-page-head="1">${head}</template>\n<section>Destination</section>`
  const headers = { 'X-STX-Fragment': 'true', 'X-STX-Runtime': 'false', 'X-STX-Title': 'Legacy%20header' }

  it('reconciles supported tags, decodes once, removes missing tags, and preserves unrelated head identities', async () => {
    const window = installRouter(initial, async input => response(payload(String(input).includes('empty') ? '' : metadata), headers), { screens: false })
    const unrelated = ['meta[name="csrf-token"]', 'meta[name="theme-color"]', 'link[rel="stylesheet"]'].map(selector => window.document.querySelector(selector))
    await window.stxRouter.navigate('/detail')
    expect(window.document.title).toBe('Detail & &lt;')
    expect(window.document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Grüß "你好" & <literal>')
    expect(window.document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('/detail?x=1&y=2')
    expect(window.document.querySelectorAll('link[rel="alternate"]')).toHaveLength(1)
    expect(window.document.querySelector('link[hreflang="de"]')).not.toBeNull()
    expect(window.document.querySelector('template[data-stx-page-head]')).toBeNull()
    expect(unrelated.every(node => node?.isConnected)).toBe(true)
    await window.stxRouter.navigate('/empty')
    expect(window.document.head.querySelectorAll('meta[name="description"],meta[property^="og:"],meta[name^="twitter:"],link[rel="canonical"],link[hreflang]')).toHaveLength(0)
    expect(unrelated.every(node => node?.isConnected)).toBe(true)
  })

  it('leaves metadata intact for an older server without a payload', async () => {
    const window = installRouter(initial, async () => response('<p>Old server</p>', { ...headers, 'X-STX-Title': 'Old%20server' }), { screens: false })
    await window.stxRouter.navigate('/legacy')
    expect(window.document.title).toBe('Old server')
    expect(window.document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Home')
    expect(window.document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('/')
  })

  it('keeps metadata in prefetched fragments but applies it only on navigation', async () => {
    let calls = 0
    const window = installRouter(initial, async () => { calls++; return response(payload(metadata), headers) }, { screens: false })
    await window.stxRouter.prefetch('/detail')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(window.document.title).toBe('Home')
    await window.stxRouter.navigate('/detail')
    expect(calls).toBe(1)
    expect(window.document.title).toBe('Detail & &lt;')
    expect(window.document.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary')
  })

  it('uses the same allowlist for full-document fallback', async () => {
    const window = installRouter(initial, async () => response(`<html><head><meta name="stx-layout" content="">${metadata}<meta name="csrf-token" content="wrong"></head><body><main>Full document</main></body></html>`), { screens: false })
    await window.stxRouter.navigate('/full')
    expect(window.document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('/detail?x=1&y=2')
    expect(window.document.querySelector('meta[name="csrf-token"]')?.getAttribute('content')).toBe('secret')
  })
})

describe('router browser navigation behavior', () => {
  it('preserves mounted feedback and draft input on native anchor history visits', async () => {
    const calls: string[] = []
    const window = installRouter('<html><head><title>Feedback</title></head><body><main><textarea>reviewed transcript</textarea><section id="feedback">Feedback</section></main></body></html>', async (input) => {
      calls.push(String(input))
      return response('<html><head><title>Updated</title></head><body><main>replacement</main></body></html>')
    }, { prefetch: false, screens: false })
    const textarea = window.document.querySelector('textarea')!
    textarea.value = 'unsent athlete feedback'
    window.history.pushState(null, '', '/#feedback')
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: null }))
    await waitForRouterSwap()
    expect(calls).toEqual([])
    expect(window.document.querySelector('textarea')).toBe(textarea)
    expect(textarea.value).toBe('unsent athlete feedback')
    window.history.replaceState(null, '', '/')
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: null }))
    await waitForRouterSwap()
    expect(calls).toEqual([])
    expect(window.document.querySelector('textarea')).toBe(textarea)
    window.history.replaceState(null, '', '/?subscription=2#feedback')
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: null }))
    await waitForRouterSwap()
    expect(calls.length).toBeGreaterThan(0)
  })

  it('keeps the rendered history entry when an earlier popstate response arrives late', async () => {
    const pendingBack = Promise.withResolvers<Response>()
    const calls: string[] = []
    let backSignal: AbortSignal | null | undefined
    const fragment = { 'X-STX-Fragment': 'true', 'X-STX-Runtime': 'false' }
    const window = installRouter('<html><head><title>Settings</title></head><body><main>General</main></body></html>', async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      calls.push(path)
      if (path === '/') {
        backSignal = init?.signal
        return pendingBack.promise
      }
      return response('<section>Appearance</section>', fragment)
    }, { cache: false, prefetch: false, screens: false })

    await window.stxRouter.navigate('/appearance')
    const appearance = window.document.querySelector('main section')
    expect(appearance?.textContent).toBe('Appearance')

    function pop(path: string) {
      window.history.replaceState(null, '', path)
      window.dispatchEvent(new window.PopStateEvent('popstate', { state: null }))
    }

    pop('/')
    expect(window.document.body.classList.contains('stx-navigating')).toBe(true)
    pop('/appearance')
    // Ignore the abort like a fetch that already received its response body.
    pendingBack.resolve(response('<section>General</section>', fragment))
    await waitForRouterSwap()

    expect(window.location.pathname).toBe('/appearance')
    expect(window.document.querySelector('main section')?.textContent).toBe('Appearance')
    expect(window.document.querySelector('main section')).toBe(appearance)
    expect(window.document.body.classList.contains('stx-navigating')).toBe(false)
    expect(backSignal?.aborted).toBe(true)
    expect(calls).toEqual(['/appearance', '/'])
  })

  it('swaps only the container for same-layout fragments', async () => {
    const calls: string[] = []
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/shop/index.stx">
          <meta name="stx-layout-group" content="shop">
        </head>
        <body><nav>Shop nav</nav><main>Home</main></body>
      </html>
    `, async (url) => {
      calls.push(String(url))
      return response('<section>Gift boxes</section>', {
        'X-STX-Fragment': 'true',
        'X-STX-Layout': 'layouts/shop/index.stx',
        'X-STX-Layout-Group': 'shop',
      })
    })

    await window.stxRouter.navigate('/gifts?sort=popular')
    await waitForRouterSwap()

    expect(calls).toEqual(['/gifts?sort=popular'])
    expect(window.document.querySelector('nav')?.textContent).toBe('Shop nav')
    expect(window.document.querySelector('main')?.innerHTML).toContain('Gift boxes')
    expect(window.stxRouter.cache['/gifts?sort=popular']).toContain('Gift boxes')
  })

  it('loads content-addressed Css CSS from fragments once', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/shop/index.stx">
          <meta name="stx-layout-group" content="shop">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => {
      return response(`
        <link data-css="generated" rel="stylesheet" href="/_stx/css.0123456789abcdef.css">
        <section>Catalog</section>
      `, {
        'X-STX-Fragment': 'true',
        'X-STX-Layout': 'layouts/shop/index.stx',
        'X-STX-Layout-Group': 'shop',
      })
    })

    await window.stxRouter.navigate('/catalog')
    await waitForRouterSwap()
    await window.stxRouter.navigate('/catalog')
    await waitForRouterSwap()

    const links = window.document.querySelectorAll('head link[data-css]')
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute('href')).toBe('/_stx/css.0123456789abcdef.css')
    expect(window.document.querySelector('main')?.textContent).toContain('Catalog')
  })

  it('fetches the full page for same-group layout identity changes', async () => {
    const calls: string[] = []
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/shop/index.stx">
          <meta name="stx-layout-group" content="shop">
        </head>
        <body><nav>Shop nav</nav><main>Home</main></body>
      </html>
    `, async (url, init) => {
      calls.push(`${String(url)}:${(init as RequestInit | undefined)?.headers ? JSON.stringify((init as RequestInit).headers) : ''}`)
      if ((init as RequestInit | undefined)?.headers && JSON.stringify((init as RequestInit).headers).includes('X-STX-Router')) {
        return response('<section>Product fragment</section>', {
          'X-STX-Fragment': 'true',
          'X-STX-Layout': 'layouts/shop/product.stx',
          'X-STX-Layout-Group': 'shop',
        })
      }

      return response(`
        <html>
          <head>
            <meta name="stx-layout" content="layouts/shop/product.stx">
            <meta name="stx-layout-group" content="shop">
          </head>
          <body><nav>Product nav</nav><main>Product full page</main></body>
        </html>
      `)
    })

    await window.stxRouter.navigate('/products/candle')

    expect(calls.length).toBe(2)
    expect(window.document.querySelector('nav')?.textContent).toBe('Product nav')
    expect(window.document.querySelector('main')?.textContent).toContain('Product full page')
  })

  it('updates document.title from the X-STX-Title header on a fragment swap', async () => {
    const window = installRouter(`
      <html>
        <head>
          <title>Home</title>
          <meta name="stx-layout" content="layouts/site">
          <meta name="stx-layout-group" content="site">
        </head>
        <body><nav>Nav</nav><main>Home</main></body>
      </html>
    `, async () => {
      return response('<section>Writing</section>', {
        'X-STX-Fragment': 'true',
        'X-STX-Layout': 'layouts/site',
        'X-STX-Layout-Group': 'site',
        'X-STX-Title': encodeURIComponent('Blog - Chris Breuer'),
      })
    }, { interceptAllLinks: true })

    await window.stxRouter.navigate('/blog')
    await waitForRouterSwap()

    expect(window.document.querySelector('main')?.innerHTML).toContain('Writing')
    expect(window.document.title).toBe('Blog - Chris Breuer')
  })

  it('keeps bundled page scripts classic when import text only appears in comments', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/site">
          <meta name="stx-layout-group" content="site">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => {
      return response(`
        <section>Rates</section>
        <script>
          // [stx import stripped - resolved through window.stx]
          window.__ratesSetupReady = true
        </script>
      `, {
        'X-STX-Fragment': 'true',
        'X-STX-Layout': 'layouts/site',
        'X-STX-Layout-Group': 'site',
      })
    })
    await window.stxRouter.navigate('/rates')
    await waitForRouterSwap()

    const pageScript = window.document.querySelector('script[data-stx-page]')
    expect(pageScript?.getAttribute('type')).not.toBe('module')
    expect(pageScript?.textContent).toContain('__ratesSetupReady')
  })

  it('re-executes component scripts beside their routed template roots', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <main>
            <section id="order-form">Orders</section>
            <script>
              window.__routedComponentRoot = document.currentScript.previousElementSibling.id
            </script>
          </main>
        </body>
      </html>
    `))

    await window.stxRouter.navigate('/orders')
    await waitForRouterSwap()

    const pageScript = window.document.querySelector('script[data-stx-page][data-stx-positioned]')
    expect(pageScript?.previousElementSibling?.id).toBe('order-form')
  })

  it('re-executes dynamic route params emitted outside the routed container', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
          <script data-stx-route-params>
            window.__stx_rp = { id: 'job-15' }
          </script>
        </head>
        <body><main><section>Job</section></main></body>
      </html>
    `))

    await window.stxRouter.navigate('/jobs/job-15')
    await waitForRouterSwap()

    const routeScript = [...window.document.querySelectorAll('script[data-stx-page]')]
      .find(script => script.textContent?.includes('__stx_rp'))
    expect(routeScript?.textContent).toContain("id: 'job-15'")
  })

  it('preserves component script adjacency for fragment swaps', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response(`
      <section id="error-panel">Errors</section>
      <script>window.__errorPanelMounted = true</script>
    `, {
      'X-STX-Fragment': 'true',
      'X-STX-Layout': 'layouts/app',
      'X-STX-Layout-Group': 'app',
    }))

    await window.stxRouter.navigate('/errors')
    await waitForRouterSwap()

    const pageScript = window.document.querySelector('script[data-stx-page][data-stx-positioned]')
    expect(pageScript?.previousElementSibling?.id).toBe('error-panel')
  })

  it('keeps scoped setup scripts beside routed component-root loops', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response(`
      <div data-stx-scope="health-card" :for="check in checks()">{{ label() }}</div>
      <script data-stx-scoped>
        window.stx._scopes['health-card'] = { label: window.stx.state('dependency') }
      </script>
      <script>window.__healthPageReady = true</script>
    `, {
      'X-STX-Fragment': 'true',
      'X-STX-Layout': 'layouts/app',
      'X-STX-Layout-Group': 'app',
    }))

    await window.stxRouter.navigate('/health')
    await waitForRouterSwap()

    const scopedSetup = window.document.querySelector('main > script[data-stx-scoped]')
    expect(scopedSetup?.getAttribute('type')).toBe('application/stx-pending')
    expect(scopedSetup?.textContent).toContain('health-card')
    expect(scopedSetup?.previousElementSibling?.getAttribute('data-stx-scope')).toBe('health-card')
    expect([...window.document.querySelectorAll('body > script[data-stx-page]')]
      .some(script => script.textContent?.includes('health-card'))).toBeFalse()
    expect(window.document.querySelector('script[data-stx-page][data-stx-positioned]')?.textContent)
      .toContain('__healthPageReady')
  })

  it('does a native full navigation for non-stx documents instead of corrupting the shell', async () => {
    // A route on the same origin rendered by another engine (e.g. a BunPress
    // blog) carries none of the stx layout markers. The router must NOT splice
    // its <main> into the stx shell — it should hand off to a full navigation.
    const calls: string[] = []
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/site">
          <meta name="stx-layout-group" content="site">
        </head>
        <body><nav>Site nav</nav><main>Home</main></body>
      </html>
    `, async (url) => {
      calls.push(String(url))
      return response('<html><head><title>Docs</title></head><body><main>Foreign engine content</main></body></html>')
    }, { interceptAllLinks: true })

    await window.stxRouter.navigate('/blog')
    await waitForRouterSwap()

    // The stx shell keeps its own content; the foreign page is never spliced in.
    expect(window.document.querySelector('main')?.textContent).toContain('Home')
    expect(window.document.querySelector('main')?.textContent).not.toContain('Foreign engine content')
  })

  it('fetches full pages for custom app-shell containers', async () => {
    const calls: string[] = []
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <div data-shell>
            <nav>Home nav</nav>
            <main>Home</main>
          </div>
        </body>
      </html>
    `, async (url, init) => {
      calls.push(JSON.stringify((init as RequestInit | undefined)?.headers || {}))
      return response(`
        <html>
          <head>
            <meta name="stx-layout" content="layouts/app.stx">
            <meta name="stx-layout-group" content="app">
          </head>
          <body>
            <div data-shell>
              <nav>Queue nav</nav>
              <main>Queue full page</main>
            </div>
          </body>
        </html>
      `)
    }, { container: '[data-shell]' })

    await window.stxRouter.navigate('/queue')
    await waitForRouterSwap()

    expect(calls.length).toBe(1)
    expect(calls[0]).not.toContain('X-STX-Router')
    expect(window.document.querySelector('[data-shell] nav')?.textContent).toBe('Queue nav')
    expect(window.document.querySelector('[data-shell] main')?.textContent).toContain('Queue full page')
  })

  it('reruns scoped page scripts that live outside custom app-shell containers', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <div data-shell>
            <nav>Home nav</nav>
            <main>Home</main>
          </div>
        </body>
      </html>
    `, async () => response(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <div data-shell>
            <nav>Composer nav</nav>
            <main><button id="add-post">Add</button><span id="count">0</span></main>
          </div>
          <script data-stx-scoped>
            document.getElementById('add-post')?.addEventListener('click', () => {
              const count = document.getElementById('count')
              count.textContent = String(Number(count.textContent || '0') + 1)
            })
          </script>
        </body>
      </html>
    `), { container: '[data-shell]' })

    await window.stxRouter.navigate('/composer')
    await waitForRouterSwap()

    const injectedScripts = [...window.document.querySelectorAll('script[data-stx-page]')]
      .map(script => script.textContent || '')
      .join('\n')

    expect(injectedScripts).toContain('add-post')
  })

  it('does not re-execute the signals runtime during a full-document swap', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
          <script data-stx-scoped data-stx-runtime>
            window.stx = { marker: 'replaced' }
          </script>
        </head>
        <body><main>Orders</main></body>
      </html>
    `))
    ;(window as any).stx.marker = 'original'

    await window.stxRouter.navigate('/orders')
    await waitForRouterSwap()

    expect((window as any).stx.marker).toBe('original')
    expect(window.document.querySelector('main')?.textContent).toContain('Orders')
    expect([...window.document.querySelectorAll('script[data-stx-page]')]
      .some(script => script.textContent?.includes("marker: 'replaced'"))).toBe(false)
  })

  it('uses query-aware keys for prefetch cache entries', async () => {
    const window = installRouter(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/shop/index.stx">
          <meta name="stx-layout-group" content="shop">
        </head>
        <body><main>Home</main></body>
      </html>
    `, async () => response('<section>Bath salts</section>', {
      'X-STX-Fragment': 'true',
      'X-STX-Layout': 'layouts/shop/index.stx',
      'X-STX-Layout-Group': 'shop',
    }))

    window.stxRouter.prefetch('/products?category=bath')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(window.stxRouter.cache['/products?category=bath']).toContain('Bath salts')
    expect(window.stxRouter.cache['/products']).toBeUndefined()
  })
})

describe('aria-current across fragment swaps', () => {
  /**
   * A layout-less site: no `stx-layout` metas, and a nav the server stamped
   * with the current page — the shape that made this visible on a real site.
   */
  function navDocument(): string {
    return `
      <html>
        <head></head>
        <body>
          <nav>
            <a data-stx-link href="/benefits" class="is-current" aria-current="page">Benefits</a>
            <a data-stx-link href="/classes">Classes</a>
          </nav>
          <main>Benefits</main>
        </body>
      </html>
    `
  }

  function fragment(html: string) {
    return response(html, {
      'X-STX-Fragment': 'true',
      'X-STX-Layout': '',
      'X-STX-Layout-Group': 'app',
    })
  }

  it('moves aria-current to the page actually being shown', async () => {
    const window = installRouter(navDocument(), async () => fragment('<section>Sixteen classes</section>'))

    await window.stxRouter.navigate('/classes')
    await waitForRouterSwap()

    const links = window.document.querySelectorAll('nav a')
    // The server marked /benefits. Only a full load would ever have corrected
    // it, and a fragment swap is not a full load — so a screen reader went on
    // announcing the entry the visitor arrived through as the current page.
    expect(links[0]?.getAttribute('aria-current')).toBeNull()
    expect(links[1]?.getAttribute('aria-current')).toBe('page')
  })

  it('leaves aria-current alone on links that are not the current page', async () => {
    // `aria-current` also marks steps, dates and sort directions. Only the
    // exact-current link and links already claiming `page` are touched.
    const window = installRouter(`
      <html>
        <head></head>
        <body>
          <nav>
            <a data-stx-link href="/benefits">Benefits</a>
            <a data-stx-link href="/classes">Classes</a>
            <a data-stx-link href="/step-2" aria-current="step">Step 2</a>
          </nav>
          <main>Benefits</main>
        </body>
      </html>
    `, async () => fragment('<section>Sixteen classes</section>'))

    await window.stxRouter.navigate('/classes')
    await waitForRouterSwap()

    const links = window.document.querySelectorAll('nav a')
    expect(links[1]?.getAttribute('aria-current')).toBe('page')
    expect(links[2]?.getAttribute('aria-current')).toBe('step')
  })
})

describe('focus after an in-app navigation', () => {
  it('focuses the new page without drawing a ring around it', async () => {
    const window = installRouter(`
      <html>
        <head></head>
        <body>
          <nav><a data-stx-link href="/next">Next</a></nav>
          <main>First</main>
        </body>
      </html>
    `, async () => response('<section><h1>Next</h1></section>', { 'X-STX-Fragment': 'true', 'X-STX-Layout': '', 'X-STX-Layout-Group': 'app' }))

    await window.stxRouter.navigate('/next')
    await waitForRouterSwap()

    const main = window.document.querySelector('main')!
    expect(main.getAttribute('tabindex')).toBe('-1')
    expect(main.hasAttribute('data-stx-route-focus')).toBe(true)
    expect(window.document.getElementById('stx-r-css')?.textContent).toContain('[data-stx-route-focus]:focus{outline:none}')
  })
})

describe('nav links after an in-app navigation', () => {
  it('stay exact-only, as they are on a full load of the same URL', async () => {
    const window = installRouter(`
      <html>
        <head></head>
        <body>
          <nav>
            <a data-stx-link href="/m">Today</a>
            <a data-stx-link href="/m/calendar">Calendar</a>
          </nav>
          <main>Today</main>
        </body>
      </html>
    `, async () => response('<section>A workout</section>', { 'X-STX-Fragment': 'true', 'X-STX-Layout': '', 'X-STX-Layout-Group': 'app' }))

    await window.stxRouter.navigate('/m/workout/42')
    await waitForRouterSwap()

    const links = [...window.document.querySelectorAll('nav a')] as any[]
    // /m is a prefix of the page, but inside a <nav> only the page itself is
    // current. Navigation used to update in the other order and light it.
    expect(links[0].classList.contains('active')).toBe(false)
    expect(links[1].classList.contains('active')).toBe(false)
  })
})

describe('a tab bar after an in-app navigation', () => {
  const TAB_BAR = `
    <html>
      <head></head>
      <body>
        <nav data-stx-sticky-active>
          <a data-stx-link data-stx-active-class="on" href="/m">Today</a>
          <a data-stx-link data-stx-active-class="on" href="/m/calendar" data-stx-active-match="/m/workout">Calendar</a>
        </nav>
        <main>Today</main>
      </body>
    </html>
  `
  const fragment = async () => response('<section>A workout</section>', { 'X-STX-Fragment': 'true', 'X-STX-Layout': '', 'X-STX-Layout-Group': 'app' })
  const lit = (window: any) => [...window.document.querySelectorAll('nav a')].map((a: any) => a.classList.contains('on'))

  it('keeps the tab a screen was opened from lit, over a match', async () => {
    const window = installRouter(TAB_BAR, fragment)
    await window.stxRouter.navigate('/m')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([true, false])

    // A workout opened from Today is Today's, not the calendar's.
    await window.stxRouter.navigate('/m/workout/42')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([true, false])

    // And so is the screen pushed from it.
    await window.stxRouter.navigate('/m/go/42')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([true, false])
  })

  it('follows the tab when its own page is shown', async () => {
    const window = installRouter(TAB_BAR, fragment)
    await window.stxRouter.navigate('/m/calendar')
    await waitForRouterSwap()
    await window.stxRouter.navigate('/m/workout/42')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([false, true])
  })

  it('falls back to the match when nothing was current', async () => {
    const window = installRouter(TAB_BAR.replace('<a data-stx-link data-stx-active-class="on" href="/m">', '<a data-stx-link data-stx-active-class="on" href="/m/today">'), fragment)
    await window.stxRouter.navigate('/m/workout/42')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([false, true])
  })

  it('leaves a nav that does not ask for it exact-only', async () => {
    const window = installRouter(TAB_BAR.replace(' data-stx-sticky-active', ''), fragment)
    await window.stxRouter.navigate('/m')
    await waitForRouterSwap()
    await window.stxRouter.navigate('/m/workout/42')
    await waitForRouterSwap()
    expect(lit(window)).toEqual([false, true])
  })
})

describe('which links are current', () => {
  /** A page at `url`, with the router initialised on it. */
  function at(url: string, links: string, wrapper = 'nav') {
    const window = new Window({ url })
    window.document.write(`<html><head></head><body><${wrapper} class="links">${links}</${wrapper}><main>page</main></body></html>`)
    ;(window as any).stx = {}
    ;(window as any).__stxRouterConfig = { keepOpening: false, cache: true, prefetch: false, progress: false, viewTransitions: false }
    Object.assign(globalThis, {
      window,
      document: window.document,
      location: window.location,
      history: window.history,
      fetch: async () => new Response(''),
      CustomEvent: window.CustomEvent,
      Event: window.Event,
      DOMParser: window.DOMParser,
    })
    new Function(getRouterScript())()
    return [...window.document.querySelectorAll('.links a')] as any[]
  }
  const current = (a: any) => a.getAttribute('aria-current')
  const cls = (a: any) => String(a.getAttribute('class') ?? '').split(/\s+/).filter(Boolean).sort().join(' ')

  it('keeps the server\'s mark on a query-only link to the page being shown', () => {
    // A range picker: five links to this same path that differ only in query.
    // Comparing the raw href with location.pathname matched none of them, so
    // the active range lost aria-current="page" on every load.
    const links = at('http://localhost/dashboard?site=1&range=24h', `
      <a data-stx-link href="?site=1&range=24h" aria-current="page">24h</a>
      <a data-stx-link href="?site=1&range=7d">7d</a>
    `)
    expect(current(links[0])).toBe('page')
    expect(cls(links[0])).toBe('active exact-active')
    expect(current(links[1])).toBeNull()
    expect(cls(links[1])).toBe('')
  })

  it('matches a link with a query only when its params are on the current URL', () => {
    const links = at('http://localhost/dashboard?site=1&range=7d&country=US', `
      <a data-stx-link href="/dashboard?site=1&range=7d">7d</a>
      <a data-stx-link href="/dashboard?site=1&range=30d">30d</a>
      <a data-stx-link href="/dashboard">Dashboard</a>
    `)
    // Extra params on the page (a filter) do not unmark the range it is on.
    // This is #1777's case and it still holds: the link NAMES site and range,
    // both are in effect, so it is the range the user is on even though the
    // page also carries country.
    expect(current(links[0])).toBe('page')
    expect(current(links[1])).toBeNull()
    /*
     * A link with no query is no longer `aria-current` at a filtered URL
     * (stacksjs/stx#2017), and this assertion is the deliberate change.
     *
     * It used to read 'page' on the reasoning that "a link with no query
     * matches on its path, so the nav entry stays current". Matching on its
     * path is what `active` is for; `aria-current="page"` says THIS IS THE PAGE
     * YOU ARE ON, and on /dashboard?site=1&range=7d&country=US the bare
     * /dashboard is not. A row of filter chips made that visible: the
     * unfiltered chip took aria-current from the chip actually in effect, so a
     * screen reader named the wrong link, and the app's server-rendered mark
     * was overwritten on the client.
     *
     * The distinction the two issues need is not opposed: a link naming MORE
     * than the page is still exact (above), a link naming NOTHING is not.
     * Keeping a nav entry lit across filters is `data-stx-active-match`.
     */
    expect(current(links[2])).toBeNull()
  })

  it('resolves same-origin absolute URLs and trailing slashes', () => {
    const links = at('http://localhost/docs/', `
      <a data-stx-link href="http://localhost/docs">Docs</a>
      <a data-stx-link href="/docs/">Docs, slashed</a>
    `)
    expect(current(links[0])).toBe('page')
    expect(current(links[1])).toBe('page')
  })

  it('treats a parent path as active, but not a path that merely shares a prefix', () => {
    // Outside a <nav>: links inside one stay exact-only (updateNav), as before.
    const links = at('http://localhost/blog/hello', `
      <a data-stx-link href="/blog">Blog</a>
      <a data-stx-link href="/blo">Blo</a>
      <a data-stx-link href="/">Home</a>
    `, 'div')
    expect(cls(links[0])).toBe('active')
    expect(current(links[0])).toBeNull()
    expect(cls(links[1])).toBe('')
    expect(cls(links[2])).toBe('')
  })

  it('lights a link on the paths it names in data-stx-active-match, in a nav too', () => {
    // A phone tab bar: Today is /m, and a workout opened from the calendar
    // belongs to the Calendar tab.
    const links = at('http://localhost/m/workout/42', `
      <a data-stx-link data-stx-active-class="on" href="/m">Today</a>
      <a data-stx-link data-stx-active-class="on" href="/m/calendar" data-stx-active-match="/m/workout /m/day">Calendar</a>
      <a data-stx-link data-stx-active-class="on" href="/m/me">Me</a>
    `)
    expect(cls(links[0])).toBe('')
    expect(cls(links[1])).toBe('on')
    expect(cls(links[2])).toBe('')
    // Matched, not the page itself: aria-current stays with an exact match.
    expect(current(links[1])).toBeNull()
  })

  it('keeps aria-current="page" on a section link with data-stx-active-match when the URL has a query string (#2401)', () => {
    const links = at('http://localhost/dashboard?range=7d', `
      <a data-stx-link href="/dashboard" data-stx-active-match="/dashboard" aria-current="page">Logs</a>
      <a data-stx-link href="/analytics" data-stx-active-match="/analytics">Analytics</a>
      <a data-stx-link href="/dashboard">Bare</a>
    `)
    expect(cls(links[0])).toBe('active')
    expect(current(links[0])).toBe('page')
    expect(cls(links[1])).toBe('')
    expect(current(links[1])).toBeNull()
    // Without data-stx-active-match, a bare link still yields under a query (#2017).
    expect(current(links[2])).toBeNull()
  })

  it('leaves links it does not own exactly as rendered', () => {
    const links = at('http://localhost/pricing', `
      <a data-stx-link href="https://example.com/pricing" class="active" aria-current="page">Elsewhere</a>
      <a data-stx-link href="#plans" class="active">Plans</a>
    `)
    expect(current(links[0])).toBe('page')
    expect(cls(links[0])).toBe('active')
    expect(cls(links[1])).toBe('active')
  })
})

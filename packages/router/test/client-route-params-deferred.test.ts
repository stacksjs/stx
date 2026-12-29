/**
 * Client-side navigation preserves `useRoute().params` when `deferScripts: true`
 * externalizes `<script data-stx-route-params>` into `/_stx/modules.<hash>.js`.
 *
 * With `deferScripts` enabled, the server rewrites the inline route-params
 * script into a content-addressed `/_stx/modules.<hash>.js` file carrying the
 * `data-stx-route-params` attribute. Without recognizing that attribute on
 * external scripts as a routed setup script:
 * 1. `loadModuleRegistries()` executed it early during prefetch or `beforeSwap`
 *    (overwriting the outgoing page's params on hover and recording the URL in
 *    `loadedExternalScripts`).
 * 2. `stx:navigate` then reset `useRoute().params` to `{}` on swap.
 * 3. `runRouteExternalScripts()` skipped the bundle because it was already in
 *    `loadedExternalScripts`, leaving the destination `[param]` page with `{}`.
 */
import { WebView } from 'bun'
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { deferScripts } from '../../stx/src/build-defer-scripts'
import { generateSignalsRuntime } from '../../stx/src/signals'
import { createBrowserFixture, isolatedBrowserBackend } from '../../stx/test-utils/browser-fixture'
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

const tick = (ms = 200) => new Promise(r => setTimeout(r, ms))

function routeParamsInlineTag(params: Record<string, string>): string {
  const serialized = JSON.stringify(params)
  return `<script data-stx-route-params data-stx-csp-script>(function(){var p=${serialized};window.__stx_rp=p;if(window.stx){window.stx._rp=p;if(window.stx.setRouteParams)window.stx.setRouteParams(p)}})()<\/script>`
}

describe('router: externalized data-stx-route-params (deferScripts: true)', () => {
  it('skips data-stx-route-params in loadModuleRegistries and runs it after stx:navigate before component and page setups', async () => {
    const window = new Window({ url: 'http://localhost/store/alpha' })
    window.document.write(`
      <html>
        <head>
          <meta name="stx-build" content="b1">
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <main>
            <a id="to-beta" href="/store/beta" data-stx-link>Beta</a>
          </main>
        </body>
      </html>
    `)
    ;(window as any).stx = { _rp: { slug: 'alpha' } }
    ;(window as any).__stxRouterConfig = {
      cache: true,
      prefetch: true,
      prefetchVisible: false,
      progress: false,
      viewTransitions: false,
      revalidate: false,
    }

    const events: string[] = []
    window.addEventListener('stx:navigate', () => {
      events.push('stx:navigate')
    })

    const created: any[] = []
    const createElement = window.document.createElement.bind(window.document)
    ;(window.document as any).createElement = (tag: string, ...rest: any[]) => {
      const el = (createElement as any)(tag, ...rest)
      if (String(tag).toLowerCase() === 'script')
        created.push(el)
      return el
    }
    const appendChild = window.document.head.appendChild.bind(window.document.head)
    ;(window.document.head as any).appendChild = (node: any) => {
      const res = appendChild(node)
      if (node?.tagName?.toLowerCase() === 'script') {
        const src = String(node.getAttribute?.('src') || '')
        if (src.includes('aaaaaaaaaaaaaaaa')) events.push('script:registry')
        if (src.includes('bbbbbbbbbbbbbbbb')) events.push('script:component')
        if (src.includes('cccccccccccccccc')) events.push('script:route-params')
        if (src.includes('dddddddddddddddd')) events.push('script:page-setup')
      }
      return res
    }

    // Fragment mirrors packages/bun-plugin/src/serve.ts output after deferScripts:
    // component setup inside <main> precedes trailing data-stx-route-params and page setup.
    const betaFragment = [
      '<div data-stx-scope="comp_1">Beta</div>',
      '<script data-stx-scoped data-stx-run="always" data-stx-modules defer src="/_stx/modules.aaaaaaaaaaaaaaaa.js" data-stx-externalized><\/script>',
      '<script data-stx-scoped data-stx-run="always" data-stx-owner="comp_1" defer src="/_stx/modules.bbbbbbbbbbbbbbbb.js" data-stx-externalized><\/script>',
      '<script data-stx-route-params data-stx-csp-script defer src="/_stx/modules.cccccccccccccccc.js" data-stx-externalized><\/script>',
      '<script data-stx-scoped data-stx-page-setup defer src="/_stx/modules.dddddddddddddddd.js" data-stx-externalized><\/script>',
    ].join('\n')

    Object.assign(globalThis, {
      window,
      document: window.document,
      location: window.location,
      history: window.history,
      CustomEvent: window.CustomEvent,
      Event: window.Event,
      DOMParser: window.DOMParser,
      fetch: async () => new Response(betaFragment, {
        status: 200,
        headers: {
          'Content-Type': 'text/html',
          'X-STX-Fragment': 'true',
          'X-STX-Layout': 'layouts/app.stx',
          'X-STX-Layout-Group': 'app',
          'X-STX-Runtime': 'true',
          'X-STX-Build': 'b1',
        },
      }),
    })

    new Function(getRouterScript())()

    // Hover triggers prefetch -> loadModuleRegistries(). Only the module registry
    // may preload; data-stx-route-params must NOT run early.
    const link = window.document.getElementById('to-beta')!
    link.dispatchEvent(new window.Event('mouseover', { bubbles: true }))
    await tick()

    expect(events).toEqual(['script:registry'])

    // Settle the preloaded registry so navigation runs without waiting on it.
    const regScript = created.find(s => String(s.getAttribute?.('src') || '').includes('aaaaaaaaaaaaaaaa'))
    regScript?.onload?.()
    await tick(30)

    // Now navigate to the prefetched route.
    await (window as any).stxRouter.navigate('/store/beta')
    await tick()

    expect(events).toEqual([
      'script:registry',
      'stx:navigate',
      'script:route-params',
      'script:component',
      'script:page-setup',
    ])
  })

  it('collects an externalized data-stx-route-params script placed in <body> on a same-layout full-document swap', async () => {
    const window = new Window({ url: 'http://localhost/store/alpha' })
    window.document.write(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Alpha</main></body>
      </html>
    `)
    ;(window as any).stx = {}
    ;(window as any).__stxRouterConfig = {
      cache: false,
      prefetch: false,
      progress: false,
      viewTransitions: false,
    }

    const events: string[] = []
    window.addEventListener('stx:navigate', () => {
      events.push('stx:navigate')
    })
    const appendChild = window.document.head.appendChild.bind(window.document.head)
    ;(window.document.head as any).appendChild = (node: any) => {
      if (node?.tagName?.toLowerCase() === 'script' && String(node.getAttribute?.('src') || '').includes('/_stx/modules.eeeeeeeeeeeeeeee.js'))
        events.push('script:route-params')
      return appendChild(node)
    }

    const docHtml = `<!doctype html>
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <script data-stx-route-params data-stx-csp-script defer src="/_stx/modules.eeeeeeeeeeeeeeee.js" data-stx-externalized><\/script>
          <main>Beta</main>
        </body>
      </html>`

    Object.assign(globalThis, {
      window,
      document: window.document,
      location: window.location,
      history: window.history,
      CustomEvent: window.CustomEvent,
      Event: window.Event,
      DOMParser: window.DOMParser,
      fetch: async () => new Response(docHtml, {
        status: 200,
        headers: {
          'Content-Type': 'text/html',
          'X-STX-Fragment': 'false',
          'X-STX-Layout': 'layouts/app.stx',
          'X-STX-Layout-Group': 'app',
        },
      }),
    })

    new Function(getRouterScript())()
    await (window as any).stxRouter.navigate('/store/beta')
    await tick()

    expect(events).toEqual(['stx:navigate', 'script:route-params'])
  })

  it('preserves useRoute().params across [param] navigations, revisits, prefetched links, and layout switches with deferScripts enabled (browser)', async () => {
    const assets = new Map<string, string>()
    const runtimeJs = generateSignalsRuntime({ features: { devtools: false, hydrationAudit: false, hmr: false } })
    const routerJs = `window.__stxRouterConfig={interceptAllLinks:true,screens:false,prefetch:true,prefetchVisible:false,progress:false,viewTransitions:false,revalidate:false,keepOpening:false,cache:true};\n${getRouterScript()}`

    function applyDefer(html: string): string {
      const result = deferScripts(html)
      for (const asset of result.assets)
        assets.set(`/_stx/${asset.filename}`, asset.contents)
      return result.html
    }

    function storeIndexBody(): string {
      return `
        <section id="store-index">
          <h1 id="page-heading">Store</h1>
          <a id="to-alpha" href="/store/alpha" data-stx-link>Alpha</a>
          <a id="to-beta" href="/store/beta" data-stx-link>Beta</a>
          <a id="to-brand" href="/brands/acme" data-stx-link>Acme</a>
        </section>`
    }

    function productBody(): string {
      return `
        <section id="product-page">
          <p id="page-slug" :text="slug()"></p>
          <div data-stx-scope="product_badge">
            <span id="badge-slug" :text="badgeSlug()"></span>
          </div>
          <script data-stx-scoped data-stx-run="always" data-stx-owner="product_badge">
            (function(){
              var root = document.querySelector('[data-stx-scope="product_badge"]');
              if (!root || typeof root.__stx_disposers === 'function') return;
              var current = (window.stx.useRoute().params || {}).slug || '';
              window.__badgeSeen = current;
              window.stx._scopes = window.stx._scopes || {};
              window.stx._scopes.product_badge = { badgeSlug: window.stx.state(current) };
            })();
          <\/script>
          <a id="to-alpha" href="/store/alpha" data-stx-link>Alpha</a>
          <a id="to-beta" href="/store/beta" data-stx-link>Beta</a>
          <a id="to-brand" href="/brands/acme" data-stx-link>Acme</a>
          <a id="to-store" href="/store" data-stx-link>Store</a>
        </section>`
    }

    function productPageSetup(): string {
      return `<script data-stx-scoped data-stx-page-setup>
        function __stx_setup_product() {
          var route = window.stx.useRoute();
          var slug = window.stx.derived(function() { return (route.params && route.params.slug) || ''; });
          return { slug: slug };
        }
        window.stx._latestSetup = __stx_setup_product;
      <\/script>`
    }

    function brandBody(): string {
      return `
        <section id="brand-page">
          <p id="brand-slug" :text="brandSlug()"></p>
          <a id="to-store-beta" href="/store/beta" data-stx-link>Store Beta</a>
          <a id="to-brand-zeta" href="/brands/zeta" data-stx-link>Brand Zeta</a>
        </section>`
    }

    function brandPageSetup(): string {
      return `<script data-stx-scoped data-stx-page-setup>
        function __stx_setup_brand() {
          var route = window.stx.useRoute();
          var brandSlug = window.stx.derived(function() { return (route.params && route.params.slug) || ''; });
          return { brandSlug: brandSlug };
        }
        window.stx._latestSetup = __stx_setup_brand;
      <\/script>`
    }

    function wrapDoc(layout: string, group: string, title: string, mainHtml: string, params?: Record<string, string>, pageSetup = ''): string {
      const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="stx-layout" content="layouts/${layout}.stx">
  <meta name="stx-layout-group" content="${group}">
  <title>${title}</title>
  <script data-stx-runtime src="/_stx/runtime.js"><\/script>
  ${params ? routeParamsInlineTag(params) : ''}
  <script data-stx-router src="/_stx/router.js"><\/script>
</head>
<body data-layout="${group}">
  <main data-stx-content>${mainHtml}</main>
  ${pageSetup}
</body>
</html>`
      return applyDefer(html)
    }

    function wrapFragment(mainHtml: string, params?: Record<string, string>, pageSetup = ''): string {
      // Mirrors packages/bun-plugin/src/serve.ts:5612: container content (with child
      // component setup) followed by clearStale, routeParams, and pageSetup.
      const clearStale = '<script data-stx-page data-stx-csp-script>if(window.stx)window.stx._latestSetup=null;<\/script>'
      const html = `${mainHtml}\n${clearStale}\n${params ? routeParamsInlineTag(params) : ''}\n${pageSetup}`
      return applyDefer(html)
    }

    // Verify deferScripts actually externalized data-stx-route-params into /_stx/modules.<hash>.js
    const sampleFrag = wrapFragment(productBody(), { slug: 'alpha' }, productPageSetup())
    expect(sampleFrag).toMatch(/<script[^>]*data-stx-route-params[^>]*src="\/_stx\/modules\.[0-9a-f]{16}\.js"/)

    const fixture = createBrowserFixture({
      overallTimeoutMs: 25_000,
      assertionTimeoutMs: 6000,
      createServer: () => Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
          const { pathname } = new URL(request.url)
          if (pathname === '/favicon.ico')
            return new Response(null, { status: 204 })
          if (pathname === '/_stx/runtime.js')
            return new Response(runtimeJs, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
          if (pathname === '/_stx/router.js')
            return new Response(routerJs, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
          if (assets.has(pathname)) {
            return new Response(assets.get(pathname)!, {
              headers: {
                'Content-Type': 'text/javascript; charset=utf-8',
                'Cache-Control': 'public, max-age=31536000, immutable',
              },
            })
          }

          const wantsFragment = request.headers.get('X-STX-Router') === 'true'
          const htmlHeaders = (layout: string, group: string, frag: boolean) => ({
            'Content-Type': 'text/html; charset=utf-8',
            ...(frag
              ? {
                  'X-STX-Fragment': 'true',
                  'X-STX-Runtime': 'true',
                  'X-STX-Layout': `layouts/${layout}.stx`,
                  'X-STX-Layout-Group': group,
                }
              : {}),
          })

          if (pathname === '/store') {
            const body = wantsFragment
              ? wrapFragment(storeIndexBody())
              : wrapDoc('app', 'app', 'Store', storeIndexBody())
            return new Response(body, { headers: htmlHeaders('app', 'app', wantsFragment) })
          }

          const productMatch = /^\/store\/([^/]+)$/.exec(pathname)
          if (productMatch) {
            const slug = decodeURIComponent(productMatch[1]!)
            const body = wantsFragment
              ? wrapFragment(productBody(), { slug }, productPageSetup())
              : wrapDoc('app', 'app', `Product ${slug}`, productBody(), { slug }, productPageSetup())
            return new Response(body, { headers: htmlHeaders('app', 'app', wantsFragment) })
          }

          const brandMatch = /^\/brands\/([^/]+)$/.exec(pathname)
          if (brandMatch) {
            const slug = decodeURIComponent(brandMatch[1]!)
            const body = wantsFragment
              ? wrapFragment(brandBody(), { slug }, brandPageSetup())
              : wrapDoc('other', 'other', `Brand ${slug}`, brandBody(), { slug }, brandPageSetup())
            return new Response(body, { headers: htmlHeaders('other', 'other', wantsFragment) })
          }

          return new Response('not found', { status: 404 })
        },
      }),
      createView: () => new WebView({ headless: true, backend: isolatedBrowserBackend(process.platform, 'chrome') }),
    })

    try {
      // 1. Cold load /store
      await fixture.view.navigate(`${fixture.url}store`)
      expect(await fixture.waitFor('Boolean(window.stx && window.stxRouter && document.getElementById("to-alpha"))', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('window.stx.useRoute().params')).toEqual({})

      // 2. Navigate client-side from /store -> /store/alpha (first [slug] page, non-prefetched)
      await fixture.view.evaluate('document.getElementById("to-alpha").click()')
      expect(await fixture.waitFor('location.pathname === "/store/alpha" && document.getElementById("page-slug")?.textContent === "alpha"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('({ params: window.stx.useRoute().params, page: document.getElementById("page-slug")?.textContent, badge: document.getElementById("badge-slug")?.textContent, badgeSeen: window.__badgeSeen })')).toEqual({
        params: { slug: 'alpha' },
        page: 'alpha',
        badge: 'alpha',
        badgeSeen: 'alpha',
      })

      // 3. Prefetch /store/beta via hover while still on /store/alpha:
      //    prefetching must populate the router cache WITHOUT clobbering alpha's live params.
      await fixture.view.evaluate('document.getElementById("to-beta").dispatchEvent(new Event("mouseover", { bubbles: true }))')
      expect(await fixture.waitFor('Boolean(window.stxRouter.cache["/store/beta"])', Boolean)).toBe(true)
      await Bun.sleep(100)
      expect(await fixture.view.evaluate('({ path: location.pathname, params: window.stx.useRoute().params, page: document.getElementById("page-slug")?.textContent })')).toEqual({
        path: '/store/alpha',
        params: { slug: 'alpha' },
        page: 'alpha',
      })

      // 4. Click the prefetched /store/beta link -> params must become { slug: "beta" }
      await fixture.view.evaluate('document.getElementById("to-beta").click()')
      expect(await fixture.waitFor('location.pathname === "/store/beta" && document.getElementById("page-slug")?.textContent === "beta"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('({ params: window.stx.useRoute().params, page: document.getElementById("page-slug")?.textContent, badge: document.getElementById("badge-slug")?.textContent, badgeSeen: window.__badgeSeen })')).toEqual({
        params: { slug: 'beta' },
        page: 'beta',
        badge: 'beta',
        badgeSeen: 'beta',
      })

      // 5. Revisit /store/alpha (previously visited [slug] URL) -> must re-run route params bundle
      await fixture.view.evaluate('document.getElementById("to-alpha").click()')
      expect(await fixture.waitFor('location.pathname === "/store/alpha" && document.getElementById("page-slug")?.textContent === "alpha"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('({ params: window.stx.useRoute().params, page: document.getElementById("page-slug")?.textContent, badge: document.getElementById("badge-slug")?.textContent })')).toEqual({
        params: { slug: 'alpha' },
        page: 'alpha',
        badge: 'alpha',
      })

      // 6. Prefetch and click a cross-layout [slug] link (/brands/acme, layout app -> layout other)
      await fixture.view.evaluate('document.getElementById("to-brand").dispatchEvent(new Event("mouseover", { bubbles: true }))')
      expect(await fixture.waitFor('Boolean(window.stxRouter.cache["/brands/acme"])', Boolean)).toBe(true)
      await Bun.sleep(100)
      expect(await fixture.view.evaluate('window.stx.useRoute().params')).toEqual({ slug: 'alpha' })

      await fixture.view.evaluate('document.getElementById("to-brand").click()')
      expect(await fixture.waitFor('location.pathname === "/brands/acme" && document.getElementById("brand-slug")?.textContent === "acme"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('({ layout: document.body.getAttribute("data-layout"), params: window.stx.useRoute().params, brand: document.getElementById("brand-slug")?.textContent })')).toEqual({
        layout: 'other',
        params: { slug: 'acme' },
        brand: 'acme',
      })

      // 7. Navigate from /brands/acme -> /brands/zeta (same layout "other", two [slug] URLs)
      await fixture.view.evaluate('document.getElementById("to-brand-zeta").click()')
      expect(await fixture.waitFor('location.pathname === "/brands/zeta" && document.getElementById("brand-slug")?.textContent === "zeta"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('window.stx.useRoute().params')).toEqual({ slug: 'zeta' })

      // 8. Navigate cross-layout back to /store/beta (layout other -> layout app), then to static /store
      await fixture.view.evaluate('document.getElementById("to-store-beta").click()')
      expect(await fixture.waitFor('location.pathname === "/store/beta" && document.getElementById("page-slug")?.textContent === "beta"', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('({ layout: document.body.getAttribute("data-layout"), params: window.stx.useRoute().params, badge: document.getElementById("badge-slug")?.textContent })')).toEqual({
        layout: 'app',
        params: { slug: 'beta' },
        badge: 'beta',
      })

      await fixture.view.evaluate('document.getElementById("to-store").click()')
      expect(await fixture.waitFor('location.pathname === "/store" && Boolean(document.getElementById("store-index"))', Boolean)).toBe(true)
      expect(await fixture.view.evaluate('window.stx.useRoute().params')).toEqual({})
    }
    finally {
      fixture.close()
    }
  }, 30_000)
})

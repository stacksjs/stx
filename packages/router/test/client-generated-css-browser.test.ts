import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { createBrowserFixture, isolatedBrowserBackend } from '../../stx/test-utils/browser-fixture'
import { getRouterScript } from '../src/client'

const ENGINES = process.platform === 'darwin' ? (['chrome', 'webkit'] as const) : (['chrome'] as const)

const HOME_CSS = '/_stx/css.1111111111111111.css'
const DEST_FAST_CSS = '/_stx/css.2222222222222222.css'
const DEST_SLOW_CSS = '/_stx/css.3333333333333333.css'

const FRAGMENT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-STX-Fragment': 'true',
  'X-STX-Runtime': '0',
  'X-STX-Layout': 'layouts/app',
  'X-STX-Layout-Group': 'app',
}

it.each(ENGINES)('stages no-store generated route stylesheets without restyling the outgoing page or flashing unstyled (%s, #2289)', async (engine) => {
  const counts = { home: 0, fast: 0, slow: 0 }
  const routerJs = `window.__stxRouterConfig={interceptAllLinks:true,screens:false,prefetch:false,progress:false,viewTransitions:false,revalidate:false,keepOpening:false,cache:false};\n${getRouterScript()}`

  const shell = (cssLinks: string, title: string) => `<!doctype html><html><head>
    <meta charset="utf-8">
    <meta name="stx-layout" content="layouts/app">
    <meta name="stx-layout-group" content="app">
    <title>${title}</title>
    <link rel="stylesheet" href="/app.css">
    ${cssLinks}
    <script src="/router.js"></script>
  </head><body>
    <main>
      <h1 class="heading">${title}</h1>
      <a id="to-home" href="/home" data-stx-link>Home</a>
      <a id="to-dest" href="/dest" data-stx-link>Dest</a>
    </main>
  </body></html>`

  const fragment = (cssLinks: string, title: string) =>
    `${cssLinks}<h1 class="heading">${title}</h1><a id="to-home" href="/home" data-stx-link>Home</a><a id="to-dest" href="/dest" data-stx-link>Dest</a>`

  const fixture = createBrowserFixture({
    overallTimeoutMs: 25_000,
    assertionTimeoutMs: 6000,
    createServer: () => Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        const { pathname } = url
        const noStoreCss = { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' }
        if (pathname === '/favicon.ico')
          return new Response(null, { status: 204 })
        if (pathname === '/app.css')
          return new Response('main { display: block }', { headers: noStoreCss })
        if (pathname === '/router.js')
          return new Response(routerJs, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
        if (pathname === HOME_CSS) {
          counts.home++
          if (counts.home > 1)
            await Bun.sleep(120)
          return new Response('.heading { color: rgb(10, 20, 30) }', { headers: noStoreCss })
        }
        if (pathname === DEST_FAST_CSS) {
          counts.fast++
          return new Response('.heading { letter-spacing: 7px; color: rgb(40, 50, 60) }', { headers: noStoreCss })
        }
        if (pathname === DEST_SLOW_CSS) {
          counts.slow++
          await Bun.sleep(160)
          return new Response('.heading { word-spacing: 5px }', { headers: noStoreCss })
        }
        const wantsFragment = request.headers.get('X-STX-Router') === 'true'
        if (pathname === '/home') {
          const links = `<link data-css="generated" rel="stylesheet" href="${HOME_CSS}">`
          return wantsFragment
            ? new Response(fragment(links, 'Home'), { headers: FRAGMENT_HEADERS })
            : new Response(shell(links, 'Home'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        }
        if (pathname === '/dest') {
          const links = `<link data-css="generated" rel="stylesheet" href="${DEST_FAST_CSS}"><link data-css="generated" rel="stylesheet" href="${DEST_SLOW_CSS}">`
          return wantsFragment
            ? new Response(fragment(links, 'Dest'), { headers: FRAGMENT_HEADERS })
            : new Response(shell(links, 'Dest'), { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
        }
        return new Response('not found', { status: 404 })
      },
    }),
    createView: () => new WebView({ headless: true, backend: isolatedBrowserBackend(process.platform, engine) }),
  })

  try {
    await fixture.view.navigate(`${fixture.url}home`)
    expect(await fixture.waitFor('Boolean(window.stxRouter && document.querySelector("main h1"))', Boolean)).toBe(true)

    // 1. Home -> Dest: two no-store generated sheets, second delayed 160ms.
    await fixture.view.evaluate(`(() => {
      window.__firstLoadCapture = null
      window.__outgoingFrames = []
      window.__navigateStyles = null
      document.addEventListener('load', (event) => {
        if (window.__firstLoadCapture) return
        const href = event.target && event.target.href ? String(event.target.href) : ''
        if (!href.endsWith(${JSON.stringify(DEST_FAST_CSS)})) return
        const h1 = document.querySelector('main h1')
        const cs = getComputedStyle(h1)
        window.__firstLoadCapture = [h1.textContent, cs.letterSpacing, cs.wordSpacing, cs.color]
      }, true)
      function sampleOutgoing() {
        const h1 = document.querySelector('main h1')
        if (!h1 || h1.textContent !== 'Home') return
        const cs = getComputedStyle(h1)
        window.__outgoingFrames.push([cs.letterSpacing, cs.wordSpacing, cs.color])
        requestAnimationFrame(sampleOutgoing)
      }
      window.addEventListener('stx:navigate', () => {
        const h1 = document.querySelector('main h1')
        const cs = getComputedStyle(h1)
        window.__navigateStyles = [h1.textContent, cs.letterSpacing, cs.wordSpacing, cs.color]
      }, { once: true })
      requestAnimationFrame(sampleOutgoing)
      document.getElementById('to-dest').click()
    })()`)

    expect(await fixture.waitFor('window.__navigateStyles !== null', Boolean)).toBe(true)
    expect(await fixture.view.evaluate('window.__firstLoadCapture')).toEqual(['Home', 'normal', '0px', 'rgb(10, 20, 30)'])
    expect(await fixture.view.evaluate('window.__outgoingFrames.length > 0 && window.__outgoingFrames.every(([ls, ws, c]) => ls === "normal" && ws === "0px" && c === "rgb(10, 20, 30)")')).toBe(true)
    expect(await fixture.view.evaluate('window.__navigateStyles')).toEqual(['Dest', '7px', '5px', 'rgb(40, 50, 60)'])
    expect(counts).toEqual({ home: 1, fast: 1, slow: 1 })

    // 2. Dest -> Home (A -> B -> A): HOME_CSS must move after DEST_FAST_CSS & DEST_SLOW_CSS
    // so Home's equal-specificity `.heading { color: rgb(10, 20, 30) }` wins immediately at
    // stx:navigate without changing Dest while HOME_CSS re-fetches over 120ms.
    await fixture.view.evaluate(`(() => {
      window.__returnLoadCapture = null
      window.__returnOutgoing = []
      window.__returnNavigate = null
      document.addEventListener('load', (event) => {
        if (window.__returnLoadCapture) return
        const href = event.target && event.target.href ? String(event.target.href) : ''
        if (!href.endsWith(${JSON.stringify(HOME_CSS)})) return
        const h1 = document.querySelector('main h1')
        const cs = getComputedStyle(h1)
        window.__returnLoadCapture = [h1.textContent, cs.color, cs.letterSpacing, cs.wordSpacing]
      }, true)
      function sampleDest() {
        const h1 = document.querySelector('main h1')
        if (!h1 || h1.textContent !== 'Dest') return
        const cs = getComputedStyle(h1)
        window.__returnOutgoing.push([cs.color, cs.letterSpacing, cs.wordSpacing])
        requestAnimationFrame(sampleDest)
      }
      window.addEventListener('stx:navigate', () => {
        const h1 = document.querySelector('main h1')
        const cs = getComputedStyle(h1)
        const order = [...document.head.querySelectorAll('link[data-css]')].map(l => new URL(l.href).pathname)
        const pending = document.head.querySelectorAll('link[data-stx-css-pending]').length
        window.__returnNavigate = { text: h1.textContent, color: cs.color, order, pending }
      }, { once: true })
      requestAnimationFrame(sampleDest)
      document.getElementById('to-home').click()
    })()`)

    expect(await fixture.waitFor('window.__returnNavigate !== null', Boolean)).toBe(true)
    expect(await fixture.view.evaluate('window.__returnLoadCapture')).toEqual(['Dest', 'rgb(40, 50, 60)', '7px', '5px'])
    expect(await fixture.view.evaluate('window.__returnOutgoing.length > 0 && window.__returnOutgoing.every(([c, ls, ws]) => c === "rgb(40, 50, 60)" && ls === "7px" && ws === "5px")')).toBe(true)
    expect(await fixture.view.evaluate('window.__returnNavigate')).toEqual({
      text: 'Home',
      color: 'rgb(10, 20, 30)',
      order: [DEST_FAST_CSS, DEST_SLOW_CSS, HOME_CSS],
      pending: 0,
    })
    expect(counts).toEqual({ home: 2, fast: 1, slow: 1 })
  }
  finally {
    fixture.close()
  }
}, 30_000)

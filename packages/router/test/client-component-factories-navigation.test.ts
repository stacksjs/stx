/**
 * Client-side navigation loads shared `<script data-stx-component-factories>`
 * preludes ahead of component invocation calls (#2391).
 *
 * When a layout `@include`s a partial with `<script client>` before `<main>`,
 * `injectComponentClientFactories()` inserts the shared factory prelude right
 * before the first scoped script in `<body>` (outside `<main>`). On a
 * same-layout full-document navigation (such as static/SSG builds):
 * - With `deferScripts: true`, the prelude is externalized to
 *   `/_stx/modules.<hash>.js`. Without treating `data-stx-component-factories`
 *   as a shared preloadable registry in `outsideExternalScripts`,
 *   `externalScriptAttributes`, `isRoutedSetupScript`, and
 *   `loadModuleRegistries`, `window.__stxComponentFactories` was never
 *   populated. Each component's `data-stx-factory-group` invocation failed and
 *   left `window.stx._scopes[cardId]` undefined, so page bindings inside a
 *   `<Card>` default slot stayed literal `{{ ... }}` with inert `@click` and
 *   `:disabled`.
 * - With `deferScripts: false`, the inline prelude sat in `<body>` outside
 *   `<main>`, so it was queued after `<main>`'s component invocation calls at
 *   the same execution rank and ran too late.
 */
import { WebView } from 'bun'
import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Window } from 'very-happy-dom'
import { generateStaticSite } from '../../stx/src/ssg'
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

describe('router: component factory preludes on client-side navigation (#2391)', () => {
  it('preloads externalized data-stx-component-factories in <body> ahead of stx:navigate and factory-group calls', async () => {
    const window = new Window({ url: 'http://localhost/' })
    window.document.write(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <main>
            <a id="to-account" href="/account" data-stx-link>Account</a>
          </main>
        </body>
      </html>
    `)
    ;(window as any).stx = {}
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
        if (src.includes('1111111111111111')) events.push('script:factories')
        if (src.includes('2222222222222222')) events.push('script:factory-group')
        if (src.includes('3333333333333333')) events.push('script:page-setup')
      }
      return res
    }

    // Mirrors SSG output with deferScripts: true when a layout includes a
    // partial with <script client> before <main>: the factory prelude lands in
    // <body> outside <main>.
    const accountDoc = `<!doctype html>
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <header data-stx-scope="stx_scope_AppNav_1_abc">Nav</header>
          <script data-stx-scoped data-stx-run="always" data-stx-component-factories defer src="/_stx/modules.1111111111111111.js" data-stx-externalized><\/script>
          <script data-stx-scoped data-stx-run="always" data-stx-owner="stx_scope_AppNav_1_abc" defer src="/_stx/modules.9999999999999999.js" data-stx-externalized><\/script>
          <main data-stx-content>
            <div data-stx-scope="stx_card_1">Card 1</div>
            <div data-stx-scope="stx_card_2">Card 2</div>
            <script data-stx-scoped data-stx-run="always" data-stx-factory-group defer src="/_stx/modules.2222222222222222.js" data-stx-externalized><\/script>
            <script data-stx-scoped data-stx-page-setup defer src="/_stx/modules.3333333333333333.js" data-stx-externalized><\/script>
          </main>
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
      fetch: async () => new Response(accountDoc, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    })

    new Function(getRouterScript())()

    // Hover prefetches /account: only the idempotent factory prelude preloads;
    // factory-group and page-setup must wait for navigation.
    const link = window.document.getElementById('to-account')!
    link.dispatchEvent(new window.Event('mouseover', { bubbles: true }))
    await tick()

    expect(events).toEqual(['script:factories'])

    const facScript = created.find(s => String(s.getAttribute?.('src') || '').includes('1111111111111111'))
    facScript?.onload?.()
    await tick(30)

    await (window as any).stxRouter.navigate('/account')
    await tick()

    expect(events).toEqual([
      'script:factories',
      'stx:navigate',
      'script:factory-group',
      'script:page-setup',
    ])
  })

  it('orders inline data-stx-component-factories ahead of component invocations and page setup on same-layout swaps', async () => {
    const window = new Window({ url: 'http://localhost/' })
    window.document.write(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main>Home</main></body>
      </html>
    `)
    ;(window as any).stx = {}
    ;(window as any).__stxRouterConfig = {
      cache: false,
      prefetch: false,
      progress: false,
      viewTransitions: false,
    }

    const created: any[] = []
    const createElement = window.document.createElement.bind(window.document)
    ;(window.document as any).createElement = (tag: string, ...rest: any[]) => {
      const el = (createElement as any)(tag, ...rest)
      if (String(tag).toLowerCase() === 'script')
        created.push(el)
      return el
    }

    const accountDoc = `<!doctype html>
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app.stx">
          <meta name="stx-layout-group" content="app">
        </head>
        <body>
          <header data-stx-scope="stx_scope_AppNav_1_abc">Nav</header>
          <script data-stx-scoped data-stx-run="always" data-stx-component-factories>
            (function(){var f=window.__stxComponentFactories=window.__stxComponentFactories||{};f["aaaaaaaaaaaaaaaa"]=function(){};})();
          <\/script>
          <main data-stx-content>
            <div data-stx-scope="stx_card_1">Card 1</div>
            <script data-stx-scoped data-stx-run="always" data-stx-owner="stx_card_1">window.__stxComponentFactories["aaaaaaaaaaaaaaaa"]("stx_card_1");<\/script>
            <script data-stx-scoped data-stx-page-setup>function __stx_setup_account(){return{}}window.stx._latestSetup=__stx_setup_account;<\/script>
          </main>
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
      fetch: async () => new Response(accountDoc, {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    })

    new Function(getRouterScript())()
    await (window as any).stxRouter.navigate('/account')
    await tick()

    const order = created
      .filter(s => s.hasAttribute && s.hasAttribute('data-stx-page'))
      .map((s) => {
        const text = String(s.textContent || '')
        if (text.includes('window.__stxComponentFactories=window.__stxComponentFactories')) return 'factories'
        if (text.includes('window.__stxComponentFactories["aaaaaaaaaaaaaaaa"]("stx_card_1")')) return 'call'
        if (text.includes('__stx_setup_account')) return 'setup'
        return 'other'
      })

    expect(order).toEqual(['factories', 'call', 'setup'])
  })

  for (const deferScriptsFlag of [true, false] as const) {
    it(`wires page bindings inside <Card> default slots after SPA navigation (deferScripts: ${deferScriptsFlag}, browser)`, async () => {
      const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stx-2391-browser-')))
      const origCwd = process.cwd()
      const compDir = path.resolve(origCwd, 'packages/components/src/ui')
      const outDir = path.join(tmp, 'dist')

      try {
        fs.mkdirSync(path.join(tmp, 'layouts'), { recursive: true })
        fs.mkdirSync(path.join(tmp, 'partials'), { recursive: true })
        fs.mkdirSync(path.join(tmp, 'pages'), { recursive: true })

        fs.writeFileSync(
          path.join(tmp, 'partials/AppNav.stx'),
          `<header><nav><a id="nav-home" href="/">Home</a><a id="nav-account" href="/account">Account</a></nav></header>
<script client>
  const navReady = state(true);
</script>`,
        )
        fs.writeFileSync(
          path.join(tmp, 'layouts/app.stx'),
          `<!doctype html>
<html>
<head><meta charset="utf-8"><title>App</title></head>
<body>
  @include('AppNav')
  <main data-stx-content>@yield('content')</main>
</body>
</html>`,
        )
        fs.writeFileSync(
          path.join(tmp, 'pages/index.stx'),
          `@extends('layouts/app')
@section('content')
<div id="home-page">
  <h1>Home</h1>
  <a id="go-account" href="/account" data-stx-link>Go to Account</a>
</div>
@endsection`,
        )
        fs.writeFileSync(
          path.join(tmp, 'pages/account.stx'),
          `@extends('layouts/app')
@section('content')
<div id="account-page">
  <Card padding="none">
    <p id="twofa-status">{{ twoFaEnabled() ? 'On. Sign-in needs a code from your authenticator app.' : 'Off.' }}</p>
    <button id="toggle-twofa" @click="toggleTwoFa()" :disabled="signingOut()">Toggle 2FA</button>
    <p id="signout-error">{{ signOutError() }}</p>
  </Card>
  <Card padding="none">
    <ul id="recovery-codes">
      <li :for="recoveryCode in recoveryCodes()">{{ recoveryCode }}</li>
    </ul>
  </Card>
  <a id="back-home" href="/" data-stx-link>Back Home</a>
</div>
<script client>
  const twoFaEnabled = state(true);
  const signingOut = state(false);
  const signOutError = state('');
  const recoveryCodes = state(['ABC-123', 'DEF-456']);
  function toggleTwoFa() {
    twoFaEnabled.set(!twoFaEnabled());
  }
</script>
@endsection`,
        )

        process.chdir(tmp)
        const built = await generateStaticSite({
          pagesDir: path.join(tmp, 'pages'),
          outputDir: outDir,
          partialsDir: path.join(tmp, 'partials'),
          componentsDir: compDir,
          deferScripts: deferScriptsFlag,
          cache: false,
          sitemap: false,
          robots: false,
          cleanOutput: true,
        })
        process.chdir(origCwd)
        expect(built.errors).toEqual([])

        const fixture = createBrowserFixture({
          overallTimeoutMs: 25_000,
          assertionTimeoutMs: 6000,
          createServer: () => Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch(request) {
              const { pathname } = new URL(request.url)
          const candidates = pathname === '/'
                ? [path.join(outDir, 'index.html')]
                : [
                    path.join(outDir, pathname.replace(/^\/+/, '')),
                    path.join(outDir, `${pathname.replace(/^\/+|\/+$/g, '')}.html`),
                    path.join(outDir, pathname.replace(/^\/+/, ''), 'index.html'),
                  ]
              const target = candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile())
              if (target) {
                const ext = path.extname(target)
                const contentType = ext === '.js'
                  ? 'text/javascript; charset=utf-8'
                  : ext === '.css'
                    ? 'text/css; charset=utf-8'
                    : 'text/html; charset=utf-8'
                return new Response(Bun.file(target), { headers: { 'Content-Type': contentType } })
              }
              return new Response('not found', { status: 404 })
            },
          }),
          createView: () => new WebView({ headless: true, backend: isolatedBrowserBackend(process.platform, 'chrome') }),
        })

        try {
          await fixture.view.navigate(`${fixture.url}`)
          expect(await fixture.waitFor('Boolean(window.stxRouter && document.getElementById("go-account"))', Boolean)).toBe(true)
          await fixture.view.evaluate('(() => { window.__pageErrors = []; window.addEventListener("error", e => window.__pageErrors.push(String(e.message))); return true })()')

          for (let visit = 1; visit <= 2; visit++) {
            await fixture.view.evaluate('document.getElementById("go-account").click()')
            expect(await fixture.waitFor('location.pathname === "/account" && document.getElementById("twofa-status")?.textContent === "On. Sign-in needs a code from your authenticator app."', Boolean)).toBe(true)

            const beforeClick = await fixture.view.evaluate(`({
              errors: window.__pageErrors,
              status: document.getElementById("twofa-status")?.textContent,
              rawClick: document.getElementById("toggle-twofa")?.hasAttribute("@click"),
              rawDisabled: document.getElementById("toggle-twofa")?.hasAttribute(":disabled"),
              codes: Array.from(document.querySelectorAll("#recovery-codes li")).map(el => el.textContent),
            })`)
            expect(beforeClick).toEqual({
              errors: [],
              status: 'On. Sign-in needs a code from your authenticator app.',
              rawClick: false,
              rawDisabled: false,
              codes: ['ABC-123', 'DEF-456'],
            })

            await fixture.view.evaluate('document.getElementById("toggle-twofa").click()')
            expect(await fixture.waitFor('document.getElementById("twofa-status")?.textContent === "Off."', Boolean)).toBe(true)

            if (visit === 1) {
              await fixture.view.evaluate('document.getElementById("back-home").click()')
              expect(await fixture.waitFor('location.pathname === "/" && Boolean(document.getElementById("go-account"))', Boolean)).toBe(true)
            }
          }
        }
        finally {
          fixture.close()
        }
      }
      finally {
        process.chdir(origCwd)
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    }, 30_000)
  }
})

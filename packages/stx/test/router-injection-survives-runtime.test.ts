import { describe, expect, it } from 'bun:test'
import { hasRouterScript, injectRouterScript } from '../src/runtime-injection'
import { renderString } from '../src/render'
import { injectRouterScript as injectStaticRouter } from '../src/site-builder/router'

/**
 * The signals runtime is inlined into every reactive page before the router is
 * injected, and it carries its own container selector — `[data-stx-router-
 * container]`. The guard that skips injection when the router is already there
 * used to test `template.includes('data-stx-router')`, which that selector
 * satisfies as a prefix.
 *
 * So the router was injected into a static page and silently skipped for an
 * interactive one: adding an `x-data` to a working page took its SPA
 * navigation away and put full document loads back, re-rendering the nav and
 * the head on every click.
 */
describe('router injection vs. the inlined signals runtime', () => {
  const RUNTIME_SELECTOR = 'document.querySelector("[data-stx-router-container]")'

  it('honors the explicit router opt-out in rendered pages and standalone sites', async () => {
    const html = '<html><body><main><a href="/second">Second</a></main></body></html>'
    const router = { enabled: false }

    expect(await injectRouterScript(html, { router })).toBe(html)
    expect(await injectStaticRouter(html, router)).toBe(html)
    expect(hasRouterScript(await renderString(html, {}, { options: { router } }))).toBe(false)
  })

  it('omits the router from a document that opts out in its head', async () => {
    const html = `<html><head><meta content='off' name='stx-router'></head><body><main>Settings</main></body></html>`
    expect(await injectRouterScript(html)).toBe(html)
    expect(await injectStaticRouter(html)).toBe(html)
    expect(hasRouterScript(await renderString(html))).toBe(false)
  })

  it('ignores opt-out markup in scripts, comments and inactive templates', async () => {
    const marker = '<meta name="stx-router" content="off">'
    const html = `<html><head><!--${marker}--><script>var sample='${marker}'</script><template>${marker}</template></head><body><main>Home</main></body></html>`
    expect(hasRouterScript(await injectRouterScript(html))).toBe(true)
  })

  it('does not mistake the runtime\'s container selector for an injected router', () => {
    expect(hasRouterScript(`<script>var c=${RUNTIME_SELECTOR};</script>`)).toBe(false)
  })

  it('still injects into a page that carries the runtime', async () => {
    const page = `<html><body><main data-stx-content>hi</main>`
      + `<script data-stx-runtime>var c=${RUNTIME_SELECTOR};</script></body></html>`

    const out = await injectRouterScript(page)

    expect(out).toMatch(/<script[^>]*\sdata-stx-router[\s=>]/)
  })

  it('recognises a real router tag and injects only once', async () => {
    const page = `<html><body><script data-stx-router src="/_stx/router.js"></script></body></html>`

    expect(hasRouterScript(page)).toBe(true)
    expect(await injectRouterScript(page)).toBe(page)
  })

  it('recognises the inline router form', () => {
    expect(hasRouterScript('<html><body><script data-stx-router>;(function(){})()</script></body></html>')).toBe(true)
  })

  it('keeps recognising the router client by its own guard when the attribute is absent', () => {
    expect(hasRouterScript('<script>if(window.__stxRouter)return;</script>')).toBe(true)
  })
})

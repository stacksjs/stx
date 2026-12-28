import { WebView } from 'bun'
import { expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { getRouterScript } from '../../../router/src/client'
import { getServeClientAsset, getServeModuleBundle } from '../../src/caching'
import { getCssServeAsset } from '../../src/dev-server/ts-css'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'
import { isolatedBrowserBackend } from '../../test-utils/browser-fixture'

it('uses fresh server data with a shared setup across full-document router swaps', async () => {
  const dir = createTempDir('stx-shared-page-setup-')
  const view = new WebView({ headless: true, backend: isolatedBrowserBackend() })
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    await Bun.write(join(dir, 'counter-label.ts'), 'export const counterLabel = "Count"')
    const template = `<script server>defineClientPayload({ initialCount })</script>
    <!doctype html><html><head></head><body><main>
      <output id="count" :class="tone()">{{ label() }}</output>
      <script client>
        import { counterLabel } from './counter-label'
        const description = "${'shared-setup-body-'.repeat(300)}"
        const tone = state('font-bold')
        const count = state(initialCount)
        const label = derived(() => counterLabel + ': ' + count())
        onDestroy(() => { window.leftCounter = (window.leftCounter || 0) + 1 })
      </script>
    </main></body></html>`
    const slowTemplate = `<!doctype html><html><head></head><body><main>
      <output id="slow">{{ status() }}</output>
      <script client>
        const description = "${'slow-setup-body-'.repeat(300)}"
        const status = state('Ready')
      </script>
    </main></body></html>`
    const router = `<script>window.__stxRouterConfig={container:'main',viewTransitions:false,progress:false,prefetch:false}</script><script>${getRouterScript()}</script>`
    const pages = new Map<string, string>()
    const options = { buildMode: 'serve', externalizePageSetup: true, cache: false } as const
    for (const [page, initialCount] of [['/first', 3], ['/second', 9], ['/slow', null]] as const) {
      const html = initialCount === null
        ? await processDirectives(slowTemplate, {}, join(dir, 'slow.stx'), options, new Set())
        : await processDirectives(template, { initialCount }, join(dir, 'counter.stx'), options, new Set())
      const close = html.lastIndexOf('</body>')
      expect(close).toBeGreaterThan(-1)
      if (initialCount !== null)
        expect(html).toContain('data-stx-client-payload')
      pages.set(page, html.slice(0, close) + router + html.slice(close))
    }
    const factoryLink = (html: string) => /data-stx-page-factory src="([^"]+)"/.exec(html)?.[1]
    const factory = factoryLink(pages.get('/first')!)
    expect(factory).toBeDefined()
    expect(factoryLink(pages.get('/second')!)).toBe(factory)
    const slowFactory = factoryLink(pages.get('/slow')!)
    expect(slowFactory).toBeDefined()
    expect(slowFactory).not.toBe(factory)

    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname
        if (pathname === slowFactory)
          await Bun.sleep(400)
        if (pages.has(pathname))
          return new Response(pages.get(pathname), { headers: { 'content-type': 'text/html; charset=utf-8' } })
        const match = /^\/_stx\/(modules|runtime|css)\.([0-9a-f]{16})\.(js|css)$/.exec(pathname)
        if (match) {
          const [, kind, hash] = match
          const content = kind === 'modules' ? getServeModuleBundle(hash)
            : kind === 'css' ? getCssServeAsset(hash)
            : (await getServeClientAsset('runtime')).content
          if (content !== undefined)
            return new Response(content, { headers: { 'content-type': kind === 'css' ? 'text/css' : 'text/javascript' } })
        }
        return new Response(null, { status: 404 })
      },
    })

    const renderedCount = async (expected: string) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await view.evaluate('document.querySelector("#count")?.textContent') === expected)
          return
        await Bun.sleep(25)
      }
      expect(await view.evaluate('document.querySelector("#count")?.textContent')).toBe(expected)
    }
    await view.navigate(`http://localhost:${server.port}/first`)
    await renderedCount('Count: 3')
    for (let attempt = 0; attempt < 100 && !await view.evaluate('!!window.stxRouter'); attempt++)
      await Bun.sleep(25)
    expect(await view.evaluate('!!window.stxRouter')).toBe(true)
    expect(await view.evaluate('getComputedStyle(document.querySelector("#count")).fontWeight')).toBe('700')
    await view.evaluate('(() => { window.sharedSetupTestMarker = true; window.stxRouter.navigate("/second"); return true })()')
    await renderedCount('Count: 9')
    expect(await view.evaluate('window.sharedSetupTestMarker')).toBe(true)
    await view.evaluate('(() => { window.stxRouter.navigate("/first"); return true })()')
    await renderedCount('Count: 3')

    // A page is not shown before its setup has arrived: on screen without it,
    // it answers nothing, and the page being left is still running.
    await view.evaluate(`(() => {
      window.leftCounter = 0
      const watch = setInterval(() => {
        const output = document.querySelector('#slow')
        if (!output) return
        clearInterval(watch)
        window.slowSetupLoaded = Object.keys(window).filter(key => key.startsWith('__stx_page_factory_')).length === 2
      }, 1)
      window.stxRouter.navigate('/slow')
      return true
    })()`)
    for (let attempt = 0; attempt < 100 && await view.evaluate('document.querySelector("#slow")?.textContent') !== 'Ready'; attempt++)
      await Bun.sleep(25)
    expect(await view.evaluate('document.querySelector("#slow")?.textContent')).toBe('Ready')
    // A hidden view runs its timers late, so the page's own check can land after this one.
    for (let attempt = 0; attempt < 100 && await view.evaluate('window.slowSetupLoaded') === undefined; attempt++)
      await Bun.sleep(25)
    expect(await view.evaluate('window.slowSetupLoaded')).toBe(true)
    expect(await view.evaluate('window.leftCounter')).toBe(1)
  }
  finally {
    view.close()
    server?.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

it('emits a valid minified shared page factory under NODE_ENV=production (#2366)', async () => {
  const dir = createTempDir('stx-shared-page-setup-prod-')
  const view = new WebView({ headless: true, backend: isolatedBrowserBackend() })
  const prevNodeEnv = process.env.NODE_ENV
  let server: ReturnType<typeof Bun.serve> | undefined
  try {
    process.env.NODE_ENV = 'production'
    const template = `<script server>defineClientPayload({ initialCount })</script>
    <!doctype html><html><head></head><body><main>
      <output id="count">{{ label() }}</output>
      <script client>
        // Production comment that minification should strip without dropping the factory
        const padding = "${'prod-shared-setup-'.repeat(300)}"
        const count = state(initialCount)
        const label = derived(() => 'Prod: ' + count() + ' (' + padding.length + ')')
      </script>
    </main></body></html>`

    const html = await processDirectives(
      template,
      { initialCount: 42 },
      join(dir, 'prod.stx'),
      { buildMode: 'serve', externalizePageSetup: true, cache: false },
      new Set(),
    )

    const factorySrc = /data-stx-page-factory src="([^"]+)"/.exec(html)?.[1]
    expect(factorySrc).toBeDefined()
    const hash = /^\/_stx\/modules\.([0-9a-f]{16})\.js$/.exec(factorySrc!)?.[1]
    expect(hash).toBeDefined()

    const bundle = getServeModuleBundle(hash!)
    expect(bundle).toBeDefined()
    expect(bundle).not.toMatch(/window\.__stx_page_factory_\w+\s*=\s*;/)
    expect(bundle).toMatch(/^window\.__stx_page_factory_\w+=function\([^)]*\)\{/)
    expect(bundle).not.toContain('Production comment that minification should strip')
    // Must parse cleanly as classic JS without throwing SyntaxError.
    // eslint-disable-next-line no-new-func
    expect(() => new Function(bundle!)).not.toThrow()

    server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname
        if (pathname === '/')
          return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
        const match = /^\/_stx\/(modules|runtime|css)\.([0-9a-f]{16})\.(js|css)$/.exec(pathname)
        if (match) {
          const [, kind, assetHash] = match
          const content = kind === 'modules' ? getServeModuleBundle(assetHash)
            : kind === 'css' ? getCssServeAsset(assetHash)
            : (await getServeClientAsset('runtime')).content
          if (content !== undefined)
            return new Response(content, { headers: { 'content-type': kind === 'css' ? 'text/css' : 'text/javascript' } })
        }
        return new Response(null, { status: 404 })
      },
    })

    await view.navigate(`http://localhost:${server.port}/`)
    const expected = `Prod: 42 (${'prod-shared-setup-'.repeat(300).length})`
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await view.evaluate('document.querySelector("#count")?.textContent') === expected)
        break
      await Bun.sleep(25)
    }
    expect(await view.evaluate('document.querySelector("#count")?.textContent')).toBe(expected)
  }
  finally {
    if (prevNodeEnv === undefined)
      delete process.env.NODE_ENV
    else
      process.env.NODE_ENV = prevNodeEnv
    view.close()
    server?.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
}, 30_000)

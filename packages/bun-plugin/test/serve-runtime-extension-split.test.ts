/**
 * End-to-end live `serve()` verification for splitting optional `data` and
 * `overlays` runtime extensions out of the initial workspace runtime (#2316).
 */
import { describe, expect, it } from 'bun:test'
import { WebView } from 'bun'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deferredDocumentHeader, deferredFragmentHeader } from '../../stx/src/fragment-protocol'

function freePort(): number {
  const socket = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() })
  const port = socket.port
  socket.stop(true)
  return port
}

async function waitForServer(url: string, child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>): Promise<Response> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(await new Response(child.stderr).text())
    const response = await fetch(url).catch(() => undefined)
    if (response) return response
    await Bun.sleep(25)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function waitForExpr(view: WebView, expression: string, attempts = 300): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (await view.evaluate(`Boolean(${expression})`)) return true
    await Bun.sleep(25)
  }
  return false
}

describe('live serve() optional runtime extension splitting (#2316)', () => {
  it('ships a lean base runtime under hash-only CSP and loads overlays/data extensions on demand via deferred request fragments', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stx-serve-runtime-split-'))
    const port = freePort()
    const base = `http://127.0.0.1:${port}`
    let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
    let browser: WebView | undefined
    try {
      await Bun.write(join(root, 'stx.config.ts'), `export default {
        deferScripts: true,
        serveDeferredFragments: true,
        componentsDir: 'components',
        csp: {
          enabled: true,
          precompile: true,
          useHashes: true,
          addMetaTag: true,
          directives: {
            'default-src': ["'self'"],
            'script-src': ["'none'"],
            'style-src': ["'self'", "'unsafe-inline'"],
          },
        },
      }`)

      await Bun.write(join(root, 'components/DrawerPanel.stx'), `<script client>
        function openWorkspaceDrawer() {
          window.__drawerOpened = false
          const res = window.stx.drawer.open('workspace-drawer')
          window.__drawerOpened = Boolean(res) || typeof window.stx.drawer.open === 'function'
        }
      </script>
      <div data-stx-drawer="workspace-drawer">
        <button id="open-drawer-btn" @click="openWorkspaceDrawer()">Open Drawer</button>
      </div>`)

      await Bun.write(join(root, 'components/FeedPanel.stx'), `<script client>
        const feed = useFetch('/api/feed', { immediate: false, initialData: { count: 42 } })
        const feedCount = derived(() => feed.data()?.count ?? 0)
      </script>
      <output id="feed-count" x-text="feedCount"></output>`)

      await Bun.write(join(root, 'views/index.stx'), `<script client>
        import { loadStaticFragment } from ${JSON.stringify(join(import.meta.dir, '../../stx/src/static-fragment-client.ts'))}
        window.__violations = []
        window.__errors = []
        window.addEventListener('securitypolicyviolation', e => window.__violations.push(e.violatedDirective + ':' + e.blockedURI))
        window.addEventListener('error', e => window.__errors.push(String(e.message || e.error)))
        const count = state(0)
        window.loadDrawer = () => loadStaticFragment(document.querySelector('#drawer-host'))
        window.loadFeed = () => loadStaticFragment(document.querySelector('#feed-host'))
      </script>
      <!doctype html><html><head><title>Workspace Split</title></head><body><main>
        <button id="counter" @click="count.update(n => n + 1)" x-text="count"></button>
        <section id="drawer-host" data-stx-defer-fragment="drawer-panel">
          <DrawerPanel />
        </section>
        <section id="feed-host" data-stx-defer-fragment="feed-panel">
          <FeedPanel />
        </section>
      </main></body></html>`)

      await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false })
`)

      child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
      const pageRes = await waitForServer(base, child)
      expect(pageRes.status).toBe(200)
      const html = await pageRes.text()

      // Initial shell links the lean base runtime at /_stx/runtime.<hash>.js and omits optional extensions.
      const runtimeMatch = html.match(/<script\b[^>]*data-stx-runtime[^>]*src="(\/_stx\/runtime\.[0-9a-f]{16}\.js)"[^>]*>/)
      expect(runtimeMatch).not.toBeNull()
      expect(html).not.toContain('data-stx-runtime-ext="overlays"')
      expect(html).not.toContain('data-stx-runtime-ext="data"')

      const leanRes = await fetch(base + runtimeMatch![1])
      expect(leanRes.status).toBe(200)
      expect(leanRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
      const leanEtag = leanRes.headers.get('etag')!
      expect(leanEtag).toBeTruthy()
      const revalidate = await fetch(base + runtimeMatch![1], { headers: { 'If-None-Match': leanEtag } })
      expect(revalidate.status).toBe(304)

      const leanCode = await leanRes.text()
      const fullCode = await (await fetch(`${base}/_stx/runtime.js`)).text()
      const leanGz = Bun.gzipSync(Buffer.from(leanCode)).length
      const fullGz = Bun.gzipSync(Buffer.from(fullCode)).length
      // Lean initial runtime stays well under 60 KiB gz and saves > 18 KiB gz over the full runtime.
      expect(leanGz).toBeLessThan(50_000)
      expect(fullGz - leanGz).toBeGreaterThan(18_000)

      // Check deferred fragments attach only their respective extensions and are authorized by the shell CSP policy.
      const docId = html.match(/data-stx-fragment-document="([^"]+)"/)?.[1]
      expect(docId).toBeTruthy()
      const policy = html.match(/<meta data-stx-csp-policy[^>]*content="([^"]+)"/)?.[1] ?? ''
      expect(policy.split(';').find(d => d.trim().startsWith('script-src '))).not.toMatch(/'self'|'unsafe-inline'|'unsafe-eval'/)

      const drawerFragRes = await fetch(base, {
        headers: { [deferredFragmentHeader]: 'drawer-panel', [deferredDocumentHeader]: docId! },
      })
      const drawerFragHtml = ((await drawerFragRes.json()) as { html: string }).html
      const overlaysTag = drawerFragHtml.match(/<script\b[^>]*data-stx-runtime-ext="overlays"[^>]*src="(\/_stx\/modules\.[0-9a-f]{16}\.js)"[^>]*integrity="(sha256-[^"]+)"[^>]*>/)
      expect(overlaysTag).not.toBeNull()
      expect(drawerFragHtml).not.toContain('data-stx-runtime-ext="data"')
      const overlaysCode = await (await fetch(base + overlaysTag![1])).text()
      const overlaysIntegrity = `sha256-${createHash('sha256').update(overlaysCode).digest('base64')}`
      expect(overlaysTag![2]).toBe(overlaysIntegrity)
      expect(policy).toContain(`'${overlaysIntegrity}'`)

      const feedFragRes = await fetch(base, {
        headers: { [deferredFragmentHeader]: 'feed-panel', [deferredDocumentHeader]: docId! },
      })
      const feedFragHtml = ((await feedFragRes.json()) as { html: string }).html
      const dataTag = feedFragHtml.match(/<script\b[^>]*data-stx-runtime-ext="data"[^>]*src="(\/_stx\/modules\.[0-9a-f]{16}\.js)"[^>]*integrity="(sha256-[^"]+)"[^>]*>/)
      expect(dataTag).not.toBeNull()
      expect(feedFragHtml).not.toContain('data-stx-runtime-ext="overlays"')
      const dataCode = await (await fetch(base + dataTag![1])).text()
      const dataIntegrity = `sha256-${createHash('sha256').update(dataCode).digest('base64')}`
      expect(dataTag![2]).toBe(dataIntegrity)
      expect(policy).toContain(`'${dataIntegrity}'`)

      // Real browser check under strict hash-only CSP.
      const backend = process.platform === 'darwin' ? { type: 'webkit' as const } : { type: 'chrome' as const, url: false as const }
      browser = new WebView({ headless: true, backend })
      await browser.navigate(base)

      if (!await waitForExpr(browser, 'window.loadDrawer && document.querySelector("#counter")?.textContent === "0"'))
        throw new Error(`Landing page failed to hydrate: ${String(await browser.evaluate('JSON.stringify({ stx: typeof window.stx, errors: window.__errors, violations: window.__violations })'))}`)

      // Initial page works with lean runtime; optional overlay and data APIs are absent.
      expect(await browser.evaluate('JSON.stringify([typeof window.stx.drawer, typeof window.stx.useFetch])')).toBe('["undefined","undefined"]')
      await browser.evaluate('document.querySelector("#counter").click()')
      expect(await waitForExpr(browser, 'document.querySelector("#counter")?.textContent === "1"')).toBe(true)

      // Loading the drawer fragment fetches only the overlays extension and hydrates cleanly.
      await browser.evaluate('window.loadDrawer()')
      if (!await waitForExpr(browser, 'Boolean(document.querySelector("#open-drawer-btn")) && typeof window.stx.drawer?.open === "function"'))
        throw new Error(`Drawer fragment failed: ${String(await browser.evaluate('JSON.stringify({ drawer: typeof window.stx.drawer, errors: window.__errors, violations: window.__violations })'))}`)
      expect(await browser.evaluate('typeof window.stx.useFetch')).toBe('undefined')
      await browser.evaluate('document.querySelector("#open-drawer-btn").click()')
      expect(await waitForExpr(browser, 'window.__drawerOpened === true')).toBe(true)

      // Loading the feed fragment fetches the data extension and binds useFetch/derived cleanly.
      await browser.evaluate('window.loadFeed()')
      if (!await waitForExpr(browser, 'document.querySelector("#feed-count")?.textContent === "42" && typeof window.stx.useFetch === "function"'))
        throw new Error(`Feed fragment failed: ${String(await browser.evaluate('JSON.stringify({ feed: document.querySelector("#feed-count")?.textContent, useFetch: typeof window.stx.useFetch, errors: window.__errors, violations: window.__violations })'))}`)

      expect(await browser.evaluate('JSON.stringify([window.__errors, window.__violations])')).toBe('[[],[]]')
    }
    finally {
      browser?.close()
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('loads split runtime extensions on demand during routed SPA navigation between pages', async () => {
    const root = await mkdtemp(join(tmpdir(), 'stx-serve-spa-runtime-split-'))
    const port = freePort()
    const base = `http://127.0.0.1:${port}`
    let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined
    let browser: WebView | undefined
    try {
      await Bun.write(join(root, 'stx.config.ts'), `export default {
        deferScripts: true,
        componentsDir: 'components',
      }`)

      await Bun.write(join(root, 'views/index.stx'), `<script client>
        const label = state('home')
        window.__spaAlive = 'initial-document'
      </script>
      <!doctype html><html><head><title>Home</title></head><body>
        <nav><a id="to-data" href="/data">Data Page</a></nav>
        <main><p id="home-label" x-text="label"></p></main>
      </body></html>`)

      await Bun.write(join(root, 'views/data.stx'), `<script client>
        const query = useQuery('/api/items', { immediate: false, initialData: { items: ['alpha', 'beta'] } })
        const summary = derived(() => (query.data()?.items ?? []).join(','))
      </script>
      <!doctype html><html><head><title>Data</title></head><body>
        <nav><a id="to-home" href="/">Home</a></nav>
        <main><p id="data-summary" x-text="summary"></p></main>
      </body></html>`)

      await Bun.write(join(root, 'driver.ts'), `
import { serve } from ${JSON.stringify(join(import.meta.dir, '../src/serve.ts'))}
import * as stx from ${JSON.stringify(join(import.meta.dir, '../../stx/src/index.ts'))}
serve({ patterns: ['views'], port: ${port}, stxModule: stx, quiet: true, imageWarmup: false, watch: false })
`)

      child = Bun.spawn([process.execPath, 'driver.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
      const homeRes = await waitForServer(base, child)
      expect(homeRes.status).toBe(200)
      const homeHtml = await homeRes.text()
      expect(homeHtml).not.toContain('data-stx-runtime-ext=')

      // Verify the SPA fragment response for /data prepends the data extension script.
      const spaFragRes = await fetch(`${base}/data`, { headers: { 'X-STX-Router': 'true' } })
      expect(spaFragRes.headers.get('X-STX-Fragment')).toBe('true')
      const spaFragHtml = await spaFragRes.text()
      expect(spaFragHtml).toMatch(/<script defer data-stx-runtime-ext="data" src="\/_stx\/modules\.[0-9a-f]{16}\.js"><\/script>/)
      expect(spaFragHtml).not.toContain('data-stx-runtime-ext="overlays"')

      const backend = process.platform === 'darwin' ? { type: 'webkit' as const } : { type: 'chrome' as const, url: false as const }
      browser = new WebView({ headless: true, backend })
      await browser.navigate(base)

      expect(await waitForExpr(browser, 'document.querySelector("#home-label")?.textContent === "home"')).toBe(true)
      expect(await browser.evaluate('typeof window.stx.useQuery')).toBe('undefined')

      // Click link to perform an SPA swap to /data; router loads data extension before running setup.
      await browser.evaluate('document.querySelector("#to-data").click()')
      if (!await waitForExpr(browser, 'document.querySelector("#data-summary")?.textContent === "alpha,beta"'))
        throw new Error(`SPA swap to /data failed: ${String(await browser.evaluate('JSON.stringify({ path: location.pathname, summary: document.querySelector("#data-summary")?.textContent, useQuery: typeof window.stx?.useQuery, spaAlive: window.__spaAlive })'))}`)
      expect(await browser.evaluate('window.__spaAlive')).toBe('initial-document')
      expect(await browser.evaluate('typeof window.stx.useQuery')).toBe('function')
      expect(await browser.evaluate('typeof window.stx.overlays')).toBe('undefined')
    }
    finally {
      browser?.close()
      child?.kill()
      await child?.exited
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})

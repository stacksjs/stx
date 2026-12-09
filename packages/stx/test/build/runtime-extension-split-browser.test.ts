import { expect, it } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../../components/test/support/browser-page'
import { getServeModuleBundle, servedClientAssetContent } from '../../src/caching'
import { finalizeCspDocument, hashedCspHeader } from '../../src/csp-hashes'
import { deferredFragmentHeader } from '../../src/fragment-protocol'
import { processDirectives } from '../../src/process'
import { createRequestFragmentStore } from '../../src/request-fragment-store'
import { injectRouterScript } from '../../src/runtime-injection'
import { authorizeServeScripts, prepareServePageAssets, splitServeRuntimeExtensions } from '../../src/serve-page-assets'
import { prepareRequestFragments } from '../../src/static-fragments'

const FRAGMENT_LOADER = resolve(import.meta.dir, '../../src/static-fragment-client.ts')

function mimeFor(pathname: string): string {
  if (pathname.endsWith('.js')) return 'text/javascript; charset=utf-8'
  if (pathname.endsWith('.css')) return 'text/css; charset=utf-8'
  if (pathname.endsWith('.json')) return 'application/json; charset=utf-8'
  return 'text/html; charset=utf-8'
}

it('splits optional data and overlays out of the initial workspace runtime across static fragments, SPA navigation, and hash CSP (#2316)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-runtime-split-ssg-'))
  const pagesDir = join(root, 'pages')
  const componentsDir = join(root, 'components')
  const outDir = join(root, 'dist')
  mkdirSync(pagesDir, { recursive: true })
  mkdirSync(componentsDir, { recursive: true })

  const csp = {
    enabled: true,
    precompile: true,
    useHashes: true,
    addMetaTag: false,
    directives: {
      'default-src': ['\'self\''],
      'script-src': ['\'none\''],
      'style-src': ['\'self\'', '\'unsafe-inline\''],
    },
  }

  // Deferred overlay panel component whose code lives in a static fragment.
  writeFileSync(join(componentsDir, 'OverlayPanel.stx'), `<script client>
import { loadStaticFragment } from ${JSON.stringify(FRAGMENT_LOADER)}
const hostRef = useRef('host')
const opened = state(false)
async function reveal() {
  const host = hostRef.current
  if (host?.hasAttribute('data-stx-fragment'))
    await loadStaticFragment(host)
  opened.set(true)
}
</script>
<div class="overlay-panel-wrapper">
  <button id="load-overlay-btn" @click="reveal()">Load overlay panel</button>
  <div id="overlay-fragment-host" ref="host" data-stx-defer-fragment><slot /></div>
</div>`)

  writeFileSync(join(componentsDir, 'ToastAction.stx'), `<script client>
const toastCount = state(0)
function triggerOverlay() {
  const t = useToast()
  t.success('Saved changes')
  modal.open('settings-modal')
  toastCount.set(toastCount() + 1)
  window.__overlayTriggered = {
    count: toastCount(),
    hasOverlays: typeof window.stx.overlays?.open === 'function',
    hasToast: typeof window.stx.useToast === 'function',
    modalOpen: document.querySelector('[data-stx-modal="settings-modal"]')?.style.display !== 'none',
  }
}
</script>
<div class="toast-action">
  <button id="trigger-overlay-btn" @click="triggerOverlay()">Open modal & toast</button>
  <div data-stx-modal="settings-modal" style="display:none"><p>Settings modal body</p></div>
</div>`)

  // Page 1: Lean workspace landing page — uses core state/bindings only on initial load,
  // while its deferred static fragment uses overlays/toast/modal.
  writeFileSync(join(pagesDir, 'index.stx'), `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Workspace</title></head>
<body>
  <nav>
    <a id="nav-home" href="/" data-stx-link>Home</a>
    <a id="nav-data" href="/data" data-stx-link>Data</a>
  </nav>
  <main data-stx-content>
    <section data-page="home">
      <p id="counter-value" :text="count()"></p>
      <button id="inc-btn" @click="count.set(count() + 1)">Increment</button>
      <OverlayPanel>
        <ToastAction />
      </OverlayPanel>
    </section>
  </main>
  <script client>
    const count = state(1)
    window.__errors ??= []
    window.__violations ??= []
    if (!window.__listenersInstalled) {
      window.__listenersInstalled = true
      window.addEventListener('error', e => window.__errors.push(String(e.message)))
      window.addEventListener('unhandledrejection', e => window.__errors.push('rejection: ' + String(e.reason)))
      window.addEventListener('securitypolicyviolation', e => window.__violations.push(e.violatedDirective))
    }
  </script>
</body>
</html>`)

  // Page 2: SPA destination route using synchronous useQuery() from the data extension.
  writeFileSync(join(pagesDir, 'data.stx'), `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Data</title></head>
<body>
  <nav>
    <a id="nav-home" href="/" data-stx-link>Home</a>
    <a id="nav-data" href="/data" data-stx-link>Data</a>
  </nav>
  <main data-stx-content>
    <section data-page="data">
      <p id="query-result" :text="items.data()?.label || 'loading'"></p>
    </section>
    <script client>
      const items = useQuery('/api/items')
      window.__dataPageMounted = typeof window.stx.useQuery === 'function'
    </script>
  </main>
</body>
</html>`)

  // Build with stx.config.ts so generateStaticSite runs with CSP precompile + useHashes enabled.
  writeFileSync(join(root, 'stx.config.ts'), `export default {
  csp: ${JSON.stringify(csp)},
  componentsDir: 'components',
  cache: false,
  deferScripts: true,
  router: { enabled: true },
}\n`)
  const stxSrc = resolve(import.meta.dir, '../../src')
  writeFileSync(join(root, 'build.ts'), `import { generateStaticSite } from ${JSON.stringify(join(stxSrc, 'ssg.ts'))}
const result = await generateStaticSite({
  pagesDir: 'pages',
  componentsDir: 'components',
  outputDir: 'dist',
  cache: false,
  sitemap: false,
  robots: false,
  deferScripts: true,
  emitStaticFragments: true,
  minify: false,
})
if (result.failedCount > 0) process.exit(1)
`)

  try {
    const child = Bun.spawn([process.execPath, 'run', 'build.ts'], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect({ exit, error: exit ? stdout + stderr : '' }).toEqual({ exit: 0, error: '' })

    const stxFiles = readdirSync(join(outDir, '_stx'))
    const baseRuntimeFile = stxFiles.find(f => /^runtime\.[0-9a-f]+\.js$/.test(f))
    const dataExtFile = stxFiles.find(f => /^runtime-data\.[0-9a-f]+\.js$/.test(f))
    const overlaysExtFile = stxFiles.find(f => /^runtime-overlays\.[0-9a-f]+\.js$/.test(f))
    expect(baseRuntimeFile).toBeDefined()
    expect(dataExtFile).toBeDefined()
    expect(overlaysExtFile).toBeDefined()

    const indexHtml = readFileSync(join(outDir, 'index.html'), 'utf8')
    const dataHtmlPath = existsSync(join(outDir, 'data/index.html'))
      ? join(outDir, 'data/index.html')
      : join(outDir, 'data.html')
    const dataHtml = readFileSync(dataHtmlPath, 'utf8')
    expect(indexHtml).toContain(`/_stx/${baseRuntimeFile}`)
    expect(indexHtml).not.toContain(`/_stx/${dataExtFile}`)
    expect(indexHtml).not.toContain(`/_stx/${overlaysExtFile}`)
    expect(dataHtml).toContain(`/_stx/${dataExtFile}`)
    expect(dataHtml).not.toContain(`/_stx/${overlaysExtFile}`)

    const baseGz = Bun.gzipSync(readFileSync(join(outDir, '_stx', baseRuntimeFile!))).length
    const dataGz = Bun.gzipSync(readFileSync(join(outDir, '_stx', dataExtFile!))).length
    const overlaysGz = Bun.gzipSync(readFileSync(join(outDir, '_stx', overlaysExtFile!))).length
    // Splitting both optional extensions keeps >10 KB gzipped out of the initial response.
    expect(dataGz + overlaysGz).toBeGreaterThan(10_000)
    expect(baseGz).toBeLessThan(45_000)

    const cspManifest = JSON.parse(readFileSync(join(outDir, '_stx', 'csp-manifest.json'), 'utf8')) as { header: string }
    const requestedPaths: string[] = []

    const page = await openBrowserPage({
      name: 'runtime-ext-split-ssg',
      body: '',
      ready: 'window.stx && document.getElementById("counter-value")?.textContent === "1"',
      async route(request) {
        const url = new URL(request.url)
        requestedPaths.push(url.pathname)
        if (url.pathname === '/api/items')
          return Response.json({ label: 'Loaded 42 records' }, { headers: { 'Cache-Control': 'no-store' } })

        let filePath = join(outDir, url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, ''))
        if (existsSync(join(filePath, 'index.html')))
          filePath = join(filePath, 'index.html')
        else if (!existsSync(filePath) && existsSync(`${filePath}.html`))
          filePath = `${filePath}.html`
        if (!existsSync(filePath))
          return new Response(null, { status: 404 })

        const headers: Record<string, string> = {
          'Content-Type': mimeFor(filePath),
          'Cache-Control': 'no-store',
        }
        if (filePath.endsWith('.html'))
          headers['Content-Security-Policy'] = cspManifest.header
        return new Response(readFileSync(filePath), { headers })
      },
    })

    try {
      // 1. Initial load: base runtime only, core reactivity works, optional extensions not fetched.
      expect(requestedPaths.some(p => p.includes('runtime-data'))).toBe(false)
      expect(requestedPaths.some(p => p.includes('runtime-overlays'))).toBe(false)
      expect(await page.json('return [typeof window.stx.useQuery, typeof window.stx.overlays]')).toEqual(['undefined', 'undefined'])

      await page.run('document.getElementById("inc-btn").click()')
      expect(await page.until('document.getElementById("counter-value")?.textContent === "2"')).toBe(true)

      // 2. First feature interaction: loading the deferred static fragment fetches overlays on demand.
      await page.run('document.getElementById("load-overlay-btn").click()')
      expect(await page.until('Boolean(document.getElementById("trigger-overlay-btn")) && typeof window.stx.overlays?.open === "function"')).toBe(true)
      expect(requestedPaths.some(p => p.includes('runtime-overlays'))).toBe(true)
      expect(requestedPaths.some(p => p.includes('runtime-data'))).toBe(false)

      await page.run('document.getElementById("trigger-overlay-btn").click()')
      expect(await page.until('Boolean(window.__overlayTriggered)')).toBe(true)
      expect(await page.json('return window.__overlayTriggered')).toEqual({
        count: 1,
        hasOverlays: true,
        hasToast: true,
        modalOpen: true,
      })
      await page.run('window.stx.modal.close("settings-modal")')

      // 3. SPA navigation to /data fetches runtime-data before /data's setup runs useQuery().
      await page.run('document.getElementById("nav-data").click()')
      expect(await page.until('location.pathname === "/data" && document.getElementById("query-result")?.textContent === "Loaded 42 records"')).toBe(true)
      expect(requestedPaths.some(p => p.includes('runtime-data'))).toBe(true)
      expect(await page.json('return window.__dataPageMounted')).toBe(true)

      // 4. Zero errors and zero CSP violations.
      expect(await page.json('return [window.__errors, window.__violations.filter(d => d.startsWith("script-src"))]')).toEqual([[], []])
    }
    finally {
      page.close()
    }
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

it('loads split runtime extensions on demand for served request fragments under hash CSP (#2316)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stx-runtime-split-serve-'))
  const componentsDir = join(root, 'components')
  mkdirSync(componentsDir, { recursive: true })

  const csp = {
    enabled: true,
    precompile: true,
    useHashes: true,
    addMetaTag: false,
    directives: {
      'default-src': ['\'self\''],
      'script-src': ['\'none\''],
      'style-src': ['\'self\'', '\'unsafe-inline\''],
    },
  }

  writeFileSync(join(componentsDir, 'DeferredDrawer.stx'), `<script client>
import { loadStaticFragment } from ${JSON.stringify(FRAGMENT_LOADER)}
const hostRef = useRef('host')
async function openHost() {
  const host = hostRef.current
  if (host?.hasAttribute('data-stx-fragment'))
    await loadStaticFragment(host)
}
</script>
<div>
  <button id="load-drawer-btn" @click="openHost()">Load drawer fragment</button>
  <div id="drawer-host" ref="host" data-stx-defer-fragment="drawer-panel"><slot /></div>
</div>`)

  writeFileSync(join(componentsDir, 'DrawerInner.stx'), `<script client>
function showDrawer() {
  drawer.open('side-drawer')
  window.__drawerOpened = document.querySelector('[data-stx-drawer="side-drawer"]')?.hasAttribute('data-stx-drawer-open') === true
}
</script>
<div>
  <button id="open-drawer-btn" @click="showDrawer()">Open drawer</button>
  <div data-stx-drawer="side-drawer" style="display:none"><p>Drawer content</p></div>
</div>`)

  const source = `<!doctype html><html><head><meta charset="utf-8"><title>Serve Split</title></head><body>
<main data-stx-content>
  <p id="serve-count" :text="n()"></p>
  <DeferredDrawer><DrawerInner /></DeferredDrawer>
</main>
<script client>
const n = state(7)
window.__errors ??= []
window.__violations ??= []
window.addEventListener('error', e => window.__errors.push(String(e.message)))
window.addEventListener('securitypolicyviolation', e => window.__violations.push(e.violatedDirective))
</script>
</body></html>`

  const store = createRequestFragmentStore('XSRF-TOKEN')
  try {
    const rendered = await processDirectives(source, {}, join(root, 'index.stx'), {
      componentsDir,
      root,
      cache: false,
      debug: false,
      minifyClient: true,
      buildMode: 'serve',
      serveDeferredFragments: true,
      csp,
    } as any, new Set())
    const routed = await injectRouterScript(rendered)
    const prepared = prepareServePageAssets(routed, csp)
    // First extract the request fragment, then split optional runtime extensions
    // across the resulting page shell and its extracted request fragment.
    const initialReq = new Request('http://stx.local/')
    const preSplitRes = await prepareRequestFragments(
      initialReq,
      new URL(initialReq.url),
      new Response(prepared, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      store,
    )
    const shellWithoutFrag = await preSplitRes.text()
    const split = splitServeRuntimeExtensions(shellWithoutFrag)
    const authorized = authorizeServeScripts(split.html)
    const finalHtml = finalizeCspDocument(authorized, csp)
    // Pre-register the overlays extension so its SRI hash is included in the page's CSP header.
    const overlaysExtCheck = splitServeRuntimeExtensions(
      `<script data-stx-runtime src="${split.runtimeUrl}"></script>`,
      { fragments: [{ key: 'drawer-panel', html: '<div data-stx-drawer="side-drawer"></div>' }] },
    )
    const overlayTag = overlaysExtCheck.extensionUrls.overlays
      ? authorizeServeScripts(`<script data-stx-runtime-ext="overlays" src="${overlaysExtCheck.extensionUrls.overlays}"></script>`)
      : ''
    const authorizedFull = authorizeServeScripts(prepared)
    const policy = hashedCspHeader(`${authorizedFull}\n${finalHtml}\n${overlayTag}`, csp)
    const requestedPaths: string[] = []

    const respondRoot = async (request: Request): Promise<Response> => {
      const url = new URL(request.url)
      const response = new Response(prepared, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'private, no-store',
          'Content-Security-Policy': policy,
        },
      })
      const withFragments = await prepareRequestFragments(request, url, response, store)
      const body = await withFragments.text()
      const perReqSplit = splitServeRuntimeExtensions(body)
      const perReqAuth = authorizeServeScripts(perReqSplit.html)
      const perReqFinal = finalizeCspDocument(perReqAuth, csp)
      const headers = new Headers(withFragments.headers)
      headers.set('Content-Security-Policy', policy)
      return new Response(perReqFinal, { status: withFragments.status, headers })
    }

    const page = await openBrowserPage({
      name: 'runtime-ext-split-serve',
      body: '',
      ready: 'window.stx && Boolean(document.getElementById("load-drawer-btn"))',
      async route(request) {
        const url = new URL(request.url)
        requestedPaths.push(url.pathname)
        if (request.headers.has(deferredFragmentHeader)) {
          const fragRes = store.respond(request, url)
          if (!fragRes) return new Response(null, { status: 404 })
          const data = await fragRes.json() as { html: string }
          const fragSplit = splitServeRuntimeExtensions(
            `<script data-stx-runtime src="${split.runtimeUrl}"></script>`,
            { fragments: [{ key: 'drawer-panel', html: data.html }] },
          )
          const fragHtml = authorizeServeScripts(fragSplit.fragments[0]!.html)
          return Response.json({ html: fragHtml }, { headers: { 'Cache-Control': 'no-store' } })
        }
        if (url.pathname === '/')
          return respondRoot(request)
        const script = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/.exec(url.pathname)
        if (script) {
          const code = script[1] === 'modules'
            ? getServeModuleBundle(script[2]!)
            : servedClientAssetContent(script[1] as 'runtime' | 'router', script[2]!)
          return code === undefined
            ? new Response(null, { status: 404 })
            : new Response(code, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
        }
        return new Response(null, { status: 404 })
      },
    })

    try {
      expect(await page.json('return typeof window.stx.drawer')).toBe('undefined')
      await page.run('document.getElementById("load-drawer-btn").click()')
      expect(await page.until('Boolean(document.getElementById("open-drawer-btn")) && typeof window.stx.drawer?.open === "function"')).toBe(true)
      await page.run('document.getElementById("open-drawer-btn").click()')
      expect(await page.until('window.__drawerOpened === true')).toBe(true)
      expect(await page.json('return [window.__errors, window.__violations.filter(d => d.startsWith("script-src"))]')).toEqual([[], []])
    }
    finally {
      page.close()
    }
  }
  finally {
    store.clear()
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

import { expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openBrowserPage } from '../../../components/test/support/browser-page'
import { extractContainerContent } from '../../src/app-shell'
import { getServeModuleBundle, servedClientAssetContent } from '../../src/caching'
import { finalizeCspDocument, hashedCspHeader } from '../../src/csp-hashes'
import { deferredFragmentHeader } from '../../src/fragment-protocol'
import { processDirectives } from '../../src/process'
import { createRequestFragmentStore } from '../../src/request-fragment-store'
import { injectRouterScript } from '../../src/runtime-injection'
import { authorizeServeScripts, prepareServePageAssets } from '../../src/serve-page-assets'
import { extractStaticFragments, prepareRequestFragments } from '../../src/static-fragments'

const FRAGMENT_LOADER = resolve(import.meta.dir, '../../src/static-fragment-client.ts')

function servedAsset(pathname: string): Response | undefined {
  const script = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/.exec(pathname)
  if (!script) return undefined
  const source = script[1] === 'modules'
    ? getServeModuleBundle(script[2]!)
    : servedClientAssetContent(script[1] as 'runtime' | 'router', script[2]!)
  return source === undefined
    ? new Response(null, { status: 404 })
    : new Response(source, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } })
}

it.each(['request', 'static'] as const)('resolves caller refs in %s fragments across direct load and delayed SPA revisit under hash CSP (#2278)', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), `stx-caller-ref-${mode}-`))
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

  writeFileSync(join(componentsDir, 'WorkspaceShell.stx'), `<script client>
const shellMain = useRef('shellMain')
onMount(() => {
  window.__shellMounts = (window.__shellMounts || 0) + 1
  window.__shellHasMain = Boolean(shellMain.current)
})
</script>
<div class="workspace-shell">
  <nav>
    <a id="nav-analytics" href="/" data-stx-link>Analytics</a>
    <a id="nav-queue" href="/queue" data-stx-link>Queue</a>
  </nav>
  <main id="workspace-content" data-stx-content ref="shellMain"><slot /></main>
</div>`)

  writeFileSync(join(componentsDir, 'InnerFrame.stx'), `<script client>
const frameEl = useRef('frameEl')
</script>
<div class="inner-frame" ref="frameEl"><slot /></div>`)

  writeFileSync(join(componentsDir, 'MetricCard.stx'), `<script server>
export const label = $props.label || 'Metric'
</script>
<script client>
const badgeEl = useRef('badgeEl')
window.__latestMetricBadge = badgeEl
</script>
<article class="metric-card">
  <InnerFrame><span data-metric-badge ref="badgeEl">{{ label }}</span></InnerFrame>
</article>`)

  const deferAttr = mode === 'request' ? 'data-stx-defer-fragment="analytics-results"' : 'data-stx-defer-fragment'
  writeFileSync(join(componentsDir, 'DeferredResults.stx'), `<script client>
import { loadStaticFragment } from ${JSON.stringify(FRAGMENT_LOADER)}
const emit = defineEmits(['loaded'])
const active = useReactiveProp('active', false)
const content = useRef('content')
let request

async function load() {
  const host = content.current
  if (!host?.hasAttribute('data-stx-fragment') || request) return
  const controller = new AbortController()
  request = controller
  try {
    await loadStaticFragment(host, controller.signal)
  }
  finally {
    request = undefined
  }
  if (!controller.signal.aborted) emit('loaded', host)
}

onMount(() => effect(() => {
  if (active()) peek(() => void load())
}))
onDestroy(() => request?.abort())
</script>
<div class="deferred-results">
  <div id="results-host" ref="content" ${deferAttr}><slot /></div>
</div>`)

  const analyticsSource = `<!doctype html><html><head><meta charset="utf-8"><title>Analytics</title></head><body>
<WorkspaceShell>
  <section data-page="analytics">
    <DeferredResults :active="Boolean(payload())" @loaded="onResultsLoaded($event)">
      <MetricCard label="Published" />
      <p id="analytics-total" :text="payload()?.total"></p>
      <canvas id="analytics-canvas" ref="chartCanvas" width="240" height="80"></canvas>
    </DeferredResults>
  </section>
</WorkspaceShell>
<script client>
const chartCanvas = useRef('chartCanvas')
const payload = state(null)
window.__errors ??= []
window.__violations ??= []
window.__loadedSnapshots ??= []
if (!window.__errorListenersInstalled) {
  window.__errorListenersInstalled = true
  window.addEventListener('error', event => window.__errors.push(String(event.message)))
  window.addEventListener('unhandledrejection', event => window.__errors.push('rejection: ' + String(event.reason)))
  window.addEventListener('securitypolicyviolation', event => window.__violations.push(event.violatedDirective))
}
window.__currentAnalytics = { chartCanvas, payload }

function onResultsLoaded(host) {
  const current = chartCanvas.current
  window.__loadedSnapshots.push({
    total: payload()?.total ?? null,
    hasRef: Boolean(current),
    isConnected: Boolean(current?.isConnected),
    matchesDom: current === document.getElementById('analytics-canvas'),
    insideHost: Boolean(current && host?.contains(current)),
    tagName: current?.tagName ?? null,
  })
}

onMount(async () => {
  const response = await fetch('/api/analytics')
  payload.set(await response.json())
})
</script>
</body></html>`

  const queueSource = `<!doctype html><html><head><meta charset="utf-8"><title>Queue</title></head><body>
<WorkspaceShell>
  <section data-page="queue">
    <p id="queue-status">Queue ready</p>
    <input id="queue-filter" ref="queueFilter" value="scheduled">
  </section>
</WorkspaceShell>
<script client>
const queueFilter = useRef('queueFilter')
onMount(() => {
  window.__queueHasFilter = queueFilter.current === document.getElementById('queue-filter')
})
</script>
</body></html>`

  const renderOptions = {
    componentsDir,
    root,
    cache: false,
    debug: false,
    minifyClient: true,
    serveDeferredFragments: mode === 'request',
    csp,
  }

  const compileDocument = async (source: string, filename: string): Promise<string> => {
    const rendered = await processDirectives(source, {}, join(root, filename), renderOptions as any, new Set())
    const routed = await injectRouterScript(rendered)
    const prepared = prepareServePageAssets(routed, csp)
    const authorized = authorizeServeScripts(prepared)
    return finalizeCspDocument(authorized, csp)
  }

  const store = createRequestFragmentStore('XSRF-TOKEN')
  const staticFragments = new Map<string, string>()
  try {
    const analyticsCompiled = await compileDocument(analyticsSource, 'analytics.stx')
    const queueCompiled = await compileDocument(queueSource, 'queue.stx')
    const policy = hashedCspHeader(`${analyticsCompiled}\n${queueCompiled}`, csp)

    let staticAnalyticsHtml = analyticsCompiled
    let staticQueueHtml = queueCompiled
    if (mode === 'static') {
      const extracted = extractStaticFragments(analyticsCompiled)
      staticAnalyticsHtml = extracted.html
      for (const asset of extracted.assets)
        staticFragments.set(`/_stx-fragments/${asset.hash}.json`, JSON.stringify({ html: asset.html }))
      staticQueueHtml = extractStaticFragments(queueCompiled).html
    }

    const respondRoute = async (request: Request, fullHtml: string): Promise<Response> => {
      const url = new URL(request.url)
      const isFragmentNav = request.headers.get('X-STX-Fragment') === 'true'
      const body = isFragmentNav ? extractContainerContent(fullHtml, '[data-stx-content]', true) : fullHtml
      const baseHeaders: Record<string, string> = {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': policy,
      }
      if (isFragmentNav) {
        baseHeaders['X-STX-Fragment'] = 'true'
        baseHeaders['X-STX-Runtime'] = 'true'
      }
      const response = new Response(body, { headers: baseHeaders })
      return mode === 'request'
        ? prepareRequestFragments(request, url, response, store)
        : response
    }

    const initialUrl = new URL('http://stx.local/')
    const initialHtml = await (await respondRoute(new Request(initialUrl), staticAnalyticsHtml)).text()
    expect(initialHtml).toContain(mode === 'request' ? 'data-stx-fragment="request:analytics-results"' : 'data-stx-fragment="/_stx-fragments/')

    let analyticsReads = 0
    let fragmentGate: (() => void) | null = null
    let fragmentHolding = false
    let holdNextFragment = false

    const awaitFragmentGate = async (): Promise<void> => {
      if (!holdNextFragment) return
      holdNextFragment = false
      fragmentHolding = true
      await new Promise<void>((resolveGate) => {
        fragmentGate = () => {
          fragmentHolding = false
          fragmentGate = null
          resolveGate()
        }
      })
    }

    const page = await openBrowserPage({
      name: `caller-ref-${mode}-revisit`,
      body: '',
      transformHtml: () => initialHtml,
      headers: () => ({ 'Content-Security-Policy': policy }),
      ready: 'window.stx && window.__loadedSnapshots?.length === 1',
      route(request) {
        const url = new URL(request.url)
        if (url.pathname === '/api/analytics') {
          analyticsReads++
          return Response.json({ total: analyticsReads === 1 ? 14 : 26 }, { headers: { 'Cache-Control': 'no-store' } })
        }
        if (mode === 'request' && request.headers.has(deferredFragmentHeader)) {
          return (async () => {
            await awaitFragmentGate()
            return store.respond(request, new URL(url.pathname + url.search, 'http://stx.local')) ?? new Response(null, { status: 404 })
          })() as any
        }
        if (mode === 'static' && staticFragments.has(url.pathname)) {
          return (async () => {
            await awaitFragmentGate()
            return new Response(staticFragments.get(url.pathname)!, {
              headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
            })
          })() as any
        }
        if (url.pathname === '/queue')
          return respondRoute(request, staticQueueHtml) as any
        if (url.pathname === '/' && request.headers.get('X-STX-Fragment') === 'true') {
          return (async () => respondRoute(
            request,
            mode === 'request' ? await compileDocument(analyticsSource, 'analytics.stx') : staticAnalyticsHtml,
          ))() as any
        }
        if (url.pathname !== '/')
          return servedAsset(url.pathname) ?? new Response(null, { status: 404 })
        return undefined
      },
    })

    try {
      // 1. Direct visit resolves the caller ref during @loaded.
      const firstSnapshots = await page.json<any[]>('return window.__loadedSnapshots')
      expect(firstSnapshots).toEqual([{
        total: 14,
        hasRef: true,
        isConnected: true,
        matchesDom: true,
        insideHost: true,
        tagName: 'CANVAS',
      }])
      expect(await page.json('return document.getElementById("analytics-total")?.textContent')).toBe('14')
      expect(await page.json('return [window.__shellMounts, window.__shellHasMain, window.__latestMetricBadge?.current === document.querySelector("[data-metric-badge]")]')).toEqual([1, true, true])

      // 2. Navigate away via SPA router while keeping the outer shell mounted.
      await page.run('document.getElementById("nav-queue").click()')
      expect(await page.until('location.pathname === "/queue" && document.getElementById("queue-status")?.textContent === "Queue ready"')).toBe(true)
      expect(await page.json('return [window.__shellMounts, window.__queueHasFilter]')).toEqual([1, true])

      // 3. Revisit / and hold the fragment request until after the revisit data payload arrives.
      holdNextFragment = true
      await page.run('document.getElementById("nav-analytics").click()')
      const revisitWaiting = await Bun.sleep(10).then(async () => {
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          const state = await page.json<{ path: string, total: number | null, hasCanvas: boolean, currentRef: boolean }>(`
            return {
              path: location.pathname,
              total: window.__currentAnalytics?.payload()?.total ?? null,
              hasCanvas: Boolean(document.getElementById('analytics-canvas')),
              currentRef: Boolean(window.__currentAnalytics?.chartCanvas.current),
            }
          `)
          if (fragmentHolding && state.path === '/' && state.total === 26 && !state.hasCanvas)
            return state
          await Bun.sleep(20)
        }
        return null
      })
      expect(revisitWaiting).toEqual({
        path: '/',
        total: 26,
        hasCanvas: false,
        currentRef: false,
      })

      // 4. Release the delayed fragment response and assert @loaded sees the current canvas ref.
      fragmentGate?.()
      expect(await page.until('window.__loadedSnapshots?.length === 2')).toBe(true)
      const allSnapshots = await page.json<any[]>('return window.__loadedSnapshots')
      expect(allSnapshots[1]).toEqual({
        total: 26,
        hasRef: true,
        isConnected: true,
        matchesDom: true,
        insideHost: true,
        tagName: 'CANVAS',
      })
      expect(await page.json('return document.getElementById("analytics-total")?.textContent')).toBe('26')
      expect(await page.json('return [window.__shellMounts, window.__latestMetricBadge?.current === document.querySelector("[data-metric-badge]")]')).toEqual([1, true])
      expect(await page.json('return [window.__errors, window.__violations.filter(d => d.startsWith("script-src"))]')).toEqual([[], []])
    }
    finally {
      fragmentGate?.()
      page.close()
    }
  }
  finally {
    store.clear()
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

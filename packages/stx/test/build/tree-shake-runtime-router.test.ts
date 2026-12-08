import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { getRouterScript } from 'stx-router'
import { EXTERNALIZED_ASSET_DIR, externalizeSharedAssets } from '../../src/build-externalize'
import { analyzeBuiltSiteFeatures, routerFeaturesFromConfig, stripDestructuredRuntimeHeaders } from '../../src/build-features'
import { finalizeStaticCsp } from '../../src/csp-build'
import { generateSignalsRuntime } from '../../src/signals'
import { createTempDir } from '../../src/temp-dir'

let dir = ''

beforeEach(() => {
  dir = createTempDir('stx-tree-shake-')
})

afterEach(async () => {
  if (dir)
    await rm(dir, { recursive: true, force: true })
})

function writeFile(relPath: string, content: string): void {
  const full = path.join(dir, relPath)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content)
}

describe('stripDestructuredRuntimeHeaders', () => {
  it('removes boilerplate unaliased window.stx destructuring while keeping aliased keys', () => {
    const cleaned = stripDestructuredRuntimeHeaders(
      'const { state, useToast, useWebSocket, toast: notify, cachedQuery } = window.stx;\nconst x = state(0); notify.success("ok");',
    )
    expect(cleaned).not.toContain('useToast')
    expect(cleaned).not.toContain('useWebSocket')
    expect(cleaned).not.toContain('cachedQuery')
    expect(cleaned).toContain('toast')
    expect(cleaned).toContain('state(0)')
  })
})

describe('analyzeBuiltSiteFeatures', () => {
  it('prunes unused runtime & router features across static HTML, ignoring boilerplate destructures and res.json()', () => {
    writeFile('dist/index.html', `<!DOCTYPE html><html><head></head><body>
      <main data-stx="app">
        <a data-stx-link href="/about">About</a>
      </main>
      <script>
        const { batch, cachedQuery, defineStore, drawer, state, toast, useFetch, useQuery, useToast, useWebSocket } = window.stx;
        async function load() {
          const r = await fetch('/api/items');
          const body = await r.json();
          const { data } = useQuery('/api/items', { key: 'items' });
          return state({ body, data });
        }
      </script>
    </body></html>`)

    const res = analyzeBuiltSiteFeatures({
      outDir: path.join(dir, 'dist'),
      projectRoot: dir,
      routerConfig: { progress: false, viewTransitions: false },
    })

    expect(res.confident).toBe(true)
    expect(res.fallbackReasons).toEqual([])
    expect(res.signals.query).toBe(true)
    expect(res.signals.fetch).toBe(false)
    expect(res.signals.websocket).toBe(false)
    expect(res.signals.toast).toBe(false)
    expect(res.signals.drawer).toBe(false)
    expect(res.signals.stores).toBe(false)
    expect(res.signals.helpers).toBe(false)
    expect(res.router.screens).toBe(false)
    expect(res.router.interceptForms).toBe(false)
    expect(res.router.keepPages).toBe(false)
    expect(res.router.progress).toBe(false)
    expect(res.router.viewTransitions).toBe(false)
  })

  it('scans fragments, _stx modules, HTML directives, and resolved local scripts including imports', () => {
    writeFile('dist/index.html', `<!DOCTYPE html><html><head>
      <link rel="prefetch" as="fetch" href="/api/feed">
      <script defer src="/assets/app.js"></script>
      <script defer src="https://cdn.example.com/analytics.js"></script>
    </head><body>
      <nav><a data-stx-link data-stx-nav="tab" data-stx-prefetch="eager" href="/inbox">Inbox</a></nav>
      <main><form data-stx-form action="/save"><input :model="draft"></form><div x-tooltip="Hi">?</div></main>
    </body></html>`)
    writeFile('dist/_stx-fragments/frag.json', JSON.stringify({
      html: '<div><template data-stx-slot-scope="row"><span>{{ row.total | currency }}</span></template></div>',
    }))
    writeFile('dist/_stx/modules.abc12345.js', 'const { useColorMode } = window.stx; useColorMode();')
    writeFile('resources/assets/scripts/app.ts', "import { notify } from './helpers'; notify();")
    writeFile('resources/assets/scripts/helpers.ts', "export function notify() { window.stx.useToast().success('saved'); }")

    const res = analyzeBuiltSiteFeatures({
      outDir: path.join(dir, 'dist'),
      projectRoot: dir,
    })

    expect(res.confident).toBe(true)
    expect(res.signals.toast).toBe(true)
    expect(res.signals.tooltip).toBe(true)
    expect(res.signals.pipes).toBe(true)
    expect(res.signals.helpers).toBe(true)
    expect(res.signals.appearance).toEqual(['useColorMode'])
    expect(res.signals.model).toEqual({ directive: true, composable: false })
    expect(res.signals.forExtras).toEqual({ loadingEmpty: false, slotScope: true })
    expect(res.router.screens).toBe(true)
    expect(res.router.interceptForms).toBe(true)
    expect(res.router.keepPages).toBe(true)
    expect(res.router.prefetchData).toBe(true)
  })

  it('falls back conservatively on dynamic window.stx bracket lookup or unresolved local scripts', () => {
    writeFile('dist/dynamic.html', `<script>const name = 'useToast'; window.stx[name]();</script>`)
    const dyn = analyzeBuiltSiteFeatures({ outDir: path.join(dir, 'dist'), projectRoot: dir })
    expect(dyn.confident).toBe(false)
    expect(dyn.fallbackReasons).toContain('dynamic-stx-lookup')
    expect(dyn.signals.toast).toBeUndefined()
    expect(dyn.router.screens).toBeUndefined()

    writeFile('dist/dynamic.html', `<script src="/assets/does-not-exist.js"></script>`)
    const missing = analyzeBuiltSiteFeatures({ outDir: path.join(dir, 'dist'), projectRoot: dir })
    expect(missing.confident).toBe(false)
    expect(missing.fallbackReasons).toContain('unresolved-script:/assets/does-not-exist.js')
    expect(missing.signals.toast).toBeUndefined()
  })

  it('maps explicit stx.config router options via routerFeaturesFromConfig', () => {
    expect(routerFeaturesFromConfig(undefined)).toBeUndefined()
    expect(routerFeaturesFromConfig({ screens: false, progress: false, viewTransitions: false, prefetch: false })).toEqual({
      screens: false,
      prefetchVisible: false,
      progress: false,
      viewTransitions: false,
    })
  })
})

describe('externalizeSharedAssets tree-shaking & CSP handoff', () => {
  it('ships valid, SRI-verified, tree-shaken runtime + router under 60 KB gzipped combined', () => {
    const fullRuntime = generateSignalsRuntime()
    const fullRouter = getRouterScript()
    const outDir = path.join(dir, 'dist')

    writeFile('dist/app.html', `<!DOCTYPE html><html><head><title>App</title></head><body>
      <main data-stx="app"><a data-stx-link href="/settings">Settings</a></main>
      <script data-stx-scoped>
        const { state, useQuery, watch, cachedQuery } = window.stx;
        const q = useQuery('/api/workspace', { key: 'ws' });
        watch(() => q.data(), () => {});
        cachedQuery('/api/me');
      </script>
      <script data-stx-scoped data-stx-runtime>${fullRuntime}</script>
      <script data-stx-router>${fullRouter}</script>
    </body></html>`)
    writeFile('dist/marketing.html', `<!DOCTYPE html><html><head><meta name="stx-router" content="off"><title>Marketing</title></head><body>
      <main><h1>Hello</h1></main>
    </body></html>`)

    const res = externalizeSharedAssets(outDir, {
      deferScripts: true,
      projectRoot: dir,
      routerConfig: { screens: false },
    })

    expect(res.pages).toBe(1)

    const appHtml = readFileSync(path.join(outDir, 'app.html'), 'utf8')
    const marketingHtml = readFileSync(path.join(outDir, 'marketing.html'), 'utf8')
    expect(marketingHtml).not.toContain('data-stx-router')
    expect(marketingHtml).not.toContain('data-stx-runtime')

    const runtimeMatch = appHtml.match(/<script\b[^>]*\bdata-stx-runtime\b[^>]*\bsrc="(\/_stx\/runtime\.[^"]+)"[^>]*\bintegrity="(sha256-[^"]+)"[^>]*>/)
    const routerMatch = appHtml.match(/<script\b[^>]*\bdata-stx-router\b[^>]*\bsrc="(\/_stx\/router\.[^"]+)"[^>]*\bintegrity="(sha256-[^"]+)"[^>]*>/)
    expect(runtimeMatch).toBeTruthy()
    expect(routerMatch).toBeTruthy()
    expect(appHtml).toContain(' defer')

    const runtimeFile = path.join(outDir, runtimeMatch![1]!.slice(1))
    const routerFile = path.join(outDir, routerMatch![1]!.slice(1))
    expect(existsSync(runtimeFile)).toBe(true)
    expect(existsSync(routerFile)).toBe(true)

    const runtimeCode = readFileSync(runtimeFile, 'utf8')
    const routerCode = readFileSync(routerFile, 'utf8')

    // Pruned files parse cleanly and match their integrity hashes
    expect(() => new Function(runtimeCode)).not.toThrow()
    expect(() => new Function(routerCode)).not.toThrow()
    expect(`sha256-${createHash('sha256').update(runtimeCode).digest('base64')}`).toBe(runtimeMatch![2])
    expect(`sha256-${createHash('sha256').update(routerCode).digest('base64')}`).toBe(routerMatch![2])

    const combinedGz = Bun.gzipSync(runtimeCode).length + Bun.gzipSync(routerCode).length
    expect(combinedGz).toBeLessThan(60 * 1024)
    expect(runtimeCode.length).toBeLessThan(fullRuntime.length)
    expect(routerCode.length).toBeLessThan(fullRouter.length)

    // Subsequent CSP finalization passes over externalized pruned scripts
    expect(() => finalizeStaticCsp(outDir, { enabled: true })).not.toThrow()
    // Re-running externalizeSharedAssets remains idempotent
    expect(externalizeSharedAssets(outDir, { deferScripts: true, projectRoot: dir }).pages).toBe(0)
  })

  it('ignores object property keys like { watch } while preserving real watch/style/cssGroup/outbox features when used', () => {
    writeFile('dist/index.html', `<!DOCTYPE html><html><head><title>Props</title></head><body>
      <main data-stx="app"><a data-stx-link href="/next">Next</a></main>
      <script>
        const { state, cachedQuery } = window.stx;
        const labels = { watch: 'Watch', useCookie: 'Cookies', outbox: 'Outbox' };
        const q = cachedQuery('/api/list');
        state(labels);
      </script>
    </body></html>`)

    const minimal = analyzeBuiltSiteFeatures({ outDir: path.join(dir, 'dist'), projectRoot: dir })
    expect(minimal.signals.context).toBe(false)
    expect(minimal.signals.cookie).toBe(false)
    expect(minimal.signals.styleBinding).toBe(false)
    expect(minimal.signals.outbox).toBe(false)
    expect(minimal.router.cssGroup).toBe(false)

    const minRuntime = generateSignalsRuntime({ features: minimal.signals })
    const minRouter = getRouterScript({ features: minimal.router })
    expect(minRuntime).not.toContain('x-bind:style')
    expect(minRuntime).not.toContain('stx:outbox')
    expect(minRouter).not.toContain('link[data-css="group"],style[data-stx-css-group]')

    writeFile('dist/with-features.html', `<!DOCTYPE html><html><head><link data-css="group" href="/_stx/group.css"></head><body>
      <main data-stx="app"><div :style="{ color: 'red' }">Hi</div></main>
      <script>
        const { state, watch, useOutbox, cachedQuery } = window.stx;
        const count = state(0);
        watch(count, () => {});
        useOutbox('sync');
        cachedQuery('/api/items');
      </script>
    </body></html>`)

    const rich = analyzeBuiltSiteFeatures({ outDir: path.join(dir, 'dist'), projectRoot: dir })
    expect(rich.signals.context).toContain('watch')
    expect(rich.signals.styleBinding).toBe(true)
    expect(rich.signals.outbox).toBe(true)
    expect(rich.router.cssGroup).toBe(true)

    const richRuntime = generateSignalsRuntime({ features: rich.signals })
    const richRouter = getRouterScript({ features: rich.router })
    expect(richRuntime).toContain('x-bind:style')
    expect(richRuntime).toContain('stx:outbox')
    expect(richRouter).toContain('link[data-css="group"],style[data-stx-css-group]')
  })
})

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'bun:test'
import { getServeModuleBundle, registerServeClientAsset, registerServeModuleBundle, servedClientAssetContent } from '../../src/caching'
import { finalizeCspDocument } from '../../src/csp-hashes'
import { deferredDocumentHeader, deferredFragmentHeader } from '../../src/fragment-protocol'
import { createRequestFragmentStore } from '../../src/request-fragment-store'
import {
  authorizeServeScripts,
  getServeLeanRuntimeAsset,
  splitServeRuntimeExtensions,
} from '../../src/serve-page-assets'
import {
  generateSignalsRuntime,
  generateSignalsRuntimeExtension,
  hasRuntimeExtensionFeatures,
  withoutOptionalRuntimeExtensions,
  type SignalsRuntimeFeatures,
} from '../../src/signals'
import { prepareRequestFragments } from '../../src/static-fragments'
import { lazyIslandRuntime } from '../../src/lazy-island-runtime'

function runScript(code: string): void {
  // eslint-disable-next-line no-new-func
  new Function(code)()
}

describe('optional data and overlay runtime extensions (#2316)', () => {
  it('shrinks the base runtime substantially when data and overlays are split out', () => {
    const full = generateSignalsRuntime({
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })
    const baseFeatures = withoutOptionalRuntimeExtensions(
      { devtools: false, hydrationAudit: false, hmr: false },
      ['data', 'overlays'],
    )
    const base = generateSignalsRuntime({ features: baseFeatures })
    const dataExt = generateSignalsRuntimeExtension('data', {
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })
    const overlaysExt = generateSignalsRuntimeExtension('overlays', {
      features: { devtools: false, hydrationAudit: false, hmr: false },
    })

    const fullGz = Bun.gzipSync(Buffer.from(full)).length
    const baseGz = Bun.gzipSync(Buffer.from(base)).length
    const dataGz = Bun.gzipSync(Buffer.from(dataExt)).length
    const overlaysGz = Bun.gzipSync(Buffer.from(overlaysExt)).length

    expect(hasRuntimeExtensionFeatures(baseFeatures, 'data')).toBe(false)
    expect(hasRuntimeExtensionFeatures(baseFeatures, 'overlays')).toBe(false)
    // Splitting both groups saves > 18 KB gzipped on the initial runtime.
    expect(fullGz - baseGz).toBeGreaterThan(18_000)
    expect(dataGz).toBeGreaterThan(5_000)
    expect(overlaysGz).toBeGreaterThan(3_000)
  })

  it('attaches synchronous data and overlay APIs onto a live lean base runtime idempotently', async () => {
    const prevStx = (window as any).stx
    const prevGlobals: Record<string, unknown> = {}
    const globalNames = [
      'state', 'derived', 'effect', 'batch', 'onMount', 'onDestroy',
      'useQuery', 'useMutation', 'useFetch', 'useAsyncData', 'clearServerData',
      'useStream', 'useEventSource', 'useWebSocket', 'keptState', 'cachedQuery',
      'toast', 'useToast', 'overlays', 'modal', 'drawer', 'stxAlert', 'stxConfirm',
    ]
    for (const name of globalNames)
      prevGlobals[name] = (window as any)[name]

    try {
      delete (window as any).stx
      for (const name of globalNames)
        delete (window as any)[name]

      const siteFeatures: SignalsRuntimeFeatures = {
        devtools: false,
        hydrationAudit: false,
        hmr: false,
      }
      const baseFeatures = withoutOptionalRuntimeExtensions(siteFeatures, ['data', 'overlays'])
      const baseCode = generateSignalsRuntime({ features: baseFeatures })
      const dataExt = generateSignalsRuntimeExtension('data', { features: siteFeatures })
      const overlaysExt = generateSignalsRuntimeExtension('overlays', { features: siteFeatures })

      // 1. Boot the lean base runtime — optional data/overlays APIs are absent.
      runScript(baseCode)
      const stx = (window as any).stx
      expect(typeof stx.state).toBe('function')
      expect(typeof stx.derived).toBe('function')
      expect(stx.useQuery).toBeUndefined()
      expect(stx.useFetch).toBeUndefined()
      expect(stx.overlays).toBeUndefined()
      expect(stx.modal).toBeUndefined()
      expect(stx.toast).toBeUndefined()
      expect(stx._extLoaded.data).toBeUndefined()
      expect(stx._extLoaded.overlays).toBeUndefined()

      // 2. Load the overlays extension — synchronous overlay/modal/toast/dialog APIs appear.
      runScript(overlaysExt)
      expect(stx._extLoaded.overlays).toBe(true)
      expect(typeof stx.overlays.open).toBe('function')
      expect(typeof stx.modal.open).toBe('function')
      expect(typeof stx.drawer.open).toBe('function')
      expect(typeof stx.useToast).toBe('function')
      expect(typeof stx.alert).toBe('function')
      expect(typeof stx.confirm).toBe('function')
      expect((window as any).overlays).toBe(stx.overlays)
      expect((window as any).modal).toBe(stx.modal)
      expect((window as any).useToast).toBe(stx.useToast)
      expect(typeof (window as any).stxAlert).toBe('function')
      expect(typeof (window as any).stxConfirm).toBe('function')

      // Loading again is a no-op and preserves identity.
      const overlaysRef = stx.overlays
      runScript(overlaysExt)
      expect(stx.overlays).toBe(overlaysRef)

      // 3. Load the data extension — synchronous data APIs attach and share reactive core.
      runScript(dataExt)
      expect(stx._extLoaded.data).toBe(true)
      expect(typeof stx.useQuery).toBe('function')
      expect(typeof stx.useMutation).toBe('function')
      expect(typeof stx.useFetch).toBe('function')
      expect(typeof stx.useAsyncData).toBe('function')
      expect(typeof stx.configureFetch).toBe('function')
      expect(typeof stx.useOptimistic).toBe('function')
      expect(typeof stx.keptState).toBe('function')
      expect((window as any).useQuery).toBe(stx.useQuery)
      expect((window as any).useFetch).toBe(stx.useFetch)

      // Exercise useOptimistic and useFetch(immediate: false) to prove core reactivity integration.
      const count = stx.state(10)
      const [optimistic, addOptimistic] = stx.useOptimistic(count, (cur: number, delta: number) => cur + delta)
      expect(optimistic()).toBe(10)
      const settle = addOptimistic(5)
      expect(optimistic()).toBe(15)
      settle(() => count.set(15))
      expect(optimistic()).toBe(15)

      const deferred = stx.useFetch('/api/test', { immediate: false, initialData: { ok: true } })
      expect(deferred.loading()).toBe(false)
      expect(deferred.data()).toEqual({ ok: true })

      // Idempotent reload keeps the same function identity.
      const useQueryRef = stx.useQuery
      runScript(dataExt)
      expect(stx.useQuery).toBe(useQueryRef)
    }
    finally {
      ;(window as any).stx = prevStx
      for (const name of globalNames) {
        if (prevGlobals[name] === undefined) delete (window as any)[name]
        else (window as any)[name] = prevGlobals[name]
      }
    }
  })

  it('returns an empty string when a feature set uses none of an extension group', () => {
    const bare = withoutOptionalRuntimeExtensions({}, ['data', 'overlays'])
    expect(generateSignalsRuntimeExtension('data', { features: bare })).toBe('')
    expect(generateSignalsRuntimeExtension('overlays', { features: bare })).toBe('')
  })

  it('registers the lean serve runtime at /_stx/runtime.<hash>.js and preserves defer and nonce attributes', () => {
    const custom = registerServeClientAsset('runtime', 'test-variant', 'window.__testVariant = 1;')
    expect(custom.url).toMatch(/^\/_stx\/runtime\.[0-9a-f]{16}\.js$/)
    expect(servedClientAssetContent('runtime', custom.hash)).toBe('window.__testVariant = 1;')

    const lean = getServeLeanRuntimeAsset()
    expect(lean.url).toMatch(/^\/_stx\/runtime\.[0-9a-f]{16}\.js$/)
    expect(servedClientAssetContent('runtime', lean.hash)).toBe(lean.content)
    expect(Bun.gzipSync(Buffer.from(lean.content)).length).toBeLessThan(50_000)

    const syncNoncePage = [
      '<!doctype html><html><head>',
      '<script data-stx-runtime nonce="NONCE-SYNC" src="/_stx/runtime.0123456789abcdef.js"></script>',
      '</head><body><div data-stx-drawer="nav"></div></body></html>',
    ].join('\n')
    const syncSplit = splitServeRuntimeExtensions(syncNoncePage)
    expect(syncSplit.runtimeUrl).toBe(lean.url)
    expect(syncSplit.html).toContain(`<script data-stx-runtime src="${lean.url}" nonce="NONCE-SYNC"></script>`)
    // Synchronous runtime keeps synchronous page extension tags (no defer) and preserves nonce.
    expect(syncSplit.html).toContain(`<script data-stx-runtime-ext="overlays" src="${syncSplit.extensionUrls.overlays}" nonce="NONCE-SYNC"></script>`)
    expect(syncSplit.html).not.toContain('data-stx-runtime-ext="data"')

    const deferNoncePage = [
      '<!doctype html><html><head>',
      '<script defer data-stx-runtime nonce="NONCE-DEFER" src="/_stx/runtime.0123456789abcdef.js"></script>',
      '</head><body><button @click="count.set(1)">Hi</button></body></html>',
    ].join('\n')
    const deferSplit = splitServeRuntimeExtensions(deferNoncePage, {
      fragments: [{ key: 'data-tab', html: '<script>useQuery("/api/items")</script>' }],
    })
    expect(deferSplit.html).toContain(`<script defer data-stx-runtime src="${lean.url}" nonce="NONCE-DEFER"></script>`)
    expect(deferSplit.html).not.toContain('data-stx-runtime-ext=')
    expect(deferSplit.fragments[0]!.html).toContain(
      `<script defer data-stx-runtime-ext="data" src="${deferSplit.extensionUrls.data}" nonce="NONCE-DEFER"></script>`,
    )
  })

  it('prepends required extension tags onto routed SPA fragments without data-stx-runtime', () => {
    const plainFragment = '<main><button @click="count.set(1)">Plain</button></main>'
    const plainRes = splitServeRuntimeExtensions(plainFragment, { isFragment: true })
    expect(plainRes.html).toBe(plainFragment)
    expect(plainRes.extensionUrls).toEqual({})

    const dataFragment = '<main><script>const q = useQuery("/api/list")</script></main>'
    const dataRes = splitServeRuntimeExtensions(dataFragment, { isFragment: true, nonce: 'SPA-N' })
    expect(dataRes.extensionUrls.data).toMatch(/^\/_stx\/modules\.[0-9a-f]{16}\.js$/)
    expect(dataRes.html).toStartWith(`<script defer data-stx-runtime-ext="data" src="${dataRes.extensionUrls.data}" nonce="SPA-N"></script>\n`)
    expect(dataRes.html).not.toContain('data-stx-runtime-ext="overlays"')
  })

  it('authorizes split runtime extensions across shell and deferred request fragments under hash-only and nonce CSP', async () => {
    const store = createRequestFragmentStore('X-CSRF-Token')
    try {
      const csp = {
        enabled: true,
        precompile: true,
        useHashes: true,
        addMetaTag: true,
        directives: {
          'default-src': ["'self'"],
          'script-src': ["'none'"],
          'style-src': ["'self'", "'unsafe-inline'"],
        },
      }
      const rawHtml = [
        '<!doctype html><html><head><title>Split</title>',
        '<script defer data-stx-runtime src="/_stx/runtime.0123456789abcdef.js"></script>',
        '</head><body><main>',
        '<button id="counter" @click="count.update(n => n + 1)">0</button>',
        '<section id="drawer-host" data-stx-defer-fragment="drawer-panel">',
        '<div data-stx-drawer="settings-drawer"><button @click="stx.drawer.open(\'settings-drawer\')">Open</button></div>',
        '</section>',
        '</main></body></html>',
      ].join('\n')

      const req = new Request('http://localhost/workspace')
      const url = new URL(req.url)
      const shellRes = await prepareRequestFragments(
        req,
        url,
        new Response(rawHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        store,
        { splitRuntimeExtensions: true, csp },
      )
      const shellHtml = await shellRes.text()
      const lean = getServeLeanRuntimeAsset()
      const leanIntegrity = `sha256-${createHash('sha256').update(lean.content).digest('base64')}`

      // Shell links the lean runtime with valid SRI and omits overlays/data extensions.
      expect(shellHtml).toContain(`src="${lean.url}"`)
      expect(shellHtml).toContain(`integrity="${leanIntegrity}"`)
      expect(shellHtml).not.toContain('data-stx-runtime-ext=')

      // Stored deferred fragment carries the overlays extension with valid SRI.
      const docId = shellHtml.match(/data-stx-fragment-document="([^"]+)"/)?.[1]
      expect(docId).toBeTruthy()
      const fragReq = new Request('http://localhost/workspace', {
        headers: {
          [deferredFragmentHeader]: 'drawer-panel',
          [deferredDocumentHeader]: docId!,
        },
      })
      const storedFragRes = store.respond(fragReq, url)
      expect(storedFragRes).toBeDefined()
      const storedFragHtml = ((await storedFragRes!.json()) as { html: string }).html
      const extMatch = storedFragHtml.match(/<script\b[^>]*data-stx-runtime-ext="overlays"[^>]*src="(\/_stx\/modules\.([0-9a-f]{16})\.js)"[^>]*integrity="(sha256-[^"]+)"[^>]*>/)
      expect(extMatch).not.toBeNull()
      const extBytes = getServeModuleBundle(extMatch![2]!)
      expect(extBytes).toBeDefined()
      const expectedExtIntegrity = `sha256-${createHash('sha256').update(extBytes!).digest('base64')}`
      expect(extMatch![3]).toBe(expectedExtIntegrity)

      // The shell's CSP meta policy authorizes both the lean runtime and the fragment's overlays extension.
      const policy = shellHtml.match(/<meta data-stx-csp-policy[^>]*content="([^"]+)"/)?.[1] ?? ''
      expect(policy).toContain(`'${leanIntegrity}'`)
      expect(policy).toContain(`'${expectedExtIntegrity}'`)

      // Direct store-miss fragment request also attaches and authorizes the overlays extension.
      const missReq = new Request('http://localhost/workspace', {
        headers: { [deferredFragmentHeader]: 'drawer-panel' },
      })
      const missRes = await prepareRequestFragments(
        missReq,
        url,
        new Response(rawHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        undefined,
        { splitRuntimeExtensions: true, csp },
      )
      const missHtml = ((await missRes.json()) as { html: string }).html
      expect(missHtml).toContain(`data-stx-runtime-ext="overlays"`)
      expect(missHtml).toContain(`integrity="${expectedExtIntegrity}"`)

      // Nonce CSP propagates the document's nonce onto both shell runtime and deferred fragment extension.
      const nonceHtml = rawHtml.replace('data-stx-runtime', 'data-stx-runtime nonce="DOC-NONCE-1"')
      const nonceRes = await prepareRequestFragments(
        req,
        url,
        new Response(nonceHtml, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        store,
        { splitRuntimeExtensions: true, csp: { enabled: true, useNonce: true } },
      )
      const nonceShell = await nonceRes.text()
      expect(nonceShell).toContain(`src="${lean.url}" nonce="DOC-NONCE-1"`)
      const nonceDocId = nonceShell.match(/data-stx-fragment-document="([^"]+)"/)?.[1]
      const nonceFrag = await store.respond(
        new Request('http://localhost/workspace', {
          headers: { [deferredFragmentHeader]: 'drawer-panel', [deferredDocumentHeader]: nonceDocId! },
        }),
        url,
      )!.json() as { html: string }
      expect(nonceFrag.html).toContain('data-stx-runtime-ext="overlays"')
      expect(nonceFrag.html).toContain('nonce="DOC-NONCE-1"')

      // Direct finalizeCspDocument with extraHashSources includes externalized hashes from fragments.
      const extraScript = authorizeServeScripts(`<script defer data-stx-runtime-ext="overlays" src="${extMatch![1]}"></script>`)
      const manualDoc = finalizeCspDocument(
        '<!doctype html><html><head></head><body></body></html>',
        csp,
        [extraScript],
      )
      expect(manualDoc).toContain(`'${expectedExtIntegrity}'`)
    }
    finally {
      store.clear()
    }
  })

  it('keeps a runtime that waits for the first island waiting, with the extensions its bundles read', () => {
    const stores = registerServeModuleBundle('window.stx.defineStore("auth", function(){ return window.stx.sharedRequest() })')
    const page = `<!DOCTYPE html><html><head><script data-stx-runtime src="/_stx/runtime.12345678.js"></script><script data-stx-stores src="${stores}"></script></head>`
      + '<body><div data-stx-scope="s1" stx-hydrate="interaction"><button @click="toggle()">Theme</button></div>'
      + '<script type="stx/island" data-stx-island="s1" data-stx-scoped data-stx-owner="s1" client>(function(id){ const { state } = window.stx; })("s1")</script></body></html>'
    const waiting = lazyIslandRuntime(page)
    expect(waiting.applied).toBe(true)

    const { html } = splitServeRuntimeExtensions(waiting.html)
    const tags = [...html.matchAll(/<script\b[^>]*\sdata-stx-(?:runtime|runtime-ext="[a-z]+"|stores)(?=[\s>])[^>]*>/g)].map(match => match[0])
    // Nothing the browser runs by itself: an eager runtime hydrated the island
    // before the loader had fetched the modules and stores it reads.
    expect(tags.every(tag => tag.includes('type="stx/lazy"') && !/\ssrc=/.test(tag))).toBe(true)
    // The loader runs them as written: the runtime, what extends it, then what reads both.
    expect(tags[0]).toMatch(/data-stx-lazy-src="\/_stx\/runtime\.[a-f\d]+\.js" data-stx-runtime>/)
    expect(tags[1]).toContain('data-stx-runtime-ext="data"')
    expect(tags.at(-1)).toContain('data-stx-stores')
  })
})

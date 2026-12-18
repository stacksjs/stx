import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { processAnimationDirectives } from '../../src/animation'
import { registerServeModuleBundle } from '../../src/caching'
import { topLevelDeclarationSites, topLevelDeclaredNames, unboundNames } from '../../src/client-parameter-bindings'
import { findComponentTags } from '../../src/component-processing'
import { hasPotentialComponentTag, processComponents } from '../../src/component-renderer'
import { compressResponse } from '../../src/compression'
import { processConditionals, processIssetEmptyDirectives } from '../../src/conditionals'
import { processCustomDirectives } from '../../src/custom-directives'
import { compileCspExpressionPartsCached } from '../../src/csp-expression'
import { precompileCspBindings } from '../../src/csp-precompile'
import { generateCss, injectCss, planCssAndDocumentStylesEdits } from '../../src/dev-server/ts-css'
import { bodyCloseIndex, headCloseIndex } from '../../src/document-tags'
import { dedupeAndHoistDocumentStyles, findDuplicateBodyStyleRanges, hoistDocumentStyles, planHoistDocumentStyles } from '../../src/document-styles'
import { initializeComponentClientFactories, injectComponentClientFactories, registerComponentClientFactory } from '../../src/component-client-factories'
import { clientLoopScopes, interpolateScriptsInTemplate, processExpressions, replaceInterpolations } from '../../src/expressions'
import { clearFrameworkComposableCache, referencedFrameworkComposables } from '../../src/framework-composables'
import { applyHeadInjections, createHeadInjections, resolveHeadInjections } from '../../src/head-injection'
import { getRenderBlankCache, getRenderScriptTagCache, maskAtElementPosition, matchScriptElement, scanHtmlScriptElements, scanHtmlTags, withHtmlMaskMemos } from '../../src/html-masking'
import { classifyHtmlInterpolation } from '../../src/interpolation-context'
import { addCloakDirectives, addCloakToConditionalDirectives, addCloakToUnresolvedExpressions, markProjectedSlotRoots, processRefAttributes } from '../../src/misc-directives'
import { requiresAsyncBody } from '../../src/module-syntax'
import { orderPageModules } from '../../src/page-module-order'
import { processDirectives } from '../../src/process'
import { clearRenderMemos } from '../../src/render-memo'
import { blankInertHtmlRegions, clearBlankCache, templateHasReactiveContext, templateNeedsRuntime, usesReactiveRuntime } from '../../src/runtime-globals'
import { injectSignalsRuntime } from '../../src/runtime-injection'
import { injectSeoTags } from '../../src/seo'
import { processServerBindings, reactiveLoopScopes } from '../../src/server-bindings'
import { convertSignalDirectivesToAttributes, findMarkupIndexOutsideScripts, preEvalLiteralReactiveIfs, processSignals, scanScriptTags } from '../../src/signal-processing'
import { parseSlots } from '../../src/slots'
import { getStoreScriptFor } from '../../src/store-loader'
import { stripBindingLiterals, stripCommentsAndLiterals } from '../../src/strip-literals'
import { clientScriptNames, collectTopLevelDeclarations } from '../../src/stx-virtual-ts'
import { clearComponentCache, getComponentRenderCacheStats, renderComponentWithSlot, scopeOnRootElement, slotContentHasExpressions } from '../../src/utils'
import { convertToCommonJS } from '../../src/variable-extractor'
import { hasVueTemplateSyntax, processVueTemplate } from '../../src/vue-template'
import { processXElementDirectives } from '../../src/x-element'
import { measureAllocation } from './render-view-allocation-probe'

describe('SSR render churn and allocation regressions (#1945)', () => {
  it('memoizes convertToCommonJS and handles large multiline initializers cleanly', () => {
    clearRenderMemos()
    const items = Array.from({ length: 120 }, (_, i) => `  { id: ${i}, name: 'item-${i}', active: ${i % 2 === 0} },`).join('\n')
    const script = [
      'const spaces = [',
      items,
      ']',
      "const sections = ['a'].map(section => ({",
      '  title: section,',
      '  body: section,',
      '}))',
      "const chained = ['x']",
      '  .map(v => ({',
      '    value: v,',
      '  }))',
    ].join('\n')

    const first = convertToCommonJS(script, '/virtual/dashboard.stx')
    const second = convertToCommonJS(script, '/virtual/dashboard.stx')
    expect(second).toBe(first)
    expect(first).toContain('module.exports.spaces = spaces;')
    expect(first).toContain('module.exports.sections = sections;')
    expect(first).toContain('module.exports.chained = chained;')
    // Verify the multiline initializers stay intact and execute cleanly.
    const mod = { exports: {} as Record<string, unknown> }
    // eslint-disable-next-line no-new-func
    new Function('module', 'exports', first)(mod, mod.exports)
    expect((mod.exports.spaces as unknown[]).length).toBe(120)
    expect(mod.exports.sections).toEqual([{ title: 'a', body: 'a' }])
    expect(mod.exports.chained).toEqual([{ value: 'x' }])

    // Cache clears with other render memos.
    clearRenderMemos()
    expect(convertToCommonJS(script, '/virtual/dashboard.stx')).toBe(first)
  })

  it('skips inert STX framework scripts and generated styles during CSS extraction', async () => {
    clearRenderMemos()
    const html = [
      '<!doctype html><html><head>',
      '<style data-stx-cloak>[x-cloak]{display:none}</style>',
      '<script data-stx-runtime>console.warn("[stx:csp] blocked [stx:toast] [stx:load]");</script>',
      '<script data-stx-router>const t = "opacity 150ms ease-out";</script>',
      '</head><body>',
      '<div class="p-4 text-sm">Hello</div>',
      '<script client>const dynamicClass = "bg-blue-500";</script>',
      '</body></html>',
    ].join('\n')

    const css = await generateCss(html)
    expect(css).toContain('.p-4')
    expect(css).toContain('.text-sm')
    expect(css).toContain('.bg-blue-500')
    expect(css).not.toContain('stx: csp')
    expect(css).not.toContain('stx: toast')
    expect(css).not.toContain('stx: load')
    expect(css).not.toContain('.ease-out')
  })

  it('blanks comments, <pre>, <code>, and <script server> in a single pass', () => {
    clearBlankCache()
    const input = [
      '<script server>const s = state(1)</script>',
      '<pre class="x"><code>const a = state(2)</code><!-- state(3) -->tail</pre>',
      '<code>useHead({ title: "doc" })</code>',
      '<!-- <pre>derived(() => 1)</pre> -->',
      '<script client>const live = state(0)</script>',
    ].join('\n')

    const blanked = blankInertHtmlRegions(input)
    expect(blanked.length).toBe(input.length)
    expect(blanked).not.toContain('state(1)')
    expect(blanked).not.toContain('state(2)')
    expect(blanked).not.toContain('state(3)')
    expect(blanked).not.toContain('useHead')
    expect(blanked).not.toContain('derived(')
    expect(blanked).toContain('<pre class="x"><code>')
    expect(blanked).toContain('</code>')
    expect(blanked).toContain('</pre>')
    expect(blanked).toContain('<script client>const live = state(0)</script>')
  })

  it('scans framework composables without copying STX-owned script blocks', () => {
    clearFrameworkComposableCache()
    const html = [
      '<script data-stx-runtime>function internal(){ useClipboard(); useGeolocation(); }</script>',
      '<script data-stx-framework-composables>useBattery();</script>',
      '<script data-stx-stores>useFullscreen();</script>',
      '<script data-stx-composables>useIdle();</script>',
      '<script client>const clip = useClipboard(); helper.useBattery();</script>',
    ].join('\n')

    expect(referencedFrameworkComposables(html)).toEqual(['useClipboard'])
  })

  it('reuses cached component outputs on fast path while preserving prop metadata and strict validation', async () => {
    clearRenderMemos()
    const dir = mkdtempSync(path.join(tmpdir(), 'stx-1945-comp-fast-'))
    try {
      const compPath = path.join(dir, 'StatusPill.stx')
      writeFileSync(compPath, `<script server cache>
export const tone = $props.tone || 'neutral'
</script>
<span class="pill" data-tone="{{ tone }}"><slot /></span>`)

      const meta1 = { declaredProps: new Set<string>(), consumedProps: new Set<string>() }
      const meta2 = { declaredProps: new Set<string>(), consumedProps: new Set<string>() }
      const pageFile = path.join(dir, 'page.stx')
      const opts = { componentsDir: dir } as any
      const deps1 = new Set<string>()
      const deps2 = new Set<string>()

      const first = await renderComponentWithSlot(
        'StatusPill',
        { tone: 'ok' },
        'Online',
        dir,
        { __filename: pageFile, unrelated: 'render-1' },
        pageFile,
        opts,
        new Set(),
        deps1,
        [],
        meta1,
      )
      const second = await renderComponentWithSlot(
        'StatusPill',
        { tone: 'ok' },
        'Online',
        dir,
        { __filename: pageFile, unrelated: 'render-2' },
        pageFile,
        opts,
        new Set(),
        deps2,
        [],
        meta2,
      )

      expect(second).toBe(first)
      expect(first).toContain('data-tone="ok"')
      expect(first).toContain('Online')
      expect(meta1.declaredProps.has('tone')).toBe(true)
      expect(meta1.consumedProps.has('tone')).toBe(true)
      expect(meta2.declaredProps.has('tone')).toBe(true)
      expect(meta2.consumedProps.has('tone')).toBe(true)
      expect(deps2.has(compPath)).toBe(true)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('short-circuits processExpressions on unchanged templates and single-pass masks scripts/styles', () => {
    const plain = '<style>.a{color:red}</style><script>const x = 1</script><div>Hello</div>'
    expect(processExpressions(plain, {}, 'plain.stx')).toBe(plain)

    const clientOnly = '<style>.b{color:blue}</style><script client>const count = state(0)</script><span>{{ count() }}</span>'
    const unchanged = processExpressions(clientOnly, { __stx_signals_gate: true, __stx_client_signal_names: ['count'] }, 'client.stx')
    expect(unchanged).toBe(clientOnly)

    const mixed = '<style>.s{color:{{ color }}}</style><style>.raw{content:"{{ kept }}"}</style><script>const re = /{{x}}/</script><p>{{ label }}</p>'
    const rendered = processExpressions(mixed, { color: 'green', label: 'Ready' }, 'mixed.stx')
    expect(rendered).toContain('.s{color:green}')
    expect(rendered).toContain('const re = /{{x}}/')
    expect(rendered).toContain('<p>Ready</p>')
  })

  it('hoists deduplicated styles without slicing while preserving @scope blocks and tag-filtered scans', () => {
    const html = [
      '<html><head><title>T</title></head><body>',
      '<style>.dup{color:red}</style>',
      '<style>.dup{color:red}</style>',
      '<section><style>@SCOPE /* keep local */ { :scope { color: blue } }</style></section>',
      '<textarea><style>.ignored{}</style></textarea>',
      '</body></html>',
    ].join('')

    const hoisted = hoistDocumentStyles(html)
    expect(hoisted.indexOf('.dup{color:red}')).toBeLessThan(hoisted.indexOf('</head>'))
    expect(hoisted.match(/\.dup\{color:red\}/g)).toHaveLength(1)
    expect(hoisted.indexOf('@SCOPE')).toBeGreaterThan(hoisted.indexOf('</head>'))

    const filtered = scanHtmlTags(html, new Set(['style']))
    expect(filtered.map(t => `${t.closing ? '/' : ''}${t.name}:${t.attributes}`)).toEqual([
      'style:', '/style:', 'style:', '/style:', 'style:', '/style:',
    ])
  })

  it('fast-paths live reactive detection without misclassifying inert docs examples and skips non-module page scripts', () => {
    // Docs-only markup: directives/handlers only inside inert regions stay false
    const docsOnly = [
      '<!-- <div :if="open" @click="go()"></div> -->',
      '<pre><code>&lt;button @click="save()" :disabled="busy"&gt;&lt;/button&gt;</code></pre>',
      '<script server>const label = "data-stx-scoped"</script>',
      '<p>Mentioning state and derived in prose.</p>',
    ].join('\n')
    expect(templateHasReactiveContext(docsOnly)).toBe(false)
    expect(templateNeedsRuntime(docsOnly)).toBe(false)
    expect(usesReactiveRuntime('const label = "state"')).toBe(false)
    expect(usesReactiveRuntime('const count = state<number>(0)')).toBe(true)

    // Live reactive directive outside inert regions hits fast path
    const liveReactive = `${docsOnly}\n<div :if="ready">Live</div>`
    expect(templateHasReactiveContext(liveReactive)).toBe(true)
    expect(templateNeedsRuntime(liveReactive)).toBe(true)

    // Lone event handler needs runtime without establishing a reactive context
    const loneEvent = `${docsOnly}\n<button @click="submit()">Go</button>`
    expect(templateHasReactiveContext(loneEvent)).toBe(false)
    expect(templateNeedsRuntime(loneEvent)).toBe(true)

    // orderPageModules leaves non-module pages untouched and still orders top-level await modules
    const syncPage = '<script data-stx-runtime>/* huge runtime */</script><script data-stx-scoped>const n = 1</script>'
    expect(orderPageModules(syncPage)).toBe(syncPage)

    const asyncPage = '<script data-stx-scoped>const x = await Promise.resolve(1)</script><script data-stx-scoped>console.log(2)</script>'
    const ordered = orderPageModules(asyncPage)
    expect(ordered).toContain('data-stx-module-bootstrap')
  })

  it('short-circuits processConditionals when no live conditional directives exist while still evaluating all directive types', () => {
    const noDirectives = '<script>const x = 1</script><div @click="go()">Plain</div>'
    expect(processConditionals(noDirectives, {}, 'plain.stx')).toBe(noDirectives)

    const scriptOnly = '<script>const attrs = ["@if", "@else", "@env"];</script><div>Runtime only</div>'
    expect(processConditionals(scriptOnly, {}, 'runtime.stx')).toBe(scriptOnly)

    const live = '<script>const marker = "@else"</script>@if(ok)<span>yes</span>@else<span>no</span>@endif@unless(ok)<b>skip</b>@endunless@isset(ok)<i>set</i>@endisset'
    const rendered = processConditionals(live, { ok: true }, 'live.stx')
    expect(rendered).toContain('const marker = "@else"')
    expect(rendered).toContain('<span>yes</span>')
    expect(rendered).toContain('<i>set</i>')
    expect(rendered).not.toContain('<b>skip</b>')
  })

  it('fuses runtime and setup insertion in one rebuild and skips lazy store source stripping when no stores exist', async () => {
    const doc = '<!doctype html><html><head><meta charset="utf-8"><title>Demo</title></head><body><div data-stx="s1"></div></body></html>'
    const headClose = doc.indexOf('</head>')
    const setupTag = '<script data-stx-scoped data-stx-page-setup>function s1(){}</script>\n'
    const withRuntime = await injectSignalsRuntime(doc, { buildMode: 'compile' } as any, { at: headClose, text: setupTag })

    const charsetIdx = withRuntime.indexOf('<meta charset="utf-8">')
    const runtimeIdx = withRuntime.indexOf('data-stx-runtime')
    const setupIdx = withRuntime.indexOf('data-stx-page-setup')
    const headCloseIdx = withRuntime.indexOf('</head>')
    expect(charsetIdx).toBeLessThan(runtimeIdx)
    expect(runtimeIdx).toBeLessThan(setupIdx)
    expect(setupIdx).toBeLessThan(headCloseIdx)

    // Already-present runtime still splices the extra setup fragment
    const existing = await injectSignalsRuntime(
      '<html><head><script data-stx-runtime></script></head><body></body></html>',
      { buildMode: 'compile' } as any,
      { at: '<html><head><script data-stx-runtime></script>'.length, text: '<script data-stx-page-setup></script>' },
    )
    expect(existing.match(/data-stx-runtime/g)).toHaveLength(1)
    expect(existing).toContain('data-stx-page-setup')

    // Lazy usedBy callback is not called when storesDir has no store files
    const emptyStoresDir = mkdtempSync(path.join(tmpdir(), 'stx-1945-no-stores-'))
    try {
      let called = false
      const result = await getStoreScriptFor(emptyStoresDir, () => {
        called = true
        return ['useStore("x")']
      })
      expect(result).toBeNull()
      expect(called).toBe(false)
    }
    finally {
      rmSync(emptyStoresDir, { recursive: true, force: true })
    }
  })

  it('fuses CSS injection, scoped-style dedupe, and body-style hoisting with byte-identical output', async () => {
    const cases = [
      // Fresh page with repeated plain component styles, duplicate scoped styles across head & body, and protected regions
      [
        '<!doctype html><html><head><meta charset="utf-8">',
        '<style data-stx-scoped>.scoped-a{color:red}</style>\n',
        '</head><body>',
        '<div class="p-4 text-sm font-bold">Content</div>',
        '<style data-stx-scoped>.scoped-a{color:red}</style>\n',
        '<style>.card{padding:8px}</style>',
        '<style>.card{padding:8px}</style>',
        '<style>.badge{color:blue}</style>',
        '<style>.card{padding:8px}</style>',
        '<style>@scope { .local { color: green } }</style>',
        '<template><style>.tpl{display:none}</style></template>',
        '<svg><style>.svg-only{fill:red}</style></svg>',
        '</body></html>',
      ].join(''),
      // Shell-composed page with an existing generated stylesheet in <head>
      [
        '<!doctype html><html><head><meta charset="utf-8">',
        '<style data-css="generated">.old{display:block}</style>',
        '</head><body>',
        '<div class="p-4 gap-2">Shell</div>',
        '<style>.row{margin:4px}</style>',
        '<style>.row{margin:4px}</style>',
        '</body></html>',
      ].join(''),
    ]

    for (const html of cases) {
      const sequential = hoistDocumentStyles(await injectCss(html, undefined, false, true, 0), false)
      const fused = await injectCss(html, undefined, false, true, 0, { deferFragments: false })
      expect(fused).toBe(sequential)
      // Repeated plain styles are deduplicated into a single copy in <head>
      expect(fused.match(/\.card\{padding:8px\}/g)?.length ?? 0).toBeLessThanOrEqual(1)
      expect(fused.match(/\.row\{margin:4px\}/g)?.length ?? 0).toBeLessThanOrEqual(1)
    }

    // dedupeAndHoistDocumentStyles matches sequential dedupe + hoist when CSS injection is skipped
    const scopedAndPlain = [
      '<html><head><style data-stx-scoped>.x{color:red}</style>\n</head><body>',
      '<style data-stx-scoped>.x{color:red}</style>\n',
      '<style>.y{color:blue}</style><style>.y{color:blue}</style>',
      '</body></html>',
    ].join('')
    const combined = dedupeAndHoistDocumentStyles(scopedAndPlain, true, false)
    expect(combined.match(/\.x\{color:red\}/g)).toHaveLength(1)
    expect(combined.match(/\.y\{color:blue\}/g)).toHaveLength(1)
    expect(combined.indexOf('.y{color:blue}')).toBeLessThan(combined.indexOf('</head>'))

    // planHoistDocumentStyles skips styles contained in excludedRanges
    const bodyDupStart = scopedAndPlain.indexOf('<style data-stx-scoped>', scopedAndPlain.indexOf('<body>'))
    const bodyDupEnd = scopedAndPlain.indexOf('</style>', bodyDupStart) + '</style>\n'.length
    const plan = planHoistDocumentStyles(scopedAndPlain, false, [{ start: bodyDupStart, end: bodyDupEnd }])
    expect(plan).not.toBeNull()
    expect(plan!.styles).toBe('<style>.y{color:blue}</style>')
    expect(plan!.ranges).toHaveLength(2)
  })

  it('fuses head injections and signals runtime relocation while preserving document order', async () => {
    const injections = createHeadInjections()
    injections.afterOpen.push('<meta name="stx-build" content="abc">')
    injections.beforeClose.push('<style data-stx-cloak>[x-cloak]{display:none}</style>')
    const doc = '<!doctype html><html><head><meta charset="utf-8"><title>Order</title></head><body></body></html>'
    const resolved = resolveHeadInjections(doc, injections)
    expect(resolved).not.toBeNull()
    expect(resolved!.openAt).toBe(doc.indexOf('<title>'))
    expect(resolved!.closeAt).toBe(doc.indexOf('</head>'))
    expect(applyHeadInjections(doc, injections)).toContain('<meta charset="utf-8"><meta name="stx-build" content="abc"><title>Order</title><style data-stx-cloak>')

    // Full top-level pipeline: head injections + runtime relocation before an external head script
    const template = [
      '<!doctype html><html><head><meta charset="utf-8"><script src="/early.js"></script><title>Fused</title></head>',
      '<body><div :if="open">Hello</div><script client>const open = state(true)</script></body></html>',
    ].join('')
    const rendered = await processDirectives(template, {}, '/virtual/fused-head-runtime.stx', { buildMode: 'compile' } as any, new Set())
    const charsetIdx = rendered.indexOf('<meta charset="utf-8">')
    const buildIdIdx = rendered.indexOf('name="stx-build"')
    const runtimeIdx = rendered.indexOf('data-stx-runtime')
    const earlyIdx = rendered.indexOf('src="/early.js"')
    const cloakIdx = rendered.indexOf('data-stx-cloak')
    const headCloseIdx = rendered.indexOf('</head>')
    expect(charsetIdx).toBeGreaterThan(-1)
    expect(buildIdIdx).toBeGreaterThan(charsetIdx)
    expect(runtimeIdx).toBeGreaterThan(buildIdIdx)
    expect(earlyIdx).toBeGreaterThan(runtimeIdx)
    expect(cloakIdx).toBeGreaterThan(earlyIdx)
    expect(headCloseIdx).toBeGreaterThan(cloakIdx)
  })

  it('fuses setup script removal, owner marker, setup code, and runtime injection in one rebuild while preserving fallbacks', async () => {
    // Fused path: an earlier non-setup script exists, so firstScript stays invariant
    const fusedDoc = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Fused</title></head>',
      '<body><script data-stx-scoped>window.__factory=1</script><div :if="open">Hi</div>',
      '<script client>const open = state(true)</script></body></html>',
    ].join('')
    const fusedOut = await processSignals(fusedDoc, { buildMode: 'compile' } as any, '/virtual/fused-signals.stx')
    expect(fusedOut).toMatch(/<body\s+data-stx="__stx_setup_/)
    expect(fusedOut).not.toContain('<script client>')
    expect(fusedOut.indexOf('data-stx-runtime')).toBeLessThan(fusedOut.indexOf('window.__factory=1'))
    expect(fusedOut.indexOf('data-stx-page-setup')).toBeLessThan(fusedOut.indexOf('</head>'))

    // No-setup path: stamps data-stx-auto in the same rebuild as runtime injection
    const autoDoc = '<!doctype html><html><head><meta charset="utf-8"></head><body><button @click="go()">Go</button></body></html>'
    const autoOut = await processSignals(autoDoc, { buildMode: 'compile' } as any, '/virtual/auto-signals.stx')
    expect(autoOut).toContain('<body data-stx-auto>')
    expect(autoOut).toContain('data-stx-runtime')

    // Fallback path: <script client> IS the first script in the document (and mentions window.stx.state)
    const firstClientDoc = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Fallback</title></head>',
      '<body><div :if="ready">Go</div><script client>const ready = state(Boolean(window.stx.state))</script></body></html>',
    ].join('')
    const fallbackOut = await processSignals(firstClientDoc, { buildMode: 'compile' } as any, '/virtual/fallback-signals.stx')
    expect(fallbackOut).toContain('data-stx-runtime')
    expect(fallbackOut.indexOf('data-stx-runtime')).toBeLessThan(fallbackOut.indexOf('</head>'))
    expect(fallbackOut).toMatch(/<body\s+data-stx="__stx_setup_/)
  })

  it('skips masking inert script/style blocks in processExpressions without breaking HTML classification or client signal protection', () => {
    // Unmasked <script> with `<` and quotes must not corrupt following interpolation classification
    const withScriptAndStyle = [
      '<style>.card { padding: 8px; color: #333; }</style>',
      '<script>if (a < b && c > "d") { console.log("ok") }</script>',
      '<script client>const count = state(0)</script>',
      '<style nonce="{{ nonce }}">body { color: {{ color }} }</style>',
      '<a href="{{ url }}">{{ title }} {{ count() }}</a>',
      '<script>const raw = "{{ doNotEval }}"; const tpl = "<div :for=\\"x in xs\\"></div>";</script>',
    ].join('')

    // Verify classifyHtmlInterpolation handles unmasked script/style and opening-tag attributes
    const nonceOffset = withScriptAndStyle.indexOf('{{ nonce }}')
    const colorOffset = withScriptAndStyle.indexOf('{{ color }}')
    const urlOffset = withScriptAndStyle.indexOf('{{ url }}')
    const titleOffset = withScriptAndStyle.indexOf('{{ title }}')
    expect(classifyHtmlInterpolation(withScriptAndStyle, nonceOffset)).toMatchObject({ kind: 'attribute', name: 'nonce', quote: '"' })
    expect(classifyHtmlInterpolation(withScriptAndStyle, colorOffset)).toBeNull()
    expect(classifyHtmlInterpolation(withScriptAndStyle, urlOffset)).toMatchObject({ kind: 'attribute', name: 'href', quote: '"' })
    expect(classifyHtmlInterpolation(withScriptAndStyle, titleOffset)).toBeNull()

    const rendered = processExpressions(
      withScriptAndStyle,
      { nonce: 'n"1', color: 'crimson', url: '/ok', title: 'Hello', count: () => 99, doNotEval: 'LEAKED' },
      '/virtual/selective-mask.stx',
    )
    expect(rendered).toContain('nonce="n&quot;1"')
    expect(rendered).toContain('color: crimson')
    expect(rendered).toContain('<a href="/ok">Hello {{ count() }}</a>')
    expect(rendered).toContain('const raw = "{{ doNotEval }}"')
    expect(rendered).not.toContain('LEAKED')
  })

  it('skips script ranges directly in findComponentTags, handles slot scripts cleanly, and excludes plain style blocks from CSS extraction', async () => {
    const markup = [
      '<script>const fake = "<Card><v:shape /></Card>";</script>',
      '<Card title="real"><script>const inner = "</Card><Card>";</script><span>Body</span></Card>',
      '<script client>const tail = "<Badge />";</script>',
    ].join('')
    const scripts = scanHtmlScriptElements(markup)
    const found = findComponentTags(markup, /[A-Z][a-zA-Z0-9]*/, undefined, scripts)
    expect(found).toHaveLength(1)
    expect(found[0].tagName).toBe('Card')
    expect(found[0].content).toContain('const inner = "</Card><Card>";')
    expect(found[0].content).toContain('<span>Body</span>')

    // End-to-end component expansion preserves both disjoint scripts and slot-embedded scripts
    const dir = mkdtempSync(path.join(tmpdir(), 'stx-1945-slot-script-'))
    try {
      writeFileSync(path.join(dir, 'Box.stx'), '<div class="box"><slot /></div>')
      const page = '<script>const a = "<Box>fake</Box>";</script><Box><p>Hi</p></Box><Box><script>const b = 1;</script><p>Slot</p></Box>'
      const expanded = await processComponents(page, {}, path.join(dir, 'page.stx'), { componentsDir: dir } as any, new Set())
      expect(expanded).toContain('const a = "<Box>fake</Box>";')
      expect(expanded).toContain('const b = 1;')
      expect(expanded).toContain('<p>Hi</p>')
      expect(expanded).toContain('<p>Slot</p>')
      expect(expanded.match(/class="box"/g)).toHaveLength(2)
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }

    // Plain component <style> blocks are excluded from CSS class extraction
    const htmlWithStyles = [
      '<!doctype html><html><head>',
      '<style>.card { content: "bg-red-500 p-8"; }</style>',
      '</head><body>',
      '<div class="p-4">Live</div>',
      '<style data-stx-scoped>.row { content: "mt-12"; }</style>',
      '<script client>const cls = "text-sm";</script>',
      '</body></html>',
    ].join('')
    const css = await generateCss(htmlWithStyles)
    expect(css).toContain('.p-4')
    expect(css).toContain('.text-sm')
    expect(css).not.toContain('.bg-red-500')
    expect(css).not.toContain('.mt-12')
  })

  it('zero-slices attribute classification, filtered tag scans, server bindings, and conditional cloaking without changing behavior', () => {
    // classifyHtmlInterpolation fragment mode with and without earlier mustache holes
    const fragNoHoles = ' class="p-4" title="hello :x=" :href="url"'
    expect(classifyHtmlInterpolation(fragNoHoles, fragNoHoles.indexOf(':x='), true)).toMatchObject({ kind: 'attribute', name: 'title', quote: '"', valuePrefix: 'hello ' })
    expect(classifyHtmlInterpolation(fragNoHoles, fragNoHoles.indexOf(':href='), true)).toEqual({ kind: 'tag' })

    const fragWithHoles = ' data-a="{{ a }}" title="pre {{ b }} mid" data-b='
    expect(classifyHtmlInterpolation(fragWithHoles, fragWithHoles.length, true)).toMatchObject({ kind: 'attribute', name: 'data-b', quote: null, valuePrefix: '' })
    expect(classifyHtmlInterpolation('<{{ tag }}>', 1, false)).toEqual({ kind: 'tag-name' })
    expect(classifyHtmlInterpolation('</{{ tag }}>', 2, false)).toEqual({ kind: 'tag-name' })

    // scanHtmlTags with names filter + includeAttributes still skips raw text bodies
    const rawDoc = '<DIV class="a"><textarea><STYLE>.fake{}</STYLE></textarea><STYLE data-keep>.real{}</STYLE><span class="b">ok</span></DIV>'
    const styleOnly = scanHtmlTags(rawDoc, new Set(['style']), (h, s, e) => h.slice(s, e).includes('data-keep'))
    expect(styleOnly).toHaveLength(2)
    expect(styleOnly[0].attributes).toBe(' data-keep')
    expect(styleOnly[1].closing).toBe(true)

    // processServerBindings ignores <script>/<style> and Tailwind dark: colons while resolving real bindings and data-native JSON
    const bindingsInput = [
      '<div class="dark:bg-zinc-900 hover:text-white" :title="label"  ></div>',
      '<div data-native :items="list"></div>',
      '<script>const s = "<div :title=\\"label\\"></div>";</script>',
      '<div :for="item in items" :title="label"></div>',
    ].join('')
    const bound = processServerBindings(bindingsInput, { label: 'Hi', list: [1, 2] })
    expect(bound).toContain('<div class="dark:bg-zinc-900 hover:text-white" title="Hi"></div>')
    expect(bound).toContain('items="[1,2]"')
    expect(bound).toContain('const s = "<div :title=\\"label\\"></div>";')
    expect(bound).toContain('<div :for="item in items" :title="label"></div>')

    // addCloakToConditionalDirectives returns same reference when only Tailwind colons exist, and cloaks live directives
    const staticTailwind = '<div class="dark:bg-zinc-900 hover:opacity-80" style="color: red">Plain</div>'
    expect(addCloakToConditionalDirectives(staticTailwind)).toBe(staticTailwind)

    const reactive = '<div :if="ok">A</div><div x-show="vis">B</div><div :if="ok" x-no-cloak>C</div><template :for="x in xs">D</template>'
    const cloaked = addCloakToConditionalDirectives(reactive)
    expect(cloaked).toContain('<div :if="ok" x-cloak>A</div>')
    expect(cloaked).toContain('<div x-show="vis" x-cloak>B</div>')
    expect(cloaked).toContain('<div :if="ok" x-no-cloak>C</div>')
    expect(cloaked).toContain('<template :for="x in xs">D</template>')
  })

  it('defers top-level signals runtime injection until head/bundle assembly and avoids rebuilding unchanged interpolations', async () => {
    // replaceInterpolations returns the exact input string when every match stays unchanged
    const unchanged = '<div>{{ count() }} and {{ label() }}</div>'
    expect(replaceInterpolations(unchanged, match => match)).toBe(unchanged)
    expect(replaceInterpolations(unchanged, (match, expr) => expr.trim() === 'count()' ? '42' : match)).toBe('<div>42 and {{ label() }}</div>')

    // Deferred runtime lands ahead of page setup and early scripts, after <meta charset> and buildId
    const page = [
      '<!doctype html><html><head><meta charset="utf-8"><title>Deferred</title></head>',
      '<body><div :if="open">{{ open() }}</div><script client>const open = state(true)</script></body></html>',
    ].join('')
    const rendered = await processDirectives(page, {}, '/virtual/deferred-runtime.stx', { buildMode: 'compile' } as any, new Set())
    expect(rendered.match(/data-stx-runtime/g)).toHaveLength(1)
    expect(rendered.indexOf('<meta charset="utf-8">')).toBeLessThan(rendered.indexOf('name="stx-build"'))
    expect(rendered.indexOf('name="stx-build"')).toBeLessThan(rendered.indexOf('data-stx-runtime'))
    expect(rendered.indexOf('data-stx-runtime')).toBeLessThan(rendered.indexOf('data-stx-page-setup'))
    expect(rendered.indexOf('data-stx-page-setup')).toBeLessThan(rendered.indexOf('data-stx-cloak'))
    expect(rendered.indexOf('data-stx-cloak')).toBeLessThan(rendered.indexOf('</head>'))

    // Middleware still sees the runtime inside post-processing middleware (non-deferred path)
    let middlewareSawRuntime = false
    await processDirectives(page, {}, '/virtual/middleware-runtime.stx', {
      buildMode: 'compile',
      middleware: [{
        name: 'inspect-runtime',
        timing: 'after',
        handler: (html: string) => {
          middlewareSawRuntime = html.includes('data-stx-runtime')
          return html
        },
      }],
    } as any, new Set())
    expect(middlewareSawRuntime).toBe(true)

    // Color-mode boot script remains ahead of signals runtime
    const colorModeOut = await processDirectives(page, {}, '/virtual/color-mode-deferred.stx', {
      buildMode: 'compile',
      app: { colorMode: { storageKey: 'theme', attribute: 'class', defaultMode: 'system' } },
    } as any, new Set())
    expect(colorModeOut.match(/data-stx-runtime/g)).toHaveLength(1)
    expect(colorModeOut.indexOf('__STX_COLOR_MODE__')).toBeLessThan(colorModeOut.indexOf('data-stx-runtime'))

    // A <script client> authored ahead of <!doctype html> still receives the deferred runtime ahead of it
    const preDoctypePage = [
      '<script client>window.__preDoctype = true</script>\n',
      '<!doctype html><html><head><title>Pre</title></head><body><div :if="ready">Go</div></body></html>',
    ].join('')
    const preDoctypeOut = await processDirectives(preDoctypePage, {}, '/virtual/pre-doctype-deferred.stx', { buildMode: 'compile' } as any, new Set())
    expect(preDoctypeOut.match(/data-stx-runtime/g)).toHaveLength(1)
    expect(preDoctypeOut.indexOf('data-stx-runtime')).toBeLessThan(preDoctypeOut.indexOf('window.__preDoctype'))
  })

  it('fuses deferred runtime, head injections, generated CSS, and style hoisting while scanning extraSources', async () => {
    clearRenderMemos()

    // generateCss extraSources cache key distinguishes different extra sources and scans linked serve bundles
    const baseHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><div class="p-4">Base</div></body></html>'
    const cssA = await generateCss(baseHtml, undefined, ['<script data-stx-stores>const cls = "bg-rose-500"</script>'])
    const cssB = await generateCss(baseHtml, undefined, ['<script data-stx-stores>const cls = "bg-emerald-500"</script>'])
    expect(cssA).toContain('.bg-rose-500')
    expect(cssA).not.toContain('.bg-emerald-500')
    expect(cssB).toContain('.bg-emerald-500')
    expect(cssB).not.toContain('.bg-rose-500')

    const bundleHash = registerServeModuleBundle('export const iconClass = "tracking-widest";')
    const editsWithBundle = await planCssAndDocumentStylesEdits(baseHtml, {
      serveMode: false,
      dedupeScoped: true,
      hoistStyles: { deferFragments: false },
      extraSources: [`<script src="/_stx/modules.${bundleHash}.js"></script>`],
    })
    expect(editsWithBundle).not.toBeNull()
    expect(editsWithBundle!.some(edit => edit.replacement.includes('.tracking-widest'))).toBe(true)

    // Full top-level pipeline fuses deferred runtime + head injections + generated CSS + dedupe/hoist
    // in exact cascade order: charset < buildId < runtime < setup < cloak < generated CSS < hoisted < </head>
    const fullPage = [
      '<!doctype html><html><head><meta charset="utf-8"><title>FusedAll</title>',
      '<style data-stx-scoped>.dup-scoped{color:red}</style>\n',
      '</head><body>',
      '<div class="p-4 text-sm" :if="open">{{ open() }}</div>',
      '<style data-stx-scoped>.dup-scoped{color:red}</style>\n',
      '<style>.card-row{padding:8px}</style>',
      '<style>.card-row{padding:8px}</style>',
      '<script client>const open = state(true); const dyn = "bg-amber-400"</script>',
      '</body></html>',
    ].join('')
    const rendered = await processDirectives(fullPage, {}, '/virtual/fused-all.stx', { buildMode: 'compile' } as any, new Set())

    expect(rendered.match(/data-stx-runtime/g)).toHaveLength(1)
    expect(rendered.match(/\.dup-scoped\{color:red\}/g)).toHaveLength(1)
    expect(rendered.match(/\.card-row\{padding:8px\}/g)).toHaveLength(1)
    expect(rendered).toContain('.bg-amber-400')

    const charsetIdx = rendered.indexOf('<meta charset="utf-8">')
    const buildIdIdx = rendered.indexOf('name="stx-build"')
    const runtimeIdx = rendered.indexOf('data-stx-runtime')
    const setupIdx = rendered.indexOf('data-stx-page-setup')
    const cloakIdx = rendered.indexOf('data-stx-cloak')
    const genCssIdx = rendered.indexOf('data-css="generated"')
    const hoistedIdx = rendered.indexOf('.card-row{padding:8px}')
    const headCloseIdx = rendered.indexOf('</head>')

    expect(charsetIdx).toBeGreaterThan(-1)
    expect(buildIdIdx).toBeGreaterThan(charsetIdx)
    expect(runtimeIdx).toBeGreaterThan(buildIdIdx)
    expect(setupIdx).toBeGreaterThan(runtimeIdx)
    expect(cloakIdx).toBeGreaterThan(setupIdx)
    expect(genCssIdx).toBeGreaterThan(cloakIdx)
    expect(hoistedIdx).toBeGreaterThan(genCssIdx)
    expect(headCloseIdx).toBeGreaterThan(hoistedIdx)
  })

  it('deduplicates repeated plain body styles early during factory injection without altering cascade order or protected styles', async () => {
    // findDuplicateBodyStyleRanges keeps the first copy, flags 2nd..Nth copies,
    // and skips scoped/generated/templated/implicit-@scope/protected/headless styles.
    const doc = [
      '<!doctype html><html><head><meta charset="utf-8"></head><body>',
      '<style>.btn{color:red}</style>',
      '<style>.badge{color:blue}</style>',
      '<style>.btn{color:red}</style>',
      '<style>.btn{color:red}</style>',
      '<style>.badge{color:blue}</style>',
      '<style data-stx-scoped>.sc{color:green}</style>',
      '<style data-stx-scoped>.sc{color:green}</style>',
      '<style>.dyn{color:{{ tone }}}</style>',
      '<style>.dyn{color:{{ tone }}}</style>',
      '<style>@scope { .local { color: pink } }</style>',
      '<style>@scope { .local { color: pink } }</style>',
      '<template><style>.btn{color:red}</style></template>',
      '<svg><style>.btn{color:red}</style></svg>',
      '</body></html>',
    ].join('')

    const dups = findDuplicateBodyStyleRanges(doc, false)
    // Only the 2nd & 3rd .btn copies and 2nd .badge copy are flagged
    expect(dups).toHaveLength(3)
    expect(dups.map(r => doc.slice(r.start, r.end))).toEqual([
      '<style>.btn{color:red}</style>',
      '<style>.btn{color:red}</style>',
      '<style>.badge{color:blue}</style>',
    ])

    // Fragments without </head> are never touched
    expect(findDuplicateBodyStyleRanges('<div><style>.a{}</style><style>.a{}</style></div>', false)).toEqual([])

    // injectComponentClientFactories folds extraEdits and falls back safely on overlap
    const ctx: Record<string, unknown> = {}
    initializeComponentClientFactories(ctx)
    const id = registerComponentClientFactory(ctx, 'function(id){window.__ok=id}')!
    const factoryDoc = `<html><head></head><body><script data-stx-scoped>window.__stxComponentFactories[${JSON.stringify(id)}]("c1");</script><style>.x{}</style><style>.x{}</style></body></html>`
    const extra = findDuplicateBodyStyleRanges(factoryDoc, false).map(r => ({ ...r, replacement: '' }))
    const folded = injectComponentClientFactories(factoryDoc, ctx, false, false, extra)
    expect(folded).toContain('window.__ok=id')
    expect(folded.match(/<style>\.x\{\}<\/style>/g)).toHaveLength(1)

    // Overlapping extraEdit does not drop the factory inlining
    const overlapping = injectComponentClientFactories(factoryDoc, ctx, false, false, [{ start: 25, end: 80, replacement: '' }])
    expect(overlapping).toContain('window.__ok=id')

    // Full pipeline preserves cascade order (.first before .second), resolves templated styles,
    // and keeps original copies visible to post-processing middleware.
    const page = [
      '<!doctype html><html><head><meta charset="utf-8"><title>EarlyDedupe</title></head><body>',
      '<style>.first{padding:1px}</style>',
      '<style>.second{padding:2px}</style>',
      '<style>.first{padding:1px}</style>',
      '<style>.templated{color:{{ accent }}}</style>',
      '<style>.templated{color:{{ accent }}}</style>',
      '<div class="p-2">{{ accent }}</div>',
      '</body></html>',
    ].join('')
    const rendered = await processDirectives(page, { accent: 'teal' }, '/virtual/early-style-dedupe.stx', { buildMode: 'compile' } as any, new Set())
    expect(rendered.match(/\.first\{padding:1px\}/g)).toHaveLength(1)
    expect(rendered.match(/\.second\{padding:2px\}/g)).toHaveLength(1)
    expect(rendered.match(/\.templated\{color:teal\}/g)).toHaveLength(1)
    expect(rendered.indexOf('.first{padding:1px}')).toBeLessThan(rendered.indexOf('.second{padding:2px}'))
    expect(rendered.indexOf('.second{padding:2px}')).toBeLessThan(rendered.indexOf('.templated{color:teal}'))
    expect(rendered.indexOf('.templated{color:teal}')).toBeLessThan(rendered.indexOf('</head>'))

    let middlewareStyleCount = 0
    await processDirectives(page, { accent: 'teal' }, '/virtual/early-style-mw.stx', {
      buildMode: 'compile',
      middleware: [{
        name: 'count-styles',
        timing: 'after',
        handler: (html: string) => {
          middlewareStyleCount = html.match(/\.first\{padding:1px\}/g)?.length ?? 0
          return html
        },
      }],
    } as any, new Set())
    expect(middlewareStyleCount).toBe(2)
  })

  it('zero-slices stripLiterals, closing tag attributes, signal @if tag scans, and component host-attr forwarding', async () => {
    // stripCommentsAndLiterals / stripBindingLiterals preserve exact length, newlines, regex vs division, and escapes
    const js = [
      'const a = "hello world";',
      'const b = \'it\\\'s "fine"\';',
      'const c = `pre ${x ? "yes" : `nested ${y}`} $plain`;',
      '/* multi\nline */ const d = return /a\\/b/g;',
      'const e = total / count; // trailing comment',
    ].join('\n')
    const stripped = stripCommentsAndLiterals(js)
    expect(stripped.length).toBe(js.length)
    expect(stripped.split('\n')).toHaveLength(js.split('\n').length)
    expect(stripped).not.toContain('hello world')
    expect(stripped).not.toContain('trailing comment')
    expect(stripped).toContain('const a =')
    expect(stripped).toContain('total / count')
    expect(stripped).toContain('/     /')

    const bindingStripped = stripBindingLiterals('const s = "abc"; const t = `hi ${name}`;')
    expect(bindingStripped.length).toBe('const s = "abc"; const t = `hi ${name}`;'.length)
    expect(bindingStripped).toContain('    $')
    expect(bindingStripped).toContain('{name}')

    // scanHtmlTags preserves mixed-case tag names and never slices closing-tag attributes
    const tagSample = '<SCRIPT type="module">x</SCRIPT><script data-a="1">y</script>'
    const scriptTags = scanHtmlTags(tagSample, new Set(['script']))
    expect(scriptTags.map(t => ({ name: t.name, closing: t.closing, attrs: t.attributes }))).toEqual([
      { name: 'SCRIPT', closing: false, attrs: ' type="module"' },
      { name: 'SCRIPT', closing: true, attrs: '' },
      { name: 'script', closing: false, attrs: ' data-a="1"' },
      { name: 'script', closing: true, attrs: '' },
    ])

    // convertSignalDirectivesToAttributes still distinguishes attribute-embedded @if from block @if
    const reactiveIf = '<div class="@if(open) active @endif">@if(open)<span>Shown</span>@endif</div><script client>const open = state(true)</script>'
    const convertedIf = convertSignalDirectivesToAttributes(reactiveIf)
    expect(convertedIf).toContain('class="@if(open) active @endif"')
    expect(convertedIf).toContain('<span @if="open">Shown</span>')

    // Component host-attr forwarding bails cleanly on declared-only props, forwards fallthrough attrs
    // through data-stx-component-wrapper, and does not confuse data-native-exclude with data-native.
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'stx-1945-pass14-'))
    try {
      const compDir = path.join(tmpDir, 'components')
      writeFileSync(path.join(tmpDir, 'stx.config.ts'), 'export default {}\n')
      await Bun.write(
        path.join(compDir, 'Pill.stx'),
        '<script server>const variant = $props.variant ?? "default"</script><span data-stx-component-wrapper><button data-native-exclude class="pill">{{ variant }}</button></span>',
      )
      const rendered = await processComponents(
        '<Pill variant="primary" id="p1" custom-ignored="no" /><Pill variant="secondary" />',
        {},
        path.join(tmpDir, 'page.stx'),
        { componentsDir: compDir, root: tmpDir } as any,
        new Set(),
      )
      expect(rendered).toContain('id="p1"')
      expect(rendered).not.toContain('custom-ignored=')
      expect(rendered).toContain('primary')
      expect(rendered).toContain('secondary')
    }
    finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('passes tag names to scanHtmlTags includeAttributes and filters server bindings, loops, styles, and framework scripts without false positives', async () => {
    // 4th arg lowerName is supplied to includeAttributes in both filtered and unfiltered scans
    const seenNames: string[] = []
    const sample = '<SVG viewBox="0 0 24 24"></SVG><STYLE data-a="1">.a{}</STYLE><SCRIPT data-stx-scoped>x</SCRIPT>'
    const filtered = scanHtmlTags(sample, new Set(['svg', 'style', 'script']), (_h, _s, _e, name) => {
      seenNames.push(name)
      return name === 'style'
    })
    expect(seenNames).toEqual(['svg', 'style', 'script'])
    expect(filtered[0].attributes).toBe('')
    expect(filtered[2].attributes).toBe(' data-a="1"')
    expect(filtered[4].attributes).toBe('')

    // Quote-aware loop & binding preflight ignores `for` / `:` inside quoted strings while catching real bindings & loops
    const quotedAndReal = [
      '<label for="email" class="before:content-[\':x\'] transform" style="color: red" aria-label="search for :item">Email</label>',
      '<div :title="greeting" class="dark:bg-zinc-900">Hello</div>',
      '<ul><li v-for="row in rows" :data-id="row.id">{{ row.name }}</li></ul>',
      '<ul><li x-for="item in items" :data-k="item.k">{{ item.k }}</li></ul>',
    ].join('')
    const scopes = reactiveLoopScopes(quotedAndReal)
    expect(scopes).toHaveLength(2)
    expect(scopes.map(s => s.names)).toEqual([['row'], ['item']])

    const bound = processServerBindings(quotedAndReal, { greeting: 'Hi', row: { id: 'wrong' }, item: { k: 'wrong' } })
    expect(bound).toContain('<div title="Hi" class="dark:bg-zinc-900">Hello</div>')
    expect(bound).toContain(':data-id="row.id"')
    expect(bound).toContain(':data-k="item.k"')

    // CSS extraction skips data-stx-runtime/router/framework-composables while keeping classes in data-stx-scoped scripts
    clearRenderMemos()
    const css = await generateCss([
      '<html><head></head><body>',
      '<script data-stx-runtime>const ignore = "p-11"</script>',
      '<script data-stx-framework-composables>const ignore2 = "p-12"</script>',
      '<script data-stx-scoped>const keep = "bg-lime-500"</script>',
      '</body></html>',
    ].join(''))
    expect(css).toContain('.bg-lime-500')
    expect(css).not.toContain('.p-11')
    expect(css).not.toContain('.p-12')

    // scanHtmlScriptElements handles >64 script tags accurately
    const manyScripts = `<html><body>${Array.from({ length: 80 }, (_, i) => `<script data-stx-scoped>const s${i}=${i}</script>`).join('')}</body></html>`
    expect(scanHtmlScriptElements(manyScripts)).toHaveLength(80)
  })

  it('scopes full-document script scans to active renders, wires mask caches to clearRenderMemos, and counts UTF-16 bytes in componentRenderCache', async () => {
    // scanScriptTags uses the per-render cache inside withHtmlMaskMemos and releases it on exit
    expect(getRenderScriptTagCache()).toBeUndefined()
    const bigDoc = `<html><body>${'<p>filler filler filler</p>\n'.repeat(3000)}<script client>const x = 1</script></body></html>`
    await withHtmlMaskMemos(async () => {
      const cache = getRenderScriptTagCache()
      expect(cache).toBeDefined()
      expect(cache!.size).toBe(0)
      const first = scanScriptTags(bigDoc)
      expect(first).toHaveLength(1)
      expect(cache!.size).toBe(1)
      const second = scanScriptTags(bigDoc)
      expect(second[0]).toBe(first[0])
    })
    expect(getRenderScriptTagCache()).toBeUndefined()

    // clearRenderMemos clears the shared maskCache so small templates rescan after invalidation
    let maskCalls = 0
    const smallDoc = `${'<p>short</p>'.repeat(200)}<script>small()</script>`
    const runMask = () => maskAtElementPosition(smallDoc, matchScriptElement, () => {
      maskCalls++
      return '<!--m-->'
    }, 'pass16-clear-test')
    clearRenderMemos()
    runMask()
    runMask()
    expect(maskCalls).toBe(1)
    clearRenderMemos()
    runMask()
    expect(maskCalls).toBe(2)

    // componentRenderCache tracks UTF-16 byte size (2 bytes per char)
    clearComponentCache()
    const tmpDir = mkdtempSync(path.join(tmpdir(), 'stx-1945-pass16-'))
    try {
      const compDir = path.join(tmpDir, 'components')
      await Bun.write(
        path.join(compDir, 'Box.stx'),
        `<script server cache>\nconst msg = $props.msg || 'hi'\n</script>\n<div class="box">${'a'.repeat(500)}{{ msg }}</div>`,
      )
      await processComponents('<Box msg="ok" />', {}, path.join(tmpDir, 'page.stx'), { componentsDir: compDir, root: tmpDir } as any, new Set())
      const stats = getComponentRenderCacheStats()
      expect(stats.entries).toBe(1)
      // Output is >520 chars -> UTF-16 byte size must be >1040 bytes
      expect(stats.bytes).toBeGreaterThan(1040)
    }
    finally {
      clearComponentCache()
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('scopes full-document blanking per render, reuses the JS parser for module-syntax, and wires compression cache to clearRenderMemos', async () => {
    // blankInertHtmlRegions uses the per-render blankHtml cache inside withHtmlMaskMemos and releases it on exit
    expect(getRenderBlankCache()).toBeUndefined()
    const bigHtml = `<html><body>${'<p>filler filler filler</p>\n'.repeat(3000)}<!-- comment --><pre>state(1)</pre></body></html>`
    await withHtmlMaskMemos(async () => {
      const cache = getRenderBlankCache()
      expect(cache).toBeDefined()
      expect(cache!.size).toBe(0)
      const first = blankInertHtmlRegions(bigHtml)
      expect(first.length).toBe(bigHtml.length)
      expect(first).not.toContain('state(1)')
      expect(cache!.size).toBe(1)
      expect(blankInertHtmlRegions(bigHtml)).toBe(first)
    })
    expect(getRenderBlankCache()).toBeUndefined()

    // requiresAsyncBody reuses the shared transpiler and keeps accurate sync/async/syntax-error results across clearRenderMemos
    clearRenderMemos()
    expect(requiresAsyncBody('const a = 1;')).toBe(false)
    expect(requiresAsyncBody('const a = await Promise.resolve(1);')).toBe(true)
    expect(() => requiresAsyncBody('const = ;')).toThrow()
    clearRenderMemos()
    expect(requiresAsyncBody('const a = 1;')).toBe(false)
    expect(requiresAsyncBody('const a = await Promise.resolve(1);')).toBe(true)

    // compressResponse serves brotli/gzip responses and clears cleanly with clearRenderMemos
    clearRenderMemos()
    const payload = `<html><body>${'<div class="row">Hello STX compression cache</div>\n'.repeat(80)}</body></html>`
    const req = new Request('http://localhost/', { headers: { 'Accept-Encoding': 'br, gzip' } })
    const res1 = await compressResponse(req, new Response(payload, { headers: { 'Content-Type': 'text/html' } }))
    expect(res1.headers.get('Content-Encoding')).toBe('br')
    const buf1 = new Uint8Array(await res1.arrayBuffer())
    expect(buf1.byteLength).toBeLessThan(Buffer.byteLength(payload))
    clearRenderMemos()
    const res2 = await compressResponse(req, new Response(payload, { headers: { 'Content-Type': 'text/html' } }))
    expect(res2.headers.get('Content-Encoding')).toBe('br')
    expect(new Uint8Array(await res2.arrayBuffer())).toEqual(buf1)
  })

  it('fast-paths x-element, isset/empty, and single-pass conditional cloaking with quoted angle brackets', () => {
    // x-element fast-path returns the exact string reference when neither x-data nor runtime exists
    const plain = '<html><body><div class="p-4" :show="open">hello</div></body></html>'
    expect(processXElementDirectives(plain)).toBe(plain)
    const withXData = '<html><body><div x-data="{ n: 1 }">ok</div></body></html>'
    expect(processXElementDirectives(withXData)).toContain('data-stx-x-element-runtime')

    // processIssetEmptyDirectives returns the exact string reference when neither directive exists
    expect(processIssetEmptyDirectives(plain, { user: 'a' })).toBe(plain)
    expect(processIssetEmptyDirectives('@isset(user)yes@else no@endisset', { user: 'a' })).toBe('yes')
    expect(processIssetEmptyDirectives('@empty(items)none@else some@endempty', { items: [] })).toBe('none')

    // addCloakToConditionalDirectives jumps over quoted attribute payloads (including '>' and '<')
    // while stamping conditional directives and skipping <script>/<style>/<template :for>
    const html = [
      '<script>const s = "<div :if=\\"a\\">"; if (a < b) {}</script>',
      '<style>.a { content: "<span :show=\\"x\\">"; }</style>',
      '<div data-label="a > b <span :if=\'nope\'>" class="dark:hover:text-white" :show="visible">shown</div>',
      '<div title="1 > 0" :if="ok"/>',
      '<template :for="item in items"><li>{{ item }}</li></template>',
      '<template :if="ok"><span>yes</span></template>',
      '<div :show="a" x-no-cloak>keep</div>',
    ].join('\n')
    const cloaked = addCloakToConditionalDirectives(html)
    expect(cloaked).toContain('<script>const s = "<div :if=\\"a\\">"; if (a < b) {}</script>')
    expect(cloaked).toContain('<style>.a { content: "<span :show=\\"x\\">"; }</style>')
    expect(cloaked).toContain('<div data-label="a > b <span :if=\'nope\'>" class="dark:hover:text-white" :show="visible" x-cloak>shown</div>')
    expect(cloaked).toContain('<div title="1 > 0" :if="ok" x-cloak />')
    expect(cloaked).toContain('<template :for="item in items">')
    expect(cloaked).toContain('<template :if="ok" x-cloak>')
    expect(cloaked).toContain('<div :show="a" x-no-cloak>keep</div>')
  })

  it('parses slots without whole-content toLowerCase copies across raw script/style blocks', async () => {
    const bigScript = `<script>const x = "<span slot='fake'>nope</span>"; /* ${'a'.repeat(40000)} */</SCRIPT>`
    const bigStyle = `<style>.x::after { content: "<template #fake>nope</template>"; /* ${'b'.repeat(40000)} */ }</STYLE>`
    const childHtml = [
      '<template #header><h1>Title</h1></template>',
      bigScript,
      bigStyle,
      '<Card><i slot="inner">kept-in-card</i></Card>',
      '<span slot="footer">Foot</span>',
      '<p>Body</p>',
    ].join('\n')

    const { result: parsed, probe } = await measureAllocation(async () => parseSlots(childHtml))
    expect(parsed.named.get('header')?.content).toBe('<h1>Title</h1>')
    expect(parsed.named.get('footer')?.content).toBe('<span>Foot</span>')
    expect(parsed.named.has('fake')).toBe(false)
    expect(parsed.named.has('inner')).toBe(false)
    expect(parsed.default).toContain('<Card><i slot="inner">kept-in-card</i></Card>')
    expect(parsed.default).toContain('<p>Body</p>')
    // Previously findDirectNamedSlotTemplates + findDirectSlotAttrElements each called
    // content.toLowerCase() per <script>/<style> block (4 x ~80KB = ~320KB+ extra copies).
    // Even with slice extraction, materialised bytes stay bounded well below 4x the input.
    expect(probe.bytes).toBeLessThan(childHtml.length * 4)

    // Fast-path when neither <template nor slot= exists
    const noSlots = `<script>/* ${'c'.repeat(40000)} */</SCRIPT><div>Plain</div>`
    const { result: plainParsed, probe: plainProbe } = await measureAllocation(async () => parseSlots(noSlots))
    expect(plainParsed.named.size).toBe(0)
    expect(plainParsed.default).toBe(noSlots)
    expect(plainProbe.bytes).toBe(0)
  })

  it('orders page modules with monotonic keyword scanning and fast-paths non-module documents', async () => {
    // Fast-path returns exact reference when no candidate script or module/import/await token exists
    const plain = '<html><body><script data-stx-scoped>const n = 1</script></body></html>'
    expect(orderPageModules(plain)).toBe(plain)

    // Many candidate scripts with no import/await after a runtime script containing both keywords
    const fillerCandidates = Array.from({ length: 30 }, (_, i) => `<script data-stx-scoped>const v${i} = ${i}</script>`).join('\n')
    const noModulePage = [
      '<html><body>',
      '<script data-stx-runtime>/* import await module */</script>',
      fillerCandidates,
      '</body></html>',
    ].join('\n')
    await withHtmlMaskMemos(async () => {
      expect(orderPageModules(noModulePage)).toBe(noModulePage)
    })

    // A later candidate carrying top-level await is still detected and ordered after earlier plain scripts
    const withAsyncLater = [
      '<html><body>',
      '<script data-stx-runtime>/* import await */</script>',
      fillerCandidates,
      '<template><script data-stx-scoped>await ignoredInTemplate()</script></template>',
      '<script data-stx-scoped>const data = await Promise.resolve(42)</script>',
      '<script data-stx-scoped>console.log(data)</script>',
      '</body></html>',
    ].join('\n')
    const ordered = orderPageModules(withAsyncLater)
    expect(ordered).toContain('data-stx-module-bootstrap')
    expect(ordered).toContain('data-stx-module-job=')
    expect(ordered).toContain('<template><script data-stx-scoped>await ignoredInTemplate()</script></template>')
  })

  it('memoizes client-parameter-bindings declarations/unbound indices and stx-virtual-ts clientScriptNames', () => {
    clearRenderMemos()
    const script = [
      'import { helper as h, type Foo } from "./h"',
      'const { alpha, beta: renamed } = setup()',
      'let count = 0',
      'function handleClick(param) {',
      '  const nested = param + externalRef + h()',
      '  return nested',
      '}',
      'class Panel {}',
    ].join('\n')

    const sites1 = topLevelDeclarationSites(script)
    const sites2 = topLevelDeclarationSites(script)
    expect(sites2).toEqual(sites1)
    expect(sites1.map(s => s.name)).toEqual(['alpha', 'renamed', 'count', 'handleClick', 'Panel'])
    // Returned array is a defensive copy; mutating it must not corrupt the memo.
    sites1.push({ name: 'mutated', start: 0, nameEnd: 1 })
    expect(topLevelDeclarationSites(script).map(s => s.name)).toEqual(['alpha', 'renamed', 'count', 'handleClick', 'Panel'])

    const names1 = topLevelDeclaredNames(script)
    expect(names1).toEqual(['Panel', 'alpha', 'count', 'handleClick', 'renamed'])
    names1.push('mutated')
    expect(topLevelDeclaredNames(script)).toEqual(['Panel', 'alpha', 'count', 'handleClick', 'renamed'])

    // unboundNames reuses enclosing/inImport index across different candidate sets
    expect(unboundNames(script, new Set())).toEqual(new Set())
    expect(unboundNames(script, new Set(['externalRef', 'param', 'h', 'helper', 'nested', 'count']))).toEqual(new Set(['externalRef']))
    expect(unboundNames(script, new Set(['setup', 'externalRef']))).toEqual(new Set(['setup', 'externalRef']))

    // collectTopLevelDeclarations chunked blanking matches nested/destructured expectations and returns copies
    const top1 = collectTopLevelDeclarations(script)
    expect(top1).toEqual(['Panel', 'alpha', 'count', 'handleClick', 'renamed'])
    top1.push('mutated')
    expect(collectTopLevelDeclarations(script)).toEqual(['Panel', 'alpha', 'count', 'handleClick', 'renamed'])

    // clientScriptNames fast-paths plain markup and memoizes per <script client> body across varying surrounding HTML
    expect(clientScriptNames('<div>Hello</div>')).toEqual(new Set())
    expect(clientScriptNames('<script server>const srv = 1</script><div>Hello</div>')).toEqual(new Set())
    const page1 = `<div data-req="1">one</div><script client>\n${script}\n</script>`
    const page2 = `<div data-req="2">two</div><script client>\n${script}\n</script>`
    const expectedClientNames = new Set(['Panel', 'alpha', 'count', 'handleClick', 'renamed', 'h', 'Foo'])
    expect(clientScriptNames(page1)).toEqual(expectedClientNames)
    expect(clientScriptNames(page2)).toEqual(expectedClientNames)

    clearRenderMemos()
    expect(topLevelDeclaredNames(script)).toEqual(['Panel', 'alpha', 'count', 'handleClick', 'renamed'])
    expect(clientScriptNames(page2)).toEqual(expectedClientNames)
  })

  it('fast-paths server-bindings, animation detection, literal reactive ifs, and reactive context checks without losing edge cases', () => {
    // processServerBindings returns the exact reference when only runtime-owned colon attrs or URLs exist
    const runtimeOnly = '<div :if="open" :show="vis" :for="x in xs" data-url="https://example.com/?a=1">ok</div>'
    expect(processServerBindings(runtimeOnly, { open: true, vis: true })).toBe(runtimeOnly)
    // Preserves quoted attribute safety and resolves genuine server bindings
    const mixedBindings = `<div title='keep :href="link" literal' :title="label" :disabled="off" :if="open">hi</div>`
    const bound = processServerBindings(mixedBindings, { link: '/nope', label: 'Ready', off: true, open: false })
    expect(bound).toContain(`title='keep :href="link" literal'`)
    expect(bound).toContain('title="Ready"')
    expect(bound).toContain('disabled')
    expect(bound).toContain(':if="open"')

    // processAnimationDirectives ignores data-stx-* plumbing, @click/@media, and boundary mismatches
    const nonAnim = '<html><head></head><body><script data-stx-scoped data-stx-owner="a" data-stx-runtime></script><div class="my_stx-fade stx-from- " @click="run()" @media="x">ok</div></body></html>'
    expect(processAnimationDirectives(nonAnim, {}, 'page.stx', {} as any)).toBe(nonAnim)
    for (const trigger of [
      '@animate(fade)',
      '@transition(slide)',
      '@scroll(0.2)',
      '@scrollAnimate(fade)',
      '@staggered(100)',
      '@sequence()',
      '@motion(true)',
      '@animationGroup()',
      '<div class="stx-transition"></div>',
      '<div class="stx-fade"></div>',
      '<div class="stx-scale"></div>',
      '<div class="stx-flip"></div>',
      '<div class="stx-rotate"></div>',
      '<div class="stx-slide"></div>',
      '<div class="stx-from-left"></div>',
      '<div class="stx-observe"></div>',
      '<div data-animate="auto"></div>',
    ]) {
      const doc = `<html><head></head><body>${trigger}</body></html>`
      expect(processAnimationDirectives(doc, {}, 'page.stx', {} as any)).toContain('<style id="stx-animation-base">')
    }

    // preEvalLiteralReactiveIfs returns exact reference for dynamic bindings and evaluates every literal shape
    const dynamicIfs = '<div :if="open" :show="visible" x-if="ready">body</div>'
    expect(preEvalLiteralReactiveIfs(dynamicIfs)).toBe(dynamicIfs)
    const literalIfs = '<div :if="true">keep1</div><div :if="false">drop1</div><span :show="0">drop2</span><em x-if="\'ok\\\'s\'">keep2</em><i :if="\'\'">drop3</i>'
    const evaluated = preEvalLiteralReactiveIfs(literalIfs)
    expect(evaluated).toContain('<div>keep1</div>')
    expect(evaluated).not.toContain('drop1')
    expect(evaluated).not.toContain('drop2')
    expect(evaluated).toContain('<em>keep2</em>')
    expect(evaluated).not.toContain('drop3')

    // convertSignalDirectivesToAttributes fast-paths attribute-form @if= and reassembles multi-block @if(...) linearly
    const attrIfOnly = '<script client>const open = state(false)</script><div @if="open()">Hi</div>'
    expect(convertSignalDirectivesToAttributes(attrIfOnly, {})).toBe(attrIfOnly)
    const multiIf = '<script client>const a = state(true); const b = state(false)</script>@if(a())<p>A</p>@endif@if(srv)<p>S</p>@endif@if(b())<p>B</p>@endif'
    const converted = convertSignalDirectivesToAttributes(multiIf, { srv: true })
    expect(converted).toContain('<p @if="a()">A</p>')
    expect(converted).toContain('@if(srv)<p>S</p>@endif')
    expect(converted).toContain('<p @if="b()">B</p>')

    // templateHasReactiveContext fast-paths data-stx-scoped while still respecting inert regions and @ directives
    expect(templateHasReactiveContext('<div>server status</div><script data-stx-scoped>const x = 1</script>')).toBe(true)
    expect(templateHasReactiveContext('<script server>const a = "data-stx-scoped"</script><div>plain</div>')).toBe(false)
    expect(templateHasReactiveContext('<!-- data-stx-scoped --><pre><code>data-stx-scoped</code></pre><div>plain</div>')).toBe(false)
    expect(templateHasReactiveContext('<div @bind:value="x"></div>')).toBe(true)
    expect(templateHasReactiveContext('<div @style="{ color }"></div>')).toBe(true)
  })

  it('fast-paths processRefAttributes, inline HTML tag scanning, closeTagIndex, and single-pass directive masking', async () => {
    // processRefAttributes returns exact reference when only href= / data-stx-ref= exist
    const hrefOnly = '<a href="/docs" data-stx-ref="already">Docs</a><a href="/about">About</a>'
    expect(processRefAttributes(hrefOnly)).toBe(hrefOnly)
    expect(processRefAttributes('<input @ref="a" /><div class="x" ref="b">ok</div>')).toBe('<input data-stx-ref="a" /><div class="x" data-stx-ref="b">ok</div>')

    // scanHtmlTags inline ASCII name matching preserves word boundaries, dashes, quotes, and comments
    const tagSample = '<!-- <ignored> --><div data-x="a>b" data-y=\'c>d\'></div><my-card /><foo_bar><foo-><foo-_bar>'
    const scanned = scanHtmlTags(tagSample)
    expect(scanned.map(t => `${t.closing ? '/' : ''}${t.name}`)).toEqual(['div', '/div', 'my-card', 'foo', 'foo-'])
    expect(scanned[0]!.attributes).toContain('data-x="a>b"')

    // headCloseIndex / bodyCloseIndex skip comments, script, style, textarea, title without backreferencing regex
    const doc = [
      '<html><head>',
      '<!-- </head> -->',
      '<title>A </head> title</title>',
      '<style>/* </head> */</style>',
      '</head><body>',
      '<script>const s = "</body>";</script>',
      '<textarea></body></textarea>',
      '<!-- </body> -->',
      '<main>Hello</main>',
      '</body></html>',
    ].join('\n')
    expect(headCloseIndex(doc)).toBe(doc.indexOf('</head><body>'))
    expect(bodyCloseIndex(doc)).toBe(doc.lastIndexOf('</body>'))
    expect(headCloseIndex('<div>fragment</div>')).toBe(-1)
    expect(bodyCloseIndex('<div>fragment</div>')).toBe(-1)

    // Single-pass @-directive mask still runs every directive family while x-cloak does not trigger x-element
    const rendered = await processDirectives(
      '<div class="px-4" x-cloak>@isset(user)<span>@json(user)</span>@endisset @csrf @once<em>once</em>@endonce</div>',
      { user: { id: 1 }, csrf: { token: 'tok' } },
      'mask-test.stx',
      {} as any,
      new Set(),
    )
    expect(rendered).toContain('{"id":1}')
    expect(rendered).toContain('name="_token"')
    expect(rendered).toContain('<em>once</em>')
    expect(rendered).not.toContain('data-stx-x-element-runtime')
  })

  it('keeps precompileCspBindings linear across many scripts and fast-paths slotContentHasExpressions and server @if blocks', async () => {
    // 40 inline scripts across a ~120KB page must stamp in a single linear pass,
    // not O(N * S) full-document splices (~4.8MB).
    const filler = '<div class="row px-4 py-2 text-sm text-gray-700"><span>plain text</span></div>\n'.repeat(30)
    const manyScriptsDoc = [
      '<!doctype html><html><head><title>Perf</title></head><body>',
      ...Array.from({ length: 40 }, (_, i) =>
        `${filler}<div data-stx-scope="s${i}" :class="{ active: count() > ${i} }">{{ count() }}</div><script data-stx-scoped data-stx-owner="s${i}">window.__c${i} = ${i};</script>`,
      ),
      '<script type="application/json">{"ignored":true}</script>',
      '</body></html>',
    ].join('\n')

    // Warm expression + script AST caches once, then measure steady-state allocation.
    const first = precompileCspBindings(manyScriptsDoc, false, false, false, false)
    const { result: second, probe } = await measureAllocation(async () =>
      precompileCspBindings(manyScriptsDoc, false, false, false, false),
    )
    expect(second).toBe(first)
    // Idempotent when run over already-precompiled HTML.
    expect(precompileCspBindings(second, false, false, false, false)).toBe(second)
    expect(second).toContain('data-stx-csp-script')
    expect(second).not.toContain('data-stx-csp-script type="application/json"')
    // Linear pass stays well below 2.5MB (quadratic 40-splice loop exceeded 6MB).
    expect(probe.bytes).toBeLessThan(2_500_000)

    // Strict mode still rejects invalid inline script syntax and compiles cached parts without Map cloning.
    expect(() => precompileCspBindings('<script>const broken = (;</script>', false, false, false, true)).toThrow()
    const cachedA = compileCspExpressionPartsCached('return (count() + 1)')
    const cachedB = compileCspExpressionPartsCached('return (count() + 1)')
    expect(cachedB.globals).toBe(cachedA.globals)

    // slotContentHasExpressions skips regex stripping when no braces are present, while still ignoring <script>/<style>.
    expect(slotContentHasExpressions('<div class="card"><p>No expressions here</p></div>')).toBe(false)
    expect(slotContentHasExpressions('<script>const x = "{{ notAnExpr }}"</script><style>.a { content: "{!! raw !!}"; }</style><p>Plain</p>')).toBe(false)
    expect(slotContentHasExpressions('<div>Hello {{ name }}</div>')).toBe(true)
    expect(slotContentHasExpressions('<div>{!! html !!}</div>')).toBe(true)

    // Server @if short-circuit preserves nested reactive @if and skips server-leading @if/@elseif chains cleanly.
    const nested = '<script client>const open = state(true)</script>@if(serverFlag)<div>@if(open())<span>Inside</span>@endif</div>@endif'
    const nestedOut = convertSignalDirectivesToAttributes(nested, { serverFlag: true })
    expect(nestedOut).toContain('@if(serverFlag)')
    expect(nestedOut).toContain('<span @if="open()">Inside</span>')
  })

  it('resolves nested @if blocks inline, avoids leading-trivia root slices, and preserves cloak/slot-root identity', () => {
    // Deeply nested @if blocks inside a large document resolve in a single outer pass.
    const filler = '<p>unchanged</p>'.repeat(500)
    const nestedCond = `${filler}@if(a)@if(b)@if(c)<em>deep-ok</em>@else<em>no-c</em>@endif@endif@endif${filler}`
    const resolved = processConditionals(nestedCond, { a: true, b: true, c: true }, 'nested-cond.stx')
    expect(resolved).toBe(`${filler}<em>deep-ok</em>${filler}`)
    // Unbalanced / non-progress @if terminates cleanly without spinning.
    const nonProgress = '@if(a)plain'
    expect(processConditionals(nonProgress, { a: true }, 'non-progress.stx')).toBe(nonProgress)

    // scopeOnRootElement uses sticky matching at leading trivia without slicing large markup.
    expect(scopeOnRootElement('  <!-- note -->\n<li class="row">Item</li>', ' data-stx-scope="s1"')).toBe('  <!-- note -->\n<li data-stx-scope="s1" class="row">Item</li>')
    expect(scopeOnRootElement('  <div class="box">Item</div>', ' data-stx-scope="s1"')).toBeNull()

    // markProjectedSlotRoots returns exact reference when there are no tags or roots are already stamped.
    const textOnly = 'plain projected text'
    expect(markProjectedSlotRoots(textOnly, 'owner1')).toBe(textOnly)
    const alreadyOwned = '<div data-stx-slot-owner="owner0"><span>child</span></div>'
    expect(markProjectedSlotRoots(alreadyOwned, 'owner1')).toBe(alreadyOwned)
    expect(markProjectedSlotRoots('<div><span>child</span></div>', 'owner1')).toBe('<div data-stx-slot-owner="owner1"><span>child</span></div>')

    // Chunked cloak assembly matches single-pass expectations for unresolved mustaches and conditional directives.
    expect(addCloakToUnresolvedExpressions('<div>{{ a() }}</div><p>{{ b() }}</p>')).toBe('<div x-cloak>{{ a() }}</div><p x-cloak>{{ b() }}</p>')
    expect(addCloakToConditionalDirectives('<div :if="a">A</div><input :show="b"/>')).toBe('<div :if="a" x-cloak>A</div><input :show="b" x-cloak />')
  })

  it('fast-paths interpolateScriptsInTemplate, clientLoopScopes, unboundNames cache, and SIMD raw-text close scanning', () => {
    // interpolateScriptsInTemplate returns exact reference when no script holds expressions
    const noScriptExpr = '<div>{{ title }}</div><script client>const count = state(0)</script>'
    expect(interpolateScriptsInTemplate(noScriptExpr, { title: 'Hello' }, { skipServer: true })).toBe(noScriptExpr)
    // Interpolates attributes and body when present, while skipping data-raw, server, and application/json bodies
    const mixedScripts = [
      '<script server>const a = {{ x }}</script>',
      '<script data-raw>const b = {{ x }}</script>',
      '<script type="application/json" data-id="{{ x }}">{"raw":"{{ x }}"}</script>',
      '<script client data-k="{{ x }}">const c = {{ x }}</script>',
    ].join('')
    const interp = interpolateScriptsInTemplate(mixedScripts, { x: 7 }, { skipServer: true })
    expect(interp).toContain('<script server>const a = {{ x }}</script>')
    expect(interp).toContain('<script data-raw>const b = {{ x }}</script>')
    expect(interp).toContain('<script type="application/json" data-id="7">{"raw":"{{ x }}"}</script>')
    expect(interp).toContain('<script client data-k="7">const c = 7</script>')

    // clientLoopScopes fast-paths templates with no :for / x-for / @for
    expect(clientLoopScopes('<label for="email">Email</label>')).toEqual([])
    const scopes = clientLoopScopes('<ul><li :for="row in rows">{{ row.name }}</li></ul>')
    expect(scopes).toHaveLength(1)
    expect([...scopes[0]!.names]).toEqual(['row'])

    // unboundNames memoizes per-script unbound sets across >32 distinct scripts without losing accuracy
    clearRenderMemos()
    const candidates = new Set(['state', 'derived', 'useQuery', 'localVal'])
    for (let i = 0; i < 45; i++) {
      const src = `const localVal = ${i}; const x = state(localVal); const q = useQuery('/api/${i}')`
      expect([...unboundNames(src, candidates)].sort()).toEqual(['state', 'useQuery'])
    }
    expect([...unboundNames('const localVal = 0; const x = state(localVal); const q = useQuery(\'/api/0\')', new Set(['useQuery', 'derived']))]).toEqual(['useQuery'])

    // findMarkupIndexOutsideScripts skips uppercase/spaced </SCRIPT > and </STYLE > blocks cleanly
    const rawDoc = '<SCRIPT>const x = "</body>";</SCRIPT ><STYLE >/* </body> */</STYLE ><body>ok</body>'
    expect(findMarkupIndexOutsideScripts(rawDoc, /<\/body>/i)).toBe(rawDoc.lastIndexOf('</body>'))
    expect(findMarkupIndexOutsideScripts('<main>plain</main>', /<\/body>/i)).toBe(-1)
  })

  it('indexes custom directives in a single @ pass, fast-paths loop/SEO/form/transition guards without breaking real directives', async () => {
    const directives = [
      { name: 'first', hasEndTag: true, handler: (content: string) => `@second(${content.trim()})` },
      { name: 'second', hasEndTag: false, handler: (_content: string, params: any[]) => `<b>${params[0]}</b>` },
      { name: 'unused', hasEndTag: false, handler: () => 'NEVER' },
    ]
    const plain = '<div>no at signs at all</div>'
    expect(await processCustomDirectives(plain, {}, 'custom.stx', { customDirectives: directives } as any)).toBe(plain)
    const unmatchedAt = '<button @click="go()">Go</button>'
    expect(await processCustomDirectives(unmatchedAt, {}, 'custom.stx', { customDirectives: directives } as any)).toBe(unmatchedAt)
    // Chained directive emitted by an earlier custom directive still resolves cleanly.
    const chained = await processCustomDirectives('@first hello @endfirst', {}, 'custom.stx', { customDirectives: directives } as any)
    expect(chained).toBe('<b>hello</b>')

    // reactiveLoopScopes fast-paths label for= attributes without false positives while catching real loops (including whitespace before =).
    expect(reactiveLoopScopes('<label for="name">Name</label><input id="name" />')).toEqual([])
    const loops = reactiveLoopScopes('<ul><li x-for = "item in items">{{ item }}</li><li :for\t="row in rows">{{ row }}</li></ul>')
    expect(loops).toHaveLength(2)
    expect(loops[0]!.names).toEqual(['item'])
    expect(loops[1]!.names).toEqual(['row'])

    // Form and transition directive masks ignore @input="..." event bindings and Tailwind transition-* classes,
    // while still processing @input('email'), @transition.fade="open", and case-insensitive @TRANSITION.fade="open".
    const formAndTransition = await processDirectives(
      '<input class="transition-colors" @input="onInput" />@input(\'email\')<div @transition.fade="open">A</div><div @TRANSITION.slide.200="open">B</div>',
      {},
      'forms-transitions.stx',
      { seo: { enabled: false } } as any,
      new Set(),
    )
    expect(formAndTransition).toContain('name="email"')
    expect(formAndTransition).toContain('data-stx-transition="fade"')
    expect(formAndTransition).toContain('data-stx-transition="slide"')
    expect(formAndTransition).toContain('data-stx-transition-duration="200"')

    // injectSeoTags skips fragments and <header>-only markup without scanning the full document, while injecting into <head>.
    const headerOnly = '<header><nav>Top</nav></header><main>Body</main>'
    expect(injectSeoTags(headerOnly, {}, { seo: { enabled: true } } as any)).toBe(headerOnly)
    const stagedDoc = '<html><head><title>Doc</title></head><body>Hi</body></html>'
    expect(injectSeoTags(stagedDoc, { __stx_seo_staged: true }, { seo: { enabled: true } } as any)).toBe(stagedDoc)
    const injectedDoc = injectSeoTags(stagedDoc, {}, { seo: { enabled: true } } as any)
    expect(injectedDoc).toContain('<!-- stx SEO Tags -->')
    expect(injectSeoTags(injectedDoc, {}, { seo: { enabled: true } } as any)).toBe(injectedDoc)
  })

  it('fuses unresolved and conditional cloaking, selectively masks scripts in conditionals, and scans slot scripts zero-copy', async () => {
    // Fused addCloakDirectives matches sequential unresolved + conditional cloaking byte-for-byte
    // including deduplicating elements that carry BOTH an unresolved mustache and a conditional directive.
    const cloakInput = [
      '<div :if="show">{{ count }}</div>',
      '<span :show="visible">static</span>',
      '<p>{{ label }}</p>',
      '<input :show="ok"/>',
      '<div :if="skip" x-no-cloak>{{ raw }}</div>',
      '<script>const x = "<div :if=\\"a\\">{{ b }}</div>";</script>',
      '<template :for="item in items">{{ item }}</template>',
    ].join('')
    const twoPass = addCloakToConditionalDirectives(addCloakToUnresolvedExpressions(cloakInput))
    const fused = addCloakDirectives(cloakInput, true, true)
    expect(fused).toBe(twoPass)
    // Verify no duplicate x-cloak on the element carrying both :if and {{ count }}.
    expect(fused).toContain('<div :if="show" x-cloak>{{ count }}</div>')
    expect(fused).not.toContain('x-cloak x-cloak')

    // processConditionals skips masking inert scripts (even with @email/@click) while still protecting scripts containing @if/@endif.
    const inertScriptCond = '@if(show)<script data-stx-owner="c1">const e = "a@b.com"; el.setAttribute("@click", "x")</script>@endif'
    expect(processConditionals(inertScriptCond, { show: true }, 'cond.stx'))
      .toBe('<script data-stx-owner="c1">const e = "a@b.com"; el.setAttribute("@click", "x")</script>')
    expect(processConditionals(inertScriptCond, { show: false }, 'cond.stx')).toBe('')

    const directiveInScriptCond = '@if(show)<script>const doc = "@if(inner) no @endif";</script>ok@endif'
    expect(processConditionals(directiveInScriptCond, { show: true }, 'cond.stx'))
      .toBe('<script>const doc = "@if(inner) no @endif";</script>ok')

    // renderComponentWithSlot leaves data-stx-owner child scripts in place zero-copy while still hoisting plain caller scripts.
    const dir = mkdtempSync(path.join(tmpdir(), 'stx-slot-script-'))
    try {
      const cardPath = path.join(dir, 'Card.stx')
      const pagePath = path.join(dir, 'page.stx')
      writeFileSync(cardPath, '<section class="card"><slot /></section>')
      const ownerSlot = '<div id="c1">child</div><script data-stx-owner="c1" data-stx-scoped>window.__c1 = 1;</script>'
      const ownerOut = await renderComponentWithSlot('Card', {}, ownerSlot, dir, {}, pagePath, { componentsDir: dir } as any, new Set(), new Set(), [])
      expect(ownerOut).toContain('<section class="card"><div id="c1">child</div><script data-stx-owner="c1" data-stx-scoped>window.__c1 = 1;</script></section>')

      const callerSlot = '<div id="c2">child</div><script>window.__caller = 2;</script>'
      const callerOut = await renderComponentWithSlot('Card', {}, callerSlot, dir, {}, pagePath, { componentsDir: dir } as any, new Set(), new Set(), [])
      expect(callerOut).toContain('<section class="card"><div id="c2">child</div></section>')
      expect(callerOut.indexOf('window.__caller = 2;')).toBeGreaterThan(callerOut.indexOf('</section>'))
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fast-paths Vue same-name detection, lazy signal-tag scanning, single-pass client-for cursors, and bounded inert-tag scans', () => {
    // Vue same-name binding scanner skips CSS/URL/assigned colons while catching shorthand bindings.
    expect(hasVueTemplateSyntax('<div class="hover:bg-red-500" :title="x" style="color: red;">https://stx.sh</div>')).toBe(false)
    expect(hasVueTemplateSyntax('<div :title = "x">assigned with spaces</div>')).toBe(false)
    expect(hasVueTemplateSyntax('<div :user-id>shorthand</div>')).toBe(true)
    expect(hasVueTemplateSyntax('<div v-bind:count/>')).toBe(true)
    expect(processVueTemplate('<div :user-id>ok</div>')).toBe('<div :user-id="userId">ok</div>')

    // convertSignalDirectivesToAttributes leaves server-only @if untouched (lazy tags),
    // converts reactive @if blocks, and still skips inline reactive @if inside opening tags.
    const serverOnly = '<script>const open = state(false)</script>@if(serverFlag)<div>hi</div>@endif'
    expect(convertSignalDirectivesToAttributes(serverOnly, { serverFlag: true })).toBe(serverOnly)
    const reactiveAndInline = '<script>const open = state(false)</script><div @if(open) class="a">@if(open)<span>shown</span>@endif</div>'
    const converted = convertSignalDirectivesToAttributes(reactiveAndInline, {})
    expect(converted).toContain('<div @if(open) class="a">')
    expect(converted).toContain('<span @if="open">shown</span>')

    // clientLoopScopes + processExpressions single-pass client-for cursor protects `:for`/`x-for`/`@for` in scripts and scopes loops.
    expect(clientLoopScopes('<label for="email">Email</label>')).toEqual([])
    const scopes = clientLoopScopes('<ul><li :for="item in items">{{ item }}</li><li x-for="row in rows">{{ row }}</li></ul>')
    expect(scopes).toHaveLength(2)
    const exprOut = processExpressions('<script>const s = "<li :for=\\"item in items\\">{{ item }}</li>"</script><p>{{ title }}</p>', { title: 'Hi', item: 'SERVER' }, 'expr.stx')
    expect(exprOut).toContain('<p>Hi</p>')
    expect(exprOut).toContain('{{ item }}')

    // Bounded inert-tag scans distinguish inert <pre>/<code>/<script server> samples from live reactive markup.
    expect(templateNeedsRuntime('<pre>&lt;div :if="open"&gt;doc sample&lt;/div&gt;</pre>')).toBe(false)
    expect(templateNeedsRuntime('<CODE>&lt;button @click="go()"&gt;doc&lt;/button&gt;</CODE>')).toBe(false)
    expect(templateNeedsRuntime('<SCRIPT server>const s = ":if=\\"open\\""</SCRIPT><p>plain</p>')).toBe(false)
    expect(templateNeedsRuntime('<div :if="open">live</div><pre>later sample</pre>')).toBe(true)
    expect(blankInertHtmlRegions('<p>plain text without inert tags</p>')).toBe('<p>plain text without inert tags</p>')
  })

  it('fuses deferred signal edits, client script transforms, and HTML comment unmasking, and stamps slot roots zero-slice', async () => {
    // End-of-pipeline fusion: page with signals <script>, plain <script client>, and HTML comments
    // produces exact restored comments, setup function, and transformed client script.
    const doc = [
      '<!DOCTYPE html><html><head><title>Fused</title></head><body>',
      '<!-- header comment -->',
      '<script server>const serverSecret = "should_not_leak_in_html"</script>',
      '<div :show="open">{{ count }}</div>',
      '<!-- middle comment -->',
      '<script>const open = state(true); const count = state(1)</script>',
      '<script client>window.__extraClient = 42</script>',
      '<!-- footer comment -->',
      '</body></html>',
    ].join('\n')
    const out = await processDirectives(doc, {}, 'fused-end.stx', { seo: { enabled: false } } as any, new Set())
    expect(out).toContain('<!-- header comment -->')
    expect(out).toContain('<!-- middle comment -->')
    expect(out).toContain('<!-- footer comment -->')
    expect(out).not.toContain('STX_HTML_COMMENT_')
    expect(out).not.toContain('should_not_leak_in_html')
    expect(out).toContain('data-stx-page-setup')
    expect(out).toContain('window.__extraClient = 42')
    expect(out).toMatch(/<body[^>]*data-stx="/)

    // Zero-slice markProjectedSlotRoots stamps depth-0 roots (preserving trailing space before />),
    // ignores nested tags, script/style siblings, and already-owned roots.
    const slotHtml = '<div class="a"><span>nested</span></div><input type="text" /><p data-stx-slot-owner="keep">owned</p><script>const s = "<b>raw</b>"</script>'
    const stamped = markProjectedSlotRoots(slotHtml, 'r1')
    expect(stamped).toBe('<div class="a" data-stx-slot-owner="r1"><span>nested</span></div><input type="text" data-stx-slot-owner="r1" /><p data-stx-slot-owner="keep">owned</p><script>const s = "<b>raw</b>"</script>')
  })

  it('accelerates monotonic tag-end quotes, literal reactive-if precheck, common HTML tag checks, and animation guards', () => {
    // MonotonicTagEndCursor handles quoted > in double/single quotes and documents with zero single quotes.
    const quotedTags = scanHtmlTags('<div title="a > b" data-x=\'c > d\'><span>ok</span></div><section class="no-sq">hi</section>')
    expect(quotedTags.map(t => `${t.closing ? '/' : ''}${t.name}`)).toEqual(['div', 'span', '/span', '/div', 'section', '/section'])
    expect(quotedTags[0]!.attributes).toBe(' title="a > b" data-x=\'c > d\'')

    // hasLiteralReactiveIf skips dynamic reactive bindings while still pre-evaluating literal false/true/string/numeric ones.
    const dynamicIf = '<div :if="isOpen" :show="visible" x-if="ready" x-show="shown">dyn</div>'
    expect(preEvalLiteralReactiveIfs(dynamicIf)).toBe(dynamicIf)
    expect(preEvalLiteralReactiveIfs('<div :if="false">drop</div><span :if="true">keep</span>')).toBe('<span>keep</span>')
    expect(preEvalLiteralReactiveIfs('<div x-show="\'nonempty\'">ok</div>')).toBe('<div>ok</div>')

    // hasPotentialComponentTag fast-paths common HTML/SVG tags zero-slice while still flagging custom tags.
    expect(hasPotentialComponentTag('<section><div><svg><path d="M0 0"/><rect/><circle/></svg><input/><label>x</label><button>go</button></div></section>')).toBe(false)
    expect(hasPotentialComponentTag('<div><MyCard>hi</MyCard></div>')).toBe(true)
    expect(hasPotentialComponentTag('<div><my-widget></my-widget></div>')).toBe(true)
    expect(hasPotentialComponentTag('<div><customtag></customtag></div>')).toBe(true)

    // Animation pre-checks reject data-stx-owner/scoped/slot-owner/runtime/ref and @submit/@select cleanly while catching real animations.
    const noAnim = '<html><head></head><body><div data-stx-owner="1" data-stx-scoped data-stx-slot-owner="2" data-stx-runtime data-stx-ref="r" @submit="go()" @select="pick()">plain</div></body></html>'
    expect(processAnimationDirectives(noAnim, {}, 'no-anim.stx', {})).toBe(noAnim)
    const withStxAnim = '<html><head></head><body><div class="stx-fade">hi</div></body></html>'
    expect(processAnimationDirectives(withStxAnim, {}, 'anim.stx', {})).toContain('<style')
    const withAtAnim = '<html><head></head><body>@animate(\'fade\')<div>hi</div>@endanimate</body></html>'
    expect(processAnimationDirectives(withAtAnim, {}, 'anim2.stx', {})).toContain('<style')
  })
})

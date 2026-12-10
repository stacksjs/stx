import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { processConditionals } from '../../src/conditionals'
import { generateCss } from '../../src/dev-server/ts-css'
import { hoistDocumentStyles } from '../../src/document-styles'
import { processExpressions } from '../../src/expressions'
import { clearFrameworkComposableCache, referencedFrameworkComposables } from '../../src/framework-composables'
import { scanHtmlTags } from '../../src/html-masking'
import { orderPageModules } from '../../src/page-module-order'
import { clearRenderMemos } from '../../src/render-memo'
import { blankInertHtmlRegions, clearBlankCache, templateHasReactiveContext, templateNeedsRuntime, usesReactiveRuntime } from '../../src/runtime-globals'
import { injectSignalsRuntime } from '../../src/runtime-injection'
import { getStoreScriptFor } from '../../src/store-loader'
import { renderComponentWithSlot } from '../../src/utils'
import { convertToCommonJS } from '../../src/variable-extractor'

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
})

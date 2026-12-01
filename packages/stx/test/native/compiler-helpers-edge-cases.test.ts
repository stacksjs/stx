import { describe, expect, it } from 'bun:test'
import {
  nativeDensitySpacing,
  nativeDensityType,
  nativeShapeRadius,
} from '../../src/native/compiler/design-tokens'
import { shareComponentScripts } from '../../src/native/compiler/shared-scripts'
import { extractStylesheetRules } from '../../src/native/compiler/stylesheet-rules'
import {
  nativeComponentContext,
  nativeComponentLoops,
} from '../../src/native-component-context'

describe('native compiler design-tokens', () => {
  it('resolves stock shape radii and applies variable overrides or rejects invalid lengths', () => {
    expect(nativeShapeRadius('control')).toBe(6)
    expect(nativeShapeRadius('panel')).toBe(8)
    expect(nativeShapeRadius('pill')).toBe(9999)
    expect(nativeShapeRadius('unknown-shape')).toBeUndefined()

    const vars = new Map<string, string | undefined>([
      ['--stx-radius-control', '12px'],
      ['--stx-radius-panel', '.5rem'],
      ['--stx-radius-pill', '0'],
    ])
    expect(nativeShapeRadius('control', vars)).toBe(12)
    expect(nativeShapeRadius('panel', vars)).toBe(8)
    expect(nativeShapeRadius('pill', vars)).toBe(0)

    const invalid = new Map<string, string | undefined>([
      ['--stx-radius-control', '50%'],
      ['--stx-radius-panel', 'auto'],
      ['--stx-radius-pill', '-4px'],
    ])
    expect(nativeShapeRadius('control', invalid)).toBeUndefined()
    expect(nativeShapeRadius('panel', invalid)).toBeUndefined()
    expect(nativeShapeRadius('pill', invalid)).toBeUndefined()
  })

  it('resolves density spacing defaults and variable overrides', () => {
    expect(nativeDensitySpacing('control-x')).toBe(16)
    expect(nativeDensitySpacing('control-y')).toBe(8)
    expect(nativeDensitySpacing('cell-x')).toBe(24)
    expect(nativeDensitySpacing('cell-y')).toBe(16)
    expect(nativeDensitySpacing('cell-head-y')).toBe(12)
    expect(nativeDensitySpacing('nonexistent')).toBeUndefined()

    const vars = new Map<string, string | undefined>([
      ['--stx-control-px', '1.25rem'],
      ['--stx-cell-py', '10'],
      ['--stx-cell-head-y', 'calc(1rem)'],
    ])
    expect(nativeDensitySpacing('control-x', vars)).toBe(20)
    expect(nativeDensitySpacing('cell-y', vars)).toBe(10)
    expect(nativeDensitySpacing('cell-head-y', new Map([['--stx-cell-head-py', 'calc(1rem)']]))).toBeUndefined()
  })

  it('resolves density typography roles and returns undefined if either size or leading is invalid', () => {
    expect(nativeDensityType('control')).toEqual({ fontSize: 16, lineHeight: 24 })
    expect(nativeDensityType('cell')).toEqual({ fontSize: 14, lineHeight: 20 })
    expect(nativeDensityType('cell-head')).toEqual({ fontSize: 12, lineHeight: 16 })
    expect(nativeDensityType('missing')).toBeUndefined()

    const custom = new Map<string, string | undefined>([
      ['--stx-control-text', '18px'],
      ['--stx-control-leading', '2rem'],
    ])
    expect(nativeDensityType('control', custom)).toEqual({ fontSize: 18, lineHeight: 32 })

    const badLeading = new Map<string, string | undefined>([
      ['--stx-control-leading', 'normal'],
    ])
    expect(nativeDensityType('control', badLeading)).toBeUndefined()

    const badSize = new Map<string, string | undefined>([
      ['--stx-cell-text', 'clamp(12px, 2vw, 16px)'],
    ])
    expect(nativeDensityType('cell', badSize)).toBeUndefined()
  })
})

describe('native compiler stylesheet-rules', () => {
  it('extracts light, dark, compound, and @layer class rules while ignoring non-CSS style tags', async () => {
    const warnings: Array<{ name: string, classes: string[] }> = []
    const html = `
      <style type="text/plain">.ignored { color: black; }</style>
      <style type="text/css">
        .card { padding: 12px; }
        .card { border-radius: 8px; }
        .card.card-flush { padding: 0; }
        .empty { }
        .dark .card { background: #111; }
        html.dark .panel { color: #fff; }
        :root.dark .badge { opacity: 0.9; }
        @layer components {
          .chip { font-size: 12px; }
        }
        @media (prefers-color-scheme: dark) {
          .card { border-color: #333; }
        }
        @media screen and (prefers-color-scheme: light) {
          .badge { color: #222; }
        }
      </style>
    `

    const rules = await extractStylesheetRules(html, (name, classes) => warnings.push({ name, classes }))
    expect(rules.ignored).toBeUndefined()
    expect(rules.empty).toBeUndefined()
    expect(rules.card.light).toBe('padding:12px;border-radius:8px')
    expect(rules.card.dark).toBe('background:#111;border-color:#333')
    expect(rules['card.card-flush'].light).toBe('padding:0')
    expect(rules.panel.dark).toBe('color:#fff')
    expect(rules.badge.light).toBe('color:#222')
    expect(rules.badge.dark).toBe('opacity:0.9')
    expect(rules.chip.light).toBe('font-size:12px')
    expect(warnings).toEqual([])
  })

  it('extracts and sorts responsive @media width layers including rem/em units and dark nesting', async () => {
    const warnings: string[] = []
    const html = `
      <style>
        @media (min-width: 64rem) {
          .grid { gap: 24px; }
        }
        @media (max-width: 639px) {
          .grid { gap: 8px; }
        }
        @media screen and (min-width: 40rem) and (max-width: 64em) {
          .grid { gap: 16px; }
          .dark .grid { background: #222; }
        }
        @media (min-width: 64rem) {
          .grid { padding: 12px; }
        }
      </style>
    `

    const rules = await extractStylesheetRules(html, name => warnings.push(name))
    expect(warnings).toEqual([])
    expect(rules.grid.responsive).toEqual([
      { min: 0, max: 639, light: 'gap:8px' },
      { min: 640, max: 1024, light: 'gap:16px', dark: 'background:#222' },
      { min: 1024, light: 'gap:24px;padding:12px' },
    ])
  })

  it('skips benign at-rules/pseudos/base selectors and reports unsupported selectors/at-rules once', async () => {
    const warnings: Array<{ name: string, classes: string[] }> = []
    const html = `
      <style>
        html, body, :root, * { margin: 0; }
        @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
        @font-face { font-family: Inter; }
        @media (prefers-reduced-motion: reduce) { .anim { transition: none; } }
        @media print { .nav { display: none; } }
        @media (hover: hover) { .btn { cursor: pointer; } }
        .btn:hover { opacity: 0.8; }
        .btn:focus-visible { outline: 2px solid blue; }
        .card::before { content: ""; }
        .parent > .child { color: red; }
        .parent > .child { background: blue; }
        @supports (display: grid) { .g { display: grid; } }
        @media (orientation: landscape) { .hero { height: 50vh; } }
      </style>
    `

    const rules = await extractStylesheetRules(html, (name, classes) => warnings.push({ name, classes }))
    expect(Object.keys(rules)).toEqual([])

    const warnedNames = warnings.map(w => w.name)
    expect(warnedNames).toContain('.card::before')
    expect(warnedNames).toContain('.parent>.child')
    expect(warnedNames).toContain('@supports')
    expect(warnedNames.some(n => n.startsWith('@media') && n.includes('orientation'))).toBe(true)

    // Deduplicated: `.parent > .child` appears twice in CSS but is reported once
    expect(warnedNames.filter(n => n === '.parent>.child').length).toBe(1)

    const parentWarn = warnings.find(w => w.name === '.parent>.child')!
    expect(parentWarn.classes).toEqual(['parent', 'child'])
  })
})

describe('native compiler shared-scripts', () => {
  function makeFactoriesScript(entries: Array<{ id: string, body: string }>): string {
    const header = '(function() {\n  const factories = window.__stxComponentFactories = window.__stxComponentFactories || {};\n'
    const lines = entries.map(({ id, body }) =>
      `  try { factories[${JSON.stringify(id)}] = factories[${JSON.stringify(id)}] || ${body}; }\n`
      + `  catch (e) { console.error('[stx] component factory ' + ${JSON.stringify(id)} + ' failed to register; instances of it will not hydrate.', e); }`,
    )
    return `${header}${lines.join('\n')}\n})();`
  }

  it('extracts shared factories across screens while keeping screen-unique factories inline', () => {
    const sharedBody = 'function(__scopeId) { return __scopeId + ":shared"; }'
    const uniqueA = 'function(__scopeId) { return __scopeId + ":a"; }'
    const uniqueB = 'function(__scopeId) { return __scopeId + ":b"; }'

    const result = shareComponentScripts([
      {
        name: 'home',
        scripts: [
          { code: makeFactoriesScript([{ id: 'aa11', body: sharedBody }, { id: 'bb22', body: uniqueA }]) },
          { code: '/* registry */', registry: true },
        ],
      },
      {
        name: 'settings',
        scripts: [
          { code: makeFactoriesScript([{ id: 'aa11', body: sharedBody }, { id: 'cc33', body: uniqueB }]) },
        ],
      },
    ])

    expect(result.bodies.size).toBe(1)
    expect(result.bodies.get('aa11')).toBe(sharedBody)

    const homeScripts = result.screens.get('home')!
    expect(homeScripts[0].code).toContain('bb22')
    expect(homeScripts[0].code).toContain('["aa11"].forEach(function (id) { factories[id] = factories[id] || runtime.components[id]; });')
    expect(homeScripts[0].code).not.toContain(':shared')
    expect(homeScripts[1]).toEqual({ code: '/* registry */', registry: true })

    const settingsScripts = result.screens.get('settings')!
    expect(settingsScripts[0].code).toContain('cc33')
    expect(settingsScripts[0].code).not.toContain(':shared')
  })

  it('deduplicates single-instance components, preserves stx-values, and unifies factory + single-instance by content', () => {
    const sharedInner = ' console.log(__scopeId); '
    const sharedFn = `function(__scopeId) {${sharedInner}}`
    const uniqueSingle = '(function(__scopeId) { console.log("only-here"); })("sc-uniq");'

    const result = shareComponentScripts([
      {
        name: 'one',
        scripts: [
          { code: makeFactoriesScript([{ id: 'deadbeef', body: sharedFn }]) },
          { owner: 'UniqueComp', code: uniqueSingle },
        ],
      },
      {
        name: 'two',
        scripts: [
          { owner: 'SharedComp', code: `(function(__scopeId) {${sharedInner}})("sc-2", /*stx-values*/[1, "a"]);` },
        ],
      },
    ])

    // Both screen "one" (factory) and screen "two" (single-instance) share the same factory id "deadbeef"
    expect(result.bodies.get('deadbeef')).toBe(sharedFn)
    expect(result.screens.get('two')![0].code).toBe('runtime.components["deadbeef"]("sc-2", /*stx-values*/[1, "a"]);')
    // Unique single-instance component stays untouched
    expect(result.screens.get('one')![1].code).toBe(uniqueSingle)
  })

  it('extracts shared stores across screens and keeps screen-specific stores inline in order', () => {
    const authStore = 'function() { defineStore("auth"); }'
    const localStore = 'function() { defineStore("local"); }'

    const result = shareComponentScripts([
      {
        name: 'screen1',
        scripts: [{ code: 'orig1', stores: [authStore, localStore] }],
      },
      {
        name: 'screen2',
        scripts: [{ code: 'orig2', stores: [authStore] }],
      },
    ])

    expect(result.bodies.size).toBe(1)
    const [authKey] = [...result.bodies.keys()]
    expect(result.bodies.get(authKey)).toBe(authStore)

    const s1Code = result.screens.get('screen1')![0].code
    expect(s1Code).toContain(`runtime.components[${JSON.stringify(authKey)}]();`)
    expect(s1Code).toContain(`(${localStore})();`)

    const s2Code = result.screens.get('screen2')![0].code
    expect(s2Code).toContain(`runtime.components[${JSON.stringify(authKey)}]();`)
  })

  it('leaves malformed or non-factory scripts untouched', () => {
    const custom = 'window.__stxComponentFactories = {}; console.log(1);'
    const result = shareComponentScripts([
      { name: 'a', scripts: [{ code: custom }] },
      { name: 'b', scripts: [{ code: custom }] },
    ])
    expect(result.bodies.size).toBe(0)
    expect(result.screens.get('a')![0].code).toBe(custom)
  })
})

describe('native-component-context helpers', () => {
  it('returns undefined when source has no component metadata block', () => {
    expect(nativeComponentContext('<div>No metadata</div>')).toBeUndefined()
  })

  it('returns a diagnostic check when component metadata JSON is malformed', () => {
    const source = `<script component>\n{ invalid json\n</script>\n<div>Body</div>`
    const ctx = nativeComponentContext(source)
    expect(ctx).toBeDefined()
    expect(ctx!.declarations).toBe('')
    expect(ctx!.checks.length).toBe(1)
    expect(ctx!.checks[0].origin).toBe('component')
    expect(ctx!.checks[0].line).toBe(1)
    expect(ctx!.project('function foo() {}')).toEqual({ code: 'function foo() {}', columns: new Map() })
  })

  it('builds declarations, property/default/state checks, and projects method this-types with column edits', () => {
    const source = [
      '<script component>',
      '{',
      '  "name": "DemoCard",',
      '  "tag": "demo-card",',
      '  "properties": {',
      '    "title": { "type": "string", "default": "Hello" },',
      '    "count": { "type": "number", "default": 0 },',
      '    "badProp": { "type": "date" }',
      '  }',
      '}',
      '</script>',
      '<script server>export const ignored = 1</script>',
      '<script client src="./external.ts"></script>',
      '<script client>',
      'interface ComponentState {',
      '  internal?: boolean',
      '}',
      'function reset() { this.count = 0 }',
      'function add(n: number) { this.count += n }',
      'function explicit(this: HTMLElement, x: string) { return x }',
      '</script>',
      '<div>{{ title }}</div>',
    ].join('\n')

    const ctx = nativeComponentContext(source)
    expect(ctx).toBeDefined()

    expect(ctx!.declarations).toContain('interface __StxMetadataProperties { "title": string; "count": number; "badProp": string }')
    expect(ctx!.declarations).toContain('type __StxMethodNames = "reset" | "add" | "explicit";')
    expect(ctx!.declarations).toContain('__stxSpecificState')
    expect(ctx!.declarations).toContain('"reset": typeof reset;')
    expect(ctx!.declarations).toContain('"add": typeof add;')

    // Client check for ComponentState + component checks for defaults and invalid badProp type
    expect(ctx!.checks.some(c => c.origin === 'client' && c.text.includes('__stxSpecificState(true)'))).toBe(true)
    expect(ctx!.checks.some(c => c.origin === 'component' && c.text.includes('Property badProp must declare'))).toBe(true)
    expect(ctx!.checks.some(c => c.origin === 'component' && c.text.includes('= "Hello";'))).toBe(true)
    expect(ctx!.checks.some(c => c.origin === 'component' && c.text.includes('= 0;'))).toBe(true)

    // Project injects `this: __StxNativeComponent` into methods without explicit `this:` and tracks column shifts
    const clientSnippet = [
      'function reset() { this.count = 0 }',
      'function add(n: number) { this.count += n }',
      'function explicit(this: HTMLElement, x: string) { return x }',
    ].join('\n')
    const projected = ctx!.project(clientSnippet)
    expect(projected.code).toContain('function reset(this: __StxNativeComponent)')
    expect(projected.code).toContain('function add(this: __StxNativeComponent, n: number)')
    expect(projected.code).toContain('function explicit(this: HTMLElement, x: string)')
    expect(projected.columns.get(1)?.length).toBe(1)
    expect(projected.columns.get(2)?.length).toBe(1)
    expect(projected.columns.has(3)).toBe(false)
  })

  it('parses sibling, nested, and keyed @foreach loops and handles stray @endforeach', () => {
    const template = [
      '@endforeach',
      '@foreach(groups as group)',
      '  @foreach(group.items as idx => item)',
      '    <span>{{ item }} {{ idx }}</span>',
      '  @endforeach',
      '@endforeach',
      '@foreach(getTags() as tag)',
      '  <b>{{ tag }}</b>',
      '@endforeach',
    ].join('\n')

    const loops = nativeComponentLoops(template)
    expect(loops.length).toBe(3)
    expect(loops[0]).toMatchObject({ iterable: 'groups', binding: 'group' })
    expect(loops[1]).toMatchObject({ iterable: 'group.items', binding: 'item, idx' })
    expect(loops[2]).toMatchObject({ iterable: 'getTags()', binding: 'tag' })

    // Nested loop sits strictly inside outer loop
    expect(loops[1].start).toBeGreaterThan(loops[0].start)
    expect(loops[1].end).toBeLessThan(loops[0].end)
    // Sibling loop starts after outer loop ends
    expect(loops[2].start).toBeGreaterThan(loops[0].end)
  })
})

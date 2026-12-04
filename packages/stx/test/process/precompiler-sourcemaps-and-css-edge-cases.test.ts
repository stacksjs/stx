import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  createBuiltinDirectives,
  defineClientDirective,
  defineDirective,
  generateDirectiveRuntime,
  getDirective,
  getDirectives,
  processDirectiveAttributes,
  registerDirective,
  unregisterDirective,
} from '../../src/directive-api'
import {
  createErrorBoundary,
  generateErrorBoundaryCSS,
  generateErrorBoundaryRuntime,
  processErrorBoundaryDirectives,
  stripRenderFailedMarkers,
  withErrorBoundary,
} from '../../src/error-boundaries'
import {
  createKeepAliveCache,
  generateKeepAliveCSS,
  generateKeepAliveRuntime,
  onActivated,
  onDeactivated,
  processKeepAliveDirectives,
  shouldCacheComponent,
} from '../../src/keep-alive'
import {
  createDirectivePlugin,
  createFilterPlugin,
  createVariablesPlugin,
  debugPlugin,
  definePlugin,
  type PluginContext,
  type PluginErrorContext,
  PluginManager,
  timingPlugin,
} from '../../src/plugin-system'
import { compiler, TemplateCompiler } from '../../src/precompiler'
import { canRelocateCss } from '../../src/relocate-css'
import {
  decodeVLQ,
  extractInlineSourceMap,
  offsetToPosition,
  positionToOffset,
  removeInlineSourceMap,
  SourceMapConsumer,
  SourceMapGenerator,
  TemplateTracker,
} from '../../src/source-maps'
import {
  createVirtualList,
  generateVirtualListCSS,
  processInfiniteListDirectives,
  processVirtualGridDirectives,
  processVirtualListDirectives,
  useVirtualList,
} from '../../src/virtual-scrolling'

function evalCompiledRender(code: string): (ctx: Record<string, unknown>) => string {
  const fnBody = code
    .replace(/export\s*\{[^}]*\};?/g, '')
    .replace(/export\s+default\s+render;?/g, '')
  const factory = new Function(`${fnBody}\nreturn render;`) as () => (ctx: Record<string, unknown>) => string
  return factory()
}

describe('precompiler edge cases', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('compiles empty and static templates with accurate analysis and sourceMap toggling', () => {
    const emptyRes = compiler.compile('', { sourceMaps: false })
    expect(emptyRes.map).toBeUndefined()
    expect(emptyRes.analysis.isDynamic).toBe(false)
    expect(emptyRes.analysis.hasSlots).toBe(false)
    expect(emptyRes.analysis.usedVariables.size).toBe(0)
    expect(evalCompiledRender(emptyRes.code)({})).toBe('')

    const staticRes = compiler.compile('<div class="box">Hello 🌍 "quotes"</div>', { sourceMaps: true })
    expect(staticRes.map?.version).toBe(3)
    expect(staticRes.analysis.isDynamic).toBe(false)
    expect(evalCompiledRender(staticRes.code)({})).toBe('<div class="box">Hello 🌍 "quotes"</div>')
  })

  it('supports esm, cjs, and iife module wrappers', () => {
    const esm = compiler.compile('<p>hi</p>', { module: 'esm' })
    expect(esm.code).toContain('export { render };')
    expect(esm.code).toContain('export default render;')

    const cjs = compiler.compile('<p>hi</p>', { module: 'cjs' })
    expect(cjs.code).toContain('module.exports = render;')

    const iife = compiler.compile('<p>hi</p>', { module: 'iife', functionName: 'myRender' })
    expect(iife.code).toContain('var myRender = (function() {')
    expect(iife.code).toContain('return render;')
  })

  it('escapes HTML entities in {{ }} and preserves raw HTML in {!! !!}, excluding JS globals from usedVariables', () => {
    const res = compiler.compile('<p>{{ Math.max(a, 1) }} {{ unsafe }} {!! raw !!}</p>')
    expect(res.analysis.usedVariables.has('Math')).toBe(false)
    expect(res.analysis.usedVariables.has('a')).toBe(true)
    expect(res.analysis.usedVariables.has('unsafe')).toBe(true)
    expect(res.analysis.usedVariables.has('raw')).toBe(true)

    const render = evalCompiledRender(res.code)
    const html = render({ a: 5, unsafe: `<script>"'&</script>`, raw: '<b>ok</b>' })
    expect(html).toBe('<p>5 &lt;script&gt;&quot;&#x27;&amp;&lt;/script&gt; <b>ok</b></p>')
  })

  it('compiles conditionals, loops, auth/guest/env/isset/empty, slots, sections, stacks, once, styles, and dev comments', () => {
    const tpl = [
      '<!-- html comment -->',
      '@if(score > 10)high@elseif(score > 5)mid@else low@endif',
      '@unless(hidden)shown@endunless',
      '@foreach(items as idx => val)[{{ idx }}:{{ val }}]@endforeach',
      '@foreach((entry, i) in list)({{ i }}={{ entry }})@endforeach',
      '@isset(user)U@endisset',
      '@empty(tags)E@endempty',
      '@auth A@endauth',
      '@guest G@endguest',
      '@env("prod")P@endenv',
      '@once ONCE@endonce',
      '@slot("header")default-hdr@endslot',
      '@section("body")sec@endsection',
      '@push("scripts")stk@endpush',
      '<style scoped>.x{color:red}</style>',
      '<style>.y{color:blue}</style>',
      '<br><img src="a.png" disabled data-v="{{ label }}" data-r="{!! raw !!}" />',
    ].join('')

    const devRes = new TemplateCompiler().compile(tpl, { dev: true })
    expect(devRes.analysis.hasSlots).toBe(true)
    expect(devRes.analysis.isDynamic).toBe(true)
    expect(devRes.code).toContain('<!-- html comment -->')
    expect(devRes.code).toContain('<style data-scoped>.x{color:red}</style>')
    expect(devRes.code).toContain('<style>.y{color:blue}</style>')

    const prodRes = new TemplateCompiler().compile(tpl, { dev: false })
    expect(prodRes.code).not.toContain('<!-- html comment -->')

    const render = evalCompiledRender(prodRes.code)
    const ctx: Record<string, unknown> = {
      score: 7,
      hidden: false,
      items: ['a', 'b'],
      list: ['x'],
      user: { id: 1 },
      tags: [],
      $auth: { user: { id: 1 } },
      $env: 'prod',
      label: 'a&b',
      raw: 'raw',
      $slots: { header: () => 'custom-hdr' },
    }
    const output = render(ctx)
    expect(output).toContain('mid')
    expect(output).toContain('shown')
    expect(output).toContain('[0:a][1:b]')
    expect(output).toContain('(0=x)')
    expect(output).toContain('U')
    expect(output).toContain('E')
    expect(output).toContain('A')
    expect(output).not.toContain(' G')
    expect(output).toContain('P')
    expect(output).toContain('ONCE')
    expect(output).toContain('custom-hdr')
    expect(output).toContain('data-v="a&amp;b"')
    expect(output).toContain('data-r="raw"')
    expect(typeof (ctx.$sections as Record<string, () => string>).body).toBe('function')
    expect((ctx.$sections as Record<string, () => string>).body()).toBe('sec')
    expect(((ctx.$stacks as Record<string, Array<() => string>>).scripts)[0]!()).toBe('stk')
  })

  it('tracks component usage and compiles from file via compileFile', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stx-precompile-'))
    tempDirs.push(dir)
    const file = path.join(dir, 'sample.stx')
    fs.writeFileSync(file, '<MyCard title="Hello" :count="n" active><span>Body</span></MyCard>')

    const res = await compiler.compileFile(file)
    expect(res.analysis.usedComponents.has('MyCard')).toBe(true)
    expect(res.code).toContain(`__ctx.$components['MyCard']`)
    expect(res.code).toContain('title: "Hello"')
    expect(res.code).toContain('count: n')
    expect(res.code).toContain('active: true')
  })
})

describe('source-maps edge cases', () => {
  it('decodes VLQ values including zero, negative, multi-byte continuation, rest tail, and throws on invalid chars', () => {
    expect(decodeVLQ('A')).toEqual({ value: 0, rest: '' })
    expect(decodeVLQ('Cxyz')).toEqual({ value: 1, rest: 'xyz' })
    expect(decodeVLQ('D')).toEqual({ value: -1, rest: '' })
    // Large multi-byte VLQ round-trip via SourceMapGenerator -> SourceMapConsumer
    const gen = new SourceMapGenerator('out.js')
    gen.addSource('a.stx', 'hello')
    gen.addMapping({ generated: { line: 1, column: 2048 }, source: 'a.stx', original: { line: 1500, column: 300 }, name: 'sym' })
    const consumer = new SourceMapConsumer(gen.toJSON())
    expect(consumer.originalPositionFor({ line: 1, column: 2048 })).toEqual({
      source: 'a.stx',
      line: 1500,
      column: 300,
      name: 'sym',
    })

    expect(() => decodeVLQ('!')).toThrow('Invalid Base64 VLQ character')
  })

  it('validates mappings, sorts out-of-order mappings, supports ranges, names, and inline comments', () => {
    const gen = new SourceMapGenerator('out.html', '/src')
    expect(gen.addSource('a.stx', 'line1\nline2')).toBe(0)
    expect(gen.addSource('a.stx')).toBe(0) // deduplicated
    expect(gen.addSource('b.stx')).toBe(1) // no content -> null placeholder
    expect(gen.addName('foo')).toBe(0)
    expect(gen.addName('foo')).toBe(0)

    expect(() => gen.addMapping({ generated: { line: 1, column: 0 }, source: 'a.stx' }))
      .toThrow('Mapping with source must have original position')

    // Unmapped segment (no source)
    gen.addMapping({ generated: { line: 3, column: 2 } })
    // Out-of-order mapping on line 1
    gen.addMapping({ generated: { line: 1, column: 10 }, source: 'a.stx', original: { line: 1, column: 5 }, name: 'foo' })
    gen.addMapping({ generated: { line: 1, column: 0 }, source: 'a.stx', original: { line: 1, column: 0 } })
    gen.addMappingRange({ line: 4, column: 0 }, 'b.stx', { line: 1, column: 0 }, 0)
    gen.addMappingRange({ line: 4, column: 0 }, 'b.stx', { line: 1, column: 0 }, 2)

    const map = gen.toJSON()
    expect(map.version).toBe(3)
    expect(map.sourceRoot).toBe('/src')
    expect(map.sourcesContent).toEqual(['line1\nline2', null])

    // Consumer from JSON string
    const consumer = new SourceMapConsumer(gen.toString())
    expect(consumer.sources).toEqual(['a.stx', 'b.stx'])
    expect(consumer.sourceContentFor('a.stx')).toBe('line1\nline2')
    expect(consumer.sourceContentFor('b.stx')).toBeNull()
    expect(consumer.sourceContentFor('missing.stx')).toBeNull()
    expect(consumer.rawSourceMap.file).toBe('out.html')

    // Closest preceding column lookup
    expect(consumer.originalPositionFor({ line: 1, column: 15 })).toEqual({
      source: 'a.stx',
      line: 1,
      column: 5,
      name: 'foo',
    })
    // Unmapped line 2 returns all nulls
    expect(consumer.originalPositionFor({ line: 2, column: 0 })).toEqual({
      source: null,
      line: null,
      column: null,
      name: null,
    })
    // Generated position lookups
    expect(consumer.generatedPositionFor({ source: 'a.stx', line: 1, column: 5 })).toEqual({ line: 1, column: 10 })
    expect(consumer.generatedPositionFor({ source: 'b.stx', line: 2 })).toEqual({ line: 5, column: 0 })
    expect(consumer.generatedPositionFor({ source: 'missing', line: 1 })).toEqual({ line: null, column: null })
    expect(consumer.generatedPositionFor({ source: 'a.stx', line: 99 })).toEqual({ line: null, column: null })

    // Inline comment round-trips and removal
    const htmlComment = gen.toInlineComment()
    const jsComment = gen.toJSInlineComment()
    const cssComment = gen.toCSSInlineComment()

    expect(extractInlineSourceMap(`<div>hi</div>\n${htmlComment}`)?.file).toBe('out.html')
    expect(extractInlineSourceMap(`console.log(1)\n${jsComment}`)?.file).toBe('out.html')
    expect(extractInlineSourceMap(`body{}\n${cssComment}`)).toBeNull()
    expect(extractInlineSourceMap('no map here')).toBeNull()
    expect(extractInlineSourceMap('<!--# sourceMappingURL=data:application/json;base64,!!!notjson!!! -->')).toBeNull()

    // removeInlineSourceMap strips HTML (including charset=utf-8 hyphens), JS, and CSS inline comments
    expect(removeInlineSourceMap(`a${htmlComment}b`)).toBe('ab')
    expect(removeInlineSourceMap('a<!--# sourceMappingURL=map.json -->b')).toBe('ab')
    expect(removeInlineSourceMap(`a\n${jsComment}`).trim()).toBe('a')
    expect(removeInlineSourceMap(`a${cssComment}b`).trim()).toBe('ab')
    expect(removeInlineSourceMap(`${cssComment}keep${cssComment}`)).toBe('keep')
  })

  it('tracks positions with TemplateTracker and round-trips offsetToPosition / positionToOffset', () => {
    const tracker = new TemplateTracker('out.html', 'page.stx', 'src')
    tracker.trackReplacement(1, 0, 'hello')
    expect(tracker.getCurrentPosition()).toEqual({ line: 1, column: 5 })
    tracker.trackReplacement(1, 5, 'a\nbc')
    expect(tracker.getCurrentPosition()).toEqual({ line: 2, column: 2 })
    tracker.newLine()
    expect(tracker.getCurrentPosition()).toEqual({ line: 3, column: 0 })
    tracker.trackInclude('inc.stx', 'l1\nl2', 'out1\nout2')
    expect(tracker.getCurrentPosition()).toEqual({ line: 4, column: 4 })
    tracker.trackGenerated('!!')
    expect(tracker.getCurrentPosition()).toEqual({ line: 4, column: 6 })
    expect(tracker.toJSON().sources).toEqual(['page.stx', 'inc.stx'])
    expect(tracker.toInlineComment()).toContain('sourceMappingURL=')
    expect(tracker.getGenerator()).toBeInstanceOf(SourceMapGenerator)

    const text = 'first\nsecond line\r\nthird'
    for (let offset = 0; offset <= text.length; offset++) {
      const pos = offsetToPosition(text, offset)
      expect(positionToOffset(text, pos)).toBe(offset)
    }
    expect(offsetToPosition('', 0)).toEqual({ line: 1, column: 0 })
  })
})

describe('relocate-css edge cases', () => {
  it('allows empty CSS, plain rules, root-relative, data:, http:, and https: URLs', () => {
    expect(canRelocateCss('')).toBe(true)
    expect(canRelocateCss('.a { color: red; background: url(/img/bg.png); }')).toBe(true)
    expect(canRelocateCss(`.a { background: url("/a.png"), url('/b.png'), url(data:image/svg+xml,<svg/>); }`)).toBe(true)
    expect(canRelocateCss('.a { background: url(https://cdn.test/a.png), url(HTTP://cdn.test/b.png); }')).toBe(true)
    expect(canRelocateCss('.a { color: red !important; }')).toBe(true)
  })

  it('rejects blocking at-rules, image-set(), relative URLs, and empty url()', () => {
    expect(canRelocateCss('@charset "UTF-8"; .a {}')).toBe(false)
    expect(canRelocateCss('@IMPORT "other.css";')).toBe(false)
    expect(canRelocateCss('@namespace svg url(http://www.w3.org/2000/svg);')).toBe(false)
    expect(canRelocateCss('@Scope (.card) { p { color: red } }')).toBe(false)
    expect(canRelocateCss('.a { background: image-set("/a.png" 1x, "/b.png" 2x); }')).toBe(false)
    expect(canRelocateCss('.a { background: -webkit-image-set ("/a.png" 1x); }')).toBe(false)
    expect(canRelocateCss('.a { background: url(relative.png); }')).toBe(false)
    expect(canRelocateCss('.a { background: url("./a.png"); }')).toBe(false)
    expect(canRelocateCss(`.a { background: url('../a.png'); }`)).toBe(false)
    expect(canRelocateCss('.a { background: url(/ok.png), url(bad.png); }')).toBe(false)
    expect(canRelocateCss('.a { background: url(); }')).toBe(false)
    expect(canRelocateCss('.a { background: url(""); }')).toBe(false)
  })
})

describe('directive-api edge cases', () => {
  const registeredNames: string[] = []

  function trackName(name: string): string {
    registeredNames.push(name)
    return name
  }

  afterEach(() => {
    while (registeredNames.length > 0) {
      unregisterDirective(registeredNames.pop()!)
    }
  })

  it('registers, retrieves, lists, and unregisters directives cleanly', () => {
    const name = trackName('testCustomDir1')
    registerDirective({ name, description: 'test' })
    expect(getDirective(name)?.name).toBe(name)
    expect(getDirectives().some(d => d.name === name)).toBe(true)
    expect(unregisterDirective(name)).toBe(true)
    expect(unregisterDirective(name)).toBe(false)
    expect(getDirective(name)).toBeUndefined()
  })

  it('parses params (key=val, key:val, bool, null, number, JSON, positional), validates, and appends script/css', async () => {
    const name = trackName('testRichDir')
    let seenParams: Record<string, unknown> = {}
    const dir = defineDirective<{
      flag: boolean
      off: boolean
      empty: null
      count: number
      cfg: unknown
      badJson: string
      url: string
      value?: string
      arg1?: string
    }>({
      name,
      defaults: { count: 10 },
      validate: params => params.count >= 0 || 'count must be non-negative',
      transform: (content, params) => {
        seenParams = params as Record<string, unknown>
        return `[${content}]`
      },
      clientScript: params => `init(${params.count})`,
      css: () => `.d{color:red}`,
    })

    expect(dir.hasEndTag).toBe(true)
    const out = await dir.handler(
      'body',
      [
        'flag=true',
        'off: false',
        'empty=null',
        'count=42',
        'cfg={"a":1}',
        'badJson={not json}',
        'url=https://a.test/x',
        'pos0',
        'pos1',
      ],
      {},
      'test.stx',
    )
    expect(seenParams).toMatchObject({
      flag: true,
      off: false,
      empty: null,
      count: 42,
      cfg: { a: 1 },
      badJson: '{not json}',
      url: 'https://a.test/x',
      // Positional params always start at `value`, then `arg1`, independent of named params
      value: 'pos0',
      arg1: 'pos1',
    })
    expect(out).toBe('[body]<script>init(42)</script><style>.d{color:red}</style>')

    // Empty named param (`key=`) stays empty string rather than coercing to 0
    await dir.handler('body', ['blank='], {}, 'test.stx')
    expect(seenParams.blank).toBe('')

    // Pure positional params map to `value` and `arg1`
    await dir.handler('body', ['first', 'second'], {}, 'test.stx')
    expect(seenParams).toMatchObject({
      count: 10,
      value: 'first',
      arg1: 'second',
    })

    // Validation string error
    await expect(dir.handler('body', ['count=-1'], {}, 'test.stx')).rejects.toThrow('count must be non-negative')

    // Validation boolean false error
    const boolName = trackName('testBoolValidate')
    const boolDir = defineDirective({
      name: boolName,
      validate: () => false,
    })
    await expect(boolDir.handler('x', [], {}, 'f.stx')).rejects.toThrow(`Invalid parameters for @${boolName}`)
  })

  it('normalizes defineClientDirective function shorthand and object form', () => {
    const fn = () => {}
    expect(defineClientDirective('cFn', fn)).toEqual({ mounted: fn })
    const obj = { created: () => {}, unmounted: () => {} }
    expect(defineClientDirective('cObj', obj)).toBe(obj)
  })

  it('executes all built-in directives and handles edge inputs', async () => {
    const builtins = createBuiltinDirectives()
    for (const d of builtins) trackName(d.name)
    const byName = new Map(builtins.map(d => [d.name, d]))

    expect(await byName.get('uppercase')!.handler('hi', [], {}, '')).toBe('HI')
    expect(await byName.get('lowercase')!.handler('HI', [], {}, '')).toBe('hi')
    expect(await byName.get('capitalize')!.handler('hello', [], {}, '')).toBe('Hello')
    expect(await byName.get('capitalize')!.handler('', [], {}, '')).toBe('')
    expect(await byName.get('trim')!.handler('  a  ', [], {}, '')).toBe('a')
    expect(await byName.get('truncate')!.handler('abcdef', ['length=3', 'suffix=…'], {}, '')).toBe('abc…')
    expect(await byName.get('truncate')!.handler('ab', ['length=5'], {}, '')).toBe('ab')
    expect(await byName.get('highlight')!.handler('x', ['color=cyan'], {}, '')).toContain('background-color: cyan')
    expect(await byName.get('badge')!.handler('ok', ['variant=unknown'], {}, '')).toContain('#e5e7eb')
    expect(await byName.get('badge')!.handler('ok', ['color=purple'], {}, '')).toContain('background: purple')
    expect(await byName.get('code')!.handler('x=1', [], {}, '')).toContain('<code')
    expect(await byName.get('tooltip')!.handler('tip', ['text=Info', 'position=bottom'], {}, '')).toContain('data-tooltip-position="bottom"')
    expect(await byName.get('clipboard')!.handler('secret', ['label=Grab'], {}, '')).toContain('Grab')
    expect(await byName.get('time')!.handler('', ['date=2026-01-01T00:00:00.000Z'], {}, '')).toContain('2026-01-01T00:00:00.000Z')
    expect(await byName.get('currency')!.handler('', ['amount=12.5', 'currency=USD', 'locale=en-US'], {}, '')).toContain('12.50')
    expect(await byName.get('number')!.handler('', ['value=1234.5', 'decimals=1', 'locale=en-US'], {}, '')).toBe('1,234.5')
    expect(await byName.get('pluralize')!.handler('', ['count=1', 'singular=cat'], {}, '')).toBe('1 cat')
    expect(await byName.get('pluralize')!.handler('', ['count=0', 'singular=cat'], {}, '')).toBe('0 cats')
    expect(await byName.get('pluralize')!.handler('', ['count=2', 'singular=child', 'plural=children'], {}, '')).toBe('2 children')
  })

  it('generates client directive runtime and rewrites v-directive attributes', () => {
    const rt = generateDirectiveRuntime()
    expect(rt).toContain('window.STX.applyDirective')
    expect(rt).toContain('window.STX.removeDirective')

    const html = `<button v-focus="true" v-tooltip:top.once.lazy="Hello" class="btn">Click</button>`
    const out = processDirectiveAttributes(html)
    expect(out).toContain(`data-stx-directive="focus:true" data-stx-directive-arg="" data-stx-directive-modifiers='{}'`)
    expect(out).toContain(`data-stx-directive="tooltip:Hello" data-stx-directive-arg="top" data-stx-directive-modifiers='{"once":true,"lazy":true}'`)
    expect(out).toContain('class="btn"')
  })
})

describe('plugin-system edge cases', () => {
  let errSpy: ReturnType<typeof spyOn> | undefined
  let logSpy: ReturnType<typeof spyOn> | undefined

  afterEach(() => {
    errSpy?.mockRestore()
    logSpy?.mockRestore()
    errSpy = undefined
    logSpy = undefined
  })

  function baseCtx(template = '<p>hi</p>'): PluginContext {
    return {
      template,
      context: { initial: true },
      filePath: 'test.stx',
      options: {},
      dependencies: new Set(),
      metadata: {},
    }
  }

  it('enforces uniqueness, dependency ordering, priority sorting, and safe unregistration', async () => {
    const pm = new PluginManager()
    const order: string[] = []

    await expect(pm.register(definePlugin({ name: 'child', dependencies: ['base'] }), {}))
      .rejects.toThrow('depends on "base" which is not registered')

    await pm.register(definePlugin({
      name: 'base',
      priority: 50,
      onRegister: () => { order.push('reg:base') },
      onUnregister: () => { order.push('unreg:base') },
    }), {})

    await expect(pm.register(definePlugin({ name: 'base' }), {}))
      .rejects.toThrow('already registered')

    await pm.register(definePlugin({
      name: 'child',
      priority: 10,
      dependencies: ['base'],
      onUnregister: () => { order.push('unreg:child') },
    }), {})

    expect(pm.has('base')).toBe(true)
    expect(pm.get('child')?.name).toBe('child')
    // Sorted by priority ascending (10 before 50)
    expect(pm.getAll().map(p => p.name)).toEqual(['child', 'base'])

    // Cannot unregister base while child depends on it
    await expect(pm.unregister('base')).rejects.toThrow('Cannot unregister "base" because "child" depends on it')
    expect(await pm.unregister('nonexistent')).toBe(false)
    expect(await pm.unregister('child')).toBe(true)
    expect(await pm.unregister('base')).toBe(true)
    expect(order).toEqual(['reg:base', 'unreg:child', 'unreg:base'])
  })

  it('chains lifecycle hooks, respects skip, isolates hook errors, and supports onError recovery', async () => {
    errSpy = spyOn(console, 'error').mockImplementation(() => {})
    const pm = new PluginManager()
    const phases: string[] = []

    await pm.register(definePlugin({
      name: 'p1',
      priority: 1,
      beforeProcess: ctx => ({ template: `${ctx.template}[p1]`, context: { a: 1 }, metadata: { step: 1 } }),
      beforeDirective: (phase) => { phases.push(`before:${phase}`); return { skip: true } },
      afterDirective: (phase) => { phases.push(`after:${phase}`) },
      beforeRender: () => { throw new Error('boom in beforeRender') },
      onError: () => { throw new Error('broken error handler') },
    }), {})

    await pm.register(definePlugin({
      name: 'p2',
      priority: 2,
      beforeProcess: ctx => ({ template: `${ctx.template}[p2]`, context: { b: 2 } }),
      beforeDirective: (phase) => { phases.push(`p2:${phase}`) }, // skipped by p1
      beforeRender: ctx => ({ template: `${ctx.template}[rendered]` }),
      onError: () => ({ template: '<p>recovered</p>', skip: true }),
    }), {})

    const res = await pm.runBeforeProcess(baseCtx('start'))
    expect(res.template).toBe('start[p1][p2]')
    expect(res.context).toEqual({ initial: true, a: 1, b: 2 })
    expect(res.metadata).toEqual({ step: 1 })

    await pm.runBeforeDirective('loops', res)
    await pm.runAfterDirective('loops', res)
    expect(phases).toEqual(['before:loops', 'after:loops'])

    const rendered = await pm.runBeforeRender(res)
    expect(rendered.template).toBe('start[p1][p2][rendered]')

    const errCtx: PluginErrorContext = { ...baseCtx(), error: new Error('fail'), phase: 'expressions' }
    const recovered = await pm.runOnError(errCtx)
    expect(recovered?.template).toBe('<p>recovered</p>')

    // No handler with skip -> returns null
    const emptyPm = new PluginManager()
    expect(await emptyPm.runOnError(errCtx)).toBeNull()
  })

  it('aggregates directives/filters and runs helper/built-in plugins', async () => {
    logSpy = spyOn(console, 'log').mockImplementation(() => {})
    errSpy = spyOn(console, 'error').mockImplementation(() => {})
    const pm = new PluginManager()

    await pm.register(createDirectivePlugin('d1', [{ name: 'foo', handler: c => c }]), {})
    await pm.register(createFilterPlugin('f1', { upper: v => String(v).toUpperCase() }, { priority: 1 }), {})
    await pm.register(createFilterPlugin('f2', { upper: v => `OVERRIDE:${String(v)}` }, { priority: 2 }), {})
    await pm.register(createVariablesPlugin({ appName: 'STX' }), {})
    await pm.register(debugPlugin, {})
    await pm.register(timingPlugin, {})

    expect(pm.getAllDirectives().map(d => d.name)).toEqual(['foo'])
    expect(pm.getAllFilters().upper!('x')).toBe('OVERRIDE:x')

    const ctx = await pm.runBeforeProcess(baseCtx('hello'))
    expect(ctx.context.appName).toBe('STX')
    expect(typeof ctx.metadata.startTime).toBe('number')
    await pm.runAfterParse(ctx)
    await pm.runAfterRender(ctx)
    await pm.runOnError({ ...ctx, error: new Error('e'), phase: 'render' })
    expect(logSpy).toHaveBeenCalled()
  })
})

describe('keep-alive edge cases', () => {
  it('processes @keepAlive directives with options, case-insensitivity, and unique IDs', () => {
    expect(processKeepAliveDirectives('<p>plain</p>')).toBe('<p>plain</p>')

    const tpl = [
      `@keepAlive(max: 5, include: 'TabA, TabB', exclude: "TabC", id: 'main-tabs')`,
      '  <div>Content 1</div>',
      '@endkeepAlive',
      '@KEEPALIVE',
      '@ENDKEEPALIVE',
    ].join('\n')

    const out = processKeepAliveDirectives(tpl)
    expect(out).toContain('data-custom-id="main-tabs"')
    expect(out).toContain('const maxCache = 5;')
    expect(out).toContain('const includeFilter = ["TabA","TabB"];')
    expect(out).toContain('const excludeFilter = ["TabC"];')
    expect(out).toContain('<div>Content 1</div>')
    const ids = [...out.matchAll(/<div class="stx-keep-alive" data-keep-alive-id="([^"]+)"/g)].map(m => m[1])
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })

  it('creates programmatic caches and evaluates include/exclude precedence', () => {
    const defaultCache = createKeepAliveCache()
    expect(defaultCache.max).toBe(10)
    expect(defaultCache.include).toBeNull()
    expect(defaultCache.exclude).toBeNull()
    expect(shouldCacheComponent('Anything', defaultCache)).toBe(true)

    // max: 0 falls back to 10; exclude overrides include
    const filtered = createKeepAliveCache({ id: 'custom', max: 0, include: 'A, B', exclude: 'B, C' })
    expect(filtered.id).toBe('custom')
    expect(filtered.max).toBe(10)
    expect(shouldCacheComponent('A', filtered)).toBe(true)
    expect(shouldCacheComponent('B', filtered)).toBe(false)
    expect(shouldCacheComponent('D', filtered)).toBe(false)
    expect(shouldCacheComponent('', filtered)).toBe(false)
  })

  it('generates CSS/runtime and safely no-ops lifecycle hooks without document', () => {
    expect(generateKeepAliveCSS()).toContain('.stx-keep-alive-cache')
    expect(generateKeepAliveRuntime()).toContain('window.STX.keepAlive.clearAll')
    expect(() => onActivated(() => {})).not.toThrow()
    expect(() => onDeactivated(() => {})).not.toThrow()
  })
})

describe('virtual-scrolling edge cases', () => {
  it('handles empty, short, fixed-height, and dynamic-height virtual lists with clamping and lifecycle methods', () => {
    const empty = createVirtualList([], { itemHeight: 50, containerHeight: 400 })
    expect(empty.getState().totalHeight).toBe(0)
    expect(empty.getState().visibleItems).toEqual([])
    empty.scrollToOffset(500)
    expect(empty.getState().scrollTop).toBe(0)

    const items = Array.from({ length: 100 }, (_, i) => ({ id: i, name: `Row ${i}` }))
    const list = createVirtualList(items, { itemHeight: 50, containerHeight: 200, overscan: 2 })
    expect(list.getState().totalHeight).toBe(5000)
    expect(list.getState().startIndex).toBe(0)
    expect(list.getState().endIndex).toBe(8)

    list.scrollToOffset(-100)
    expect(list.getState().scrollTop).toBe(0)

    list.scrollToOffset(999_999)
    expect(list.getState().scrollTop).toBe(4800)

    list.scrollToIndex(20)
    expect(list.getState().scrollTop).toBe(1000)
    expect(list.getState().startIndex).toBe(18)

    list.setItems([{ id: 0, name: 'Only' }])
    expect(list.getState().totalHeight).toBe(50)
    list.scrollToOffset(200)
    expect(list.getState().scrollTop).toBe(0)

    list.destroy()
    expect(list.getState().totalHeight).toBe(0)

    // Dynamic height mode
    const dyn = createVirtualList(items, {
      itemHeight: 40,
      containerHeight: 160,
      dynamicHeight: true,
      estimatedItemHeight: 60,
      overscan: 1,
    })
    expect(dyn.getState().totalHeight).toBe(6000)
    dyn.scrollToIndex(10)
    expect(dyn.getState().scrollTop).toBe(600)
    expect(dyn.getState().startIndex).toBe(9)
    // itemHeights returned is a defensive copy
    const state = dyn.getState()
    state.itemHeights.set(0, 999)
    expect(dyn.getState().itemHeights.size).toBe(0)
  })

  it('supports useVirtualList hook including onScroll and itemProps', () => {
    const data = Array.from({ length: 50 }, (_, i) => `Item ${i}`)
    const hook = useVirtualList(() => data, { itemHeight: 30, containerHeight: 120, overscan: 1 })
    expect(hook.totalHeight()).toBe(1500)
    expect(hook.visibleItems().length).toBeGreaterThan(0)
    expect(hook.itemProps(5)).toMatchObject({
      'data-index': 5,
      style: { top: '150px', height: '30px' },
    })

    const containerProps = hook.containerProps() as { onScroll: (e: { target: { scrollTop: number } }) => void }
    containerProps.onScroll({ target: { scrollTop: 300 } })
    expect(hook.visibleItems()[0]).toBe('Item 9')

    hook.scrollToIndex(0)
    expect(hook.visibleItems()[0]).toBe('Item 0')
  })

  it('processes @virtualList, @infiniteList, and @virtualGrid directives including missing/non-array and malformed options', () => {
    // Missing or non-array items emit diagnostic comments
    expect(processVirtualListDirectives('@virtualList(missing)<div>{{ item }}</div>@endvirtualList', {}))
      .toContain('not found or not an array')
    expect(processInfiniteListDirectives('@infiniteList(bad)<div></div>@loading... @endinfiniteList', { bad: 'str' }))
      .toContain('not found or not an array')
    expect(processVirtualGridDirectives('@virtualGrid(bad)<div></div>@endvirtualGrid', { bad: 123 }))
      .toContain('not found or not an array')

    // Valid @virtualList with malformed options fallback, object props, and primitives
    const listHtml = processVirtualListDirectives(
      '@virtualList(rows, { broken::: })<span>{{ index }}:{{ item.name }}-{{ item.missing }}</span>@endvirtualList',
      { rows: [{ name: 'A' }, { name: 'B' }] },
    )
    expect(listHtml).toContain('0:A-')
    expect(listHtml).toContain('1:B-')
    expect(listHtml).toContain('height: 100px')

    // Empty array
    const emptyListHtml = processVirtualListDirectives(
      '@virtualList(rows, { itemHeight: 20, containerHeight: 100 })<p>{{ item }}</p>@endvirtualList',
      { rows: [] },
    )
    expect(emptyListHtml).toContain('data-total-items="0"')
    expect(emptyListHtml).toContain('height: 0px')

    // @infiniteList injects loading indicator and loadmore event
    const infHtml = processInfiniteListDirectives(
      '@infiniteList(rows, { threshold: 50 })<p>{{ item }}</p>@loading<span>Loading...</span>@endinfiniteList',
      { rows: ['x', 'y'] },
    )
    expect(infHtml).toContain('infinite-list-wrapper')
    expect(infHtml).toContain('<span>Loading...</span>')
    expect(infHtml).toContain('const threshold = 50;')
    expect(infHtml).toContain(`new CustomEvent('loadmore'`)

    // @virtualGrid with non-divisible items and gap: 0
    const gridHtml = processVirtualGridDirectives(
      '@virtualGrid(cells, { columns: 3, rowHeight: 50, containerHeight: 200, gap: 0 })<div>{{ index }}:{{ item }}</div>@endvirtualGrid',
      { cells: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] },
    )
    expect(gridHtml).toContain('virtual-grid-container')
    expect(gridHtml).toContain('height: 150px') // 3 rows * 50px
    expect(gridHtml).toContain('6:g')

    expect(generateVirtualListCSS()).toContain('.virtual-list-container')
  })
})

describe('error-boundaries edge cases', () => {
  let errSpy: ReturnType<typeof spyOn> | undefined

  afterEach(() => {
    errSpy?.mockRestore()
    errSpy = undefined
  })

  it('strips only matching render-failed markers and preserves ordinary comments', () => {
    const html = '<!-- keep --><!--stx-render-failed:my-card--><p>ok</p><!--stx-render-failed:UPPER--><!--stx-render-failed:second-->'
    expect(stripRenderFailedMarkers(html)).toBe('<!-- keep --><p>ok</p><!--stx-render-failed:UPPER-->')
  })

  it('processes healthy and SSR-failed @errorBoundary directives with options and case-insensitivity', () => {
    expect(processErrorBoundaryDirectives('<p>none</p>')).toBe('<p>none</p>')

    const healthy = processErrorBoundaryDirectives(`
      @errorBoundary(id: 'panel', logErrors: false)
        <div>Healthy Content</div>
      @fallback
        <p>Oops</p>
      @enderrorBoundary
    `)
    expect(healthy).toContain('data-has-error="false"')
    expect(healthy).toContain('const logErrors = false;')
    expect(healthy).toContain('<div>Healthy Content</div>')
    expect(healthy).toContain('style="display: none;"')

    const failed = processErrorBoundaryDirectives(`
      @ERRORBOUNDARY(logErrors: true)
        <div><!--stx-render-failed:broken-widget-->undefined</div>
      @FALLBACK
        <p>Server Fallback</p>
      @ENDERRORBOUNDARY
    `)
    expect(failed).toContain('data-has-error="true"')
    expect(failed).toContain('<p>Server Fallback</p>')
    expect(failed).not.toContain('stx-error-boundary-content')
    expect(failed).not.toContain('stx-render-failed')
    expect(failed).not.toContain('style="display: none;"')
  })

  it('wraps sync/async renders in withErrorBoundary and createErrorBoundary, normalizing non-Error throws', async () => {
    errSpy = spyOn(console, 'error').mockImplementation(() => {})

    expect(await withErrorBoundary(() => 'ok', 'fb')).toBe('ok')
    expect(await withErrorBoundary(async () => 'async-ok', 'fb')).toBe('async-ok')

    const seen: Error[] = []
    const res1 = await withErrorBoundary(() => {
      throw new Error('sync fail')
    }, 'fallback', err => seen.push(err))
    expect(res1).toBe('fallback')
    expect(seen[0]!.message).toBe('sync fail')

    // Non-Error rejection normalized to Error
    const res2 = await withErrorBoundary(async () => {
      throw 'string rejection'
    }, 'fallback', err => seen.push(err))
    expect(res2).toBe('fallback')
    expect(seen[1]).toBeInstanceOf(Error)
    expect(seen[1]!.message).toBe('string rejection')

    // Default logging when no onError provided
    expect(await withErrorBoundary(() => {
      throw new Error('logged')
    }, 'fb')).toBe('fb')
    expect(errSpy).toHaveBeenCalledTimes(1)

    // createErrorBoundary passes ErrorInfo with boundaryId 'ssr'
    let capturedBoundaryId = ''
    const wrap = createErrorBoundary('safe', {
      onError: (_err, info) => {
        capturedBoundaryId = info.boundaryId
      },
    })
    expect(await wrap(() => {
      throw new Error('boom')
    })).toBe('safe')
    expect(capturedBoundaryId).toBe('ssr')
  })

  it('generates error boundary CSS and client runtime', () => {
    expect(generateErrorBoundaryCSS()).toContain('.stx-error-boundary[data-has-error="true"]')
    expect(generateErrorBoundaryRuntime()).toContain('window.STX.createErrorBoundary')
  })
})

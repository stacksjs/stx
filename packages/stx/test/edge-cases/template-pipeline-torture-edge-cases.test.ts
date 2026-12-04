import type { StxOptions } from '../../src/types'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { processErrorBoundaryDirectives } from '../../src/error-boundaries'
import { formatMarkdownContent, formatStxContent } from '../../src/formatter'
import {
  cancelPendingLoads,
  clearTranslationCache,
  formatICU,
  getLoadingState,
  getLocaleDirection,
  getTranslation,
  getTranslationCacheStats,
  getTranslationSync,
  isICUFormat,
  isLoaded,
  isLoading,
  isRtlLocale,
  loadTranslation,
  preloadTranslations,
  processTranslateDirective,
  waitForLocale,
} from '../../src/i18n'
import { processDirectives } from '../../src/process'
import { onWatcherCleanup, reactive, ref, watch } from '../../src/reactivity'
import {
  batch,
  derived,
  effect,
  isDerived,
  isSignal,
  memo,
  onDestroy,
  onMount,
  peek,
  pendingLifecycleCounts,
  runDestroyCallbacks,
  runMountCallbacks,
  state,
  untrack,
  useOptimistic,
} from '../../src/signals-api'
import { neutralizeTemplateSyntax, WORD_JOINER } from '../../src/template-syntax-escape'
import { findUnbalancedTags, warnUnbalancedTags } from '../../src/template-tag-balance'
import {
  extractScriptFromTemplate,
  extractVariables,
  hasVariables,
  isMissingBindingFailure,
  isModuleResolutionFailure,
  isSyntaxFailure,
  stripTypeScript,
  withoutStxReferrer,
} from '../../src/variable-extractor'

let tempDir: string

beforeAll(async () => {
  tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stx-pipeline-torture-'))
})

afterAll(async () => {
  await fs.promises.rm(tempDir, { recursive: true, force: true })
})

const baseOpts: StxOptions = {
  autoShell: false,
}

async function render(template: string, context: Record<string, unknown> = {}, options: StxOptions = baseOpts): Promise<string> {
  const ctx: Record<string, unknown> = { __stx_inject_css: false, ...context }
  return processDirectives(template, ctx, path.join(tempDir, 'page.stx'), options, new Set())
}

// =============================================================================
// 1. processDirectives Torture Edge Cases
// =============================================================================
describe('processDirectives Torture Edge Cases', () => {
  it('allows @while context variables named counter/result/maxIterations and emits maxWhileIterations truncation comment', async () => {
    const ok = await render(
      '@while(counter++ < 3)[{{ counter }}:{{ result }}:{{ maxIterations }}]@endwhile',
      { counter: 0, result: 'keep', maxIterations: 99 },
    )
    expect(ok).toBe('[1:keep:99][2:keep:99][3:keep:99]')
    expect(ok).not.toContain('While Error')

    const runaway = await render(
      '@while(alwaysTrue)x@endwhile',
      { alwaysTrue: true },
      { loops: { maxWhileIterations: 3 } },
    )
    expect(runaway).toContain('xxx')
    expect(runaway).toContain('[While Error [1104]]')
    expect(runaway).toContain('Maximum iterations (3) exceeded')
  })

  it('handles deeply nested @if/@elseif/@else/@switch/@foreach/@for/@forelse/@while combinations', async () => {
    const tpl = `
@foreach(groups as group)
  @if(group.active)
    @switch(group.kind)
      @case('list')
        @forelse(group.items as item)
          @if(item.score > 80)
            [HIGH:{{ item.name }}]
          @elseif(item.score > 50)
            [MID:{{ item.name }}]
          @else
            [LOW:{{ item.name }}]
          @endif
        @empty
          [EMPTY-GROUP]
        @endforelse
      @break
      @default
        @for(let i = 0; i < group.repeat; i++)
          [R:{{ i }}]
        @endfor
    @endswitch
  @else
    [INACTIVE:{{ group.name }}]
  @endif
@endforeach
@while(idx < 3)
  [W:{{ idx++ }}]
@endwhile
`
    const out = await render(tpl, {
      groups: [
        { name: 'g1', active: true, kind: 'list', items: [{ name: 'A', score: 90 }, { name: 'B', score: 60 }, { name: 'C', score: 10 }] },
        { name: 'g2', active: true, kind: 'list', items: [] },
        { name: 'g3', active: true, kind: 'other', repeat: 2 },
        { name: 'g4', active: false, kind: 'list', items: [] },
      ],
      idx: 0,
    })

    expect(out).toContain('[HIGH:A]')
    expect(out).toContain('[MID:B]')
    expect(out).toContain('[LOW:C]')
    expect(out).toContain('[EMPTY-GROUP]')
    expect(out).toContain('[R:0]')
    expect(out).toContain('[R:1]')
    expect(out).toContain('[INACTIVE:g4]')
    expect(out).toContain('[W:0]')
    expect(out).toContain('[W:2]')
  })

  it('handles tricky expressions containing quotes, braces, @endif, and }} inside string literals', async () => {
    const tpl = `
@if(label === "@endif" && marker === "}}")
  <span>{{ "safe }} " + label }}</span>
@endif
<p>{{ ({ a: "x}y", b: 'z' }).a }}</p>
`
    const out = await render(tpl, { label: '@endif', marker: '}}' })
    // Interpolated @endif is neutralized to &#64;endif so user data cannot close surrounding directives
    expect(out).toContain('safe }} &#64;endif')
    expect(out).toContain('<p>x}y</p>')
  })

  it('preserves Unicode, emoji, surrogate pairs, RTL text, CRLF line endings, and UTF-8 BOM', async () => {
    const tpl = '\uFEFF<div>\r\n  <p>{{ greeting }}</p>\r\n  <p dir="rtl">{{ arabic }}</p>\r\n  <span>{{ emoji }}</span>\r\n</div>'
    const out = await render(tpl, {
      greeting: 'こんにちは世界',
      arabic: 'مرحبا بالعالم',
      emoji: '👨‍👩‍👧‍👦🚀✨',
    })
    expect(out).toContain('こんにちは世界')
    expect(out).toContain('مرحبا بالعالم')
    expect(out).toContain('👨‍👩‍👧‍👦🚀✨')
  })

  it('preserves escaped @@directives and @{{ expressions }} in text and HTML attributes', async () => {
    const tpl = `
<p>@@if(show) @@foreach(items as x) @@endif</p>
<p>@{{ name }}</p>
<input data-tpl="@{{ name }}" value="{{ name }}" />
`
    const out = await render(tpl, { show: true, name: 'Alice' })
    expect(out).toContain('@if(show) @foreach(items as x) @endif')
    // In text, @{{ name }} renders literal braces split by <!--stx-literal--> so client runtime does not bind it
    expect(out).toContain('{<!--stx-literal-->{ name }}')
    // Inside an attribute, literal braces are emitted without HTML comment
    expect(out).toContain('data-tpl="{{ name }}"')
    expect(out).toContain('value="Alice"')
  })

  it('strips blade comments and masks HTML comments containing directive-like text', async () => {
    const tpl = `
{{-- @if(true) SECRET @endif --}}
<!-- see @if(true) and @push('scripts') below -->
@if(ok)
  <div>{{-- inline comment --}}Visible</div>
@endif
`
    const out = await render(tpl, { ok: true })
    expect(out).not.toContain('SECRET')
    expect(out).not.toContain('inline comment')
    expect(out).toContain('<!-- see @if(true) and @push(\'scripts\') below -->')
    expect(out).toContain('<div>Visible</div>')
  })

  it('handles empty, whitespace-only, and malformed/unclosed templates without crashing', async () => {
    expect(await render('')).toBe('')
    expect((await render('   \n\t  ')).trim()).toBe('')

    // Unclosed @if and stray @endif do not crash the pipeline
    const unclosedIf = await render('@if(true)<p>unclosed')
    expect(typeof unclosedIf).toBe('string')

    const strayEnd = await render('<p>before</p>@endif<p>after</p>')
    expect(strayEnd).toContain('<p>before</p>')
    expect(strayEnd).toContain('<p>after</p>')

    const unclosedMustache = await render('<p>{{ unclosed')
    expect(unclosedMustache).toContain('{{ unclosed')
  })

  it('handles variable shadowing across nested loops and sections/slots', async () => {
    const tpl = `
@section('header')Header:{{ item }}@endsection
@foreach(outer as item)
  [OUT-START:{{ item.id }}]
  @foreach(item.children as item)
    (IN:{{ item }})
  @endforeach
  [OUT-END:{{ item.id }}]
@endforeach
[AFTER:{{ item }}]
[SLOT:@yield('header')]
`
    const out = await render(tpl, {
      item: 'GLOBAL',
      outer: [
        { id: 1, children: ['a', 'b'] },
        { id: 2, children: ['c'] },
      ],
    })
    expect(out).toContain('[OUT-START:1]')
    expect(out).toContain('(IN:a)')
    expect(out).toContain('(IN:b)')
    expect(out).toContain('[OUT-END:1]')
    expect(out).toContain('[OUT-START:2]')
    expect(out).toContain('(IN:c)')
    expect(out).toContain('[OUT-END:2]')
    expect(out).toContain('[AFTER:GLOBAL]')
    expect(out).toContain('[SLOT:Header:GLOBAL]')
  })

  it('handles @json escaping, @once, @push/@prepend/@stack ordering, and @errorBoundary fallback', async () => {
    const tpl = `
@push('scripts')<script src="first.js"></script>@endpush
@push('scripts')<script src="second.js"></script>@endpush
@prepend('scripts')<script src="zero.js"></script>@endprepend
<head>@stack('scripts')</head>
@once<link rel="stylesheet" href="once.css">@endonce
<script id="data">@json(payload)</script>
@errorBoundary(id: 'ok-box', logErrors: false)
  <div>Healthy</div>
@fallback
  <div>Fallback OK</div>
@enderrorBoundary
@errorBoundary(id: 'broken-box', logErrors: false)
  <!--stx-render-failed:syntax--><div>Broken</div>
@fallback
  <div class="recovered">Recovered!</div>
@enderrorBoundary
`
    const out = await render(tpl, {
      payload: { html: '</script><img onerror=1>&', sep: '\u2028\u2029' },
    })

    // @prepend appears before @push items in order
    const zeroIdx = out.indexOf('zero.js')
    const firstIdx = out.indexOf('first.js')
    const secondIdx = out.indexOf('second.js')
    expect(zeroIdx).toBeGreaterThan(-1)
    expect(zeroIdx).toBeLessThan(firstIdx)
    expect(firstIdx).toBeLessThan(secondIdx)

    // @once preserved content without tags
    expect(out).toContain('once.css')
    expect(out).not.toContain('@once')
    expect(out).not.toContain('@endonce')

    // @json escapes <, >, &, U+2028, U+2029
    expect(out).toContain('\\u003c/script\\u003e')
    expect(out).toContain('\\u0026')
    expect(out).toContain('\\u2028')
    expect(out).toContain('\\u2029')

    // @errorBoundary renders healthy body in pipeline
    expect(out).toContain('Healthy')
    expect(out).toContain('Recovered!')

    // Direct error boundary processing strips render-failed marker and activates server-side fallback
    const ebResult = processErrorBoundaryDirectives(`
@errorBoundary(id: 'broken-box', logErrors: false)
  <!--stx-render-failed:syntax--><div>Broken</div>
@fallback
  <div class="recovered">Recovered!</div>
@enderrorBoundary
`)
    expect(ebResult).toContain('Recovered!')
    expect(ebResult).not.toContain('<!--stx-render-failed:syntax-->')
    expect(ebResult).not.toContain('<div>Broken</div>')
  })
})

// =============================================================================
// 2. Signals API & Watch Edge Cases (signals-api.ts + reactivity.ts)
// =============================================================================
describe('Signals API & Watch Torture Edge Cases', () => {
  afterEach(() => {
    runMountCallbacks()
    runDestroyCallbacks()
  })

  it('evaluates diamond dependency graphs glitch-free in a single effect run', () => {
    const root = state(1)
    const left = derived(() => root() * 2)
    const right = derived(() => root() * 10)
    const combined = derived(() => left() + right())

    const seen: number[] = []
    const stop = effect(() => {
      seen.push(combined())
    })

    expect(seen).toEqual([12])
    root.set(2)
    expect(seen).toEqual([12, 24])
    root.set(3)
    expect(seen).toEqual([12, 24, 36])
    stop()
  })

  it('handles nested batch() calls and flushes only when outermost batch exits (even on throw)', () => {
    const a = state(1)
    const b = state(2)
    let runs = 0
    const stop = effect(() => {
      void a()
      void b()
      runs++
    })
    expect(runs).toBe(1)

    batch(() => {
      a.set(10)
      batch(() => {
        b.set(20)
        a.set(100)
        expect(runs).toBe(1)
      })
      expect(runs).toBe(1)
    })
    expect(runs).toBe(2)

    // Exception inside batch still flushes or unlocks cleanly so subsequent updates work
    expect(() => {
      batch(() => {
        a.set(200)
        throw new Error('boom')
      })
    }).toThrow('boom')

    const beforeAfterBoom = runs
    b.set(300)
    expect(runs).toBe(beforeAfterBoom + 1)
    stop()
  })

  it('supports untrack() and peek() without subscribing effects', () => {
    const tracked = state(1)
    const silent = state(10)
    const computed = derived(() => silent() * 2)

    expect(untrack(42)).toBe(42)
    expect(untrack(silent)).toBe(10)
    expect(untrack(computed)).toBe(20)

    const log: string[] = []
    const stop = effect(() => {
      log.push(`${tracked()}:${untrack(silent)}:${peek(() => computed())}`)
    })
    expect(log).toEqual(['1:10:20'])

    silent.set(99)
    expect(log).toEqual(['1:10:20']) // did not re-run

    tracked.set(2)
    expect(log).toEqual(['1:10:20', '2:99:198'])
    stop()
  })

  it('respects custom equals on derived() and memo(), including error propagation and recovery', () => {
    const user = state({ id: 1, name: 'Ada' })
    const byId = derived(() => ({ id: user().id }), { equals: (a, b) => a.id === b.id })
    const userId = memo(() => user().id)

    let effectRuns = 0
    let memoRuns = 0
    const s1 = effect(() => { void byId(); effectRuns++ })
    const s2 = effect(() => { void userId(); memoRuns++ })
    expect(effectRuns).toBe(1)
    expect(memoRuns).toBe(1)

    // Same id -> suppressed
    user.set({ id: 1, name: 'Ada Lovelace' })
    expect(effectRuns).toBe(1)
    expect(memoRuns).toBe(1)

    // Different id -> triggers
    user.set({ id: 2, name: 'Grace' })
    expect(effectRuns).toBe(2)
    expect(memoRuns).toBe(2)
    s1()
    s2()

    // Error throwing & recovery inside derived()
    const divisor = state(2)
    const ratio = derived(() => {
      if (divisor() === 0) throw new Error('div by zero')
      return 10 / divisor()
    })
    expect(ratio()).toBe(5)
    divisor.set(0)
    expect(() => ratio()).toThrow('div by zero')
    divisor.set(5)
    expect(ratio()).toBe(2)
  })

  it('isolates errors inside effect() without breaking sibling effects and enforces cleanup ordering', () => {
    const count = state(0)
    const events: string[] = []

    const origErr = console.error
    console.error = () => {}
    try {
      const s1 = effect(() => {
        const val = count()
        events.push(`e1:${val}`)
        if (val === 1) throw new Error('e1 crashed')
        return () => { events.push(`clean1:${val}`) }
      })

      const s2 = effect(() => {
        const val = count()
        events.push(`e2:${val}`)
        return () => { events.push(`clean2:${val}`) }
      })

      expect(events).toEqual(['e1:0', 'e2:0'])

      // count=1: e1 cleans up, throws and gets disposed; e2 still runs cleanly!
      count.set(1)
      expect(events).toEqual(['e1:0', 'e2:0', 'clean1:0', 'e1:1', 'clean2:0', 'e2:1'])

      // count=2: e1 stays disposed; e2 keeps reacting
      count.set(2)
      expect(events).toEqual(['e1:0', 'e2:0', 'clean1:0', 'e1:1', 'clean2:0', 'e2:1', 'clean2:1', 'e2:2'])

      // Idempotent dispose: cleanup runs once even if dispose() called twice
      s2()
      s2()
      s1()
      expect(events.filter(e => e === 'clean2:2').length).toBe(1)
    }
    finally {
      console.error = origErr
    }

    // Non-function return values from effect expressions are safely ignored on re-run
    const text = state('a')
    let target = ''
    const stopExpr = effect(() => (target = text()))
    text.set('b')
    expect(target).toBe('b')
    stopExpr()
  })

  it('handles NaN, -0, +0, undefined, null equality and isSignal/isDerived type guards', () => {
    const s = state<unknown>(Number.NaN)
    const d = derived(() => s())
    const r = ref(1)

    expect(isSignal(s)).toBe(true)
    expect(isSignal(d)).toBe(false)
    expect(isSignal(r)).toBe(false)
    expect(isSignal(() => 1)).toBe(false)
    expect(isSignal(null)).toBe(false)
    expect(isDerived(d)).toBe(true)
    expect(isDerived(s)).toBe(false)
    expect(isDerived(undefined)).toBe(false)

    let changes = 0
    const unsub = s.subscribe(() => { changes++ })

    // Object.is(NaN, NaN) === true -> no notification
    s.set(Number.NaN)
    expect(changes).toBe(0)

    // Object.is(+0, -0) === false -> notifies!
    s.set(0)
    expect(changes).toBe(1)
    s.set(-0)
    expect(changes).toBe(2)
    s.set(-0)
    expect(changes).toBe(2)

    // undefined vs null are distinct
    s.set(undefined)
    expect(changes).toBe(3)
    s.set(null)
    expect(changes).toBe(4)
    s.set(null)
    expect(changes).toBe(4)

    unsub()
  })

  it('drains onMount/onDestroy lifecycle callbacks and supports useOptimistic', async () => {
    const log: string[] = []
    onMount(() => {
      log.push('mount')
      return () => { log.push('mount-cleanup') }
    })
    onDestroy(() => { log.push('destroy') })

    expect(pendingLifecycleCounts()).toEqual({ mount: 1, destroy: 1 })
    runMountCallbacks()
    expect(log).toEqual(['mount'])
    // Returned mount cleanup is queued onto destroy queue
    expect(pendingLifecycleCounts()).toEqual({ mount: 0, destroy: 2 })
    runDestroyCallbacks()
    expect(log).toEqual(['mount', 'destroy', 'mount-cleanup'])

    // useOptimistic with explicit settle and commit
    const base = state<string[]>(['a'])
    const [opt, addOpt] = useOptimistic(base, (curr, item: string) => [...curr, item])
    expect(opt()).toEqual(['a'])
    const settle = addOpt('b', false)
    expect(opt()).toEqual(['a', 'b'])
    settle(() => base.set(['a', 'b-committed']))
    expect(opt()).toEqual(['a', 'b-committed'])
  })

  it('supports watch() with immediate, deep, once, array sources, getter sources, pause/resume, and onCleanup', () => {
    // immediate + getter + sync flush
    const count = state(1)
    const getterLog: Array<[number, number | undefined]> = []
    const h1 = watch(() => count() * 10, (next, prev) => {
      getterLog.push([next, prev])
    }, { immediate: true, flush: 'sync' })
    expect(getterLog).toEqual([[10, undefined]])
    count.set(2)
    expect(getterLog).toEqual([[10, undefined], [20, 10]])
    h1.stop()

    // once: true fires only once even if mutated inside callback
    const onceSig = state(0)
    let onceCalls = 0
    watch(onceSig, () => {
      onceCalls++
      onceSig.set(99)
    }, { once: true, flush: 'sync' })
    onceSig.set(1)
    onceSig.set(2)
    expect(onceCalls).toBe(1)

    // Array sources [signal, ref, getter]
    const sA = state('a')
    const rB = ref(1)
    const multiLog: unknown[] = []
    const hMulti = watch([sA, rB, () => rB.value * 2] as const, (vals) => {
      multiLog.push(vals)
    }, { flush: 'sync' })
    sA.set('b')
    rB.value = 3
    expect(multiLog).toEqual([['b', 1, 2], ['b', 3, 6]])
    hMulti.stop()

    // Deep watch on nested reactive object + cleanup + pause/resume
    const nested = reactive({ user: { name: 'Ada', meta: { level: 1 } } })
    const deepEvents: string[] = []
    const hDeep = watch(nested, (val, _old, onCleanup) => {
      deepEvents.push(`run:${val.user.meta.level}`)
      onCleanup(() => { deepEvents.push('cleanup-arg') })
      onWatcherCleanup(() => { deepEvents.push('cleanup-hook') })
    }, { deep: true, flush: 'sync' })

    nested.user.meta.level = 2
    expect(deepEvents).toEqual(['run:2'])

    hDeep.pause()
    nested.user.meta.level = 3
    expect(deepEvents).toEqual(['run:2'])

    hDeep.resume()
    expect(deepEvents).toEqual(['run:2', 'cleanup-arg', 'cleanup-hook', 'run:3'])
    hDeep.stop()
    expect(deepEvents).toEqual(['run:2', 'cleanup-arg', 'cleanup-hook', 'run:3', 'cleanup-arg', 'cleanup-hook'])
  })
})

// =============================================================================
// 3. Template Syntax Escape (template-syntax-escape.ts)
// =============================================================================
describe('Template Syntax Escape Edge Cases (template-syntax-escape.ts)', () => {
  it('neutralizes double/triple braces, raw braces, and directive keywords while preserving normal email addresses', () => {
    expect(neutralizeTemplateSyntax('{{ x }}')).toBe(`&#123;${WORD_JOINER}&#123; x }}`)
    expect(neutralizeTemplateSyntax('{{{ x }}}')).toBe(`&#123;${WORD_JOINER}&#123;${WORD_JOINER}&#123; x }}}`)
    expect(neutralizeTemplateSyntax('{!! raw !!}')).toBe(`&#123;${WORD_JOINER}!! raw !!}`)

    // Directives and block keywords
    expect(neutralizeTemplateSyntax('@if(true)X@endif')).toBe('&#64;if(true)X&#64;endif')
    expect(neutralizeTemplateSyntax('prefix@endif @else @elseif @empty @case @default @break @continue @fallback'))
      .toBe('prefix&#64;endif &#64;else &#64;elseif &#64;empty &#64;case &#64;default &#64;break &#64;continue &#64;fallback')

    // Ordinary email addresses are untouched
    expect(neutralizeTemplateSyntax('alice@example.com')).toBe('alice@example.com')
    // Single brace not followed by ! or { is untouched
    expect(neutralizeTemplateSyntax('{ a: 1 }')).toBe('{ a: 1 }')
  })
})

// =============================================================================
// 4. Template Tag Balance (template-tag-balance.ts)
// =============================================================================
describe('Template Tag Balance Edge Cases (template-tag-balance.ts)', () => {
  it('ignores void/optional/self-closing tags, scripts, styles, comments, interpolations, and < comparisons', () => {
    const valid = `
      <div>
        <br><hr><img src="a.png"><input type="text">
        <p>Optional close
        <ul><li>One<li>Two</ul>
        <Icon />
        <Card title="a > b"><script>const x = "<div>"</script><style>/* <span> */</style><!-- <section> -->{{ "<b>" }}{!! "<i>" !!}</Card>
        @if(count<limit)
          <section>Safe</section>
        @endif
      </div>
    `
    expect(findUnbalancedTags(valid)).toEqual([])
  })

  it('detects unclosed and stray closing tags with accurate 1-based line numbers and deduplicates warnings', () => {
    const broken = `line1\n<!-- multiline\ncomment -->\n<div class="a">\n<span>ok</span>\n</section>`
    const issues = findUnbalancedTags(broken)
    const divIssue = issues.find(i => i.tag === 'div')
    const secIssue = issues.find(i => i.tag === 'section')

    expect(divIssue).toEqual({ tag: 'div', opened: 1, closed: 0, firstOpenLine: 4 })
    expect(secIssue).toEqual({ tag: 'section', opened: 0, closed: 1, firstOpenLine: 0 })

    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => { warns.push(args.map(String).join(' ')) }
    try {
      warnUnbalancedTags(broken, '/tmp/unique-balance-test.stx')
      warnUnbalancedTags(broken, '/tmp/unique-balance-test.stx') // deduped
    }
    finally {
      console.warn = origWarn
    }
    expect(warns.length).toBe(2)
    expect(warns[0]).toContain('first opened at line 4')
    expect(warns[1]).toContain('stray </section>')
  })
})

// =============================================================================
// 5. Variable Extractor (variable-extractor.ts)
// =============================================================================
describe('Variable Extractor Edge Cases (variable-extractor.ts)', () => {
  it('strips TypeScript syntax including nested generics, optional/rest params, assertions, and enums without breaking !==', () => {
    const ts = `
import type { Foo } from 'bar'
interface User {
  name: string
}
type ID = string | number
enum Role { Admin, User }
const count: number = 1
const map = new Map<string, number>()
function greet(a: Record<string, Map<number, string>>, b?: number = 2, ...rest: string[]): string {
  if (a !== null) return (a as any)! satisfies Record<string, unknown>
  return ''
}
const add = (x: number, y: number = 1) => x + y
`
    const js = stripTypeScript(ts)
    expect(js).not.toContain('interface User')
    expect(js).not.toContain('enum Role')
    expect(js).not.toContain('as any')
    expect(js).not.toContain('satisfies')
    expect(js).toContain('a !== null')
    expect(js).toMatch(/const count\s*=\s*1/)
    expect(js).toContain('const map = new Map()')
    expect(js).toContain('function greet(a, b = 2, ...rest)')
    expect(js).toContain('(x, y = 1) => x + y')
  })

  it('classifies error helpers and strips stx-owned referrers only', () => {
    expect(withoutStxReferrer(`Cannot find module './x' imported from /repo/packages/stx/src/variable-extractor.ts`)).toBe(`Cannot find module './x'`)
    expect(withoutStxReferrer(`Cannot find module './x' imported from /app/pages/index.stx`)).toContain('/app/pages/index.stx')

    expect(isModuleResolutionFailure('Cannot find package "foo"')).toBe(true)
    expect(isModuleResolutionFailure('TypeError: x')).toBe(false)

    expect(isSyntaxFailure(new SyntaxError('bad'))).toBe(true)
    expect(isSyntaxFailure(new Error('Unexpected token }'))).toBe(true)
    expect(isSyntaxFailure(new Error('other'))).toBe(false)

    expect(isMissingBindingFailure('foo is not defined')).toBe(true)
    expect(isMissingBindingFailure('window is not defined')).toBe(false)
    expect(isMissingBindingFailure('document is not defined')).toBe(false)
  })

  it('extracts variables with $props, $bool, $num, defineProps, withDefaults, preserveExisting, async, and onFailure', async () => {
    const filePath = path.join(tempDir, 'comp.stx')
    const ctx: Record<string, unknown> = {
      existing: 'KEEP',
      props: {
        disabled: 'false',
        open: '',
        step: '3',
        badNum: 'xyz',
        name: 'PassedName',
      },
    }

    await extractVariables(
      `
      const { disabled, open, step, badNum } = $props
      const isDisabled = $bool(disabled)
      const isOpen = $bool(open)
      const unsetTrue = $bool(undefined, true)
      const stepNum = $num(step) + 1
      const fallbackNum = $num(badNum, 99)
      const unsetLength = $props.length
      const propName = $props.name
      const dp = defineProps({ count: { default: 0 }, label: { default: () => 'hi' } })
      const wd = withDefaults({ a: undefined, b: 0 }, { a: () => 'factory', b: 5 })
      const asyncVal = await Promise.resolve(42)
      const existing = 'OVERWRITE'
      function withDestruct({ x }) {
        return x * 2
      }
      `,
      ctx,
      filePath,
      { preserveExisting: true },
    )

    expect(ctx.isDisabled).toBe(false)
    expect(ctx.isOpen).toBe(true)
    expect(ctx.unsetTrue).toBe(true)
    expect(ctx.stepNum).toBe(4)
    expect(ctx.fallbackNum).toBe(99)
    expect(ctx.unsetLength).toBeUndefined()
    expect(ctx.propName).toBe('PassedName')
    expect((ctx.dp as Record<string, unknown>).count).toBe(0)
    expect((ctx.dp as Record<string, unknown>).label).toBe('hi')
    expect((ctx.wd as Record<string, unknown>).a).toBe('factory')
    expect((ctx.wd as Record<string, unknown>).b).toBe(0)
    expect(ctx.asyncVal).toBe(42)
    expect(ctx.existing).toBe('KEEP')
    expect(typeof ctx.withDestruct).toBe('function')
    expect((ctx.withDestruct as (arg: { x: number }) => number)({ x: 7 })).toBe(14)

    // onFailure captures missing-binding errors
    const failures: Array<{ kind: string }> = []
    const origWarn = console.warn
    console.warn = () => {}
    try {
      await extractVariables('const y = nonExistentIdent + 1', {}, filePath, {
        onFailure: f => failures.push({ kind: f.kind }),
      })
    }
    finally {
      console.warn = origWarn
    }
    expect(failures.some(f => f.kind === 'missing-binding')).toBe(true)

    // Single-line TS interfaces must not swallow subsequent code
    const singleLineStripped = stripTypeScript('interface User { name: string }\nconst active = true\nfunction run() { return active }')
    expect(singleLineStripped).not.toContain('interface User')
    expect(singleLineStripped).toContain('const active = true')
    expect(singleLineStripped).toContain('function run()')

    // Helpers
    const extracted = extractScriptFromTemplate('<script>const a = 1</script><div>hi</div>')
    expect(extracted.scriptContent).toBe('const a = 1')
    expect(extracted.templateWithoutScript).toBe('<div>hi</div>')
    expect(hasVariables('const x = 1')).toBe(true)
    expect(hasVariables('   ')).toBe(false)
    expect(hasVariables('console.log(1)')).toBe(false)
  })
})

// =============================================================================
// 6. Internationalization (i18n.ts)
// =============================================================================
describe('i18n Edge Cases (i18n.ts)', () => {
  afterEach(() => {
    clearTranslationCache()
    cancelPendingLoads()
  })

  it('handles nested keys, fallbackToKey, regex-special param values, and Laravel simple/complex pluralization', () => {
    const dict = {
      nested: { greeting: 'Hello :name!' },
      items: 'One item|:count items',
      apples: '{0} No apples|{1} One apple|[2,5] Few (:count)|[6,*] Many (:count)',
      three: 'None|Single|Multiple',
    }

    expect(getTranslation('nested.greeting', dict, true, { name: '$1 $& $$' })).toBe('Hello $1 $& $$!')
    expect(getTranslation('missing.key', dict, true)).toBe('missing.key')
    expect(getTranslation('missing.key', dict, false)).toBe('')

    expect(getTranslation('items', dict, true, { count: 1 })).toBe('One item')
    expect(getTranslation('items', dict, true, { count: 5 })).toBe('5 items')

    expect(getTranslation('apples', dict, true, { count: 0 })).toBe('No apples')
    expect(getTranslation('apples', dict, true, { count: 1 })).toBe('One apple')
    expect(getTranslation('apples', dict, true, { count: 3 })).toBe('Few (3)')
    expect(getTranslation('apples', dict, true, { count: 20 })).toBe('Many (20)')

    expect(getTranslation('three', dict, true, { count: 0 })).toBe('None')
    expect(getTranslation('three', dict, true, { count: 1 })).toBe('Single')
    expect(getTranslation('three', dict, true, { count: 9 })).toBe('Multiple')
  })

  it('formats ICU plural, select, selectordinal, number, date, time, escapes, and unmatched braces', () => {
    expect(isICUFormat('{count, plural, one{#} other{#}}')).toBe(true)
    expect(isICUFormat('Hello :name')).toBe(false)

    expect(formatICU(`It''s '{literal'} for {name} and {unclosed`, { name: 'Ada' })).toBe(`It's {literal} for Ada and {unclosed`)
    expect(formatICU('{count, plural, =0{None} one{# item for {user}} other{# items}}', { count: 0, user: 'Ada' })).toBe('None')
    expect(formatICU('{count, plural, =0{None} one{# item for {user}} other{# items}}', { count: 1, user: 'Ada' })).toBe('1 item for Ada')
    expect(formatICU('{count, plural, =0{None} one{# item} other{# items}}', { count: 4 })).toBe('4 items')

    expect(formatICU('{gender, select, male{He} female{She} other{They}}', { gender: 'female' })).toBe('She')
    expect(formatICU('{gender, select, male{He} female{She} other{They}}', { gender: 'nb' })).toBe('They')

    const ord = '{n, selectordinal, one{#st} two{#nd} few{#rd} other{#th}}'
    expect(formatICU(ord, { n: 1 })).toBe('1st')
    expect(formatICU(ord, { n: 2 })).toBe('2nd')
    expect(formatICU(ord, { n: 3 })).toBe('3rd')
    expect(formatICU(ord, { n: 4 })).toBe('4th')
    expect(formatICU(ord, { n: 11 })).toBe('11th')
    expect(formatICU(ord, { n: 12 })).toBe('12th')
    expect(formatICU(ord, { n: 13 })).toBe('13th')
    expect(formatICU(ord, { n: 21 })).toBe('21st')

    expect(formatICU('{v, number, percent}', { v: 0.75 })).toBe('75%')
    expect(formatICU('{v, number, integer}', { v: 42.9 })).toContain('42')
    expect(formatICU('{v, number}', { v: 'not-a-num' })).toBe('not-a-num')
    expect(formatICU('{d, date, short}', { d: 'not-a-date' })).toBe('not-a-date')
    expect(formatICU('{t, time, short}', { t: 'not-a-time' })).toBe('not-a-time')
    expect(formatICU('{d, date, medium}', { d: new Date('2026-06-15T12:00:00Z') }).length).toBeGreaterThan(0)
    expect(formatICU('{t, time, medium}', { t: new Date('2026-06-15T12:30:00Z') }).length).toBeGreaterThan(0)
  })

  it('resolves BCP 47 locale directions including script overrides and region subtags', () => {
    expect(getLocaleDirection('en')).toBe('ltr')
    expect(getLocaleDirection('ar-EG')).toBe('rtl')
    expect(getLocaleDirection('ar_SA')).toBe('rtl')
    expect(getLocaleDirection('he')).toBe('rtl')
    expect(getLocaleDirection('uz-af')).toBe('rtl')
    expect(getLocaleDirection('ha')).toBe('ltr')
    expect(getLocaleDirection('ha-Arab')).toBe('rtl')
    expect(getLocaleDirection('fa-Latn')).toBe('ltr')
    expect(getLocaleDirection(undefined)).toBe('ltr')
    expect(getLocaleDirection(null)).toBe('ltr')
    expect(getLocaleDirection('   ')).toBe('ltr')
    expect(isRtlLocale('ur')).toBe(true)
    expect(isRtlLocale('fr')).toBe(false)
  })

  it('loads JSON/YAML translations, manages cache stats, preloads locales, and processes @translate directives', async () => {
    const transDir = path.join(tempDir, 'translations')
    await fs.promises.mkdir(transDir, { recursive: true })
    await fs.promises.writeFile(path.join(transDir, 'en.json'), JSON.stringify({
      welcome: 'Welcome :user',
      xss: '<b>Bold</b>',
    }))
    await fs.promises.writeFile(path.join(transDir, 'es.json'), JSON.stringify({
      welcome: 'Hola :user',
    }))

    const opts: StxOptions = {
      i18n: {
        locale: 'en',
        defaultLocale: 'en',
        translationsDir: transDir,
        format: 'json',
        cache: true,
        fallbackToKey: true,
      },
    }

    expect(getLoadingState('en')).toBe('idle')
    expect(isLoaded('en')).toBe(false)
    expect(isLoading('en')).toBe(false)
    expect(getTranslationSync('en')).toBeUndefined()
    await expect(waitForLocale('en')).rejects.toThrow('is not loading')

    const loadedLocales: string[] = []
    let completed = false
    await preloadTranslations(
      {
        locales: ['en', 'es'],
        parallel: false,
        priority: { es: 10, en: 5 },
        onLocaleLoaded: l => loadedLocales.push(l),
        onComplete: () => { completed = true },
      },
      opts,
    )
    expect(loadedLocales).toEqual(['es', 'en'])
    expect(completed).toBe(true)
    expect(isLoaded('en')).toBe(true)
    expect(getLoadingState('en')).toBe('loaded')
    expect(getTranslationCacheStats().size).toBe(2)

    // Missing locale falls back to defaultLocale
    const fr = await loadTranslation('fr', opts)
    expect(fr.welcome).toBe('Welcome :user')

    // processTranslateDirective handles inline + block forms together without bleeding across calls
    const mixedRendered = await processTranslateDirective(
      `@translate('welcome', {"user": "Ada"}) -- @translate('xss')fallback@endtranslate | @translate('missing.key')Fallback Text@endtranslate`,
      {},
      path.join(tempDir, 't.stx'),
      { ...opts, i18n: { ...opts.i18n!, fallbackToKey: false } },
    )
    expect(mixedRendered).toContain('Welcome Ada -- &lt;b&gt;Bold&lt;/b&gt; | Fallback Text')
  })
})

// =============================================================================
// 7. Formatter (formatter.ts)
// =============================================================================
describe('Formatter Edge Cases (formatter.ts)', () => {
  it('formats empty/whitespace, CRLF, indentation, tabs, expression spacing, attribute sorting, protected tags, and directives', () => {
    expect(formatStxContent('')).toBe('\n')
    expect(formatStxContent('   \t\r\n  ')).toBe('\n')

    const input = '<div z="1" class="box" id="main" a="2">\r\n@if(  a  &&  b )\r\n<p>{{foo}} {!!bar!!}</p>\r\n@elseif(c)\r\n<span>mid</span>\r\n@else\r\n<br>\r\n<pre>  keep   spaces  </pre>\r\n@endif\r\n</div>   '
    const formatted = formatStxContent(input, { sortAttributes: true, indentSize: 2 })
    expect(formatted).not.toContain('\r')
    expect(formatted.endsWith('\n')).toBe(true)
    expect(formatted).toContain('<div id="main" class="box" a="2" z="1">')
    expect(formatted).toContain('@if(a && b)')
    expect(formatted).toContain('@elseif(c)')
    expect(formatted).not.toContain('@else\nif(c)')
    expect(formatted).toContain('{{ foo }}')
    expect(formatted).toContain('{!! bar !!}')
    expect(formatted).toContain('<pre>  keep   spaces  </pre>')

    // useTabs + normalizeWhitespace: false
    const tabbed = formatStxContent('<div>\n<p>{{a}}</p>\n</div>', { useTabs: true, normalizeWhitespace: false })
    expect(tabbed).toContain('\t<p>{{a}}</p>')

    // Empty elements stay together and script bodies are preserved
    const withEmptyAndScript = '<div></div>\n<script>\nconst x = 1\n</script>'
    const fmt2 = formatStxContent(withEmptyAndScript)
    expect(fmt2).toContain('<div></div>')
    expect(fmt2).toContain('const x = 1')

    // sortAttributes skips tags containing directives inside attributes
    const dirAttr = '<div @click="go()" z="1" a="2">x</div>'
    expect(formatStxContent(dirAttr, { sortAttributes: true })).toContain('<div @click="go()" z="1" a="2">')
  })

  it('formats html and stx fenced blocks in markdown while ignoring other languages and empty blocks', () => {
    expect(formatMarkdownContent('   ')).toBe('\n')

    const md = [
      '# Guide',
      '',
      '  ```stx',
      '  <div><span>{{x}}</span></div>',
      '  ```',
      '',
      '```ts',
      'const raw =  1   ',
      '```',
      '',
      '```html',
      '',
      '```',
    ].join('\n')

    const out = formatMarkdownContent(md)
    expect(out).toContain('  ```stx\n  <div>\n    <span>{{ x }}</span>\n  </div>\n  ```')
    // Non-html/stx code fence content untouched (except trailing whitespace trim)
    expect(out).toContain('const raw =  1')
    // Empty html fence kept as-is
    expect(out).toContain('```html\n\n```')
  })
})

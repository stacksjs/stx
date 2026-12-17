import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig } from '../../src/config'
import { processDirectives } from '../../src/process'
import { getCompiledPureTemplate, renderCompiledPureTemplate } from '../../src/pure-template-compiler'
import { configureSafeEvaluator, createSafeFunction, resetSafeEvaluatorConfig, safeEvaluate, safeEvaluateCondition } from '../../src/safe-evaluator'
import { clearComposers, composer } from '../../src/view-composers'

const BENCH_FIXTURES = join(import.meta.dir, '../../../benchmarks/fixtures')

async function renderViaFullPipeline(
  template: string,
  data: Record<string, any>,
  filePath = 'test.stx',
  options = defaultConfig,
): Promise<string> {
  // Forces canAttemptPureFastPath() to return false without altering full-pipeline output
  return processDirectives(
    template,
    { ...data, __stx_preserved_client_expressions: ['__stx_force_full_pipeline_sentinel__'] },
    filePath,
    options,
    new Set(),
  )
}

describe('pure structural template compiler fast path', () => {
  it('matches the full pipeline byte-for-byte on simple and complex benchmark templates', async () => {
    const simpleTpl = readFileSync(join(BENCH_FIXTURES, 'template-simple.stx'), 'utf-8')
    const complexTpl = readFileSync(join(BENCH_FIXTURES, 'template-complex.stx'), 'utf-8')

    expect(getCompiledPureTemplate(simpleTpl)).not.toBeNull()
    expect(getCompiledPureTemplate(complexTpl)).not.toBeNull()

    const simpleData = {
      title: 'Hello World',
      heading: 'Welcome to Benchmarks',
      message: 'This is a simple template rendering test.',
      showFooter: true,
      footer: 'Copyright 2025',
    }
    const fastSimple = await processDirectives(simpleTpl, { ...simpleData }, 'simple.stx', defaultConfig, new Set())
    const fullSimple = await renderViaFullPipeline(simpleTpl, simpleData, 'simple.stx', defaultConfig)
    expect(fastSimple).toBe(fullSimple)

    const complexData = {
      title: 'E-commerce Store',
      description: 'The best online shopping experience',
      heading: 'Featured Products',
      user: { name: 'John Doe', isAdmin: true },
      navItems: [
        { url: '/home', label: 'Home' },
        { url: '/products', label: 'Products' },
      ],
      products: [
        { name: 'Product 1', description: 'Amazing', price: 99.99, originalPrice: 149.99, onSale: true, inStock: true },
        { name: 'Product 2', description: 'Great', price: 49.99, onSale: false, inStock: false },
      ],
      showTestimonials: true,
      testimonials: [{ text: 'Great service!', author: 'Alice' }],
      footer: 'Contact us at info@example.com',
      year: 2025,
      company: 'Example Corp',
    }
    const fastComplex = await processDirectives(complexTpl, { ...complexData }, 'complex.stx', defaultConfig, new Set())
    const fullComplex = await renderViaFullPipeline(complexTpl, complexData, 'complex.stx', defaultConfig)
    expect(fastComplex).toBe(fullComplex)
  })

  it('matches the full pipeline across nested @if/@elseif/@else, @foreach metadata, and loop forms', async () => {
    const tpl = `
      @foreach(groups as gIdx => group)
        <section data-g="{{ gIdx }}" data-first="{{ loop.first }}" data-last="{{ $loop.last }}">
          @if(group.active)
            <h2>{{ group.title }}</h2>
            @foreach(group.items as item, idx)
              <p>{{ idx }}/{{ loop.iteration }}/{{ loop.count }}: {{ item.name }} ({{ item.score }})</p>
            @endforeach
          @elseif(group.archived)
            <p>Archived</p>
          @else
            <p>Inactive</p>
          @endif
        </section>
      @endforeach
    `
    expect(getCompiledPureTemplate(tpl)).not.toBeNull()

    const data = {
      groups: [
        { active: true, archived: false, title: 'A & B', items: [{ name: 'One', score: 10 }, { name: 'Two', score: 0 }] },
        { active: false, archived: true, title: 'Old', items: [] },
        { active: false, archived: false, title: 'Off', items: [] },
      ],
    }

    const fast = await processDirectives(tpl, { ...data }, 'nested.stx', defaultConfig, new Set())
    const full = await renderViaFullPipeline(tpl, data, 'nested.stx', defaultConfig)
    expect(fast).toBe(full)
  })

  it('preserves XSS escaping, SSTI neutralization, URL/attribute safety, and withheld __ conditions', async () => {
    const tpl = `
      <a href="{{ link }}">{{ label }}</a>
      <div data-raw={{ attr }}></div>
      <iframe srcdoc="{{ frame }}"></iframe>
      @if(__secret)
        <span>LEAK</span>
      @else
        <span>SAFE</span>
      @endif
    `
    expect(getCompiledPureTemplate(tpl)).not.toBeNull()

    const data = {
      link: 'javascript:alert(1)',
      label: '<script>x</script> {{ __secret }} @if(true)y@endif',
      attr: 'a onclick=alert(1)',
      frame: '<b>hi</b>',
      __secret: true,
    }

    const fast = await processDirectives(tpl, { ...data }, 'sec.stx', defaultConfig, new Set())
    const full = await renderViaFullPipeline(tpl, data, 'sec.stx', defaultConfig)
    expect(fast).toBe(full)
    expect(fast).toContain('unsafe:javascript:alert(1)')
    expect(fast).toContain('<span>SAFE</span>')
    expect(fast).not.toContain('<span>LEAK</span>')
    expect(fast).not.toContain('<script>')
  })

  it('disqualifies or bails out cleanly for non-pure syntax, non-array iterables, and view composers', async () => {
    // Disqualified at compile time
    expect(getCompiledPureTemplate('<script>const x = 1</script>{{ a }}')).toBeNull()
    expect(getCompiledPureTemplate('<CustomCard>{{ a }}</CustomCard>')).toBeNull()
    expect(getCompiledPureTemplate('<!-- comment -->{{ a }}')).toBeNull()
    expect(getCompiledPureTemplate('<div @if(ok) class="x" @endif></div>')).toBeNull()
    expect(getCompiledPureTemplate('{{ a | uppercase }}')).toBeNull()
    expect(getCompiledPureTemplate('{{ a.constructor }}')).toBeNull()
    expect(getCompiledPureTemplate('{{ $env.STX_PUBLIC_API }}')).toBeNull()
    expect(getCompiledPureTemplate('@include("part")')).toBeNull()

    // Runtime bailout on non-array @foreach (plain object key => value) falls back cleanly
    const objLoop = '@foreach(map as k => v)<span>{{ k }}={{ v }}</span>@endforeach'
    const plan = getCompiledPureTemplate(objLoop)
    expect(plan).not.toBeNull()
    expect(renderCompiledPureTemplate(plan!, { map: { a: 1, b: 2 } })).toBeNull()
    const renderedObj = await processDirectives(objLoop, { map: { a: 1, b: 2 } }, 'obj.stx', defaultConfig, new Set())
    expect(renderedObj).toBe('<span>a=1</span><span>b=2</span>')

    // Registered view composer bypasses fast path and injects data
    try {
      composer('composed', (ctx) => {
        ctx.injected = 'from-composer'
      })
      const composed = await processDirectives('<p>{{ injected }}</p>', {}, 'composed.stx', defaultConfig, new Set())
      expect(composed).toBe('<p>from-composer</p>')
    }
    finally {
      clearComposers()
    }
  })

  it('compiles and matches the full pipeline on safe general expressions (ternaries, arithmetic, logical OR, builtins)', async () => {
    const gridTpl = `
      <section>
        @foreach(products as product)
          <article class="{{ product.featured ? 'featured' : 'standard' }}">
            <h2>{{ product.name.toUpperCase() }}</h2>
            <p>{{ Math.round(product.price * qty + tax) }}</p>
            <span>{{ product.badge || 'regular' }}</span>
          </article>
        @endforeach
        <footer>{{ missingName ? missingName : fallbackLabel }}</footer>
      </section>
    `
    expect(getCompiledPureTemplate(gridTpl)).not.toBeNull()

    const data = {
      products: [
        { name: 'Widget', price: 19.4, featured: true, badge: 'hot' },
        { name: 'Gadget', price: 29.8, featured: false, badge: '' },
      ],
      qty: 2,
      tax: 3.1,
      fallbackLabel: 'Catalog',
    }

    const fast = await processDirectives(gridTpl, { ...data }, 'grid.stx', defaultConfig, new Set())
    const full = await renderViaFullPipeline(gridTpl, data, 'grid.stx', defaultConfig)
    expect(fast).toBe(full)
    expect(fast).toContain('<article class="featured">')
    expect(fast).toContain('<article class="standard">')
    expect(fast).toContain('<h2>WIDGET</h2>')
    expect(fast).toContain('<p>42</p>')
    expect(fast).toContain('<span>regular</span>')
    expect(fast).toContain('<footer>Catalog</footer>')
  })

  it('preserves security escaping and config invalidation for general expressions in pure templates', async () => {
    // XSS & URL safety through ternary outputs
    const xssTpl = `<a href="{{ unsafe ? badUrl : '/safe' }}">{{ unsafe ? badHtml : 'ok' }}</a>`
    expect(getCompiledPureTemplate(xssTpl)).not.toBeNull()
    const xssData = { unsafe: true, badUrl: 'javascript:alert(1)', badHtml: '<script>x</script> {{ unsafe }}' }
    const fast = await processDirectives(xssTpl, { ...xssData }, 'xss.stx', defaultConfig, new Set())
    const full = await renderViaFullPipeline(xssTpl, xssData, 'xss.stx', defaultConfig)
    expect(fast).toBe(full)
    expect(fast).toContain('unsafe:javascript:alert(1)')
    expect(fast).not.toContain('<script>')

    // Unsafe general expressions stay disqualified at compile time
    expect(getCompiledPureTemplate('{{ eval("1+1") }}')).toBeNull()
    expect(getCompiledPureTemplate('{{ process.env.SECRET }}')).toBeNull()
    expect(getCompiledPureTemplate('{{ obj.__proto__ }}')).toBeNull()
    expect(getCompiledPureTemplate('{{ __BUILD_PLACEHOLDER__ }}')).toBeNull()

    // Tightening safe-evaluator config after compile still enforces rejection
    try {
      configureSafeEvaluator({ allowBracketNotation: true })
      const bracketTpl = '<p>{{ item["label"] }}</p>'
      expect(getCompiledPureTemplate(bracketTpl)).not.toBeNull()
      expect(await processDirectives(bracketTpl, { item: { label: 'visible' } }, 'bracket.stx', defaultConfig, new Set())).toBe('<p>visible</p>')

      resetSafeEvaluatorConfig()
      expect(await processDirectives(bracketTpl, { item: { label: 'blocked' } }, 'bracket.stx', defaultConfig, new Set())).toBe('<p></p>')
    }
    finally {
      resetSafeEvaluatorConfig()
    }
  })

  it('preserves safeEvaluate and safeEvaluateCondition semantics across shapes, globals, and filtered keys', () => {
    // Repeated same-shape & changing-shape calls
    expect(safeEvaluate<number>('price * qty + tax', { price: 28, qty: 3, tax: 4 })).toBe(88)
    expect(safeEvaluate<number>('price * qty + tax', { price: 10, qty: 2, tax: 5 })).toBe(25)
    expect(safeEvaluate<number>('price * qty + tax', { tax: 1, qty: 4, price: 5 })).toBe(21)
    expect(safeEvaluate<number>('price * qty + tax', { 'data-id': 9, 'price': 3, 'class': 'x', 'qty': 4, 'tax': 2 })).toBe(14)

    // Wide context (> 4 keys)
    expect(safeEvaluate<number>('a + b + c + d + e + f', { f: 6, e: 5, d: 4, c: 3, b: 2, a: 1 })).toBe(21)
    expect(safeEvaluate<number>('a + b + c + d + e + f', { f: 1, e: 1, d: 1, c: 1, b: 1, a: 1 })).toBe(6)

    // Number.isNaN / Number.isFinite semantics vs JS globals & context overrides
    expect(safeEvaluate<boolean>('isNaN("abc")', {})).toBe(false)
    expect(safeEvaluate<boolean>('isNaN(0 / 0)', {})).toBe(true)
    expect(safeEvaluate<boolean>('isFinite("42")', {})).toBe(false)
    expect(safeEvaluate<boolean>('isFinite(42)', {})).toBe(true)
    expect(safeEvaluate<boolean>('isNaN("abc")', { isNaN: () => true })).toBe(true)
    expect(safeEvaluate<number>('Math.max(a, b)', { a: 3, b: 9 })).toBe(9)
    expect(safeEvaluate<number>('Math.max(a, b)', { a: 3, b: 9, Math: { max: () => 99 } })).toBe(99)

    // Object stays SAFE_OBJECT even when context passes Object
    expect(safeEvaluate<number>('Object.keys(x).length', { x: { a: 1, b: 2 }, Object: { keys: () => ['hacked'] } })).toBe(2)

    // Conditions remain fail-closed on missing identifiers across repeated hits
    for (let i = 0; i < 3; i++) {
      expect(safeEvaluateCondition('!ghost && ok', { ok: true })).toBe(false)
      expect(safeEvaluateCondition('!ghost && ok', { ok: true, ghost: false })).toBe(true)
      expect(safeEvaluateCondition('!isNaN("abc") && ok', { ok: true })).toBe(true)
    }

    // Stateless defaultEvaluator from createSafeFunction isolates missing-identifier retries
    const fn = createSafeFunction('missing ? missing : x + 1', ['x'])
    expect(fn(4)).toBe(5)
    expect(fn(9)).toBe(10)
  })
})

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultConfig } from '../../src/config'
import { processDirectives } from '../../src/process'
import { getCompiledPureTemplate, renderCompiledPureTemplate } from '../../src/pure-template-compiler'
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
})

import { describe, expect, test } from 'bun:test'
import { processDirectives } from '../src/process'
import { eraseClientExpressionTypes, eraseExpressionTypes } from '../src/client-expression-types'

/**
 * The runtime evaluates client expressions from their text, so TypeScript in
 * one passed `stx typecheck` and then failed in the browser (stacksjs/stx#2360).
 */
describe('eraseExpressionTypes', () => {
  test('removes annotations, assertions, non-null marks and type arguments', () => {
    expect(eraseExpressionTypes('row.days.reduce((a: number, b: number) => a + b, 0)')).toBe('row.days.reduce((a, b) => a + b, 0)')
    expect(eraseExpressionTypes('(row as Row).name')).toBe('row.name')
    expect(eraseExpressionTypes('user!.name')).toBe('user.name')
    expect(eraseExpressionTypes('pick<Row>(rows())')).toBe('pick(rows())')
    expect(eraseExpressionTypes('open = (event.target as HTMLInputElement).checked; save()', true)).toBe('open = event.target.checked;\n  save()')
    expect(eraseExpressionTypes('(e: MouseEvent) => pick(e)', true)).toBe('(e) => pick(e)')
  })

  test('keeps every byte of what the browser already understands', () => {
    for (const code of ['a ? b : c', '{ active: on(), \'is-wide\': wide }', '!open()', 'a !== b', 'a < b', 'a && b > (c)', '`${a}: ${b}`', 'x.as', '{ a:1 , b : [ 2 ] }', '\'as it is\''])
      expect(eraseExpressionTypes(code)).toBe(code)
    expect(eraseExpressionTypes('open = !open;  save( )', true)).toBe('open = !open;  save( )')
  })

  test('leaves what is neither language to the runtime, as written', () => {
    for (const code of ['price | currency:\'EUR\'', 'row in', 'a: b: c'])
      expect(eraseExpressionTypes(code)).toBe(code)
  })
})

describe('eraseClientExpressionTypes', () => {
  test('text, loops, bindings and events, with the right escaping', () => {
    expect(eraseClientExpressionTypes('<b>{{ rows().filter((r: Row) =&gt; r.n &lt; 3 && r.k === "a").length }}</b>'))
      .toBe('<b>{{ rows().filter((r) => r.n &lt; 3 &amp;&amp; r.k === "a").length }}</b>')
    expect(eraseClientExpressionTypes('<li :for="row in rows().filter((r: Row) => r.kind === \'paid\')" :class="{ on: (row as Row).on }" @click="pick(row!)">x</li>'))
      .toBe('<li :for="row in rows().filter((r) => r.kind === &quot;paid&quot;)" :class="{ on: row.on }" @click="pick(row)">x</li>')
    expect(eraseClientExpressionTypes('<a title="{{ names.map((n: string) => n + \'!\').join() }}">y</a>'))
      .toBe('<a title="{{ names.map((n) => n + &quot;!&quot;).join() }}">y</a>')
  })

  test('never touches scripts, styles, plain attributes or a Blade loop', () => {
    const html = '<style>a:hover { color: red }</style><script>const a = (b: number) => b; "{{ c as D }}"</script><p style="color: red" data-x="a as b">{{ a ? b : c }}</p><li :for="rows as row">z</li>'
    expect(eraseClientExpressionTypes(html)).toBe(html)
  })
})

describe('a rendered page', () => {
  test('carries client expressions as JavaScript, and server ones as their value', async () => {
    const page = `<script server>
const title: string = 'Plans'
</script>
<script client>
interface Row { name: string, days: number[] }
const rows = state<Row[]>([{ name: 'Pro', days: [1, 2] }])
</script>
<html><head></head><body><h1>{{ title }}</h1>
<div :for="row in rows().filter((r: Row) => r.days.length > 0)">{{ row.days.reduce((a: number, b: number) => a + b, 0) }}</div>
</body></html>`
    const html = await processDirectives(page, {}, '/tmp/plans.stx', { componentsDir: '/tmp', partialsDir: '/tmp' } as never, new Set())
    expect(html).toContain('<h1>Plans</h1>')
    expect(html).toContain(':for="row in rows().filter((r) => r.days.length > 0)"')
    expect(html).toContain('row.days.reduce((a, b) => a + b, 0)')
    expect(html).not.toContain('a: number')
  })
})

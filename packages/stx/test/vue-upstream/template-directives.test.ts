// Upstream: vuejs/core@009507782
// Applicable template & SFC directive assertions from:
//   - packages/compiler-core/__tests__/transforms/vIf.spec.ts
//   - packages/compiler-core/__tests__/transforms/vFor.spec.ts
//   - packages/compiler-dom/__tests__/transforms/vHtml.spec.ts
//   - packages/compiler-dom/__tests__/transforms/vText.spec.ts
//   - packages/compiler-dom/__tests__/transforms/vShow.spec.ts
//   - packages/server-renderer/__tests__/ssrDirectives.spec.ts
import { describe, expect, test } from 'bun:test'
import { processDirectives } from '../../src/process'
import { defaultConfig } from '../../src/config'

async function renderVueTemplate(template: string, context: Record<string, any> = {}): Promise<string> {
  const out = await processDirectives(template, context, '/tmp/vue-upstream-test.stx', defaultConfig, new Set())
  return out.trim()
}

describe('Vue template directives (v-if / v-else-if / v-else)', () => {
  test('basic v-if truthy and falsy', async () => {
    expect(await renderVueTemplate('<div v-if="ok">yes</div>', { ok: true })).toBe('<div>yes</div>')
    expect(await renderVueTemplate('<div v-if="ok">yes</div>', { ok: false })).toBe('')
  })

  test('v-if / v-else', async () => {
    const tpl = '<div v-if="ok">yes</div><p v-else>no</p>'
    expect(await renderVueTemplate(tpl, { ok: true })).toBe('<div>yes</div>')
    expect(await renderVueTemplate(tpl, { ok: false })).toBe('<p>no</p>')
  })

  test('v-if / v-else-if / v-else', async () => {
    const tpl = '<div v-if="a">A</div><p v-else-if="b">B</p><span v-else>C</span>'
    expect(await renderVueTemplate(tpl, { a: true, b: true })).toBe('<div>A</div>')
    expect(await renderVueTemplate(tpl, { a: false, b: true })).toBe('<p>B</p>')
    expect(await renderVueTemplate(tpl, { a: false, b: false })).toBe('<span>C</span>')
  })

  test('comments between v-if and v-else-if / v-else branches', async () => {
    const tpl = '<div v-if="a">A</div><!-- comment --><p v-else-if="b">B</p><!-- another --><span v-else>C</span>'
    expect(await renderVueTemplate(tpl, { a: false, b: true })).toBe('<p>B</p>')
    expect(await renderVueTemplate(tpl, { a: false, b: false })).toBe('<span>C</span>')
  })

  test('nested v-if inside v-if / v-else', async () => {
    const tpl = '<div v-if="outer"><span v-if="inner">both</span><span v-else>outer-only</span></div><div v-else>neither</div>'
    expect((await renderVueTemplate(tpl, { outer: true, inner: true })).replace(/\s+/g, '')).toBe('<div><span>both</span></div>')
    expect((await renderVueTemplate(tpl, { outer: true, inner: false })).replace(/\s+/g, '')).toBe('<div><span>outer-only</span></div>')
    expect((await renderVueTemplate(tpl, { outer: false, inner: true })).replace(/\s+/g, '')).toBe('<div>neither</div>')
  })

  test('<template v-if> unwraps wrapper tag', async () => {
    const tpl = '<template v-if="ok"><span>a</span><span>b</span></template><template v-else><em>off</em></template>'
    expect(await renderVueTemplate(tpl, { ok: true })).toBe('<span>a</span><span>b</span>')
    expect(await renderVueTemplate(tpl, { ok: false })).toBe('<em>off</em>')
  })
})

describe('Vue template directives (v-for)', () => {
  test('basic v-for with array', async () => {
    const html = await renderVueTemplate('<li v-for="item in items">{{ item }}</li>', { items: ['a', 'b', 'c'] })
    expect(html.replace(/\s+/g, '')).toBe('<li>a</li><li>b</li><li>c</li>')
  })

  test('v-for with (item, index) tuple', async () => {
    const html = await renderVueTemplate('<li v-for="(item, idx) in items">{{ idx }}:{{ item }}</li>', { items: ['x', 'y'] })
    expect(html.replace(/\s+/g, '')).toBe('<li>0:x</li><li>1:y</li>')
  })

  test('v-for with single parenthesized (item) in items', async () => {
    const html = await renderVueTemplate('<span v-for="(item) in items">{{ item }}</span>', { items: ['p', 'q'] })
    expect(html.replace(/\s+/g, '')).toBe('<span>p</span><span>q</span>')
  })

  test('v-for with unbracketed item, index in items', async () => {
    const html = await renderVueTemplate('<span v-for="item, i in items">{{ i }}-{{ item }}</span>', { items: ['m', 'n'] })
    expect(html.replace(/\s+/g, '')).toBe('<span>0-m</span><span>1-n</span>')
  })

  test('v-for with numeric range (1-based)', async () => {
    const html = await renderVueTemplate('<span v-for="n in 4">{{ n }}</span>', {})
    expect(html.replace(/\s+/g, '')).toBe('<span>1</span><span>2</span><span>3</span><span>4</span>')
  })

  test('<template v-for> unwraps wrapper tag', async () => {
    const html = await renderVueTemplate('<template v-for="n in items"><b>{{ n }}</b></template>', { items: [1, 2] })
    expect(html.replace(/\s+/g, '')).toBe('<b>1</b><b>2</b>')
  })
})

describe('Vue template directives (v-html, v-text, v-show, v-bind, v-on, SFC)', () => {
  test('v-html renders raw HTML (including self-closing non-void tag)', async () => {
    expect(await renderVueTemplate('<div v-html="raw"></div>', { raw: '<strong>hi</strong>' })).toBe('<div><strong>hi</strong></div>')
    expect(await renderVueTemplate('<span v-html="raw" />', { raw: '<em>ok</em>' })).toBe('<span><em>ok</em></span>')
  })

  test('v-text escapes HTML content', async () => {
    const html = await renderVueTemplate('<p v-text="msg"></p>', { msg: '<script>1</script>' })
    expect(html).toContain('&lt;script&gt;1&lt;/script&gt;')
    expect(html).not.toContain('<script>')
  })

  test('v-show compiles to client-side @show directive', async () => {
    const out = await renderVueTemplate('<div v-show="visible">hi</div>', { visible: true })
    expect(out).toContain('@show="visible"')
    expect(out).toContain('>hi</div>')
  })

  test('v-bind shorthand :attr and single-quoted directives', async () => {
    const html = await renderVueTemplate(`<a :href="url" v-if='ok'>go</a>`, { url: '/docs', ok: true })
    expect(html).toContain('href="/docs"')
    expect(html).toContain('>go</a>')
  })

  test('v-on shorthand @click preserves event handler attribute for client runtime', async () => {
    const html = await renderVueTemplate('<button @click="count++">Inc</button>', { count: 0 })
    expect(html).toContain('<button')
    expect(html).toContain('Inc</button>')
  })
})

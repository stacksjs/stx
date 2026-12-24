/**
 * A `{{ }}` written inside a string in a script is filled with the value's
 * TEXT, escaped for that string; one written in code is filled with a
 * JavaScript literal, as before.
 *
 * Filling both with the literal put a quoted value inside quotes. Heatmap's
 * `document.getElementById('{{ id }}')` became `getElementById('"stx_heatmap_1"')`
 * and looked up an element that does not exist, so no heatmap ever drew; once
 * the script was transpiled (which writes `'` as `"`) it became
 * `getElementById(""stx_heatmap_1"")`, a SyntaxError.
 */
import { describe, expect, it } from 'bun:test'
import path from 'node:path'
import { interpolateScriptExpressions, scriptStringContextAt } from '../src/expressions'
import { LIFTED_SCRIPT_VALUES } from '../src/script-emit'
import { processDirectives } from '../src/process'

const fill = (body: string, context: Record<string, unknown>) => interpolateScriptExpressions(body, context, 'test.stx')

/** What the code evaluates `expression` to, run as the browser would. */
function run(code: string, expression: string): unknown {
  // eslint-disable-next-line no-new-func
  return new Function(`${code}\nreturn (${expression})`)()
}

describe('script string context', () => {
  const at = (source: string) => scriptStringContextAt(source, source.indexOf('{{ v }}'))

  it('tells code from each kind of string', () => {
    expect(at('const a = {{ v }}')).toBeNull()
    expect(at(`f('{{ v }}')`)).toBe('\'')
    expect(at('f("{{ v }}")')).toBe('"')
    expect(at('f(`x {{ v }}`)')).toBe('`')
  })

  it('reads `${}` in a template literal as code, to its matching brace', () => {
    expect(at('`${ {{ v }} }`')).toBeNull()
    expect(at('`${ { a: 1 }.a } {{ v }}`')).toBe('`')
    expect(at('`${ "}" } {{ v }}`')).toBe('`')
    expect(at('`a ${ `b ${c}` } {{ v }}`')).toBe('`')
  })

  it('is not fooled by quotes in comments, regular expressions, escapes or other mustaches', () => {
    expect(at(`// it's here\nconst a = {{ v }}`)).toBeNull()
    expect(at(`/* don't */ const a = {{ v }}`)).toBeNull()
    expect(at(`const re = /'/; const a = {{ v }}`)).toBeNull()
    expect(at(`const re = /["']/g; const a = '{{ v }}'`)).toBe('\'')
    expect(at(`const half = 1 / 2; const a = '{{ v }}'`)).toBe('\'')
    expect(at(`const s = 'it\\'s'; const a = {{ v }}`)).toBeNull()
    expect(at(`const t = {{ flag ? 'a' : 'b' }}; const a = {{ v }}`)).toBeNull()
    expect(at(`const t = '{{ flag ? 'a' : 'b' }}'; const a = '{{ v }}'`)).toBe('\'')
    expect(at(`const chip = '{{' + name + '}}'; const a = {{ v }}`)).toBeNull()
  })
})

describe('a mustache inside a string in a script', () => {
  it('writes the text between the quotes the author wrote', () => {
    const out = fill(`const el = document.getElementById('{{ id }}')\nconst b = "{{ id }}"\nconst c = \`#{{ id }}\``, { id: 'stx_heatmap_1' })
    expect(out).toContain(`getElementById('stx_heatmap_1')`)
    expect(out).toContain(`const b = "stx_heatmap_1"`)
    expect(out).toContain('const c = `#stx_heatmap_1`')
  })

  it('keeps the rest of the string, and numbers, booleans, null and objects as text', () => {
    const out = fill(`const url = '/items/{{ id }}/edit'\nconst flag = '{{ on }}'\nconst none = '{{ nothing }}'\nconst json = '{{ data }}'`, { id: 7, on: true, nothing: null, data: { a: [1, 2] } })
    expect(run(out, 'url')).toBe('/items/7/edit')
    expect(run(out, 'flag')).toBe('true')
    expect(run(out, 'none')).toBe('')
    expect(JSON.parse(run(out, 'json') as string)).toEqual({ a: [1, 2] })
  })

  it('escapes what would end the string, the script or a template, and reads back exactly', () => {
    const nasty = `it's "quoted" \`ticked\` \${not} a\\b\nline</script><b>@{{ x }}{!! y !!} `
    for (const [open, close] of [['\'', '\''], ['"', '"'], ['`', '`']]) {
      const out = fill(`const v = ${open}{{ value }}${close}`, { value: nasty })
      expect(out).not.toContain('</script>')
      expect(out).not.toContain('{{ x }}')
      expect(out).not.toContain('{!!')
      expect(run(out, 'v')).toBe(nasty)
    }
  })

  it('still writes a JavaScript literal in code', () => {
    const out = fill(`const id = {{ id }}\nconst n = {{ n }}\nconst list = {{ list }}`, { id: 'abc', n: 3, list: ['a', 'b'] })
    expect(out).toContain('const id = "abc"')
    expect(run(out, 'n')).toBe(3)
    expect(run(out, 'list')).toEqual(['a', 'b'])
  })

  it('leaves braces the author wrote as string text alone', () => {
    const out = fill(`const chip = name => '{{' + name + '}}'\nconst id = '{{ id }}'`, { id: 'x', name: 'n' })
    expect(out).toContain(`'{{' + name + '}}'`)
    expect(run(out, 'id')).toBe('x')
  })

  it('reads a lifted value through `${}` in a template literal, so instances share the script', () => {
    const lifted: unknown[] = []
    const out = interpolateScriptExpressions('const sel = `#{{ id }} .row`\nconst n = {{ n }}', { id: 'a"b', n: 2 }, 'test.stx', lifted)
    expect(out).toBe(`const sel = \`#\${${LIFTED_SCRIPT_VALUES}[0]} .row\`\nconst n = ${LIFTED_SCRIPT_VALUES}[1]`)
    expect(lifted).toEqual(['a"b', 2])
  })

  it('writes a lifted value into a quoted string, the one form valid everywhere a string is', () => {
    const lifted: unknown[] = []
    const out = interpolateScriptExpressions(`import x from '{{ path }}'\nconst o = { '{{ key }}': 1 }`, { path: './a.js', key: 'k' }, 'test.stx', lifted)
    expect(out).toBe(`import x from './a.js'\nconst o = { 'k': 1 }`)
    expect(lifted).toEqual([])
  })
})

describe('a component\'s client script that names its own element', () => {
  it('finds the element it rendered, after transpiling', async () => {
    const dir = path.join(import.meta.dir, 'fixtures', 'script-string-interpolation')
    const html = await processDirectives(
      `<script server>\nconst id = 'widget_1'\n</script>\n<div id="{{ id }}"></div>\n<script client>\nconst el: string = '{{ id }}'\nwindow.__found = el\n</script>`,
      {},
      path.join(dir, 'page.stx'),
      { root: dir, buildMode: 'serve', cache: false } as never,
      new Set<string>(),
    )
    expect(html).toContain('id="widget_1"')
    const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]!).find(body => body.includes('__found'))!
    const scope: { __found?: string } = {}
    // eslint-disable-next-line no-new-func
    new Function('window', script)(scope)
    expect(scope.__found).toBe('widget_1')
  })
})

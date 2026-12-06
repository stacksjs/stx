import { describe, expect, it } from 'bun:test'
import { interpolateScriptExpressions } from '../src/expressions'
import { transpileTypeScript } from '../src/utils'

/**
 * A `{{ }}` in a TypeScript client script is protected from the transpiler and
 * filled in afterwards. The stand-in was a string literal, and a string is a
 * constant: `{{ flag }} ? null : ''` was folded to `null` and
 * `{{ theme }} === 'light'` to `false` before the server's value existed, so
 * every instance behaved as if the flag were set and the theme never matched.
 */
function compile(source: string, context: Record<string, unknown>): string {
  return interpolateScriptExpressions(transpileTypeScript(source), context)
}

describe('server values in a transpiled client script', () => {
  it('keeps a condition on a server value until the value is known', () => {
    const source = `let drawn = {{ renderedOnServer }} ? null : ''\nconsole.log(drawn)`
    expect(compile(source, { renderedOnServer: false })).toContain('let drawn = false ? null : "";')
    expect(compile(source, { renderedOnServer: true })).toContain('let drawn = true ? null : "";')
  })

  it('keeps a comparison with a server value', () => {
    const source = `const attr = {{ theme }} === 'light' || {{ theme }} === 'dark' ? ' data-theme' : ''\nconsole.log(attr)`
    const out = compile(source, { theme: 'dark' })
    expect(out).toContain('"dark" === "light" || "dark" === "dark"')
  })

  it('leaves a mustache the author wrote inside a string as text', () => {
    const source = `const template = '{{' + name + '}}'\nconst inside = "a {{ b }} c"\nconsole.log(template, inside)`
    const out = transpileTypeScript(source)
    expect(out).toContain('"{{" + name + "}}"')
    expect(out).toContain('"a {{ b }} c"')
  })

  it('reads a template literal\'s text as text and its ${ } as code', () => {
    const out = transpileTypeScript('const label = `n=${ {{ count }} > 1 ? 2 : 1 } {{ literal }}`\nconsole.log(label)')
    // The condition is not folded, and the text keeps its braces untouched.
    expect(out).toContain('{{ count }} > 1 ? 2 : 1')
    expect(out).toContain(' {{ literal }}`')
  })

  it('restores every one of many mustaches, raw and triple-brace included', () => {
    const names = Array.from({ length: 12 }, (_, i) => `v${i}`)
    const source = `${names.map(n => `const ${n} = {{ ${n} }}`).join('\n')}\nconst raw = {!! rawValue !!}\nconst triple = {{{ tripleValue }}}\nconsole.log(${names.join(', ')}, raw, triple)`
    const out = transpileTypeScript(source)
    for (const name of names)
      expect(out).toContain(`const ${name} = {{ ${name} }};`)
    expect(out).toContain('const raw = {!! rawValue !!};')
    expect(out).toContain('const triple = {{{ tripleValue }}};')
    expect(out).not.toContain('__STX_EXPR_')
  })
})

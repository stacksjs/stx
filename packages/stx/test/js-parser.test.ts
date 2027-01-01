import { describe, expect, it } from 'bun:test'
import * as acorn from 'acorn'
import { parse, parseExpressionAt } from '../src/js-parser'

describe('JavaScript parser', () => {
  it('parses as acorn does', () => {
    const source = 'const total = items.map(({ price }) => price ** 2)'
    expect(parse(source, { ecmaVersion: 'latest' })).toEqual(acorn.parse(source, { ecmaVersion: 'latest' }))
    expect(parseExpressionAt(source, 14, { ecmaVersion: 'latest' })).toEqual(acorn.parseExpressionAt(source, 14, { ecmaVersion: 'latest' }))
    expect(() => parse('const = 1', { ecmaVersion: 'latest' })).toThrow(SyntaxError)
  })

  it('loads the parser with the first parse, not with stx', async () => {
    const script = `
      const isLoaded = () => Object.keys(require.cache).some(file => /\\/(acorn|eslint-scope)\\//.test(file))
      const { deferScripts } = await import(${JSON.stringify(new URL('../src/build-defer-scripts.ts', import.meta.url).href)})
      const { compileCspExpressionPartsCached } = await import(${JSON.stringify(new URL('../src/csp-expression.ts', import.meta.url).href)})
      await import(${JSON.stringify(new URL('../src/csp-precompile.ts', import.meta.url).href)})
      await import(${JSON.stringify(new URL('../src/legacy-js-target.ts', import.meta.url).href)})
      const before = isLoaded()
      compileCspExpressionPartsCached('a + b', false)
      console.log(before, typeof deferScripts, isLoaded())
    `
    const run = Bun.spawn([process.execPath, '-e', script], { cwd: import.meta.dir, stdout: 'pipe', stderr: 'pipe' })
    expect((await new Response(run.stdout).text()).trim()).toBe('false function true')
  })
})

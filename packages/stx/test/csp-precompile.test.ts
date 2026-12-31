import { expect, it } from 'bun:test'
import { precompileCspBindings, requestBindingsTag } from '../src/csp-precompile'
import { processDirectives } from '../src/process'
const config = {enabled:true,precompile:true,useHashes:true,addMetaTag:true,directives:{'script-src':["'self'"]}}

it('collects binding aliases and memo dependencies but leaves escaped literals and transition classes inert', () => {
  const html = precompileCspBindings('<b @bind:title="value + 1" data-stx-memo="[value]" x-transition:enter="transition duration-200" title="{{ not valid JS }}">{<!--stx-literal-->{not valid JS}}</b>')
  expect(html).toContain('.expressions["return (value + 1)"]')
  expect(html).toContain('.expressions["return [value]"]')
  expect(html).not.toContain('.expressions["return not valid JS"]')
})

it('matches browser decoding for named references, encoded delimiters and legacy attribute decoding', () => {
  const html = precompileCspBindings(`<b x-text="'&copy;'" :title="'A &amp;amp; B'">&#123;&#123; count &#125;&#125;</b>`)
  expect(html).toContain('.expressions["return (\'©\')"]')
  expect(html).toContain('.expressions["return (\'A & B\')"]')
  expect(html).toContain('.expressions["return count"]')
})

it('preserves JavaScript escapes from browser-parsed attributes', () => {
  const expression = String.raw`'Postline\'s path is C:\\posts'`
  const html = precompileCspBindings(`<span :text="${expression}"></span>`)
  expect(html).toContain(`.expressions[${JSON.stringify(`return (${expression})`)}]`)
})

it('emits one factory for both spellings of a compiled read', () => {
  const html = precompileCspBindings('<p :text="formatTitle(post.title)"></p>')
  expect(html).toContain('.expressions["return (formatTitle(post.title))"]=__stxCspRegistry__.expressions["return formatTitle(post.title)"]=')
  expect(html.match(/\["formatTitle"\]:\{/g)).toHaveLength(1)
  expect(precompileCspBindings(html)).toBe(html)
})

it('shares global accessors across different bindings and retains write access', () => {
  const html = precompileCspBindings('<b x-text="fixtureGlobal + 1"></b><b x-text="typeof fixtureGlobal"></b><button @click="fixtureGlobal += 2"></button>')
  expect(html.match(/\["fixtureGlobal"\]:\{/g)).toHaveLength(1)

  const code = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]
  const window: Record<string, any> = {}
  const inspectRegistry = new Function('window', `let fixtureGlobal = 3; ${code}; return () => fixtureGlobal`)
  const readGlobal: () => number = inspectRegistry(window)
  const expressions = window.__STX_CSP__.expressions
  const accessor = expressions['return fixtureGlobal + 1'].globals.fixtureGlobal
  expect(accessor.get()).toBe(3)
  expect(expressions['return typeof fixtureGlobal'].globals.fixtureGlobal.type()).toBe('number')
  expressions['fixtureGlobal += 2'].globals.fixtureGlobal.set(5)
  expect(readGlobal()).toBe(5)
})

it('registers only callable setup factories and addresses them without repeating their source', () => {
  const page = '<script data-stx-scoped>window.pageSetup()</script>'
  const eager = '<div data-stx-scope="eager"></div><script data-stx-scoped data-stx-owner="eager">window.eagerSetup()</script>'
  const owned = '<div :if="shown"><div data-stx-scope="child"></div><script data-stx-scoped data-stx-owner="child">window.childSetup()</script></div>'
  const lazy = '<script type="stx/island" data-stx-island="later">window.lazySetup()</script>'
  const html = precompileCspBindings(page + eager + owned + lazy)
  const keys = [...html.matchAll(/data-stx-csp-setup="([a-f0-9]{64})"/g)].map(match => match[1])

  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(2)
  for (const key of keys) expect(html).toContain(`.setups["${key}"]=function()`)
  expect(html.match(/window\.pageSetup\(\)/g)).toHaveLength(1)
  expect(html.match(/window\.eagerSetup\(\)/g)).toHaveLength(1)
  expect(html.match(/window\.childSetup\(\)/g)).toHaveLength(2)
  expect(html.match(/window\.lazySetup\(\)/g)).toHaveLength(2)
  expect(precompileCspBindings(html)).toBe(html)
})

  it('compiles HTML entities and scoped-slot destructuring, without scanning script strings or comments as markup', () => {
    const html = precompileCspBindings(`<head><script>const prose='<p x-text="not valid syntax">{{ prose }}</p>'</script></head><b x-text="n &#x2b; 1"></b><!--{{ invalid syntax }}--><div data-stx-slot-scope='{"binding":"{row}","names":["row"]}'></div>`)
    expect(html).toContain('.expressions["return n + 1"]')
    expect(html).toContain('const {row} = __stx_slot_value; return {row};')
    expect(html).not.toContain('.expressions["return prose"]')
    expect(precompileCspBindings(html)).toBe(html)
  })
  it('fails rendering for invalid bindings instead of returning a production error page', async () => {
    await expect(processDirectives('<div x-text="value +"></div>', {}, '/tmp/csp-invalid.stx', { csp: config, debug: false, cache: false } as any, new Set())).rejects.toThrow('CSP precompilation failed')
  })

  it('wires window.__STX_CSP__.run onto late-created registries from window.__STX_CSP_RUN__ (#2237)', () => {
    const html = precompileCspBindings('<div x-data="{ open: true }" x-text="open"></div>', false, false, false, false)
    const code = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)![1]
    const calls: string[] = []
    const fakeWindow: Record<string, any> = {
      __STX_CSP_RUN__(key: string) {
        calls.push(key)
        return { open: true }
      },
    }
    new Function('window', code)(fakeWindow)
    expect(typeof fakeWindow.__STX_CSP__.run).toBe('function')
    expect(fakeWindow.__STX_CSP__.strict).toBeUndefined()
    expect(fakeWindow.__STX_CSP__.run('return ({ open: true })', {}, [], null)).toEqual({ open: true })
    expect(calls).toEqual(['return ({ open: true })'])
  })

  it('does not stamp data-stx-csp-script onto non-executable JSON data scripts', () => {
    const html = precompileCspBindings('<script type="application/json">{"frames":[1,2]}</script><script type="application/ld+json">{"@type":"Thing"}</script><script>window.boot()</script>', false, false, false, false)
    expect(html).toContain('<script type="application/json">{"frames":[1,2]}</script>')
    expect(html).toContain('<script type="application/ld+json">{"@type":"Thing"}</script>')
    expect(html).toContain('<script data-stx-csp-script>window.boot()</script>')
  })

it('registers the attributes of a list as if each row were compiled by itself', () => {
  const row = (n: number): string[] => [
    `:for="(reply, at) in replies(${n}, 'of ${n}')"`,
    `@click="open(${n}, picked[${n}], -${n}, ${n}.5, 0x${n}, a${n})"`,
    `x-model="drafts[${n}]"`,
    `:title="\`turn ${n} \${total(${n})}\` + '&#3${n};'"`,
  ]
  const entries = (tag: string): string[] => Array.from(tag.matchAll(/\.expressions\["((?:[^"\\]|\\.)*)"\]/g), ([, key]) => key!)
  const together = requestBindingsTag([1, 2, 7].flatMap(row), false)
  const apart = [1, 2, 7].flatMap(n => row(n).flatMap(attribute => entries(requestBindingsTag([attribute], false))))
  expect(entries(together).sort()).toEqual([...new Set(apart)].sort())
  expect(together).toContain('open(7, picked[7], -7, 7.5, 0x7, a7)')
  for (const n of [1, 2, 7]) expect(together).toContain(`"replies"])(${n}, 'of ${n}')`)
  expect(together).not.toMatch(/7330000\d/)
})

it('compiles an expression once for rows that differ in a quoted id', async () => {
  const { compileCspExpressionParts } = await import('../src/csp-expression')
  const row = (id: string): string[] => [
    `:data-state="toolResult(4, '${id}', 'running')"`,
    `:title="results[&quot;${id}&quot;] + \`'${id}'\`"`,
    `:class='{ "${id}": open("${id}"), "w-12": 1 }'`,
    // Code between the attribute's own quotes, and a sum of two strings.
    `:hidden="row12345678"`,
    `:alt="'a'-row12345678-'b'"`,
  ]
  const ids = ['toolu_01A7bQ', 'call-9f3e-22', '12345678', 'c1-2']
  const registered = requestBindingsTag(ids.flatMap(row), false)
  const bodies = (id: string): string[] => [
    `return (toolResult(4, '${id}', 'running'))`,
    `return (results["${id}"] + \`'${id}'\`)`,
    `return ({ "${id}": open("${id}"), "w-12": 1 })`,
    'return (row12345678)',
    'return (\'a\'-row12345678-\'b\')',
  ]
  for (const id of ids) {
    for (const body of bodies(id)) {
      expect(registered).toContain(`.expressions[${JSON.stringify(body)}]`)
      expect(registered).toContain(compileCspExpressionParts(body).run)
    }
  }
  expect(registered).not.toMatch(/7330000\d/)
})

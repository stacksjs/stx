/**
 * The single extractor behind `stx typecheck` and the editor plugin
 * (stacksjs/stx#1852 asks 4 and 5).
 *
 * Everything here was measured against the repo's own 173-file `.stx` corpus
 * before being shipped, because a template checker that invents errors is worse
 * than no template checker at all — a CI gate people mute is a CI gate that
 * catches nothing. The first run produced 400 diagnostics across 2072
 * expressions and every one was a false positive; each case below is a rule
 * that measurement forced.
 *
 * The final corpus run: 2072 expressions, 1 diagnostic, and that one is a real
 * bug (`examples/components/buddy/terminal.stx` has an unterminated string
 * inside `{{ }}`, which renders empty).
 */
import { describe, expect, it } from 'bun:test'
import { BROWSER_CORE_IMPORTS } from '../../src/client-script'
import { STX_RUNTIME_GLOBALS } from '../../src/runtime-globals'
import { collectSlotScopes } from '../../src/slot-scopes'
import {
  buildVirtualTypeScript,
  collectBlockDeclarations,
  guardChainAt,
  collectTemplateBindings,
  crossScopeCollisions,
  extractScriptBlocks,
  extractTemplateExpressions,
  lineStarts,
  maskNonTemplateRegions,
  offsetToPosition,
  positionToOffset,
  resolvePosition,
  stripFilterChain,
} from '../../src/stx-virtual-ts'

describe('slot scope source ranges', () => {
  it('tracks nested templates and ignores quoted tags and raw regions', () => {
    const source = `<!-- <template #fake="bad"> -->
<script>const example = '<template #fake="bad">'</script>
<style>.example::after { content: '<template #fake="bad">' }</style>
<template title=" #fake='bad'" #outer="{ row }">
  <template :if="row.active"><p>{{ row.name }}</p></template>
  <Widget><template v-slot:inner='props'>{{ props.name }} {{ row.name }}</template></Widget>
</template>
<p>{{ row }}</p>`
    const scopes = collectSlotScopes(source)
    expect(scopes.map(scope => scope.binding)).toEqual(['{ row }', 'props'])
    expect(source.slice(scopes[1].start, scopes[1].end)).toBe('{{ props.name }} {{ row.name }}')
    expect(scopes[0].end).toBe(source.lastIndexOf('</template>'))
    expect(scopes.every(scope => scope.end < source.lastIndexOf('{{ row }}'))).toBe(true)
  })
})

describe('what counts as an expression', () => {
  it('skips {{-- template comments --}}', () => {
    // The single biggest source of noise: 305 of the first run's 400
    // diagnostics were Blade-style comments parsed as TypeScript.
    const source = '{{-- Page Header --}}\n<p>{{ title }}</p>'

    expect(extractTemplateExpressions(source).map(e => e.code)).toEqual(['title'])
  })

  it('skips an escaped interpolation', () => {
    expect(extractTemplateExpressions('@{{ notAnExpression }}')).toEqual([])
  })

  it('ignores anything inside a script, a style or an HTML comment', () => {
    const source = [
      '<script client>const a = "{{ nope }}"</script>',
      '<style>.x { content: "{{ nope }}" }</style>',
      '<!-- {{ nope }} -->',
      '<p>{{ yes }}</p>',
    ].join('\n')

    expect(extractTemplateExpressions(source).map(e => e.code)).toEqual(['yes'])
  })

  it('masks without moving anything', () => {
    // Offsets have to survive masking or every position after a script block
    // would be wrong.
    const source = '<script>const a = 1</script>\n<p>{{ x }}</p>'
    const masked = maskNonTemplateRegions(source)

    expect(masked.length).toBe(source.length)
    expect(masked.split('\n').length).toBe(source.split('\n').length)
  })

  it('preserves UTF-16 positions and newlines across overlapping mask regions', () => {
    const regions = '<!-- <script>😀 {{ hidden }} -->\r\n{{ stillHidden }}</script>'
      + '@verbatim<style>é {{ alsoHidden }}</style>\n@endverbatim'
    const live = '\r\n<p>{{ visible }}</p>'
    const source = regions + live
    const masked = maskNonTemplateRegions(source)

    expect(masked).toBe(regions.replace(/[^\n]/g, ' ') + live)
    expect(extractTemplateExpressions(source)).toEqual([
      { code: 'visible', kind: 'interpolation', offset: source.indexOf('visible'), line: 4, column: 7 },
    ])
  })

  it('reads a directive value as an expression', () => {
    const found = extractTemplateExpressions('<div :if="open" @click="go()" x-text="name"></div>')

    expect(found.map(e => [e.attribute, e.code])).toEqual([
      [':if', 'open'],
      ['@click', 'go()'],
      ['x-text', 'name'],
    ])
  })

  it('takes only the iterable half of a :for', () => {
    // `item` is a binding, not something to resolve.
    const found = extractTemplateExpressions('<li :for="(item, i) in rows" :key="item.id"></li>')

    expect(found.map(e => e.code)).toEqual(['rows'])
  })

  it('skips every phase of x-transition, not just the bare name', () => {
    // The values are CSS class lists, so none of these is TypeScript. The
    // exclusion list held the bare `x-transition`, but the attribute is only
    // ever written with a phase, so it never matched and each one was parsed
    // as an expression: `ease-out duration-300` reported TS1005.
    const found = extractTemplateExpressions(
      `<div
         x-transition:enter="ease-out duration-300"
         x-transition:enter-start="opacity-0"
         x-transition:enter-end="opacity-100"
         x-transition:leave="ease-in duration-200"
         x-transition:leave-start="opacity-100"
         x-transition:leave-end="opacity-0"
       ></div>`,
    )

    expect(found).toEqual([])
  })

  it('does not let the colon rule swallow a sigil directive', () => {
    // `:key` and `:if` lead with the colon — it is the sigil, not a separator,
    // so stripping from the first colon would collapse them to ''.
    expect(extractTemplateExpressions('<li :if="ready"></li>').map(e => e.code)).toEqual(['ready'])
    expect(extractTemplateExpressions('<li :key="id"></li>')).toEqual([])
  })

  it('still checks a colon directive whose value IS an expression', () => {
    // `x-on:` and `x-bind:` are not in the exclusion list, so narrowing to the
    // base must not start skipping them.
    expect(extractTemplateExpressions('<b x-on:click="save()"></b>').map(e => e.code)).toEqual(['save()'])
    expect(extractTemplateExpressions('<b x-bind:title="label"></b>').map(e => e.code)).toEqual(['label'])
  })

  it('substitutes a server interpolation spliced into a client expression', () => {
    // `:show="photos()[{{ idx }}]"` is real stx — the server fills it in before
    // the client parses the attribute. Left alone it is a syntax error.
    const [directive] = extractTemplateExpressions('<img :show="photos()[{{ idx }}]">')

    expect(directive.code).toBe('photos()[__stx_interpolated]')
  })
})

describe('filter chains', () => {
  it('keeps logical OR', () => {
    expect(stripFilterChain('a || b')).toBe('a || b')
  })

  it('drops a filter', () => {
    expect(stripFilterChain('name | upper')).toBe('name ')
  })

  it('ignores a pipe inside a string or a nested call', () => {
    expect(stripFilterChain('join("|")')).toBe('join("|")')
    expect(stripFilterChain('f(a | b)')).toBe('f(a | b)')
  })
})

describe('template bindings', () => {
  it('types a loop variable from the iterable it came from', () => {
    // The case the issue reports: a renamed column has to become an error.
    expect(collectTemplateBindings('@foreach(rows as row)')).toEqual([
      { name: 'row', iterable: 'rows' },
    ])
  })

  it('does not type a destructured or indexed binding', () => {
    // `(item, index)` is not the element type, and guessing invents errors.
    expect(collectTemplateBindings('<li :for="(item, i) in rows">')).toEqual([
      { name: 'i', iterable: undefined },
      { name: 'item', iterable: undefined },
    ])
  })

  it('gives up on a name bound by two different loops', () => {
    const bindings = collectTemplateBindings('@foreach(a as x)@endforeach\n@foreach(b as x)@endforeach')

    expect(bindings).toEqual([{ name: 'x', iterable: undefined }])
  })

  it('finds names declared in an @js block', () => {
    expect(collectTemplateBindings('@js\nconst total = 1\n@endjs').map(b => b.name)).toEqual(['total'])
  })
})

describe('block declarations', () => {
  it('finds every declaration form', () => {
    const code = [
      'const a = 1',
      'export let b = 2',
      'var c = 3',
      'function d() {}',
      'export async function e() {}',
      'class F {}',
      'const { g, h: i } = x',
      'const [j] = y',
    ].join('\n')

    expect(collectBlockDeclarations(code)).toEqual(['F', 'a', 'b', 'c', 'd', 'e', 'g', 'i', 'j'])
  })

  it('reports a name declared on both sides of the server/client boundary', () => {
    const blocks = extractScriptBlocks([
      '<script server>',
      'const items = []',
      'const onlyServer = 1',
      '</script>',
      '<script client>',
      'const items = state([])',
      '</script>',
    ].join('\n'))

    expect(crossScopeCollisions(blocks)).toEqual(['items'])
  })
})

describe('the virtual buffer', () => {
  const PAGE = [
    '<script server>', //  1
    'const title = 1', //  2
    '</script>', //        3
    '<h1>x</h1>', //       4
    '<p>{{ title }}</p>', //5
  ].join('\n')

  it('writes each script line at the line it already occupies', () => {
    const lines = buildVirtualTypeScript(PAGE).text.split('\n')

    expect(lines[1]).toBe('const title = 1')
    expect(lines[3]).toBe('') // markup blanked, not removed
  })

  it('ends as a module', () => {
    // Without `export {}` the buffer is a global script, so a top-level
    // `const open` does not shadow lib.dom's `open` and `open.set(…)` reports
    // against `Window.open`. Any name lib.dom claims hits this.
    expect(buildVirtualTypeScript(PAGE).text.trimEnd().endsWith('export {}')).toBe(true)
  })

  it('carries a source position for every synthetic expression line', () => {
    const built = buildVirtualTypeScript(PAGE)
    const expressions = [...built.lineMap.values()].filter(m => m.expression)

    expect(expressions).toHaveLength(1)
    expect(expressions[0].line).toBe(5)
  })

  it('does not model an event handler that assigns to a binding', () => {
    // `@click="open = !open"` is documented stx syntax, but assigns to what
    // TypeScript sees as a const — reporting it would be inventing an error.
    const built = buildVirtualTypeScript('<button @click="open = !open">x</button>')

    expect([...built.lineMap.values()].filter(m => m.expression)).toHaveLength(0)
  })

  it('can leave the markup out entirely', () => {
    const built = buildVirtualTypeScript(PAGE, { templateExpressions: false })

    expect([...built.lineMap.values()].filter(m => m.expression)).toHaveLength(0)
  })
})

describe('position mapping', () => {
  const text = 'ab\ncde\nf'

  it('round-trips an offset', () => {
    const starts = lineStarts(text)

    for (let offset = 0; offset < text.length; offset++) {
      const { line, column } = offsetToPosition(starts, offset)
      expect(positionToOffset(starts, line, column)).toBe(offset)
    }
  })

  it('leaves a script-block position where it is', () => {
    const built = buildVirtualTypeScript('<script server>\nconst a = 1\n</script>')

    expect(resolvePosition(built, 2, 7)).toEqual({ line: 2, column: 7 })
  })

  it('returns nothing for an appended ambient declaration', () => {
    // They correspond to nothing the author wrote.
    const built = buildVirtualTypeScript('<script server>\nconst a = 1\n</script>')
    const globalsLine = built.sourceLineCount + 3

    expect(resolvePosition(built, globalsLine, 1)).toBeNull()
  })

  it('points inside the expression, not at the start of the attribute', () => {
    const source = '<p>{{ row.total }}</p>'
    const built = buildVirtualTypeScript(source)
    const [line, mapped] = [...built.lineMap.entries()].find(([, m]) => m.expression)!

    // Four characters into the expression is `total`; column 7 + 4 = 11.
    const resolved = resolvePosition(built, line, (mapped.prefixLength ?? 0) + 5)
    expect(resolved).toMatchObject({ line: 1, column: 11 })
    expect(source[10]).toBe('t')
  })
})

describe('markup guards narrow the expressions inside them', () => {
  /*
   * A page that writes
   *
   *   @if (comparison)
   *     {{ comparison.name }}
   *   @endif
   *
   * is safe, and `comparison` is `T | undefined` from the lookup above it. The
   * checker did not know the guard, so every read inside the branch came back
   * as "possibly undefined" - 75 of them in one real application, which is
   * where this was found. Reporting against markup that cannot fail is the
   * fastest way to make a checker ignored, and the fix it implies (add a `?.`)
   * makes the template worse.
   */
  it('reports the enclosing @if', () => {
    const source = '@if (comparison)\n{{ comparison.name }}\n@endif'
    expect(guardChainAt(source, source.indexOf('{{ comparison.name }}'))).toEqual(['comparison'])
  })

  it('negates the condition inside @else', () => {
    const source = '@if (user)\nA\n@else\n{{ fallback }}\n@endif'
    expect(guardChainAt(source, source.indexOf('fallback'))).toEqual(['!(user)'])
  })

  it('carries the earlier branches into @elseif', () => {
    const source = '@if (a)\nX\n@elseif (b)\n{{ y }}\n@endif'
    expect(guardChainAt(source, source.indexOf('{{ y }}'))).toEqual(['!(a)', 'b'])
  })

  it('rules out every branch in an @else that follows an @elseif', () => {
    /*
     * The case the first implementation got backwards. It negated the
     * ACCUMULATED conditions, so `['!(a)', 'b']` became `['a', '!(b)']` -
     * asserting the first branch matched, which is the opposite of `@else`.
     * A three-branch layout reported "types '\"bare\"' and '\"centered\"' have
     * no overlap" on markup that is plainly fine.
     */
    const source = "@if (v === 'bare')\nA\n@elseif (v === 'centered')\nB\n@else\n{{ d }}\n@endif"
    expect(guardChainAt(source, source.indexOf('{{ d }}')))
      .toEqual(["!(v === 'bare')", "!(v === 'centered')"])
  })

  it('rules out all three when two @elseif precede the @else', () => {
    const source = '@if (a)\nA\n@elseif (b)\nB\n@elseif (c)\nC\n@else\n{{ d }}\n@endif'
    expect(guardChainAt(source, source.indexOf('{{ d }}'))).toEqual(['!(a)', '!(b)', '!(c)'])
  })

  it('inverts @unless', () => {
    const source = '@unless (hidden)\n{{ shown }}\n@endunless'
    expect(guardChainAt(source, source.indexOf('shown'))).toEqual(['!(hidden)'])
  })

  it('nests, outermost first', () => {
    const source = '@if (a)\n@if (b)\n{{ c }}\n@endif\n@endif'
    expect(guardChainAt(source, source.indexOf('{{ c }}'))).toEqual(['a', 'b'])
  })

  it('is empty once the block has closed', () => {
    const source = '@if (a)\nX\n@endif\n{{ after }}'
    expect(guardChainAt(source, source.indexOf('after'))).toEqual([])
  })

  it('reads a condition that contains its own parentheses', () => {
    const source = '@if (items.filter(x => x.on).length)\n{{ items }}\n@endif'
    expect(guardChainAt(source, source.indexOf('{{ items }}'))).toEqual(['items.filter(x => x.on).length'])
  })

  it('emits the guard as a braced if, so the statement is not an empty body', () => {
    const virtual = buildVirtualTypeScript(
      '<script server>\nconst row = maybeRow()\n</script>\n@if (row)\n{{ row.name }}\n@endif',
    )

    // `if (row) ;void(…)` makes the leading semicolon the if-body, which
    // TypeScript rejects outright as TS1313 - 93 of them on the first attempt.
    expect(virtual.text).toContain('if (row) {')
    expect(virtual.text).not.toMatch(/if \(row\) ;/)
  })
})

describe('the names stx auto-imports into a client script are declared', () => {
  /*
   * `BROWSER_CORE_IMPORTS` is injected at build time from `@stacksjs/browser` -
   * `debounce`, `useObjectUrl`, `useDocumentVisibility` and a dozen more. They
   * were declared nowhere, so the checker reported each one as "Cannot find
   * name" against a script that runs, and suggested the nearest global instead:
   * "Cannot find name 'useObjectUrl'. Did you mean 'useObjectURL'?"
   */
  it('declares every browser-core auto-import', () => {
    const virtual = buildVirtualTypeScript('<script client>\nconst x = 1\n</script>')

    for (const name of BROWSER_CORE_IMPORTS)
      expect(virtual.text).toContain(`declare var ${name}: any`)
  })

  it('covers the ones a real component reached for', () => {
    // Each of these was a diagnostic in the Stacks dashboard components.
    for (const name of ['debounce'])
      expect(BROWSER_CORE_IMPORTS).toContain(name)
    // These timer aliases are provided by the signals runtime itself.
    for (const name of ['useTimeoutFn', 'useDebounceFn', 'refDebounced', 'useThrottleFn'])
      expect(STX_RUNTIME_GLOBALS).toContain(name)
    expect(STX_RUNTIME_GLOBALS).toContain('useDocumentVisibility')
  })
})

describe('a @foreach head is read to its balanced close', () => {
  /*
   * `@foreach(filterItems(listItems, query) as item)` lost its loop variable
   * entirely. The head was matched with a non-greedy `\)`, which stops at the
   * FIRST close paren - so the capture was `filterItems(listItems, query`, it
   * contained no ` as `, and the directive was skipped. `item` was then
   * declared nowhere and every use of it in the body read "Cannot find name".
   */
  it('keeps the binding when the iterable is a call', () => {
    expect(collectTemplateBindings('@foreach(filterItems(listItems, query) as item)').map(b => b.name))
      .toEqual(['item'])
  })

  it('keeps it through a nested arrow', () => {
    expect(collectTemplateBindings('@foreach(rows.filter(r => r.on) as row)').map(b => b.name))
      .toEqual(['row'])
  })

  it('still handles the plain and destructured forms', () => {
    expect(collectTemplateBindings('@foreach(listItems as item)').map(b => b.name)).toEqual(['item'])
    expect(collectTemplateBindings('@foreach(items as key => value)').map(b => b.name)).toEqual(['key', 'value'])
  })

  it('gives up rather than scanning the file when a paren never closes', () => {
    /*
     * The bound matters: an unbalanced `(` in ordinary markup would otherwise
     * send the scan to end-of-file once per directive, which is quadratic on
     * the largest views. Unbounded, this cost 55 test timeouts.
     */
    const runaway = `@foreach(broken as item)${'x'.repeat(5000)}`
    expect(collectTemplateBindings(runaway).map(b => b.name)).toEqual(['item'])

    const unclosed = `@foreach(oops${'y'.repeat(5000)}`
    expect(collectTemplateBindings(unclosed)).toEqual([])
  })
})

describe('a client script may call the browser auto-imports', () => {
  /*
   * There are two declaration paths and only one of them knew about these.
   * `buildVirtualTypeScript` covers TEMPLATE expressions; script blocks
   * assemble their globals separately in `typecheck.ts`, so a block calling
   * `debounce(…)` or `useObjectUrl(…)` was told it was a typo, with the nearest
   * runtime global offered as a correction:
   *
   *   Cannot find name 'useObjectUrl'. Did you mean 'useObjectURL'?
   *
   * The list is a leaf module for the same reason: reached across
   * `client-script.ts`, the chunked build stopped emitting the template half
   * of it, silently.
   */
  it('declares them for template expressions', () => {
    const virtual = buildVirtualTypeScript('<script client>\nconst x = 1\n</script>')

    for (const name of BROWSER_CORE_IMPORTS)
      expect(virtual.text).toContain(`declare var ${name}: any`)
  })

  it('imports the list from a module that imports nothing', async () => {
    // If this ever reaches back into `client-script`, the bundled build can
    // order it after its first use again.
    const leaf = await Bun.file(new URL('../../src/browser-core-imports.ts', import.meta.url)).text()
    // Import STATEMENTS, not the word - the docblock says "auto-imports".
    expect(leaf.split('\n').filter(line => /^\s*import\b/.test(line))).toEqual([])
  })
})

/**
 * A page can declare what crosses into `<script client>` (stacksjs/stx#1868).
 *
 * The only bridge was name scraping: a server binding was published if its
 * name appeared as a free identifier in the client source. So a page could not
 * state what it expected, and client code had to defend against the bridge not
 * having emitted a name:
 *
 *   const liveCount = state(typeof liveNow === 'number' ? liveNow : 0)
 *
 * …while a server const that existed ONLY to be scraped read as dead to every
 * linter. `defineClientPayload({ liveNow, range })` makes the set explicit: a
 * name is either declared or absent, never "present because you happened to
 * mention it".
 *
 * Scraping is untouched when nothing is declared — every existing page relies
 * on it, so the declaration is opt-in and the two are tested side by side.
 */
import { describe, expect, it, spyOn } from 'bun:test'
import { extractBridgeData, generateServerDataBridge } from '../../src/client-script'

/** What actually reaches the page for a given context + client source. */
function bridge(context: Record<string, unknown>, clientCode: string): string {
  return generateServerDataBridge(clientCode, extractBridgeData(context))
}

describe('declared payload (#1868)', () => {
  it('publishes a declared name the client never mentions', () => {
    // The point of declaring. Under scraping this emitted nothing, so the
    // client had to guard against absence.
    const out = bridge(
      { liveNow: 7, __stxClientPayload: { liveNow: 7 } },
      'const n = 1',
    )
    expect(out).toContain('var liveNow = 7')
  })

  it('does NOT publish an undeclared name, even when referenced', () => {
    // The other half of the contract, and the one that makes the payload
    // bounded: mentioning a name is no longer enough to ship it.
    const out = bridge(
      { liveNow: 7, secretish: 'x', __stxClientPayload: { liveNow: 7 } },
      'console.log(liveNow, secretish)',
    )
    expect(out).toContain('var liveNow = 7')
    expect(out).not.toContain('secretish')
  })

  it('never emits the reserved marker', () => {
    const out = bridge(
      { a: 1, __stxClientPayload: { a: 1 } },
      'console.log(a)',
    )
    expect(out).not.toContain('__stxDeclaredPayload')
  })

  it('still refuses to clobber a name the client declares itself', () => {
    // Declaring a payload must not override client ownership — that would
    // produce a duplicate binding, which is a SyntaxError rather than a
    // shadow.
    const out = bridge(
      { range: '30d', __stxClientPayload: { range: '30d' } },
      'const range = "7d"',
    )
    expect(out).not.toContain('var range')
  })

  it('publishes a name a NESTED scope re-declares, which only shadows', () => {
    // The pair to the test above (stacksjs/stx#1953). A depth-0 `const range`
    // would collide, so it is withheld; one inside a function, an `else if` or
    // a loop head merely shadows the bridge's binding inside that scope.
    // Withholding it there is what broke a production page: the declared name
    // never arrived and the first top-level use threw
    // `ReferenceError: range is not defined`, with nothing at build time.
    const ctx = { range: '30d', __stxClientPayload: { range: '30d' } }

    const nestedInFunction = bridge(ctx, [
      'function later() {',
      '  const range = "7d"',
      '  return range',
      '}',
      'console.log(range)',
    ].join('\n'))
    expect(nestedInFunction).toContain('var range = "30d"')

    // The shape the bug was found in: a local two functions away, in a branch.
    const nestedInElseIf = bridge(ctx, [
      'if (first.ok) {',
      '}',
      'else if (first.status === 413) {',
      '  const range = first.data.range',
      '}',
      'navigate(range)',
    ].join('\n'))
    expect(nestedInElseIf).toContain('var range = "30d"')

    // A loop head is its own scope too, even though no brace precedes it.
    const loopHead = bridge(ctx, 'for (const range of rows) { use(range) }\nconsole.log(range)')
    expect(loopHead).toContain('var range = "30d"')

    // Nested destructuring is a declaration like any other.
    const nestedDestructure = bridge(ctx, 'function f() {\n  const { range } = opts\n  return range\n}\nuse(range)')
    expect(nestedDestructure).toContain('var range = "30d"')
  })

  it('does not let the word const inside a string claim a name', () => {
    const out = bridge(
      { range: '30d', __stxClientPayload: { range: '30d' } },
      'console.log("const range = 1")\nconsole.log(range)',
    )
    expect(out).toContain('var range = "30d"')
  })

  it('still withholds a top-level destructured or function declaration', () => {
    const ctx = { range: '30d', __stxClientPayload: { range: '30d' } }
    expect(bridge(ctx, 'const { range } = opts\nuse(range)')).not.toContain('var range')
    expect(bridge(ctx, 'function range() {}\nuse(range)')).not.toContain('var range')
  })

  it('matches the full name of each client-owned binding in a payload', () => {
    const payload = { page: 1, page$size: 2, alias: 3, visible: 4 }
    const out = bridge({ __stxClientPayload: payload }, [
      'const page$size = 10',
      'const { source: alias } = options',
      'function later() { const visible = 6; return visible }',
    ].join('\n'))
    expect(out).toContain('var page = 1')
    expect(out).not.toContain('var page$size')
    expect(out).not.toContain('var alias')
    expect(out).toContain('var visible = 4')
  })

  it('reads depth correctly past a regex holding a brace', () => {
    // /\{/ used to leave a brace the literal stripper could not see, so every
    // later depth read one too deep and ownership fell back to withholding.
    // The stripper blanks regex literals now: `range` is only a local of
    // later(), so the top-level `use(range)` gets the server value.
    const out = bridge(
      { range: '30d', __stxClientPayload: { range: '30d' } },
      'const pattern = /\\{/\nfunction later() {\n  const range = "7d"\n  return range\n}\nuse(range)',
    )
    expect(out).toContain('var range = "30d"')
  })

  it('falls back to withholding when depth is still untrustworthy', () => {
    // A slash after a call expression reads as division, so a brace after it is
    // counted and the brackets no longer balance. Rather than act on that,
    // ownership falls back to the pre-#1953 textual rule and withholds -- the
    // conservative side, since a wrong "not declared" would emit a duplicate
    // binding (#1959).
    const out = bridge(
      { range: '30d', __stxClientPayload: { range: '30d' } },
      'fn()\n/\\{/.test(s)\nfunction later() {\n  const range = "7d"\n  return range\n}\nuse(range)',
    )
    expect(out).not.toContain('var range')
  })

  it('publishes a declared name whose value is unset', () => {
    // Left out, the first read of an optional value threw and the page never hydrated.
    const out = bridge(
      { limit: undefined, n: 2, __stxClientPayload: { limit: undefined, n: 2 } },
      'use(limit)',
    )
    // eslint-disable-next-line no-new-func
    expect(new Function(`${out}; return [typeof limit, n]`)()).toEqual(['undefined', 2])
    expect(out).toContain('var limit = undefined')
  })

  it('says which declared value cannot be sent and still declares it', () => {
    const loop: Record<string, unknown> = {}
    loop.self = loop
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(bridge({ loop, __stxClientPayload: { loop } }, 'use(loop)')).toContain('var loop = undefined')
      expect(String(warn.mock.calls[0]?.[0])).toContain('cannot publish "loop"')
    }
    finally { warn.mockRestore() }
  })

  it('drops a function from the declared set', () => {
    const out = bridge(
      { fn: () => 1, n: 2, __stxClientPayload: { fn: () => 1, n: 2 } },
      'const x = 1',
    )
    expect(out).toContain('var n = 2')
    expect(out).not.toContain('var fn')
  })

  it('carries objects and arrays', () => {
    const out = bridge(
      { cfg: { a: [1, 2] }, __stxClientPayload: { cfg: { a: [1, 2] } } },
      'const x = 1',
    )
    expect(out).toContain('var cfg = {"a":[1,2]}')
  })

  it('still escapes markup in a declared value', () => {
    // The declaration must not become a way to break out of the script tag.
    const out = bridge(
      { html: '</script><b>', __stxClientPayload: { html: '</script><b>' } },
      'const x = 1',
    )
    expect(out).not.toContain('</script>')
    expect(out).toContain('\\u003c')
  })
})

describe('scraping is unchanged when nothing is declared (#1868)', () => {
  it('publishes a referenced name', () => {
    const out = bridge({ liveNow: 7 }, 'console.log(liveNow)')
    expect(out).toContain('var liveNow = 7')
  })

  it('does not publish an unreferenced name', () => {
    // Control: without a declaration the reference check still gates the
    // payload, which is what keeps existing pages from growing.
    const out = bridge({ liveNow: 7 }, 'const n = 1')
    expect(out).toBe('')
  })

  it('still skips a name the client declares', () => {
    const out = bridge({ range: '30d' }, 'const range = "7d"')
    expect(out).not.toContain('var range')
  })

  it('still honours the __ opt-out', () => {
    const out = bridge({ __secret: 'x' }, 'console.log(__secret)')
    expect(out).toBe('')
  })
})

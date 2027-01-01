import { describe, expect, it } from 'bun:test'
import { callsOneOf } from '../../src/component-renderer'

/** The check `callsOneOf` replaced: one pattern for each name. */
function onePatternEach(code: string, names: ReadonlySet<string>): boolean {
  return [...names].some(name => new RegExp(`(?:^|[^\\w$.]|\\.\\.\\.)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`).test(code))
}

describe('callsOneOf', () => {
  const names = new Set(['open', 'count', '$items', '_x', 'a'])

  it('finds a call wherever it is written, and no member or longer name', () => {
    for (const code of ['open()', '!open ()', 'f(open())', '[...$items()]', 'count\n(1)', 'x ? _x() : 0', 'a(a(b))', 'b(a(1))'])
      expect(callsOneOf(code, names)).toBe(true)
    for (const code of ['', 'open', 'dialog.open()', 'dialog?.open()', 'reopen()', 'opened()', '$open()', 'open.now()', '9a(', '(open)', 'count + (1)'])
      expect(callsOneOf(code, names)).toBe(false)
    expect(callsOneOf('open()', new Set())).toBe(false)
  })

  it('agrees with a pattern for each name on any mix of code', () => {
    const pieces = ['open', 'count', '$items', '_x', 'a', 'b', '.', '...', '?.', '(', ')', ' ', '\n', '$', '9', '!', ',']
    let state = 7
    const next = (limit: number): number => (state = (state * 48271) % 2147483647) % limit
    for (let round = 0; round < 20_000; round++) {
      const code = Array.from({ length: 1 + next(7) }, () => pieces[next(pieces.length)]).join('')
      expect({ code, calls: callsOneOf(code, names) }).toEqual({ code, calls: onePatternEach(code, names) })
    }
  })
})

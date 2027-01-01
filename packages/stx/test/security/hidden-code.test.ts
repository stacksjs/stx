import { describe, expect, it } from 'bun:test'
import { getExpressionSafetyRule, isExpressionSafe, safeEvaluate } from '../../src/safe-evaluator'

/** Code that runs, written so that a scan for strings and comments may pass over it. */
const HIDDEN = [
  // A comment separates words.
  'void/**/import("x")',
  '`${void/**/import("x")}`',
  '//\u2028import("x")',
  '/* \' */ import("x") /* \' */',
  // A regular expression can hold a quote, or what looks like a comment.
  '/[/*]/.test("") || import("x")',
  '/[//]/.test("") || import("x")',
  '/\'/.test("") || import("x") || /\'/',
  '/`/.test("") || import("x") || /`/',
  '`${/\'/ && import("x") && /\'/}`',
  '[/\'/, import("x"), /\'/]',
  'return /\'/.test(a) || import("x") || /\'/',
  // And a division can look like the start of one.
  ...['1.', 'é', 'éin', '𝒳', 'a.in', 'a++', '(a)', '[a][0]', '\'a\''].map(left => `${left} /'/' + import("x") + '/'`),
  // Comments only a script has, and a string that does not end on its line.
  '<!-- `\n import("x") //`',
  'a = \'\n import("x") //\'',
]

const PLAIN: Array<[string, unknown]> = [
  ['total / 2 / count', 5],
  ['(total + 10) / 2 + " process "', '15 process '],
  ['"it\'s".replace(/\'/g, "&#39;") + " import "', 'it&#39;s import '],
  ['"a/*b".replace(/["\'/*]/g, "")', 'ab'],
  ['words.filter(word => /^[a-z"\']+$/.test(word)).length / 2', 1],
  ['total /* net */ + 1', 21],
  ['`${total} / ${count / 2} import`', '20 / 1 import'],
  ['new Date(0).getTime()', 0],
  ['"eval"', 'eval'],
]

describe('code a scan could pass over', () => {
  for (const code of HIDDEN) {
    it(`refuses ${JSON.stringify(code)}`, () => {
      expect(getExpressionSafetyRule(code)).toContain('import')
      expect(isExpressionSafe(code)).toBe(false)
    })
  }

  it('still evaluates divisions, regular expressions, comments and words in strings', () => {
    const context = { total: 20, count: 2, words: ['it\'s', 'b', 'C3'] }
    for (const [code, value] of PLAIN)
      expect({ code, value: safeEvaluate(code, context) }).toEqual({ code, value })
  })
})

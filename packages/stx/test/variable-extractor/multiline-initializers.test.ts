import { describe, expect, it } from 'bun:test'
import { convertToCommonJS } from '../../src/variable-extractor'

function evaluate(source: string): Record<string, unknown> {
  const module = { exports: {} }
  // Execute the converted script so an export inserted inside the initializer
  // cannot pass merely because its name appears in the output (#2331).
  // eslint-disable-next-line no-new-func
  new Function('module', convertToCommonJS(source))(module)
  return module.exports
}

const expectedRows = [{ title: 'a', body: 'a' }, { title: 'b', body: 'b' }]

describe('multiline initializers after a leading literal (#2331)', () => {
  it.each(['const', 'let', 'var', 'export const'])('keeps a %s map initializer together', (declaration) => {
    const result = evaluate(`${declaration} sections = ['a', 'b'].map(section => ({
  title: section,
  body: section,
}))
const count = sections.length`)
    expect(result.sections).toEqual(expectedRows)
    expect(result.count).toBe(2)
    expect(result).not.toHaveProperty('section')
  })

  it.each([
    "['a', 'b']\n  .map",
    "[\n  'a',\n  'b',\n].map",
    "[\n  'a',\n  'b',\n]\n  .map",
  ])('reads a multiline callback in the chain %s', (head) => {
    const result = evaluate(`const sections = ${head}(section => ({
  title: section,
  body: section,
}))
  .filter(section => {
    const keep = section.title === 'b'
    return keep
  })
const after = sections[0].title`)
    expect(result.sections).toEqual([expectedRows[1]])
    expect(result.after).toBe('b')
    expect(result).not.toHaveProperty('keep')
  })

  it('keeps the complete initializer before destructuring and exporting its bindings', () => {
    const result = evaluate(`const [first] = ['a', 'b']
  .map(section => ({
    title: section,
    body: section,
  }))
const after = first.title`)
    expect(result.first).toEqual(expectedRows[0])
    expect(result.after).toBe('a')
  })

  it('does not let quoted delimiters or escaped backslashes consume the next declaration', () => {
    const result = evaluate(String.raw`const values = ['\\', '({[', ')}]']
const object = { slash: '\\', text: ')}]' }
const after = values.length`)
    expect(result.values).toEqual(['\\', '({[', ')}]'])
    expect(result.object).toEqual({ slash: '\\', text: ')}]' })
    expect(result.after).toBe(3)
  })

  it('does not count brackets in regular expressions or comments as initializer structure', () => {
    const result = evaluate(`const object = { pattern: /}/, value: 1 }
const rows = ['a'].map(section => ({
  // Neither ) nor } closes the callback here.
  title: section.replace(/[{}()]/g, ''),
  /* An unmatched [ is also only comment text. */
  body: section,
}))
const after = object.pattern.test('}') && rows.length`)
    expect(result.rows).toEqual([expectedRows[0]])
    expect(result.after).toBe(1)
  })

  it('keeps multiline template literals and nested interpolation together', () => {
    const result = evaluate('const text = `first\n${({ label: `nested ${"}"}` }).label}\nlast`\nconst after = text.length')
    expect(result.text).toBe('first\nnested }\nlast')
    expect(result.after).toBe(19)
  })
})

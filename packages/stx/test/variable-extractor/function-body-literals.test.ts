/**
 * A `<script server>` function whose body holds a quote inside a regex literal
 * took the rest of the script with it.
 *
 * The function reader matched braces on the raw text, and the brace matcher
 * knows strings but not regex literals. In
 *
 *   function escape(text) {
 *     return text.replace(/"/g, '&quot;')
 *   }
 *   export const label = 'ok'
 *
 * the `"` in `/"/g` read as the start of a string that never ended, so the
 * body never appeared to close. The reader ran to the end of the script and
 * every later statement became part of the "function", `export` keyword
 * included. The script then failed to parse and every variable in it was
 * undefined: a component that escaped its own output rendered empty.
 */
import { describe, expect, it } from 'bun:test'
import { convertToCommonJS, extractVariables } from '../../src/variable-extractor'

const FILE = '/tmp/function-body-literals.stx'

async function extract(source: string): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = {}
  await extractVariables(source, context, FILE)
  return context
}

describe('a function body ends at its own brace, whatever its literals hold', () => {
  it('a double quote in a regex literal does not swallow the next statement', async () => {
    const context = await extract([
      'function escape(text) {',
      '  return text.replace(/&/g, \'&amp;\').replace(/"/g, \'&quot;\')',
      '}',
      'export const label = escape(\'a "b" & c\')',
    ].join('\n'))

    expect(typeof context.escape).toBe('function')
    expect(context.label).toBe('a &quot;b&quot; &amp; c')
  })

  it('a single quote and a backtick in regex literals are not strings either', async () => {
    const context = await extract([
      'function strip(text) {',
      '  return text.replace(/\'/g, \'\').replace(/`/g, \'\')',
      '}',
      'export const plain = strip("it\'s `here`")',
    ].join('\n'))

    expect(context.plain).toBe('its here')
  })

  it('a brace in a regex literal or a comment does not close or open the body', async () => {
    const context = await extract([
      'function count(text) {',
      '  // an unbalanced { in a comment',
      '  const open = text.match(/{/g) || []',
      '  return open.length',
      '}',
      'export const total = count(\'{a} {b}\')',
    ].join('\n'))

    expect(context.total).toBe(2)
  })

  it('a one-line function with a quote in a regex is complete on its line', async () => {
    const context = await extract([
      'function quote(text) { return text.replace(/"/g, \'\') }',
      'export const bare = quote(\'"x"\')',
    ].join('\n'))

    expect(context.bare).toBe('x')
  })

  it('leaves no export keyword in the converted script', () => {
    const converted = convertToCommonJS([
      'function escape(text) {',
      '  return text.replace(/"/g, \'&quot;\')',
      '}',
      'export const markup = escape(\'"\')',
    ].join('\n'), FILE)

    expect(converted).not.toMatch(/^export /m)
    expect(converted).toContain('module.exports.markup = markup')
  })

  it('still reads a body that holds strings with braces and a template literal', async () => {
    const context = await extract([
      'function render(name) {',
      '  const open = \'{\'',
      '  return `${open}${name}}`',
      '}',
      'export const out = render(\'x\')',
    ].join('\n'))

    expect(context.out).toBe('{x}')
  })
})

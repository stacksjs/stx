/**
 * What a render works out once, it must keep, however large the page is.
 *
 * Each of these caches was bounded below what one large page needs, so on that
 * page it never hit: every request compiled every expression, read every
 * declaration and prepared the whole setup again.
 */
import { describe, expect, it } from 'bun:test'
import { clientDeclaredIdentifiers } from '../src/client-declarations'
import { compileCspExpressionPartsCached } from '../src/csp-expression'
import { prepareClientSetup } from '../src/signal-processing'

// About 1.2 MB of script.
const largeScript = Array.from({ length: 12000 }, (_, index) => `const value${index} = () => 'a string that makes this declaration longer, ${index}, and longer still'`).join('\n')

describe('memos on a large page', () => {
  it('keeps every expression of a page with thousands of them', () => {
    const bodies = Array.from({ length: 6000 }, (_, index) => `return (row${index}.label)`)
    const first = bodies.map(body => compileCspExpressionPartsCached(body).globals)
    const again = bodies.map(body => compileCspExpressionPartsCached(body).globals)
    // The same array, so nothing was compiled a second time.
    expect(again.every((globals, index) => globals === first[index])).toBe(true)
  })

  it('keeps the declarations of a large script', () => {
    const names = clientDeclaredIdentifiers(largeScript)
    expect(names.size).toBe(12000)
    expect(clientDeclaredIdentifiers(largeScript)).toBe(names)
    expect(clientDeclaredIdentifiers(`${largeScript}\nconst another = 1`).has('another')).toBe(true)
  })

  it('keeps the prepared setup of a large script', () => {
    const setup = prepareClientSetup(largeScript)
    expect(setup.source).toContain('value11999')
    expect(prepareClientSetup(largeScript)).toBe(setup)
  })
})

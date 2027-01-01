import { describe, expect, it } from 'bun:test'
import { createDetailedErrorMessage } from '../src/utils'

/** An include failure renders in place, so a terminal colour code lands in the page as `[31m`. */
describe('errors written into the page', () => {
  const message = createDetailedErrorMessage('Include', 'nav.stx was not found', '/app/page.stx', '<div>\n@include(\'nav\')\n</div>', 6)

  it('carry no terminal colour codes', () => {
    expect(message).not.toContain('\x1B')
    expect(message).toContain('/app/page.stx:2:1: include error: nav.stx was not found')
    expect(message).toContain('Message: nav.stx was not found')
  })

  it('close the banner at its own width', () => {
    const [top, title, bottom] = message.split('\n').filter(line => /^[╭│╰]/u.test(line))
    expect(title).toHaveLength(top!.length)
    expect(bottom).toHaveLength(top!.length)
  })
})

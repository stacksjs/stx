import { describe, expect, it } from 'bun:test'
import { renderString } from '../src/render'

describe('renderString templateOnly mode', () => {
  const doc = '<!DOCTYPE html><html><head><title>{{ title }}</title></head><body><h1>{{ title }}</h1></body></html>'

  it('skips stx-build meta and data-stx-cloak style when templateOnly is true', async () => {
    const html = await renderString(doc, { title: 'Offline' }, { templateOnly: true })
    expect(html).toContain('<title>Offline</title>')
    expect(html).toContain('<h1>Offline</h1>')
    expect(html).not.toContain('name="stx-build"')
    expect(html).not.toContain('data-stx-cloak')
  })

  it('still injects stx-build meta and data-stx-cloak style when templateOnly is false', async () => {
    const html = await renderString(doc, { title: 'Online' }, { templateOnly: false })
    expect(html).toContain('<title>Online</title>')
    expect(html).toContain('name="stx-build"')
    expect(html).toContain('data-stx-cloak')
  })
})

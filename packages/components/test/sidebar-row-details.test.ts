/**
 * What a row and a section header can say besides their label.
 *
 * Rendered through `<Sidebar>` and through a space, because the two hand their
 * sections down separately and a prop dropped by one looks fine in the other.
 */
import { describe, expect, it } from 'bun:test'
import { attrValues, markup, renderSidebar } from './utils/render-sidebar'

const SECTIONS = `[{
  id: 'shop', label: 'Shop', icon: 'i-f7-folder-fill', iconColor: 'orange', count: 2,
  action: { id: 'compose', label: 'New thread in Shop', href: '/new' },
  items: [
    { id: 'a', label: 'Refunds', href: '/a', unread: true, description: 'Waiting for your answer',
      before: [{ id: 'place', icon: 'i-f7-cloud', color: 'blue' }],
      after: [{ id: 'age', text: '4h' }, { id: 'agent', icon: 'i-f7-star', label: 'Agent' }] },
    { id: 'b', label: 'Plain', href: '/b' },
  ],
}, { id: 'done', label: 'Done', count: 0, action: { label: 'Mark all as read' }, items: [] }]`

const shapes = {
  'a sidebar': `<body><Sidebar theme="macos" placement="static" :sections="${SECTIONS}" /></body>`,
  'a space': `<body><Sidebar placement="static" :spaces="[{ id: 'one', label: 'One', sections: ${SECTIONS} }]" space="one" /></body>`,
}

for (const [shape, template] of Object.entries(shapes)) {
  describe(`row details in ${shape}`, () => {
    it('draws the marks around the label in order', async () => {
      const html = markup(await renderSidebar(template))
      expect(attrValues(html, 'data-sidebar-glyph')).toEqual(['place', 'age', 'agent'])
      expect(html.indexOf('data-sidebar-glyph="place"')).toBeLessThan(html.indexOf('>Refunds<'))
      expect(html.indexOf('data-sidebar-glyph="age"')).toBeGreaterThan(html.indexOf('>Refunds<'))
      expect(html).toMatch(/data-sidebar-glyph="age"[^>]*>4h</)
    })

    it('says in words what the marks mean, and only on the row that has them', async () => {
      const html = markup(await renderSidebar(template))
      expect(attrValues(html, 'aria-description')).toEqual(['Waiting for your answer'])
      expect(attrValues(html, 'data-unread')).toEqual(['true'])
    })

    it('gives the header an icon, a total and its own control', async () => {
      const html = markup(await renderSidebar(template))
      expect(html).toContain('i-f7-folder-fill')
      // Zero is a total, not a missing one.
      expect([...html.matchAll(/data-sidebar-section-count[^>]*>([^<]*)</g)].map(match => match[1])).toEqual(['2', '0'])
      expect(html.match(/<(\w+)[^>]*data-sidebar-section-action="compose"[^>]*aria-label="New thread in Shop"/)?.[1]).toBe('a')
      expect(html.match(/<(\w+)[^>]*data-sidebar-section-action="action"[^>]*aria-label="Mark all as read"/)?.[1]).toBe('button')
    })

    it('leaves nothing unexpanded', async () => {
      expect(markup(await renderSidebar(template)).includes('{{')).toBe(false)
    })
  })
}

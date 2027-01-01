/**
 * `<List pageScroll>` lets the document scroll on the web. The list drops the
 * classes that make it a scroller and the one-viewport height cap, and says
 * which element scrolls in `data-stx-list-scroll`, which the cap's override
 * keys on. A horizontal list keeps its own scroller. The observer side and the
 * real scrolling are in `list-browser.test.ts`; the native side is in
 * `packages/stx/test/native/list-owns-scrolling.test.ts`.
 */
import { describe, expect, it } from 'bun:test'
import { join } from 'node:path'
import { defaultConfig } from '../../stx/src/config'
import { processDirectives } from '../../stx/src/process'

const root = join(import.meta.dir, '..')

async function render(attributes: string): Promise<{ html: string, viewport: string, classes: string[], scroll: string | undefined }> {
  const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<div><List ${attributes} :hasMore="false"><div :for="n in [1, 2]" :key="n">Row</div></List></div>`, {}, join(root, 'list-page-scroll.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
  const viewport = html.match(/<div[^>]*\bdata-stx-list\b[^>]*>/)?.[0] ?? ''
  return {
    html,
    viewport,
    classes: (viewport.match(/\bclass="([^"]*)"/)?.[1] ?? '').split(/\s+/).filter(Boolean),
    scroll: viewport.match(/\bdata-stx-list-scroll="([^"]*)"/)?.[1],
  }
}

describe('<List pageScroll> on the web', () => {
  it.each(['pageScroll', 'pageScroll="true"', ':pageScroll="true"'])('hands vertical scrolling to the page: %s', async (attributes) => {
    const { classes, scroll } = await render(attributes)
    expect(classes).toEqual(['min-w-0'])
    expect(scroll).toBe('page')
  })

  it('lifts the one-viewport cap for a page-scroll list, at zero specificity so authored bounds still win', async () => {
    const { html } = await render('pageScroll')
    expect(html).toContain(':where([data-stx-list]) { max-height: 100dvh; max-width: 100%; }')
    expect(html).toContain(':where([data-stx-list][data-stx-list-scroll="page"]) { max-height: none; }')
    const style = html.slice(html.indexOf(':where([data-stx-list])'))
    expect(style.indexOf('data-stx-list-scroll="page"')).toBeGreaterThan(style.indexOf('max-height: 100dvh'))
  })

  it.each(['', 'pageScroll="false"', ':pageScroll="false"'])('keeps the list as its own scroller when off: "%s"', async (attributes) => {
    const { classes, scroll } = await render(attributes)
    expect(classes).toEqual(['flex-1', 'min-h-0', 'min-w-0', 'overflow-y-auto'])
    expect(scroll).toBe('list')
  })

  it('leaves a horizontal list scrolling sideways on its own', async () => {
    const { classes, scroll } = await render('pageScroll horizontal')
    expect(classes).toEqual(['min-h-0', 'min-w-0', 'overflow-x-auto'])
    expect(scroll).toBe('list')
  })

  it('keeps rows and header/footer children inside the list', async () => {
    const html = await processDirectives(`@import('List', '${root}/src/ui/list/List.stx')
<div><List pageScroll :hasMore="false">
  <header listRole="header" key="top">Top</header>
  <div :for="n in [1, 2]" :key="n" data-row>Row</div>
  <footer listRole="footer" key="end">End</footer>
</List></div>`, {}, join(root, 'list-page-scroll-roles.stx'), { ...defaultConfig, root, cache: false, debug: false }, new Set())
    const inside = html.slice(html.search(/<div[^>]*\bdata-stx-list\b/))
    expect(inside.indexOf('listRole="header"')).toBeGreaterThan(0)
    expect(inside.indexOf(':for="n in [1, 2]"')).toBeGreaterThan(inside.indexOf('listRole="header"'))
    expect(inside.indexOf('listRole="footer"')).toBeGreaterThan(inside.indexOf(':for="n in [1, 2]"'))
  })
})

/**
 * <DocumentTabs> in a real browser: selecting, closing, keeping, dragging,
 * moving by key, and the tabs that do not fit.
 */
import type { BrowserPage } from '../support/browser-page'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import { EVENTS, openBrowserPage } from '../support/browser-page'

allowForARealBrowser()

let page: BrowserPage

const HELPERS = `
  ${EVENTS}
  const list = document.getElementById('strip')
  const root = list.closest('[data-stx-document-tabs]')
  const api = list.closest('[data-stx-scope]').__stx_exposed
  const tab = id => list.querySelector('[data-tab-id="' + id + '"]')
  const button = id => tab(id).querySelector('[role="tab"]')
  const closer = id => tab(id).querySelector('.stx-doc-tab-close')
  const order = () => Array.from(list.children).map(el => el.getAttribute('data-tab-id'))
  const inView = id => { const t = tab(id).getBoundingClientRect(); const l = list.getBoundingClientRect(); return t.left >= l.left - 1 && t.right <= l.right + 1 }
  const drag = (id, dx, end = 'pointerup') => { const c = centre(button(id)); pointer(button(id), 'pointerdown', c.x, c.y); pointer(button(id), 'pointermove', c.x + Math.sign(dx) * 6, c.y); pointer(button(id), 'pointermove', c.x + dx, c.y); if (end) pointer(button(id), end, c.x + dx, c.y) }
  const { events } = probe
`
const on = (body: string): string => `${HELPERS}\n${body}`

beforeAll(async () => {
  page = await openBrowserPage({
    name: 'document-tabs-browser',
    width: 700,
    height: 500,
    ready: `document.querySelector('[data-tabs-ready]')`,
    body: `
<script client>
const events = { select: [], close: [], keep: [], reorder: [], context: [] }
const start = () => [
  { id: 'home', title: 'Home', pinned: true },
  { id: 'orders', title: 'orders', icon: 'i-hugeicons-layout-table-01' },
  { id: 'query', title: 'Query 1', unsaved: true, tooltip: 'Query 1, on shop' },
  { id: 'look', title: 'customers', preview: true },
]
const tabs = state(start())
const active = state('orders')
window.probe = { events, tabs, active, start }
// As a host would: the strip only says what was asked for.
function reorder(detail) {
  events.reorder.push(detail)
  tabs.set(detail.ids.map(id => tabs().find(tab => tab.id === id)))
}
</script>
<div style="width: 600px">
  <DocumentTabs id="strip" :tabs="tabs()" :active="active()" contextMenu panelId="panel" @select="events.select.push($event); active.set($event.id)" @close="events.close.push($event); tabs.set(tabs().filter(tab => tab.id !== $event.id))" @keep="events.keep.push($event)" @reorder="reorder($event)" @context="events.context.push($event)">
    <button id="new">New</button>
  </DocumentTabs>
</div>
<div id="panel" role="tabpanel">Panel</div>`,
  })
})

beforeEach(async () => {
  await page.run(on(`
    document.activeElement?.blur()
    probe.tabs.set(probe.start())
    probe.active.set('orders')
    for (const name of Object.keys(events)) events[name].length = 0
  `))
  await page.until(`document.querySelectorAll('#strip [role="tab"]').length === 4`)
})

afterAll(() => page?.close())

describe('<DocumentTabs>', () => {
  it('is a tab list with one tab stop', async () => {
    const found = await page.json(on(`return {
      role: list.getAttribute('role'),
      name: list.getAttribute('aria-label'),
      selected: Array.from(list.querySelectorAll('[role="tab"]')).map(el => el.getAttribute('aria-selected')),
      stops: Array.from(list.querySelectorAll('button')).map(el => el.tabIndex),
      controls: button('orders').getAttribute('aria-controls'),
      height: Math.round(tab('orders').getBoundingClientRect().height),
    }`))
    expect(found).toEqual({ role: 'tablist', name: 'Open tabs', selected: ['false', 'true', 'false', 'false'], stops: [-1, -1, 0, -1, -1, -1, -1, -1], controls: 'panel', height: 28 })
  })

  it('shows a preview in italics and an unsaved tab with a dot that has a name', async () => {
    const found = await page.json(on(`
      const dot = tab('query').querySelector('[role="img"]')
      return { look: getComputedStyle(button('look')).fontStyle, kept: getComputedStyle(button('orders')).fontStyle, dot: dot.getAttribute('aria-label'), seen: dot.getBoundingClientRect().width, none: tab('orders').querySelector('[role="img"]').hidden, tooltip: button('query').title }
    `))
    expect(found).toEqual({ look: 'italic', kept: 'normal', dot: 'Unsaved', seen: 6, none: true, tooltip: 'Query 1, on shop' })
  })

  it('selects on a click, and says nothing for the tab that is showing', async () => {
    const found = await page.json(on(`button('orders').click(); button('query').click(); return events.select.map(e => [e.id, e.tab.title])`))
    expect(found).toEqual([['query', 'Query 1']])
    expect(await page.until(`document.querySelector('#strip [data-tab-id="query"]').hasAttribute('data-active')`)).toBe(true)
  })

  it('closes from its button, the middle button and the Delete key, but never when pinned', async () => {
    const closed = await page.json(on(`
      closer('orders').click()
      return new Promise(done => setTimeout(() => {
        mouse(button('look'), 'auxclick', 0, 0, { button: 1 })
        mouse(button('home'), 'auxclick', 0, 0, { button: 1 })
        press(button('home'), 'Delete')
        press(button('query'), 'Delete')
        done(events.close.map(e => e.id))
      }, 60))
    `))
    expect(closed).toEqual(['orders', 'look', 'query'])
    expect(await page.json(on(`return events.select.length`))).toBe(0)
  })

  it('leaves the keyboard on the tab that takes the place of a closed one', async () => {
    const focused = await page.json(on(`
      button('query').focus()
      press(button('query'), 'Delete')
      return new Promise(done => setTimeout(() => done(document.activeElement.closest('[data-tab-id]')?.getAttribute('data-tab-id')), 60))
    `))
    expect(focused).toBe('look')
  })

  it('keeps a preview on a double click', async () => {
    const found = await page.json(on(`mouse(button('look'), 'dblclick', 0, 0); mouse(button('orders'), 'dblclick', 0, 0); return events.keep.map(e => e.id)`))
    expect(found).toEqual(['look'])
  })

  it('moves the keyboard without selecting', async () => {
    const found = await page.json(on(`
      api.focus()
      const at = () => document.activeElement.closest('[data-tab-id]').getAttribute('data-tab-id')
      const path = [at()]
      for (const key of ['ArrowRight', 'End', 'ArrowRight', 'ArrowLeft', 'Home']) { press(document.activeElement, key); path.push(at()) }
      return { path, selected: events.select.length }
    `))
    expect(found).toEqual({ path: ['orders', 'query', 'look', 'home', 'look', 'home'], selected: 0 })
  })

  it('moves a tab with Alt and an arrow, says where it is and keeps the focus on it', async () => {
    const found = await page.json(on(`
      button('orders').focus()
      press(button('orders'), 'ArrowRight', { altKey: true })
      return new Promise(done => setTimeout(() => {
        press(button('orders'), 'ArrowLeft', { altKey: true })
        press(button('orders'), 'ArrowLeft', { altKey: true })
        setTimeout(() => done({ told: events.reorder.map(e => e.ids), order: order(), focused: document.activeElement === button('orders') }), 60)
      }, 60))
    `))
    // The last one had nowhere to go: a pinned tab is in the way.
    expect(found.told).toEqual([['home', 'query', 'orders', 'look'], ['home', 'orders', 'query', 'look']])
    expect(found.order).toEqual(['home', 'orders', 'query', 'look'])
    expect(found.focused).toBe(true)
    expect(await page.json(`return document.querySelector('[data-tabs="status"]').textContent`)).toContain('orders, ')
  })

  it('drops a dragged tab where it was let go', async () => {
    const found = await page.json(on(`
      drag('orders', 500)
      return new Promise(done => setTimeout(() => done({ told: events.reorder, order: order(), selected: events.select.length, left: tab('orders').style.transform }), 60))
    `))
    expect(found.told).toEqual([{ ids: ['home', 'query', 'look', 'orders'], id: 'orders', from: 1, to: 3 }])
    expect(found.order).toEqual(['home', 'query', 'look', 'orders'])
    expect(found.selected).toBe(0)
    expect(found.left).toBe('')
  })

  it('puts a dragged tab back on Escape', async () => {
    const found = await page.json(on(`
      drag('orders', 300, null)
      const moving = root.hasAttribute('data-dragging')
      press(document.body, 'Escape')
      return { moving, after: root.hasAttribute('data-dragging'), left: tab('orders').style.transform, told: events.reorder.length }
    `))
    expect(found).toEqual({ moving: true, after: false, left: '', told: 0 })
  })

  it('says where a menu belongs', async () => {
    const found = await page.json(on(`mouse(button('query'), 'contextmenu', 123, 14); return events.context.map(e => [e.id, e.x, e.y])`))
    expect(found).toEqual([['query', 123, 14]])
  })

  it('writes titles as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"><b>b</b> {{ 6 * 7 }}'
    const found = await page.json(on(`
      const text = ${JSON.stringify(hostile)}
      probe.tabs.set([{ id: '"><b>', title: text, tooltip: text }, { id: 'b', title: 'b' }])
      return new Promise(done => setTimeout(() => {
        const first = list.firstElementChild
        done({ html: list.querySelectorAll('img, b').length, title: first.querySelector('.stx-doc-tab-title').textContent, tooltip: first.querySelector('button').title, close: first.querySelector('.stx-doc-tab-close').getAttribute('aria-label'), pwned: window.__pwned === undefined })
      }, 60))
    `))
    expect(found).toEqual({ html: 0, title: hostile, tooltip: hostile, close: `Close ${hostile}`, pwned: true })
  })

  it('scrolls when they do not fit, keeps the active one in view and lists the rest', async () => {
    await page.run(on(`
      probe.tabs.set(Array.from({ length: 20 }, (_, i) => ({ id: 't' + i, title: i === 0 ? '<b>zero</b>' : 'table_' + i })))
      probe.active.set('t15')
    `))
    expect(await page.until(`document.querySelector('[data-stx-document-tabs]').hasAttribute('data-overflow')`)).toBe(true)
    const found = await page.json(on(`
      return new Promise(done => setTimeout(() => {
        const more = root.querySelector('[data-tabs="more"]')
        const hidden = api.hiddenTabs().map(tab => tab.id)
        const before = { inView: inView('t15'), first: inView('t0'), name: more.getAttribute('aria-label'), count: hidden.length, hasActive: hidden.includes('t15') }
        more.click()
        setTimeout(() => {
          const items = Array.from(document.querySelectorAll('[role="menuitem"]'))
          const label = items[0].textContent.trim()
          items[0].click()
          setTimeout(() => done({ ...before, items: items.length, label, selected: events.select.map(e => e.id), now: inView('t0') }), 80)
        }, 80)
      }, 80))
    `))
    expect(found.inView).toBe(true)
    expect(found.first).toBe(false)
    expect(found.hasActive).toBe(false)
    expect(found.name).toBe(`Show ${found.count} hidden tabs`)
    expect(found.items).toBe(found.count)
    expect(found.label).toBe('<b>zero</b>')
    expect(found.selected).toEqual(['t0'])
    expect(found.now).toBe(true)
  })

  it('has no menu of hidden tabs when they all fit', async () => {
    const found = await page.json(on(`return new Promise(done => setTimeout(() => done([root.hasAttribute('data-overflow'), root.querySelector('[data-tabs="more"]').getBoundingClientRect().width, api.hiddenTabs().length]), 60))`))
    expect(found).toEqual([false, 0, 0])
  })

  it('raises no script errors', async () => {
    expect(await page.errors()).toEqual([])
  })
})

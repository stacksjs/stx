/**
 * <SidebarTree> in a real browser: how few elements five thousand rows are,
 * what a click, a double click and the keys do, and that a label is text
 * whatever is in it.
 */
import type { BrowserPage } from '../support/browser-page'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import { EVENTS, openBrowserPage } from '../support/browser-page'

allowForARealBrowser()

let page: BrowserPage

const HELPERS = `
  ${EVENTS}
  const tree = document.getElementById('tree')
  const api = tree.closest('[data-stx-scope]').__stx_exposed
  const shown = () => Array.from(tree.querySelectorAll('[role="treeitem"]')).filter(el => el.style.display !== 'none').sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
  const row = id => shown().find(el => el.getAttribute('data-id') === id)
  const label = el => el.querySelector('.stx-tree-label, .stx-tree-group-label').textContent
  const active = () => { const el = document.getElementById(tree.getAttribute('aria-activedescendant')); return el && el.getAttribute('data-id') }
  const click = (el, detail) => { const c = centre(el); const target = document.elementFromPoint(c.x, c.y) || el; mouse(target, 'click', c.x, c.y, { detail: detail || 1 }) }
  const { events } = probe
  const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
`
const on = (body: string): string => `${HELPERS}\n${body}`

beforeAll(async () => {
  page = await openBrowserPage({
    name: 'sidebar-tree-browser',
    width: 600,
    height: 620,
    ready: `document.querySelectorAll('[data-tree-ready]').length === 2`,
    body: `
<script client>
const events = { open: [], toggle: [], context: [] }
const selected = state('orders')
const filter = state('')
const groups = () => [
  { id: 'tables', label: 'Tables', items: [
    { id: 'customers', label: 'customers', icon: 'i-hugeicons-layout-table-01', count: 18204 },
    { id: 'orders', label: 'orders', icon: 'i-hugeicons-layout-table-01', count: 128377, children: [
      { id: 'orders.id', label: 'id', hint: 'bigint' },
      { id: 'orders.total', label: 'order_total', hint: 'decimal' },
    ] },
    { id: 'products', label: 'products', muted: true },
  ] },
  { id: 'views', label: 'Views', items: [{ id: 'open_orders', label: 'open_orders' }] },
  { id: 'framework', label: 'Framework', expanded: false, items: [{ id: 'jobs', label: 'jobs' }] },
]
window.probe = { events, selected, filter, groups }
</script>
<div style="width: 240px; height: 600px; float: left">
  <SidebarTree id="tree" label="Tables of shop" :selected="selected()" :filter="filter()" contextMenu @open="events.open.push($event)" @toggle="events.toggle.push($event)" @context="events.context.push($event)" />
</div>
<div style="width: 240px; height: 200px; float: left">
  <SidebarTree id="given" groups='[{"id":"g","label":"Given","items":[{"id":"a","label":"as a prop"}]}]' />
</div>`,
  })
})

beforeEach(async () => {
  await page.run(on(`
    probe.selected.set('orders')
    probe.filter.set('')
    api.setGroups([])
    api.setGroups(probe.groups())
    for (const name of Object.keys(events)) events[name].length = 0
  `))
  await page.run(on(`api.setExpanded('tables', true)`))
})

afterAll(() => page?.close())

describe('<SidebarTree>', () => {
  it('draws groups and rows the size they were designed', async () => {
    const found = await page.json(on(`return shown().map(el => [label(el), Math.round(el.getBoundingClientRect().height)])`))
    expect(found).toEqual([['Tables', 28], ['customers', 30], ['orders', 30], ['products', 30], ['Views', 28], ['open_orders', 30], ['Framework', 28]])
    const badge = await page.json(on(`const r = row('customers').querySelector('.stx-tree-badge').getBoundingClientRect(); return [r.width, r.height]`))
    expect(badge).toEqual([20, 16])
    expect(await page.json(on(`return row('customers').querySelector('.stx-tree-count').textContent`))).toBe('18,204')
  })

  it('takes its groups as a prop too', async () => {
    expect(await page.json(`return document.querySelector('#given [data-id="a"] .stx-tree-label').textContent`)).toBe('as a prop')
  })

  it('is a tree to a screen reader', async () => {
    await page.run(on(`api.setExpanded('orders', true)`))
    const found = await page.json(on(`
      const say = el => ['aria-level', 'aria-setsize', 'aria-posinset', 'aria-expanded', 'aria-selected'].map(name => el.getAttribute(name))
      return { role: tree.getAttribute('role'), name: tree.getAttribute('aria-label'), views: say(row('views')), orders: say(row('orders')), total: say(row('orders.total')), closed: say(row('framework')) }
    `))
    expect(found).toEqual({
      role: 'tree',
      name: 'Tables of shop',
      views: ['1', '3', '2', 'true', null],
      orders: ['2', '3', '2', 'true', 'true'],
      total: ['3', '2', '2', null, 'false'],
      closed: ['1', '3', '3', 'false', null],
    })
  })

  it('is one tab stop, on the selected row', async () => {
    const found = await page.json(on(`return { stops: tree.parentElement.querySelectorAll('[tabindex="0"], button, a').length, active: active() }`))
    expect(found).toEqual({ stops: 1, active: 'orders' })
  })

  it('opens on a click, and to keep on a double click', async () => {
    const opened = await page.json(on(`
      const el = row('customers')
      click(el, 1); click(el, 2); mouse(el, 'dblclick', centre(el).x, centre(el).y, { detail: 2 })
      return events.open.map(e => [e.item.id, e.group.id, e.keep])
    `))
    expect(opened).toEqual([['customers', 'tables', false], ['customers', 'tables', true]])
  })

  it('opens and closes a group, and an item from its chevron', async () => {
    const found = await page.json(on(`
      click(row('framework'))
      const chevron = row('orders').querySelector('.stx-tree-chevron').getBoundingClientRect()
      mouse(row('orders'), 'click', chevron.left + 4, chevron.top + 4, { detail: 1 })
      return { ids: shown().map(el => el.getAttribute('data-id')), told: events.toggle.map(e => [e.id, e.kind, e.expanded]), opened: events.open.length }
    `))
    expect(found.ids).toEqual(['tables', 'customers', 'orders', 'orders.id', 'orders.total', 'products', 'views', 'open_orders', 'framework', 'jobs'])
    expect(found.told).toEqual([['framework', 'group', true], ['orders', 'item', true]])
    expect(found.opened).toBe(0)
  })

  it('goes where the keys say', async () => {
    const path = await page.json(on(`
      api.focus()
      return ['ArrowRight', 'ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'End', 'Home', 'p', 'Enter'].map(key => { press(tree, key); return active() })
    `))
    expect(path).toEqual(['orders', 'orders.id', 'orders.total', 'orders', 'orders', 'tables', 'framework', 'tables', 'products', 'products'])
    expect(await page.json(on(`return events.open.map(e => [e.item.id, e.keep])`))).toEqual([['products', false]])
  })

  it('says where a menu belongs', async () => {
    const found = await page.json(on(`
      const c = centre(row('customers'))
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y })
      row('customers').dispatchEvent(event)
      press(tree, 'F10', { shiftKey: true })
      const box = row('customers').getBoundingClientRect()
      return { prevented: event.defaultPrevented, told: events.context.map(e => [e.item.id, e.x, e.y]), at: [Math.round(c.x), Math.round(c.y)], under: Math.round(box.bottom) }
    `))
    expect(found.prevented).toBe(true)
    expect(found.told[0]).toEqual(['customers', ...found.at])
    expect(found.told[1][2]).toBe(found.under)
  })

  it('filters, marks what matched and says when nothing does', async () => {
    await page.run(`probe.filter.set('order')`)
    expect(await page.until(`document.querySelectorAll('#tree mark').length === 3`)).toBe(true)
    const found = await page.json(on(`return { ids: shown().map(el => el.getAttribute('data-id')), marks: Array.from(tree.querySelectorAll('mark')).map(el => el.textContent), said: tree.parentElement.querySelector('[role="status"]').textContent }`))
    expect(found).toEqual({ ids: ['tables', 'orders', 'orders.total', 'views', 'open_orders'], marks: ['order', 'order', 'order'], said: '3 matches' })

    await page.run(`probe.filter.set('zzz')`)
    expect(await page.until(`document.querySelector('#tree').parentElement.hasAttribute('data-no-matches')`)).toBe(true)
    const none = await page.json(on(`const el = tree.parentElement.querySelector('[role="status"]'); return { text: el.textContent, seen: el.getBoundingClientRect().height > 10 }`))
    expect(none).toEqual({ text: 'Nothing matches "zzz"', seen: true })
  })

  it('writes what the host gave it as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"><b>bold</b> {{ 7 * 7 }}'
    const found = await page.json(on(`
      const text = ${JSON.stringify(hostile)}
      api.setGroups([{ id: 'g', label: text, items: [{ id: 'a', label: text, hint: text, count: text, icon: '"><img src=x onerror="window.__pwned=1">' }] }])
      const read = () => ({ html: tree.querySelectorAll('img, b, script').length, group: label(row('g')), label: label(row('a')), hint: row('a').querySelector('.stx-tree-hint').textContent, count: row('a').querySelector('.stx-tree-count').textContent })
      const plain = read()
      api.setFilter('<b>')
      const marked = { ...read(), marks: Array.from(tree.querySelectorAll('mark')).map(el => el.textContent) }
      api.setFilter('')
      return new Promise(done => setTimeout(() => done({ plain, marked, later: read(), pwned: window.__pwned === undefined }), 60))
    `))
    const clean = { html: 0, group: hostile, label: hostile, hint: hostile, count: hostile }
    expect(found.plain).toEqual(clean)
    expect(found.marked).toEqual({ ...clean, marks: ['<b>'] })
    expect(found.later).toEqual(clean)
    expect(found.pwned).toBe(true)
  })

  it('keeps its scroll position and the row under the keyboard when the data is refreshed', async () => {
    const found = await page.json(on(`
      const many = () => [{ id: 'g', label: 'Tables', items: Array.from({ length: 500 }, (_, i) => ({ id: 't' + i, label: 'table_' + i })) }]
      api.setGroups(many())
      api.reveal('t300')
      const before = tree.scrollTop
      api.setGroups(many())
      return { moved: tree.scrollTop - before, scrolled: before > 5000, active: active() }
    `))
    expect(found).toEqual({ moved: 0, scrolled: true, active: 't300' })
  })

  it('shows 5,000 rows with a few dozen elements, and scrolls through them without a long frame', async () => {
    const found = await page.json(on(`
      const groups = [{ id: 'g', label: 'Tables', items: Array.from({ length: 5000 }, (_, i) => ({ id: 't' + i, label: 'table_' + i, icon: 'i-x', count: i })) }]
      const start = performance.now()
      api.setGroups(groups)
      const load = performance.now() - start
      let most = 0
      const step = 1550
      return (async () => {
        for (let top = 0; top < tree.scrollHeight; top += step) {
          tree.scrollTop = top
          await frame()
          most = Math.max(most, tree.querySelectorAll('*').length)
        }
        // Drawing a whole new screen, measured on its own: this is what a frame of a fast scroll costs.
        const cost = []
        for (let i = 0; i < 60; i++) {
          const before = performance.now()
          tree.scrollTop = (i * 7919) % 150000
          api.tree().render()
          cost.push(performance.now() - before)
        }
        cost.sort((a, b) => a - b)
        tree.scrollTop = tree.scrollHeight
        api.tree().render()
        const before = performance.now()
        api.setFilter('table_49')
        const filter = performance.now() - before
        const last = { rows: shown().length }
        api.setFilter('')
        return { load, most, median: cost[30], filter, last, height: tree.scrollHeight }
      })()
    `))
    expect(found.height).toBeGreaterThan(5000 * 31)
    // Each row is its element and the few inside it, for what fits in 600 pixels and a margin.
    expect(found.most).toBeLessThan(350)
    expect(found.load).toBeLessThan(200)
    expect(found.median).toBeLessThan(16)
    expect(found.filter).toBeLessThan(200)
  })

  it('has the last row in view at the end of the list', async () => {
    const last = await page.json(on(`
      api.setGroups([{ id: 'g', label: 'Tables', items: Array.from({ length: 5000 }, (_, i) => ({ id: 't' + i, label: 'table_' + i })) }])
      api.focus(); press(tree, 'End')
      const box = row('t4999').getBoundingClientRect()
      return { active: active(), inside: box.bottom <= tree.getBoundingClientRect().bottom }
    `))
    expect(last).toEqual({ active: 't4999', inside: true })
  })

  it('raises no script errors', async () => {
    expect(await page.errors()).toEqual([])
  })
})

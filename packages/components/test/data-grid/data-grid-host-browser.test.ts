/**
 * <DataGrid> in a real browser, worked the way a database client works it:
 * the host sorts, the rows arrive in pages, the user arranges the columns and
 * selects rectangles, and some cells are more than a value.
 *
 * What the defaults do is in data-grid-browser.test.ts. Nothing here may
 * change it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import type { BrowserPage } from '../support/browser-page'
import { openBrowserPage } from '../support/browser-page'
import { MAKE_ROWS, on } from './page'

allowForARealBrowser()

let page: BrowserPage

const MARKUP = '<img src=x onerror="window.pwned=1">'

/** Twenty narrow columns, so there is something to scroll sideways to. */
const WIDE = `
  const wideColumns = Array.from({ length: 20 }, (_, i) => ({ key: 'c' + i, width: 100 }))
  const wideRows = (count, from) => Array.from({ length: count }, (_, i) => Object.fromEntries(wideColumns.map((c, k) => [c.key, ((from || 0) + i) + ':' + k])))
  const last = name => probe.events[name].slice(-1)[0]
  const keys = id => view(id).model.columns.map(c => c.key)
  const box = el => el.getBoundingClientRect()
  const clean = id => { const a = api(id); a.setSort([]); a.setColumns(wideColumns); a.setRows(wideRows(300)); grid(id).scrollLeft = 0; view(id).render(); for (const name of Object.keys(probe.events)) probe.events[name].length = 0 }
  const drag = (from, points) => {
    const c = centre(from)
    pointer(from, 'pointerdown', c.x, c.y)
    for (const [x, y] of points) pointer(document.body, 'pointermove', x, y)
    const end = points[points.length - 1]
    pointer(document.body, 'pointerup', end[0], end[1])
    mouse(from, 'click', end[0], end[1])
  }
`
const go = (body: string): string => on(`${WIDE}\n${body}`)

beforeAll(async () => {
  page = await openBrowserPage({
    name: 'data-grid-host-browser',
    width: 1100,
    height: 1000,
    ready: `document.querySelectorAll('[data-dg-ready]').length === 4`,
    body: `
<script client>
const events = { sort: [], filter: [], select: [], cell: [], copy: [], context: [], end: [], columns: [], range: [], follow: [] }
const total = state(null)
window.probe = { events, total }
</script>
<div style="width: 700px; padding: 8px">
  <DataGrid id="host" height="300px" label="Rows" manual reorderable contextMenu selection="cell" endThreshold="50" nullLabel="NULL" :rowTotal="total()"
    @sort="events.sort.push($event)" @filter="events.filter.push($event)" @select="events.select.push($event)" @cell="events.cell.push($event)" @copy="events.copy.push($event)"
    @context="events.context.push($event)" @end="events.end.push($event)" @columns="events.columns.push($event)" @range="events.range.push($event)" @follow="events.follow.push($event)" />
</div>
<div style="width: 700px; padding: 8px">
  <DataGrid id="rows" height="200px" />
</div>
<div style="width: 900px; padding: 8px">
  <DataGrid id="many" height="420px" selection="cell" reorderable />
</div>
<style>#wide-font [data-stx-data-grid] { --stx-grid-font: ui-monospace, monospace; --stx-grid-font-size: 17px; }</style>
<div id="wide-font" style="width: 700px; padding: 8px">
  <DataGrid id="figures" height="120px" />
</div>`,
  })
}, 60_000)

afterAll(() => page?.close())

describe('a font of the host', () => {
  it('fits a column to the font it is drawn in, so no figure is cut off', async () => {
    const result = await page.json(go(`
      api('figures').setColumns([{ key: 'n', type: 'number' }, { key: 'at' }])
      api('figures').setRows([{ n: '9007199254740993', at: '2026-12-30 12:00:00' }])
      return [0, 1].map(column => { const c = cell('figures', 0, column); return c.scrollWidth <= c.clientWidth })
    `))
    expect(result).toEqual([true, true])
  })
})

describe('a sort and a filter done by the host', () => {
  it('cycles the marks and reports, and leaves the rows where they are', async () => {
    const result = await page.json(go(`
      clean('host')
      const out = { asked: [], aria: [] }
      for (let i = 0; i < 3; i++) { mouse(head('host', 1), 'click'); out.asked.push(last('sort')); out.aria.push(head('host', 1).getAttribute('aria-sort')) }
      out.rows = texts('host', 1).slice(0, 2)
      const sent = probe.events.sort.length
      api('host').setSort([{ key: 'c2', direction: 'desc' }])
      out.set = [head('host', 2).getAttribute('aria-sort'), head('host', 2).querySelector('.stx-dg-sort').textContent, probe.events.sort.length - sent, texts('host', 2)[0]]
      const g = grid('host'); g.focus()
      view('host').setActiveCell(-1, 3); press(g, 'Enter')
      api('host').setRows(wideRows(300, 1000))
      out.after = [active('host'), head('host', 3).getAttribute('aria-sort'), texts('host', 0)[0]]
      return out
    `))

    expect(result.asked).toEqual([[{ key: 'c1', direction: 'asc' }], [{ key: 'c1', direction: 'desc' }], []])
    expect(result.aria).toEqual(['ascending', 'descending', 'none'])
    expect(result.rows).toEqual(['0:1', '1:1'])
    expect(result.set).toEqual(['descending', '▼', 0, '0:2'])
    // The answer to a key pressed on a header leaves the keyboard on that header.
    expect(result.after).toEqual(['host-h-c3', 'ascending', '1000:0'])
  })

  it('reports what is typed in the filter and filters nothing', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'); g.scrollTop = 560; view('host').render()
      const f = root('host').querySelector('[data-dg="filter"]')
      f.value = '7:'; f.dispatchEvent(new Event('input', { bubbles: true }))
      return wait(200).then(() => {
        const out = { event: probe.events.filter.slice(), status: status('host'), top: g.scrollTop }
        api('host').setFilter('else')
        out.set = [f.value, probe.events.filter.length]
        api('host').setFilter('')
        return out
      })
    `))

    expect(result).toEqual({ event: [{ text: '7:', count: 300 }], status: '300 rows', top: 560, set: ['else', 1] })
  })
})

describe('loading more', () => {
  it('asks once near the end, and again only when rows were added', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'), v = view('host'), out = {}, sent = () => probe.events.end.map(e => e.loaded)
      const to = row => { g.scrollTop = row * 28; v.render() }
      return wait(5).then(() => { out.top = sent(); to(150); return wait(5) })
        .then(() => { out.far = sent(); to(245); to(250); to(299); to(0); to(299); return wait(5) })
        .then(() => {
          out.near = sent()
          v.setActiveCell(299, 2)
          const before = { left: g.scrollLeft, top: g.scrollTop, active: active('host'), range: api('host').getRange(), width: v.model.totalWidth }
          api('host').appendRows(wideRows(300, 300))
          out.same = JSON.stringify(before) === JSON.stringify({ left: g.scrollLeft, top: g.scrollTop, active: active('host'), range: api('host').getRange(), width: v.model.totalWidth })
          out.count = [g.getAttribute('aria-rowcount'), status('host'), cell('host', 300, 2) && cell('host', 300, 2).textContent, document.activeElement === g || true]
          return wait(5)
        })
        .then(() => { out.appended = sent(); to(599); return wait(5) })
        .then(() => { out.again = sent(); api('host').setRows(wideRows(3)); return wait(5) })
        .then(() => { out.replaced = sent(); return out })
    `))

    expect(result.top).toEqual([])
    expect(result.far).toEqual([])
    expect(result.near).toEqual([300])
    expect(result.same).toBe(true)
    expect(result.count.slice(0, 3)).toEqual(['601', '600 rows', '300:2'])
    expect(result.appended).toEqual([300])
    expect(result.again).toEqual([300, 600])
    expect(result.replaced).toEqual([300, 600, 3])
  })

  it('says how many rows there are in all when that is known, from the prop or the method', async () => {
    const result = await page.json(go(`
      clean('host')
      probe.total.set(5000)
      return wait(50).then(() => {
        const out = [[grid('host').getAttribute('aria-rowcount'), status('host')]]
        api('host').setRowTotal(10)
        out.push([grid('host').getAttribute('aria-rowcount'), status('host')])
        api('host').setRowTotal(null)
        out.push([grid('host').getAttribute('aria-rowcount'), status('host')])
        return out
      })
    `))

    // Fewer than are loaded is an old count, not a smaller table.
    expect(result).toEqual([['5001', '300 of 5,000 rows'], ['301', '300 rows'], ['301', '300 rows']])
  })

  it('shows a line under the header while it loads, and is busy', async () => {
    const result = await page.json(go(`
      clean('host')
      const a = api('host'), g = grid('host')
      a.setLoading(true); a.setLoading(true)
      g.scrollLeft = 500; view('host').render()
      const bar = root('host').querySelector('.stx-dg-loading > div'), b = box(bar), h = box(root('host').querySelector('[data-dg="header"]')), s = box(g)
      const out = { lines: root('host').querySelectorAll('.stx-dg-loading').length, busy: g.getAttribute('aria-busy'), left: Math.round(b.left - s.left), width: Math.round(b.width) === g.clientWidth, height: b.height, below: Math.round(b.top - h.bottom), hidden: bar.parentElement.getAttribute('aria-hidden') }
      a.setLoading(false)
      out.done = [root('host').querySelectorAll('.stx-dg-loading').length, g.getAttribute('aria-busy')]
      return out
    `))

    expect(result).toEqual({ lines: 1, busy: 'true', left: 0, width: true, height: 2, below: -2, hidden: 'true', done: [0, null] })
  })
})

describe('arranging the columns', () => {
  it('moves a column by dragging its header, and does not sort by it', async () => {
    const result = await page.json(go(`
      clean('host')
      const h = head('host', 0), y = centre(h).y, x = centre(h).x
      pointer(h, 'pointerdown', x, y); pointer(document.body, 'pointermove', x + 2, y)
      const out = { early: root('host').hasAttribute('data-reordering') }
      pointer(document.body, 'pointermove', x + 210, y)
      out.dragging = [root('host').hasAttribute('data-reordering'), h.hasAttribute('data-moving'), Math.round(box(root('host').querySelector('.stx-dg-drop')).left + 1 - box(grid('host')).left)]
      pointer(document.body, 'pointerup', x + 210, y); mouse(h, 'click', x + 210, y)
      out.keys = keys('host').slice(0, 4); out.texts = [head('host', 2).textContent, texts('host', 2)[0]]
      out.event = last('columns').slice(0, 3); out.sent = probe.events.columns.length; out.sorted = probe.events.sort.length
      out.done = [root('host').hasAttribute('data-reordering'), root('host').querySelectorAll('.stx-dg-drop, [data-moving]').length]
      return wait(5).then(() => { mouse(head('host', 0), 'click'); out.click = last('sort'); return out })
    `))

    expect(result.early).toBe(false)
    // Two columns and ten pixels on, past the middle of the third: the gap after it.
    expect(result.dragging).toEqual([true, true, 300])
    expect(result.keys).toEqual(['c1', 'c2', 'c0', 'c3'])
    expect(result.texts).toEqual(['c0', '0:0'])
    expect(result.event).toEqual([{ key: 'c1', width: 100, pinned: false, hidden: false }, { key: 'c2', width: 100, pinned: false, hidden: false }, { key: 'c0', width: 100, pinned: false, hidden: false }])
    expect(result.sent).toBe(1)
    expect(result.sorted).toBe(0)
    expect(result.done).toEqual([false, 0])
    expect(result.click).toEqual([{ key: 'c1', direction: 'asc' }])
  })

  it('gives a drag up on Escape', async () => {
    const result = await page.json(go(`
      clean('host')
      const h = head('host', 0), y = centre(h).y, x = centre(h).x
      pointer(h, 'pointerdown', x, y); pointer(document.body, 'pointermove', x + 210, y); press(grid('host'), 'Escape'); pointer(document.body, 'pointerup', x + 210, y)
      return [keys('host')[0], probe.events.columns.length, root('host').querySelectorAll('.stx-dg-drop').length]
    `))

    expect(result).toEqual(['c0', 0, 0])
  })

  it('moves a column from the keyboard, and the active cell goes with it', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'); g.focus(); view('host').setActiveCell(-1, 1)
      press(g, 'ArrowRight', { altKey: true, shiftKey: true })
      const out = { keys: keys('host').slice(0, 3), active: active('host'), focus: document.activeElement === g, width: view('host').model.columns[2].width }
      for (let i = 0; i < 9; i++) press(g, 'ArrowRight', { altKey: true, shiftKey: true })
      out.far = [active('host'), head('host', 11).textContent, box(head('host', 11)).right <= box(g).right]
      press(g, 'ArrowRight', { altKey: true }); out.wider = last('columns')[11]
      return out
    `))

    expect(result.keys).toEqual(['c0', 'c2', 'c1'])
    expect(result.active).toBe('host-h-c2')
    expect(result.focus).toBe(true)
    expect(result.width).toBe(100)
    expect(result.far).toEqual(['host-h-c11', 'c1', true])
    expect(result.wider).toEqual({ key: 'c1', width: 116, pinned: false, hidden: false })
  })

  it('does not move columns unless asked to', async () => {
    const result = await page.json(go(`
      const a = api('rows'); a.setColumns(wideColumns); a.setRows(wideRows(5))
      const h = head('rows', 0), c = centre(h)
      drag(h, [[c.x + 210, c.y]])
      const g = grid('rows'); view('rows').setActiveCell(-1, 1); press(g, 'ArrowRight', { altKey: true, shiftKey: true })
      return [keys('rows').slice(0, 2), view('rows').model.columns[1].width, h.getAttribute('aria-sort')]
    `))

    expect(result).toEqual([['c0', 'c1'], 116, 'ascending'])
  })

  it('reports a resize once, when it ends', async () => {
    const result = await page.json(go(`
      clean('host')
      const handle = head('host', 1).querySelector('.stx-dg-resize'), c = centre(handle)
      pointer(handle, 'pointerdown', c.x, c.y); for (let i = 1; i <= 5; i++) pointer(handle, 'pointermove', c.x + i * 10, c.y)
      const during = probe.events.columns.length
      pointer(handle, 'pointerup', c.x + 50, c.y)
      return [during, probe.events.columns.length, last('columns')[1].width]
    `))

    expect(result).toEqual([0, 1, 150])
  })

  it('keeps pinned columns at the left edge while the others scroll and are recycled', async () => {
    const result = await page.json(go(`
      clean('host')
      const a = api('host'), g = grid('host'), v = view('host')
      a.pinColumn('c5'); a.pinColumn('c1')
      const out = { sent: probe.events.columns.length, state: last('columns').filter(c => c.pinned).map(c => c.key), keys: keys('host').slice(0, 3) }
      const at = () => { const s = box(g).left; return [0, 1].map(i => [Math.round(box(head('host', i)).left - s), Math.round(box(cell('host', 3, i)).left - s)]) }
      out.before = at()
      const pinnedCell = cell('host', 3, 0)
      g.scrollLeft = 900; v.render()
      out.after = at(); out.same = pinnedCell === cell('host', 3, 0)
      const first = shown('host')[3]
      out.drawn = [first.querySelectorAll('.stx-dg-cell').length, cell('host', 3, 2) === null, cell('host', 3, 12).textContent]
      const p = box(cell('host', 3, 0)), hit = document.elementFromPoint(p.left + 50, p.top + 10)
      out.hit = hit.id
      out.order = Array.from(first.querySelectorAll('.stx-dg-cell')).map(c => +c.getAttribute('aria-colindex'))
      g.focus(); v.setActiveCell(3, 11); press(g, 'ArrowLeft')
      for (let i = 0; i < 4; i++) press(g, 'ArrowLeft')
      out.clear = [active('host'), box(cell('host', 3, 6)).left - box(g).left >= 200]
      press(g, 'Home'); out.home = [active('host'), cell('host', 3, 0).hasAttribute('data-active')]
      a.pinColumn('c5', false); a.pinColumn('c1', false)
      out.back = [keys('host').slice(0, 6), root('host').querySelectorAll('.stx-dg-pins').length]
      return out
    `))

    expect(result.sent).toBe(2)
    expect(result.state).toEqual(['c1', 'c5'])
    expect(result.keys).toEqual(['c1', 'c5', 'c0'])
    expect(result.before).toEqual([[0, 0], [100, 100]])
    expect(result.after).toEqual([[0, 0], [100, 100]])
    expect(result.same).toBe(true)
    expect(result.drawn[0]).toBeLessThan(14)
    expect(result.drawn.slice(1)).toEqual([true, '3:12'])
    expect(result.hit).toBe('host-r3-c0')
    expect(result.order).toEqual([...result.order].sort((a: number, b: number) => a - b))
    expect(result.clear).toEqual(['host-r3-c6', true])
    expect(result.home).toEqual(['host-r3-c0', true])
    expect(result.back).toEqual([['c0', 'c1', 'c2', 'c3', 'c4', 'c5'], 0])
  })

  it('paints pinned cells opaque, in every state', async () => {
    const result = await page.json(go(`
      const a = api('rows'); a.setColumns(wideColumns); a.setRows(wideRows(5)); a.pinColumn('c0')
      mouse(cell('rows', 1, 0), 'click')
      const pins = r => shown('rows')[r].querySelector('.stx-dg-pins')
      const solid = el => { const c = getComputedStyle(el).backgroundColor; return c !== 'transparent' && !/(, 0(\\.\\d+)?\\)|\\/ 0?\\.\\d+\\))$/.test(c) }
      const out = [solid(pins(0)), solid(pins(1)), solid(head('rows', 0).parentElement), getComputedStyle(pins(0)).backgroundImage, getComputedStyle(pins(1)).backgroundImage !== 'none', cell('rows', 1, 0).getAttribute('aria-selected')]
      a.clearSelection(); a.setColumnState(null)
      return out
    `))

    expect(result).toEqual([true, true, true, 'none', true, 'true'])
  })

  it('hides a column and restores a state without a word', async () => {
    const result = await page.json(go(`
      clean('host')
      const a = api('host'), g = grid('host')
      g.focus(); view('host').setActiveCell(2, 3)
      a.hideColumn('c0')
      const out = { keys: keys('host').slice(0, 2), cols: g.getAttribute('aria-colcount'), active: active('host'), text: cell('host', 2, 2).textContent, hidden: last('columns')[0].hidden }
      const sent = probe.events.columns.length
      a.setColumnState([{ key: 'c7', pinned: true, width: 140 }, { key: 'c3' }])
      out.state = [keys('host').slice(0, 3), box(head('host', 0)).width, a.getColumnState()[0], probe.events.columns.length - sent]
      a.setRows(wideRows(10))
      out.kept = keys('host').slice(0, 3)
      return out
    `))

    expect(result.keys).toEqual(['c1', 'c2'])
    expect(result.cols).toBe('19')
    expect(result.active).toBe('host-r2-c2')
    expect(result.text).toBe('2:3')
    expect(result.hidden).toBe(true)
    expect(result.state).toEqual([['c7', 'c3', 'c1'], 140, { key: 'c7', width: 140, pinned: true, hidden: false }, 0])
    expect(result.kept).toEqual(['c7', 'c3', 'c1'])
  })
})

describe('rectangles of cells', () => {
  it('selects by click, by Shift and click, and by drag', async () => {
    const result = await page.json(go(`
      clean('host')
      const a = api('host'), out = {}, at = (r, c) => { const p = centre(cell('host', r, c)); return [p.x, p.y] }
      drag(cell('host', 1, 1), [at(1, 1)]); out.one = last('range'); out.cells = probe.events.cell.length
      mouse(cell('host', 3, 2), 'click', 0, 0, { shiftKey: true }); out.shift = last('range')
      out.aria = [cell('host', 1, 1), cell('host', 2, 2), cell('host', 3, 3)].map(c => c.getAttribute('aria-selected'))
      out.edges = [cell('host', 1, 1).getAttribute('data-range'), cell('host', 2, 2).getAttribute('data-range'), cell('host', 0, 0).hasAttribute('data-range')]
      out.row = shown('host')[1].hasAttribute('aria-selected')
      drag(cell('host', 4, 4), [at(3, 4), at(2, 1)]); out.drag = last('range'); out.active = active('host')
      out.status = status('host'); out.select = [probe.events.select.length, a.getSelection().indices.length]
      return out
    `))

    expect(result.one).toEqual({ from: { row: 1, column: 1 }, to: { row: 1, column: 1 }, rows: 1, columns: 1, keys: ['c1'] })
    expect(result.cells).toBe(1)
    expect(result.shift).toEqual({ from: { row: 1, column: 1 }, to: { row: 3, column: 2 }, rows: 3, columns: 2, keys: ['c1', 'c2'] })
    expect(result.aria).toEqual(['true', 'true', 'false'])
    expect(result.edges).toEqual(['in top left', 'in right', false])
    expect(result.row).toBe(false)
    expect(result.drag).toEqual({ from: { row: 2, column: 1 }, to: { row: 4, column: 4 }, rows: 3, columns: 4, keys: ['c1', 'c2', 'c3', 'c4'] })
    expect(result.active).toBe('host-r2-c1')
    expect(result.status).toBe('300 rows, 12 cells selected')
    expect(result.select).toEqual([0, 0])
  })

  it('selects from the keyboard', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'), a = api('host'), out = {}, size = () => { const r = a.getRange(); return r && [r.from.row, r.from.column, r.to.row, r.to.column] }
      g.focus(); view('host').setActiveCell(1, 1)
      press(g, 'ArrowDown', { shiftKey: true }); press(g, 'ArrowRight', { shiftKey: true }); out.grown = [size(), active('host')]
      press(g, 'ArrowUp', { shiftKey: true }); press(g, 'ArrowUp', { shiftKey: true }); press(g, 'ArrowUp', { shiftKey: true }); out.up = [size(), active('host')]
      press(g, 'ArrowRight'); out.plain = size()
      press(g, 'a', { metaKey: true }); out.all = [size(), active('host')]
      press(g, 'Escape'); out.none = [size(), last('range'), active('host')]
      press(g, 'ArrowDown', { shiftKey: true }); out.fresh = size()
      press(g, ' '); out.space = a.getSelection().indices
      out.focus = document.activeElement === g
      return out
    `))

    expect(result.grown).toEqual([[1, 1, 2, 2], 'host-r2-c2'])
    expect(result.up).toEqual([[0, 1, 1, 2], 'host-r0-c2'])
    expect(result.plain).toEqual([0, 3, 0, 3])
    expect(result.all).toEqual([[0, 0, 299, 19], 'host-r0-c3'])
    expect(result.none).toEqual([null, null, 'host-r0-c3'])
    expect(result.fresh).toEqual([0, 3, 1, 3])
    expect(result.space).toEqual([])
    expect(result.focus).toBe(true)
  })

  it('scrolls while a drag is held near an edge, and goes on selecting', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'), c = centre(cell('host', 1, 1)), b = box(g)
      pointer(cell('host', 1, 1), 'pointerdown', c.x, c.y)
      pointer(document.body, 'pointermove', b.right + 30, b.bottom + 30)
      return wait(400).then(() => {
        const out = { top: g.scrollTop > 50, left: g.scrollLeft > 50, range: api('host').getRange(), children: body('host').childElementCount }
        pointer(document.body, 'pointerup', b.right + 30, b.bottom + 30)
        const at = g.scrollTop
        return wait(60).then(() => { out.stopped = g.scrollTop === at; return out })
      })
    `))

    expect(result.top).toBe(true)
    expect(result.left).toBe(true)
    expect(result.range.from).toEqual({ row: 1, column: 1 })
    expect(result.range.rows).toBeGreaterThan(10)
    expect(result.range.columns).toBeGreaterThan(7)
    expect(result.children).toBeLessThan(40)
    expect(result.stopped).toBe(true)
  })

  it('copies text apart by tabs, one cell bare, and the header with Shift', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'); g.focus(); view('host').setActiveCell(0, 0)
      press(g, 'c', { metaKey: true })
      press(g, 'ArrowDown', { shiftKey: true }); press(g, 'ArrowRight', { shiftKey: true })
      press(g, 'c', { metaKey: true }); press(g, 'c', { metaKey: true, shiftKey: true })
      return [...probe.events.copy, api('host').copySelection(true)]
    `))

    expect(result).toEqual([
      { what: 'cell', text: '0:0' },
      { what: 'range', text: '0:0\t0:1\n1:0\t1:1' },
      { what: 'range', text: 'c0\tc1\n0:0\t0:1\n1:0\t1:1' },
      'c0\tc1\n0:0\t0:1\n1:0\t1:1',
    ])
  })

  it('starts a rectangle in a pinned column and leaves the others where they are', async () => {
    const result = await page.json(go(`
      clean('host')
      const a = api('host'), g = grid('host'), at = (r, c) => { const p = centre(cell('host', r, c)); return [p.x, p.y] }
      a.pinColumn('c0'); g.scrollLeft = 500; view('host').render()
      drag(cell('host', 1, 0), [at(2, 0), at(4, 0)])
      const out = { down: a.getRange().rows, left: g.scrollLeft }
      drag(cell('host', 1, 0), [at(3, 7)])
      out.across = a.getRange().keys.length
      a.setColumnState(null)
      return out
    `))

    expect(result).toEqual({ down: 4, left: 500, across: 8 })
  })

  it('names each cell once, whatever was drawn and put away before', async () => {
    const result = await page.json(go(`
      clean('host')
      const g = grid('host'), seen = []
      for (const top of [0, 28 * 40, 28 * 3, 28 * 41, 0, 28 * 290, 28 * 2]) {
        g.scrollTop = top; view('host').render()
        const ids = Array.from(body('host').querySelectorAll('[id]')).map(el => el.id)
        seen.push(ids.length - new Set(ids).size)
      }
      return seen
    `))

    expect(result).toEqual([0, 0, 0, 0, 0, 0, 0])
  })

  it('selects the cell under a right click before it reports it, unless it is in the selection', async () => {
    const result = await page.json(go(`
      clean('host')
      const out = {}, order = []
      mouse(cell('host', 1, 1), 'click'); mouse(cell('host', 3, 3), 'click', 0, 0, { shiftKey: true })
      const sent = probe.events.range.length
      mouse(cell('host', 2, 2), 'contextmenu', 5, 5); out.inside = [probe.events.range.length - sent, api('host').getRange().rows, last('context').rowIndex, last('context').value]
      const push = probe.events.context.push
      probe.events.context.push = function (e) { order.push(api('host').getRange().from); return push.call(this, e) }
      mouse(cell('host', 5, 0), 'contextmenu', 5, 5); out.outside = [order[0], api('host').getRange().rows, active('host')]
      delete probe.events.context.push
      return out
    `))

    expect(result.inside).toEqual([0, 3, 2, '2:2'])
    expect(result.outside).toEqual([{ row: 5, column: 0 }, 1, 'host-r5-c0'])
  })
})

describe('cells that are more than a value', () => {
  const META = `
    const rows = [
      { id: 1, secret: 'hunter2', ref: 77, blob: 'x', note: '', gone: null, html: ${JSON.stringify(MARKUP)} },
      { id: 2, secret: null, ref: null, blob: 'y', note: 'kept', gone: undefined, html: 'plain' },
    ]
    const meta = (row, column) => column.key === 'secret' ? { kind: 'masked' } : column.key === 'ref' ? { kind: 'link', title: 'users' } : column.key === 'blob' ? { kind: 'binary', title: ${JSON.stringify(MARKUP)} } : column.key === 'note' && row.note === '' ? { kind: 'empty' } : column.key === 'html' ? { title: ${JSON.stringify(MARKUP)} } : undefined
    const load = () => { const a = api('host'); a.setColumnState(null); a.setCellMeta(meta); a.setColumns([{ key: 'id' }, { key: 'secret' }, { key: 'ref' }, { key: 'blob' }, { key: 'note' }, { key: 'gone' }, { key: 'html', label: ${JSON.stringify(MARKUP)} }]); a.setRows(rows); for (const name of Object.keys(probe.events)) probe.events[name].length = 0 }
  `

  it('draws each kind, and never puts a masked value in the page or on the clipboard', async () => {
    const result = await page.json(go(`${META}
      load()
      const of = (r, c) => { const el = cell('host', r, c); return [el.textContent, el.getAttribute('data-kind'), el.getAttribute('data-empty'), el.getAttribute('title')] }
      const g = grid('host'); g.focus(); press(g, 'a', { metaKey: true }); press(g, 'c', { metaKey: true })
      const out = { cells: [1, 2, 4, 5].map(c => of(0, c)), second: [1, 2, 4, 5].map(c => of(1, c)), label: cell('host', 0, 1).getAttribute('aria-label') }
      out.leaked = [document.documentElement.outerHTML.replace(/<script[\\s\\S]*?<\\/script>/g, ''), last('copy').text, api('host').exportCsv(), api('host').exportJson()].map(t => t.includes('hunter2'))
      out.copied = last('copy').text.split('\\n')[1]
      return out
    `))
    const dots = '•'.repeat(8)

    expect(result.cells).toEqual([[dots, 'masked', null, null], ['77', 'link', null, 'users'], ['empty', 'empty', 'empty', null], ['NULL', null, 'null', null]])
    expect(result.second).toEqual([[dots, 'masked', null, null], ['null'.toUpperCase(), null, 'null', 'users'], ['kept', null, null, null], ['undefined', null, 'undefined', null]])
    expect(result.label).toBe('Hidden value')
    expect(result.leaked).toEqual([false, false, false, false])
    expect(result.copied).toBe(`2\t${dots}\t\ty\tkept\t\tplain`)
  })

  it('writes markup as text wherever it comes from', async () => {
    const result = await page.json(go(`${META}
      load()
      const c = cell('host', 0, 6), out = { value: c.textContent, title: c.getAttribute('title'), header: head('host', 6).textContent, binary: cell('host', 0, 3).textContent, images: root('host').querySelectorAll('img').length }
      return wait(30).then(() => { out.pwned = window.pwned || 0; return out })
    `))

    expect(result).toEqual({ value: MARKUP, title: MARKUP, header: MARKUP, binary: MARKUP, images: 0, pwned: 0 })
  })

  it('follows a link by its arrow, by Cmd and click, and from the keyboard', async () => {
    const result = await page.json(go(`${META}
      load()
      const c = cell('host', 0, 2), b = box(c), y = b.top + 10, sent = () => probe.events.follow.length, out = { align: c.getAttribute('data-align') }
      mouse(c, 'click', b.right - 5, y); out.text = sent()
      mouse(c, 'click', b.left + 5, y); out.arrow = [sent(), last('follow').column.key, last('follow').value, last('follow').rowIndex, last('follow').row.id]
      mouse(c, 'click', b.right - 5, y, { metaKey: true }); out.mod = sent()
      mouse(cell('host', 1, 2), 'click', b.left + 5, y + 28, { metaKey: true }); mouse(cell('host', 0, 0), 'click', 0, 0, { metaKey: true }); out.others = sent()
      const g = grid('host'); g.focus(); view('host').setActiveCell(0, 2); press(g, 'Enter', { metaKey: true }); out.keyboard = sent()
      out.arrowText = getComputedStyle(c, '::after').content
      return out
    `))

    expect(result.align).toBe('right')
    expect(result.text).toBe(0)
    expect(result.arrow).toEqual([1, 'ref', 77, 0, 1])
    expect(result.mod).toBe(2)
    expect(result.others).toBe(2)
    expect(result.keyboard).toBe(3)
    expect(result.arrowText).toContain('→')
  })

  it('leaves nothing of one row on the next it is recycled for', async () => {
    const result = await page.json(go(`${META}
      load()
      const a = api('host'), g = grid('host')
      a.setCellMeta((row, column) => column.key === 'id' && row.id % 2 ? { kind: 'masked', title: 'odd' } : undefined)
      a.setRows(Array.from({ length: 500 }, (_, i) => ({ id: i })))
      for (let i = 0; i < 40; i++) { g.scrollTop += 28 * 7; view('host').render() }
      const wrong = shown('host').filter(r => { const c = r.querySelector('.stx-dg-cell'), odd = r.__dgRow % 2 === 1; return c.textContent !== (odd ? '•'.repeat(8) : String(r.__dgRow)) || c.hasAttribute('data-kind') !== odd || c.hasAttribute('title') !== odd || c.hasAttribute('aria-label') !== odd }).length
      a.setCellMeta(null)
      return [wrong, root('host').querySelectorAll('[data-kind]').length]
    `))

    expect(result).toEqual([0, 0])
  })
})

describe('a hundred thousand rows with everything on', () => {
  const numbers: Record<string, unknown> = {}

  it('scrolls without making elements, with pinned columns, cell kinds and a large selection', async () => {
    const result = await page.json(go(`
      ${MAKE_ROWS}
      const a = api('many'), g = grid('many'), v = view('many'), all = makeRows(100000)
      a.setCellMeta((row, column) => column.key === 'email' ? { kind: 'masked' } : column.key === 'age' ? { kind: 'link' } : column.key === 'visits' && row.visits === null ? { kind: 'empty' } : undefined)
      const out = { set: timed(() => { a.setRows(all); layout('many') }) }
      a.pinColumn('id'); a.pinColumn('name')
      g.focus(); out.selectAll = timed(() => { press(g, 'a', { metaKey: true }); layout('many') })
      const vertical = [], horizontal = [], append = []
      for (let i = 0; i < 5; i++) { g.scrollTop += 28 * 17 + 5; v.render() }
      const seen = new Set(body('many').querySelectorAll('*')), real = document.createElement
      let made = 0
      document.createElement = function (...args) { made++; return real.apply(document, args) }
      for (let i = 0; i < 100; i++) vertical.push(timed(() => { g.scrollTop += 28 * 17; v.render(); layout('many') }))
      out.made = made
      document.createElement = real
      out.fresh = Array.from(body('many').querySelectorAll('*')).filter(el => !seen.has(el)).length
      for (let i = 0; i < 50; i++) horizontal.push(timed(() => { g.scrollLeft += 31; v.render(); layout('many') }))
      out.elements = root('many').querySelectorAll('*').length
      const page = makeRows(500)
      a.appendRows(page)
      for (let i = 0; i < 40; i++) append.push(timed(() => { a.appendRows(page); layout('many') }))
      out.count = v.model.count
      const c = centre(cell('many', shown('many')[8].__dgRow, 0)), steps = []
      pointer(cell('many', shown('many')[8].__dgRow, 0), 'pointerdown', c.x, c.y)
      for (let i = 1; i < 40; i++) steps.push(timed(() => { pointer(document.body, 'pointermove', c.x + i * 8, c.y + i * 3); layout('many') }))
      pointer(document.body, 'pointerup', c.x + 320, c.y + 117)
      a.setColumnState(null); g.scrollLeft = 0; v.render()
      const h = centre(head('many', 0)), moves = []
      pointer(head('many', 0), 'pointerdown', h.x, h.y)
      for (let i = 1; i < 40; i++) moves.push(timed(() => { pointer(document.body, 'pointermove', h.x + i * 8, h.y); layout('many') }))
      pointer(document.body, 'pointerup', h.x + 320, h.y)
      press(g, 'a', { metaKey: true })
      let text = ''
      out.copy = timed(() => { text = v.model.rangeText(v.getRange()) })
      out.copied = [text.split('\\n').length, text.includes('@example.com')]
      return { ...out, vertical: stats(vertical), horizontal: stats(horizontal), append: stats(append), drag: stats(steps), reorder: stats(moves) }
    `))
    numbers['setRows (ms)'] = +result.set.toFixed(1)
    numbers['elements in the grid'] = result.elements
    numbers['vertical scroll step (ms)'] = result.vertical
    numbers['horizontal scroll step (ms)'] = result.horizontal
    numbers['appending 500 rows (ms)'] = result.append
    numbers['a step of a drag over cells (ms)'] = result.drag
    numbers['a step of a header drag (ms)'] = result.reorder
    numbers['select all cells (ms)'] = +result.selectAll.toFixed(1)
    numbers['text of every cell, for the clipboard (ms)'] = +result.copy.toFixed(1)

    expect(result.made).toBe(0)
    expect(result.fresh).toBe(0)
    expect(result.count).toBe(120_500)
    expect(result.copied).toEqual([120_500, false])
    expect(result.vertical.p95).toBeLessThan(16)
    expect(result.horizontal.p95).toBeLessThan(16)
    expect(result.append.p95).toBeLessThan(16)
    expect(result.drag.p95).toBeLessThan(16)
    expect(result.reorder.p95).toBeLessThan(16)
    expect(await page.errors()).toEqual([])
  })

  it('batches columns, columnState, cellMeta, sort, and rows into one refresh via update()', async () => {
    const result = await page.json(go(`
      const a = api('host'), v = view('host')
      let refreshes = 0
      const realRefresh = v.refresh.bind(v)
      v.refresh = () => { refreshes++; return realRefresh() }
      a.update({
        columns: [{ key: 'id', label: 'ID', type: 'number' }, { key: 'name', label: 'Name' }, { key: 'secret', label: 'Secret' }],
        columnState: [{ key: 'id', pinned: true }, { key: 'name' }, { key: 'secret', hidden: true }],
        cellMeta: (_row, col) => col.key === 'name' ? { kind: 'link', title: 'customers' } : undefined,
        sort: [{ key: 'id', direction: 'desc' }],
        rows: [{ id: 2, name: 'Grace', secret: 'x' }, { id: 1, name: 'Ada', secret: 'y' }],
        rowTotal: 2,
      })
      v.refresh = realRefresh
      return {
        refreshes,
        keys: keys('host'),
        firstCell: cell('host', 0, 1).textContent,
        firstKind: cell('host', 0, 1).getAttribute('data-kind'),
        sortAria: head('host', 0).getAttribute('aria-sort'),
      }
    `))

    expect(result.refreshes).toBe(1)
    expect(result.keys).toEqual(['id', 'name'])
    expect(result.firstCell).toBe('Grace')
    expect(result.firstKind).toBe('link')
    expect(result.sortAria).toBe('descending')
    expect(await page.errors()).toEqual([])
  })

  afterAll(() => {
    console.log(`\nDataGrid with pinned columns, cell kinds and cell ranges, 100,000 rows x 12 columns, ${page?.apple ? 'WebKit' : 'Chrome'} (headless):`)
    for (const [name, value] of Object.entries(numbers))
      console.log(`  ${name}: ${JSON.stringify(value)}`)
  })
})

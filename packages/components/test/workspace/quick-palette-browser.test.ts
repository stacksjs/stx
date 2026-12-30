/**
 * <QuickPalette> in a real browser: typing against a host that answers late,
 * where the focus is, and that nothing moves while results come in.
 */
import type { BrowserPage } from '../support/browser-page'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import { EVENTS, openBrowserPage } from '../support/browser-page'

allowForARealBrowser()

let page: BrowserPage

const HELPERS = `
  ${EVENTS}
  const palette = document.getElementById('palette')
  const api = palette.closest('[data-stx-scope]').__stx_exposed
  const local = document.getElementById('local').closest('[data-stx-scope]').__stx_exposed
  const field = palette.querySelector('input')
  const options = () => Array.from(palette.querySelectorAll('[role="option"]'))
  const names = () => options().map(el => el.querySelector('.stx-palette-label').textContent)
  const active = () => { const id = field.getAttribute('aria-activedescendant'); return id ? document.getElementById(id).querySelector('.stx-palette-label').textContent : null }
  const type = text => { field.value = text; field.dispatchEvent(new InputEvent('input', { bubbles: true })) }
  const wait = ms => new Promise(done => setTimeout(done, ms))
  const group = (id, ...labels) => ({ id, label: id, items: labels.map(label => ({ id: label, label })) })
  const { events } = probe
`
const on = (body: string): string => `${HELPERS}\n${body}`

beforeAll(async () => {
  page = await openBrowserPage({
    name: 'quick-palette-browser',
    width: 900,
    height: 700,
    ready: `document.querySelectorAll('[data-palette-ready]').length === 2`,
    body: `
<script client>
const events = { query: [], pick: [], close: [], local: [] }
const picks = state(0)
window.probe = { events, picks }
</script>
<button id="opener">Search</button>
<QuickPalette id="palette" label="Find a table" debounce="60" @query="events.query.push($event.query)" @pick="events.pick.push($event); picks.set(picks() + 1)" @close="events.close.push($event.reason)" />
<QuickPalette id="local" items='[{"id":"c","label":"Commands","items":[{"id":"new","label":"New query","shortcut":"Mod+T"},{"id":"refresh","label":"Refresh"},{"id":"next","label":"Next tab"}]}]' @pick="events.local.push($event.item.id)" />`,
  })
})

beforeEach(async () => {
  await page.run(on(`
    document.getElementById('opener').focus()
    for (const name of Object.keys(events)) events[name].length = 0
  `))
})

afterEach(async () => {
  await page.run(on(`api.close(); local.close()`))
})

afterAll(() => page?.close())

describe('<QuickPalette>', () => {
  it('is a dialog with a combobox over a list box', async () => {
    const found = await page.json(on(`
      const before = palette.getBoundingClientRect().height
      api.open()
      const dialog = palette.querySelector('[role="dialog"]')
      const list = document.getElementById(field.getAttribute('aria-controls'))
      return { before, open: api.isOpen(), focused: document.activeElement === field, dialog: [dialog.getAttribute('aria-label'), dialog.getAttribute('aria-modal')], field: [field.getAttribute('role'), field.getAttribute('aria-expanded'), field.getAttribute('aria-autocomplete')], list: list.getAttribute('role'), asked: events.query }
    `))
    expect(found).toEqual({ before: 0, open: true, focused: true, dialog: ['Find a table', 'true'], field: ['combobox', 'true', 'list'], list: 'listbox', asked: [''] })
  })

  it('asks the host once typing pauses, and not for every letter', async () => {
    const asked = await page.json(on(`
      api.open()
      type('o'); type('or'); type('ord')
      const soon = events.query.slice()
      return wait(140).then(() => ({ soon, later: events.query }))
    `))
    expect(asked).toEqual({ soon: [''], later: ['', 'ord'] })
  })

  it('ignores results for a query that is no longer the current one', async () => {
    const found = await page.json(on(`
      api.open()
      type('or')
      type('ord')
      const late = api.setResults([group('Tables', 'oracle')], { query: 'or' })
      const between = names()
      const right = api.setResults([group('Tables', 'orders')], { query: 'ord' })
      const last = api.setResults([group('Tables', 'everything')], { query: '' })
      return { late, between, right, last, names: names() }
    `))
    expect(found).toEqual({ late: false, between: [], right: true, last: false, names: ['orders'] })
  })

  it('does not move while results arrive', async () => {
    const boxes = await page.json(on(`
      const at = () => { const r = palette.querySelector('[role="dialog"]').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round) }
      api.open()
      const all = [at()]
      api.setBusy(true); all.push(at())
      api.setResults([group('Tables', 'orders')]); all.push(at())
      api.setResults([group('Tables', ...Array.from({ length: 200 }, (_, i) => 'table_' + i))]); all.push(at())
      api.setResults([]); api.setBusy(false); all.push(at())
      return all
    `))
    expect(new Set(boxes.map((box: number[]) => box.join())).size).toBe(1)
    expect(boxes[0][2]).toBe(640)
  })

  it('moves with the keys, picks with Enter and says which modifiers were held', async () => {
    const found = await page.json(on(`
      api.open()
      api.setResults([group('Tables', 'a', 'b'), group('Views', 'c')])
      const path = [active()]
      for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'Home', 'End']) { press(field, key); path.push(active()) }
      const selected = options().map(el => el.getAttribute('aria-selected'))
      press(field, 'Enter', { shiftKey: true, metaKey: true })
      const pick = events.pick[0]
      return { path, selected, item: pick.item.id, group: pick.group.id, modifiers: pick.modifiers, closed: events.close, open: api.isOpen(), focus: document.activeElement.id }
    `))
    expect(found.path).toEqual(['a', 'b', 'c', 'a', 'c', 'a', 'c'])
    expect(found.selected).toEqual(['false', 'false', 'true'])
    expect(found).toMatchObject({ item: 'c', group: 'Views', closed: ['pick'], open: false, focus: 'opener' })
    expect(found.modifiers).toMatchObject({ shift: true, meta: true, alt: false, ctrl: false })
  })

  it('does not pick a row the last letters were meant to change', async () => {
    const found = await page.json(on(`
      api.open()
      type('or')
      api.setResults([group('Tables', 'orders')], { query: 'or' })
      type('ora')
      press(field, 'Enter')
      const early = events.pick.length
      const asked = events.query.at(-1)
      api.setResults([group('Tables', 'oracle')], { query: 'ora' })
      return { early, asked, picked: events.pick.map(e => [e.item.id, e.query]) }
    `))
    expect(found).toEqual({ early: 0, asked: 'ora', picked: [['oracle', 'ora']] })
  })

  it('picks with a click and closes on one outside', async () => {
    const found = await page.json(on(`
      api.open()
      api.setResults([group('Tables', 'a', 'b')])
      options()[1].click()
      const picked = events.pick.map(e => e.item.id)
      api.open()
      mouse(palette, 'mousedown', 5, 690)
      return { picked, closed: events.close, open: api.isOpen() }
    `))
    expect(found).toEqual({ picked: ['b'], closed: ['pick', 'outside'], open: false })
  })

  it('closes on Escape and gives the focus back', async () => {
    const found = await page.json(on(`api.open(); press(field, 'Escape'); return { closed: events.close, focus: document.activeElement.id, height: palette.getBoundingClientRect().height }`))
    expect(found).toEqual({ closed: ['escape'], focus: 'opener', height: 0 })
  })

  it('starts over each time it is opened', async () => {
    const found = await page.json(on(`
      api.open({ query: 'ord' })
      api.setResults([group('Tables', 'orders')])
      const first = [field.value, names().length]
      api.close(); api.open()
      return { first, value: field.value, names: names() }
    `))
    expect(found).toEqual({ first: ['ord', 1], value: '', names: [] })
  })

  it('writes what the host gave it as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.__pwned=1"><b>b</b> {{ 6 * 7 }}'
    const found = await page.json(on(`
      const text = ${JSON.stringify(hostile)}
      api.open()
      api.setResults([{ id: 'g', label: text, items: [{ id: 'a', label: text, detail: text, shortcut: '<b>', icon: '"><b>', matches: [[0, 4], [36, 40]] }] }])
      return wait(60).then(() => ({
        html: palette.querySelectorAll('img, b').length,
        heading: palette.querySelector('.stx-palette-heading').textContent,
        label: names()[0],
        detail: palette.querySelector('.stx-palette-detail').textContent,
        marks: Array.from(palette.querySelectorAll('mark')).map(el => el.textContent),
        pwned: window.__pwned === undefined,
      }))
    `))
    expect(found).toEqual({ html: 0, heading: hostile, label: hostile, detail: hostile, marks: [hostile.slice(0, 4), hostile.slice(36, 40)], pwned: true })
  })

  it('ranks a list of its own and marks what matched', async () => {
    const found = await page.json(on(`
      const own = document.getElementById('local')
      const input = own.querySelector('input')
      local.open()
      input.value = 'ne'
      input.dispatchEvent(new InputEvent('input', { bubbles: true }))
      const labels = Array.from(own.querySelectorAll('.stx-palette-label')).map(el => el.textContent)
      const marks = Array.from(own.querySelectorAll('mark')).map(el => el.textContent)
      // Nothing to wait for: these are its own.
      press(input, 'Enter')
      return { labels, marks, picked: events.local }
    `))
    expect(found).toEqual({ labels: ['Next tab', 'New query'], marks: ['Ne', 'Ne'], picked: ['next'] })
  })

  it('says how many there are, and when there are none', async () => {
    const found = await page.json(on(`
      const status = palette.querySelector('[role="status"]')
      const empty = palette.querySelector('[data-palette="empty"]')
      api.open(); api.setBusy(true)
      const waiting = empty.textContent
      api.setBusy(false); api.setResults([group('Tables', 'a', 'b')])
      const some = status.textContent
      api.setResults([])
      return { waiting, some, none: status.textContent, seen: empty.textContent }
    `))
    expect(found).toEqual({ waiting: '', some: '2 results', none: 'Nothing found', seen: 'Nothing found' })
  })

  it('raises no script errors', async () => {
    expect(await page.errors()).toEqual([])
  })
})

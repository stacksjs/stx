/**
 * <WorkspaceShell> in a real browser: where the sidebar and the card are, what
 * a drag, a double click and a key do to them, and what is left of a sidebar
 * that is closed.
 */
import type { BrowserPage } from '../support/browser-page'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import { EVENTS, openBrowserPage } from '../support/browser-page'

allowForARealBrowser()

let page: BrowserPage

const HELPERS = `
  ${EVENTS}
  const shell = document.getElementById('shell')
  const part = name => shell.querySelector(':scope > [data-workspace="' + name + '"]')
  const box = el => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 } }
  const api = shell.closest('[data-stx-scope]').__stx_exposed
  const separator = part('separator')
  // What the page has of its window: less than was asked for where the browser keeps some for itself.
  const viewport = { width: document.documentElement.clientWidth, height: window.innerHeight }
  const settle = () => new Promise(done => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const running = [part('sidebar'), part('separator'), part('card')].flatMap(el => el.getAnimations())
      if (running.length === 0)
        return done()
      Promise.allSettled(running.map(a => a.finished)).then(() => requestAnimationFrame(() => done()))
    }))
  })
  const drag = (dx, end = true) => { const c = centre(separator); pointer(separator, 'pointerdown', c.x, c.y); pointer(separator, 'pointermove', c.x + dx, c.y); if (end) pointer(separator, 'pointerup', c.x + dx, c.y) }
`
const on = (body: string): string => `${HELPERS}\n${body}`

beforeAll(async () => {
  page = await openBrowserPage({
    name: 'workspace-shell-browser',
    width: 1000,
    height: 700,
    ready: `document.querySelector('[data-workspace-ready]')`,
    body: `
<script client>
const events = { toggle: [], resize: [], end: [] }
const open = state(true)
const width = state(240)
window.probe = { events, open, width }
</script>
<WorkspaceShell id="shell" :sidebarOpen="open()" :sidebarWidth="width()" @sidebar-toggle="events.toggle.push($event)" @sidebar-resize="events.resize.push($event)" @sidebar-resize-end="events.end.push($event)">
  <button slot="sidebar-strip" id="hide">Hide</button>
  <button slot="sidebar-top" id="search">Search</button>
  <div slot="sidebar" id="body" style="height: 3000px">Body</div>
  <button slot="sidebar-footer" id="settings">Settings</button>
  <div id="work" style="height: 4000px">Work</div>
</WorkspaceShell>`,
  })
})

// Each test starts from an open sidebar of the default width, whatever the one before it left.
beforeEach(async () => {
  await page.json(on(`
    probe.open.set(true)
    probe.width.set(240)
    api.openSidebar()
    api.setSidebarWidth(240)
    return settle().then(() => { for (const name of Object.keys(probe.events)) probe.events[name].length = 0 })
  `))
})

afterAll(() => page?.close())

describe('<WorkspaceShell>', () => {
  it('lays the window out as it was drawn', async () => {
    const found = await page.json(on(`
      const strip = shell.querySelector('[data-craft-drag]')
      const style = getComputedStyle(part('card'))
      return { viewport, sidebar: box(part('sidebar')), card: box(part('card')), strip: box(strip).height, radius: style.borderTopLeftRadius }
    `))
    expect(found.sidebar).toEqual({ left: 0, top: 0, width: 240, height: found.viewport.height })
    expect(found.card).toEqual({ left: 240, top: 8, width: found.viewport.width - 248, height: found.viewport.height - 16 })
    expect(found.strip).toBe(46)
    expect(found.radius).toBe('10px')
  })

  it('puts each slot in its place', async () => {
    const order = await page.json<string[]>(on(`return ['hide', 'search', 'body', 'settings'].filter(id => part('sidebar').contains(document.getElementById(id)))`))
    expect(order).toEqual(['hide', 'search', 'body', 'settings'])
    expect(await page.json(on(`return part('card').contains(document.getElementById('work'))`))).toBe(true)
    expect(await page.json(on(`return document.getElementById('settings').getBoundingClientRect().bottom <= viewport.height`))).toBe(true)
  })

  it('never scrolls the card', async () => {
    expect(await page.json(on(`const card = part('card'); card.scrollTop = 500; return card.scrollTop`))).toBe(0)
  })

  it('says how wide the sidebar is and may be', async () => {
    const attributes = await page.json(on(`return ['role', 'aria-orientation', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-label', 'tabindex'].map(name => separator.getAttribute(name))`))
    expect(attributes).toEqual(['separator', 'vertical', '200', '400', '240', 'Resize sidebar', '0'])
    expect(await page.json(on(`return document.getElementById(separator.getAttribute('aria-controls')) === part('sidebar')`))).toBe(true)
  })

  it('follows a drag, stops at the limits and reports it once at the end', async () => {
    const found = await page.json(on(`
      drag(60, false)
      // While it is held the edge stays under the pointer: nothing eases.
      const first = [box(part('sidebar')).width, box(part('card')).left]
      pointer(separator, 'pointerup', 0, 0)
      drag(900)
      const widest = box(part('sidebar')).width
      drag(-900)
      return { first, widest, narrowest: box(part('sidebar')).width, resize: probe.events.resize, end: probe.events.end }
    `))
    expect(found.first).toEqual([300, 300])
    expect(found.widest).toBe(400)
    expect(found.narrowest).toBe(200)
    expect(found.resize).toEqual([300, 400, 200].map(width => ({ width, source: 'pointer' })))
    expect(found.end).toHaveLength(3)
  })

  it('goes back to the default width on a double click', async () => {
    const found = await page.json(on(`drag(60); mouse(separator, 'dblclick', 0, 0); return { width: box(part('sidebar')).width, last: probe.events.end.at(-1) }`))
    expect(found).toEqual({ width: 240, last: { width: 240, source: 'reset' } })
  })

  it('answers to the keys of a separator', async () => {
    const widths = await page.json(on(`return [['ArrowRight'], ['ArrowLeft'], ['ArrowRight', { shiftKey: true }], ['End'], ['Home'], ['Enter']].map(([key, extra]) => { press(separator, key, extra); return Number(separator.getAttribute('aria-valuenow')) })`))
    expect(widths).toEqual([256, 240, 320, 400, 200, 240])
  })

  it('takes its width and its state from the host', async () => {
    await page.run(`probe.width.set(333)`)
    expect(await page.until(`document.getElementById('shell').querySelector('[data-workspace="separator"]').getAttribute('aria-valuenow') === '333'`)).toBe(true)
    await page.run(`probe.width.set(240)`)
    await page.run(`probe.open.set(false)`)
    expect(await page.until(`document.getElementById('shell').getAttribute('data-sidebar') === 'closed'`)).toBe(true)
    const found = await page.json(on(`return settle().then(() => ({ viewport, card: box(part('card')), inert: part('sidebar').hasAttribute('inert'), tab: separator.tabIndex, told: probe.events.toggle.length }))`))
    // The host closed it, so there is nothing to tell the host.
    const { viewport, ...rest } = found
    expect(rest).toEqual({ card: { left: 8, top: 8, width: viewport.width - 16, height: viewport.height - 16 }, inert: true, tab: -1, told: 0 })
  })

  it('hands the keyboard to the card when the sidebar closes under it', async () => {
    const found = await page.json(on(`
      document.getElementById('search').focus()
      api.toggleSidebar()
      const focused = document.activeElement === part('card')
      const told = probe.events.toggle.at(-1)
      api.openSidebar()
      return { focused, told, open: api.isSidebarOpen(), last: probe.events.toggle.at(-1) }
    `))
    expect(found).toEqual({ focused: true, told: { open: false }, open: true, last: { open: true } })
  })

  it('leaves room for the window\'s own buttons', async () => {
    const padding = await page.json(on(`
      const strip = shell.querySelector('[data-craft-drag]')
      const before = parseFloat(getComputedStyle(strip).paddingLeft)
      document.documentElement.style.setProperty('--craft-window-controls-width', '78px')
      const after = parseFloat(getComputedStyle(strip).paddingLeft)
      document.documentElement.style.removeProperty('--craft-window-controls-width')
      return after - before
    `))
    expect(padding).toBeGreaterThan(50)
  })

  it('lets a window material show through', async () => {
    const found = await page.json(on(`
      const root = document.documentElement
      const before = getComputedStyle(shell).backgroundColor
      root.setAttribute('data-craft-web-material', '')
      const after = getComputedStyle(shell).backgroundColor
      root.removeAttribute('data-craft-web-material')
      return { before, after, card: getComputedStyle(part('card')).backgroundColor }
    `))
    expect(found.after).not.toBe(found.before)
    expect(found.card).not.toContain('/ 0')
  })

  it('takes its colours from the host', async () => {
    const colours = await page.json(on(`
      shell.style.setProperty('--stx-workspace-card', 'rgb(1, 2, 3)')
      const own = getComputedStyle(part('card')).backgroundColor
      shell.style.removeProperty('--stx-workspace-card')
      document.documentElement.style.setProperty('--stx-content', 'rgb(4, 5, 6)')
      const role = getComputedStyle(part('card')).backgroundColor
      document.documentElement.style.removeProperty('--stx-content')
      return { own, role }
    `))
    expect(colours).toEqual({ own: 'rgb(1, 2, 3)', role: 'rgb(4, 5, 6)' })
  })

  it('raises no script errors', async () => {
    expect(await page.errors()).toEqual([])
  })
})

/**
 * A page load the next navigation overtook belongs to nobody.
 *
 * stx:load is debounced: the runtime binds a page five milliseconds after
 * the router says it is in. A second navigation that began its swap inside
 * those five milliseconds left the first page's load pending, and it then ran
 * against the SECOND page's markup while that page's setup file was still on
 * its way. With no setup to hand it fell back to the one the page names,
 * still on window from an earlier visit, and bound the new markup to that
 * visit's state. The real load followed, made fresh state, and found every
 * element bound already: a button that set a signal nothing read, an :if that
 * never opened, until a reload. Two quick taps did it, and so did a loaded
 * machine (csp-browser.test.ts failed one run in ten on it).
 *
 * The router marks the boundary (_beginSwap) before it swaps, and a load
 * still pending there is dropped along with the mounts queued for it.
 */
import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, sleep } from './spa-harness'

setDefaultTimeout(60_000)

afterEach(() => {
  closeBrowser()
})

const FILES = {
  'layouts/app.stx': layout('<nav><a href="/a" data-stx-link>A</a><a href="/b" data-stx-link>B</a></nav>'),
  'pages/a.stx': page('app', `<h1 id="title">A</h1>
<script client>
window.__s.runs.push('A')
onMount(() => { window.__s.mounts.push('A') })
</script>`),
  'pages/b.stx': page('app', `<h1 id="title">B</h1>
<script client>
window.__s.runs.push('B')
onMount(() => { window.__s.mounts.push('B') })
</script>`),
}
const ROUTES = { '/a': 'pages/a.stx', '/b': 'pages/b.stx' }
const QUIET = { navDuration: 0, revalidate: false, prefetchVisible: false }

describe('a page load still pending when the next swap begins', () => {
  it('never runs, and neither do the mounts queued for it', async () => {
    const app = await renderApp(FILES, ROUTES)
    const seen: { runs: string[], mounts: string[] } = { runs: [], mounts: [] }
    const browser = await boot(app, '/a', { serve: 'fragment', history: true, globals: { __s: seen, STX_ROUTER_OPTIONS: QUIET } })
    await browser.navigate('/b')
    await sleep(40)
    expect(seen.runs).toEqual(['A', 'B'])
    expect(seen.mounts).toEqual(['A', 'B'])

    // B says it is in once more (a re-fire), and before the debounce is out
    // the router begins the next swap.
    browser.window.dispatchEvent(new browser.window.Event('stx:load'))
    browser.window.stx._beginSwap()
    await sleep(40)
    expect(seen.runs).toEqual(['A', 'B'])
    expect(seen.mounts).toEqual(['A', 'B'])

    // The load that swap ends with is unaffected.
    browser.window.dispatchEvent(new browser.window.Event('stx:load'))
    await sleep(40)
    expect(seen.runs).toEqual(['A', 'B', 'B'])
    expect(browser.errors).toEqual([])
  })

  it('leaves a load alone when no swap begins', async () => {
    const app = await renderApp(FILES, ROUTES)
    const seen: { runs: string[], mounts: string[] } = { runs: [], mounts: [] }
    const browser = await boot(app, '/a', { serve: 'fragment', history: true, globals: { __s: seen, STX_ROUTER_OPTIONS: QUIET } })
    browser.window.dispatchEvent(new browser.window.Event('stx:load'))
    await sleep(40)
    expect(seen.runs.length).toBe(2)
    expect(browser.errors).toEqual([])
  })
})

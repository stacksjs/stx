/**
 * `x-show` (and the other runtime-bound `x-` directives) on a file component
 * reach its single native root (#2281). They were dropped: the root kept only
 * DOM attributes, so `<ActionButton x-show="visible()">` was always shown and
 * always in the tab order.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { type BrowserPage, openBrowserPage } from '../../../components/test/support/browser-page'
import { processDirectives } from '../../src/process'
import { createTempDir } from '../../src/temp-dir'

const dir = createTempDir('stx-x-show-root-')
let page: BrowserPage

beforeAll(async () => {
  await Bun.write(join(dir, 'components', 'ActionButton.stx'), '<button type="button"><slot /></button>\n')
  page = await openBrowserPage({
    name: 'file-component-x-show',
    renderOptions: { componentsDir: join(dir, 'components') },
    ready: 'window.probe && document.querySelector("#action")',
    body: `<script client>
const visible = state(false)
const label = state('Open')
window.probe = { visible, label }
</script>
<button id="before" type="button">Before</button>
<ActionButton id="action" x-show="visible()" x-text="label()">Open</ActionButton>
<button id="after" type="button">After</button>`,
  })
}, 90_000)

afterAll(() => {
  page?.close()
  rmSync(dir, { recursive: true, force: true })
})

it('renders the directives on the root', async () => {
  const html = await processDirectives('<script client>const visible = state(false)</script><div><ActionButton x-show="visible()" x-tooltip="Hint">Open</ActionButton></div>', {}, join(dir, 'page.stx'), { cache: false, componentsDir: join(dir, 'components') } as any, new Set())
  const root = html.match(/<button\b[^>]*>/)?.[0] ?? ''
  expect(root).toContain('x-show="visible()"')
  expect(root).toContain('x-tooltip="Hint"')
  expect(root).toContain('type="button"')
})

it('keeps the control hidden and out of the tab order while the expression is false', async () => {
  expect(await page.json(`
    const action = document.querySelector('#action')
    return { display: getComputedStyle(action).display, tabbable: action.offsetParent !== null }`)).toEqual({ display: 'none', tabbable: false })
})

it('shows it when the expression becomes true, and binds the other directives too', async () => {
  await page.run(`probe.label.set('Archive'); probe.visible.set(true)`)
  expect(await page.until(`getComputedStyle(document.querySelector('#action')).display !== 'none'`)).toBe(true)
  expect(await page.json(`
    const action = document.querySelector('#action')
    document.querySelector('#before').focus()
    return { text: action.textContent.trim(), tabbable: action.offsetParent !== null }`)).toEqual({ text: 'Archive', tabbable: true })
  await page.run('probe.visible.set(false)')
  expect(await page.until(`getComputedStyle(document.querySelector('#action')).display === 'none'`)).toBe(true)
  expect(await page.errors()).toEqual([])
})

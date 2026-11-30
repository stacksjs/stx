/**
 * A `:for` row template is cloaked until it is bound (#2283), and every row,
 * those rendered at hydration and those added later, shows.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { type BrowserPage, openBrowserPage } from '../../../components/test/support/browser-page'

let page: BrowserPage
let served = ''
beforeAll(async () => {
  page = await openBrowserPage({
    name: 'cloak-for',
    transformHtml: (html) => { served = html; return html },
    ready: 'window.probe',
    body: `<script client>
const orders = state([{ id: 1, name: 'First' }])
window.probe = { orders }
</script>
<section id="list"><div :for="order in orders()" :key="order.id" class="order p-6 rounded-xl shadow"><h2>{{ order.name }}</h2></div></section>`,
  })
}, 90_000)
afterAll(() => page?.close())

it('ships the row template cloaked', () => {
  expect(served).toMatch(/<div :for="order in orders\(\)"[^>]* x-cloak[\s>]/)
})

it('shows every row once bound, and rows added later', async () => {
  expect(await page.until(`document.querySelectorAll('.order').length === 1 && document.querySelector('.order h2').textContent === 'First'`)).toBe(true)
  await page.run(`probe.orders.set([...probe.orders(), { id: 2, name: 'Second' }, { id: 3, name: 'Third' }])`)
  expect(await page.until(`document.querySelectorAll('.order').length === 3`)).toBe(true)
  expect(await page.json(`return [...document.querySelectorAll('.order')].map(row => [row.textContent.trim(), row.hasAttribute('x-cloak'), getComputedStyle(row).display])`))
    .toEqual([['First', false, 'block'], ['Second', false, 'block'], ['Third', false, 'block']])
  expect(await page.errors()).toEqual([])
})

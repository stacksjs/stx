import { expect, test } from 'bun:test'
import { openBrowserPage } from './support/browser-page'

test('strict sidebar tracks navigation and synchronizes the surrounding shell', async () => {
  const page = await openBrowserPage({
    name: 'strict-sidebar',
    renderOptions: { strict: true },
    body: `<div id="shell"><Sidebar placement="static" shellSelector="#shell" persistKey="strict-sidebar" :width="237"
      :sections="[{ id: 'work', label: 'Work', items: [{ id: 'orders', label: 'Orders', href: '/orders' }] }]" /></div>`,
    ready: `document.querySelector('#shell')?.dataset.sidebarCollapsed === 'false'`,
  })
  try {
    expect(await page.run("return document.querySelector('#shell').style.getPropertyValue('--stx-sidebar-width')")).toBe('237px')
    expect(await page.run("return localStorage.getItem('strict-sidebar')")).toBe('false')
    await page.run("window.dispatchEvent(new CustomEvent('stx:navigate', { detail: { url: '/orders/1' } }))")
    expect(await page.until("document.querySelector('a[href=\"/orders\"]')?.getAttribute('aria-current') === 'page'")).toBe(true)
    await page.run("window.dispatchEvent(new Event('blur'))")
    expect(await page.run("return document.querySelector('[data-stx-sidebar]').dataset.windowKey")).toBe('false')
    expect(await page.errors()).toEqual([])
  }
  finally {
    page.close()
  }
}, 30_000)

test('strict dashboard account menus close on outside clicks', async () => {
  const page = await openBrowserPage({
    name: 'strict-account-menu',
    renderOptions: { strict: true },
    body: `<Dropdown><DropdownButton>Account</DropdownButton><DropdownItems><DropdownItem value="logout">Sign out</DropdownItem></DropdownItems></Dropdown>
      <button id="outside">Outside</button>`,
    ready: `document.querySelector('[data-stx-dropdown-button]')?.getAttribute('aria-expanded') === 'false'`,
  })
  try {
    await page.run("document.querySelector('[data-stx-dropdown-button]').click()")
    expect(await page.until("document.querySelector('[data-stx-dropdown-button]').getAttribute('aria-expanded') === 'true'")).toBe(true)
    await page.run("document.querySelector('#outside').click()")
    expect(await page.until("document.querySelector('[data-stx-dropdown-button]').getAttribute('aria-expanded') === 'false'")).toBe(true)
    expect(await page.errors()).toEqual([])
  }
  finally {
    page.close()
  }
}, 30_000)

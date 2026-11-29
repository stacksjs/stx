import { expect, test } from 'bun:test'
import { openBrowserPage } from './support/browser-page'

test.each(['top', 'bottom'] as const)('keeps the close control reachable on a full %s drawer', async (position) => {
  const page = await openBrowserPage({
    name: `drawer-close-${position}`,
    width: 390,
    height: 320,
    body: `
      <script client>
      const shown = state(false)
      </script>
      <button id="open-drawer" type="button" @click="shown.set(true)">Open drawer</button>
      <Drawer :open="shown" @close="shown.set(false)" position="${position}" title="Order details">
        <p style="height: 150vh">Order details</p>
        <button type="button" id="end-of-drawer">End of order details</button>
      </Drawer>
    `,
    ready: 'window.stx && document.querySelector("[data-stx-drawer-panel]")',
  })

  try {
    await page.run(`
      const opener = document.querySelector('#open-drawer')
      opener.focus()
      opener.click()
    `)
    expect(await page.until(`
      (() => {
        const panel = document.querySelector('[data-stx-drawer-panel]')
        return panel.getBoundingClientRect().height > 0
          && !panel.getAnimations().some(animation => animation.playState === 'running')
      })()
    `)).toBe(true)

    expect(await page.json(`
      const panel = document.querySelector('[data-stx-drawer-panel]')
      const button = [...panel.querySelectorAll('button')].find(node => node.textContent.trim() === 'Close panel')
      const box = button.getBoundingClientRect()
      const panelBox = panel.getBoundingClientRect()
      const hitTarget = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return {
        inViewport: box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        outsidePanel: ${JSON.stringify(position)} === 'top' ? box.top >= panelBox.bottom : box.bottom <= panelBox.top,
        largeEnough: box.width >= 44 && box.height >= 44,
        hitTestable: button.contains(hitTarget),
      }
    `)).toEqual({ inViewport: true, outsidePanel: true, largeEnough: true, hitTestable: true })

    expect(await page.json(`
      const panel = document.querySelector('[data-stx-drawer-panel]')
      const scroller = panel.querySelector('.overflow-y-auto')
      scroller.scrollTop = scroller.scrollHeight
      const end = document.querySelector('#end-of-drawer').getBoundingClientRect()
      const panelBox = panel.getBoundingClientRect()
      return scroller.scrollTop > 0 && end.bottom <= panelBox.bottom
    `)).toBe(true)

    await page.run(`
      const panel = document.querySelector('[data-stx-drawer-panel]')
      const button = [...panel.querySelectorAll('button')].find(node => node.textContent.trim() === 'Close panel')
      const box = button.getBoundingClientRect()
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    `)
    expect(await page.until(`
      document.querySelector('[data-stx-drawer-panel]').getBoundingClientRect().height === 0
      && document.activeElement.id === 'open-drawer'
    `)).toBe(true)
    expect(await page.errors()).toEqual([])
  }
  finally {
    page.close()
  }
}, 30_000)

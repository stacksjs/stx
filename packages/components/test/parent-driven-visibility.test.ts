/**
 * A parent's `:open` / `:show` keeps driving CommandPalette and Notification
 * after mount (stacksjs/stx#2327). Both held the prop in `state()`, read once
 * at render, so `paletteOpen.set(true)` did nothing; Dialog, Drawer and
 * Tooltip already read theirs live.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, settle, sleep } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui')
const read = (file: string) => readFileSync(path.join(UI, file), 'utf-8')

async function mount(body: string, files: Record<string, string>) {
  const app = await renderApp({ 'layouts/app.stx': layout(''), ...files, 'pages/index.stx': page('app', body) }, { '/': 'pages/index.stx' })
  const browser = await boot(app, '/')
  await settle()
  return { app, browser, win: browser.window as any, doc: (browser.window as any).document }
}

afterEach(() => {
  closeBrowser()
})

describe('CommandPalette follows :open', () => {
  it('opens and closes with the parent signal', async () => {
    const { app, browser, win, doc } = await mount(`<script client>
const paletteOpen = state(false)
window.probe = { paletteOpen }
</script>
<CommandPalette :open="paletteOpen()" @close="paletteOpen.set(false)"><p>Commands</p></CommandPalette>`, {
      'components/CommandPalette.stx': read('command-palette/CommandPalette.stx'),
    })
    try {
      expect(browser.errors).toEqual([])
      const root = () => doc.querySelector('[data-palette-id]')
      const shown = () => root().style.display !== 'none'
      expect(shown()).toBe(false)
      win.probe.paletteOpen.set(true)
      await settle()
      expect(shown()).toBe(true)
      win.probe.paletteOpen.set(false)
      await settle()
      expect(shown()).toBe(false)
    }
    finally {
      await app.dispose()
    }
  }, 30_000)
})

describe('Notification follows :show', () => {
  it('shows and hides with the parent signal, and auto-hides once shown', async () => {
    const { app, browser, win, doc } = await mount(`<script client>
const saved = state(false)
window.closes = 0
window.probe = { saved }
</script>
<Notification :show="saved()" title="Saved" message="All changes saved" :duration="60" @close="window.closes++; saved.set(false)" />`, {
      'components/Notification.stx': read('notification/Notification.stx'),
    })
    try {
      expect(browser.errors).toEqual([])
      const alert = () => doc.querySelector('[role="alert"]')
      expect(alert()).toBeNull()
      win.probe.saved.set(true)
      await settle()
      expect(alert()).not.toBeNull()
      expect(alert().textContent).toContain('Saved')
      await sleep(120)
      await settle()
      expect(alert()).toBeNull()
      expect(win.closes).toBe(1)
      expect(win.probe.saved()).toBe(false)
      // And again: the wrapper is not left hidden by the first false.
      win.probe.saved.set(true)
      await settle()
      expect(alert()).not.toBeNull()
      const wrapper = alert().closest('[data-stx-scope]')
      expect(wrapper.style.display).not.toBe('none')
    }
    finally {
      await app.dispose()
    }
  }, 30_000)
})

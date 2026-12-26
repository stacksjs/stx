/**
 * What a Settings sidebar row costs, and that its badge still follows the app.
 *
 * Making the badge live gave every row a client script, and with it a wrapper
 * and a copy of its props: ten rows with no badge added 5.5 KB to Postline's
 * settings page and put it over its size budget. Only a row that has a badge,
 * or binds one, pays for it now.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { resolve } from 'node:path'
import { processDirectives } from '../../../stx/src/process'
import { allowForARealBrowser } from '../../../stx/test-utils/browser-timeout'
import type { BrowserPage } from '../support/browser-page'
import { openBrowserPage } from '../support/browser-page'

allowForARealBrowser()

const ROOT = resolve(import.meta.dir, '../..')

async function render(rows: string): Promise<string> {
  return processDirectives(`<!doctype html><html><head></head><body><script client>
const unread = state(0)
</script>${rows}</body></html>`, {}, resolve(ROOT, 'settings-sidebar-badge.stx'), { componentsDir: resolve(ROOT, 'src/ui'), root: ROOT, cache: false, debug: false } as any, new Set())
}

const body = (html: string): string => html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, '')

describe('a sidebar row as it is served', () => {
  it('is plain HTML without a badge: no scope, no props, no script, no badge styles', async () => {
    const html = await render(`<SettingsSidebarItem id="general" label="Tom &amp; Jerry" icon="i-f7-gear-alt-fill" tone="blue" keywords="cat mouse" className="mine" />`)

    // The page's own runtime names these attributes too, so look at the markup.
    const markup = body(html)
    expect(markup).toContain('data-settings-item="general"')
    expect(markup).toContain('Tom &amp; Jerry')
    expect(markup).not.toContain('data-stx-props')
    expect(markup).not.toContain('data-stx-component-wrapper')
    expect(html).not.toContain('liveBadge')
    expect(html).not.toContain('stx-settings-item-badge')
  })

  it('draws a badge it is given, 0 included, on the same row', async () => {
    const plain = body(await render(`<SettingsSidebarItem id="general" label="Tom &amp; Jerry" icon="i-f7-gear-alt-fill" tone="blue" keywords="cat mouse" className="mine" />`))
    const badged = body(await render(`<SettingsSidebarItem id="general" label="Tom &amp; Jerry" icon="i-f7-gear-alt-fill" tone="blue" keywords="cat mouse" className="mine" :badge="0" />`))
    const button = (html: string): string => /<button\b[\s\S]*?<\/button>/.exec(html)![0].replace(/<span[^>]*stx-settings-item-badge[^>]*>[^<]*<\/span>/, '').replace(/\s+/g, ' ')

    expect(badged).toMatch(/stx-settings-item-badge"[^>]*>0<\/span>/)
    // The two components draw one row between them, so they must not drift.
    expect(button(badged)).toBe(button(plain))
  })
})

describe('a badge in a real browser', () => {
  let page: BrowserPage

  beforeAll(async () => {
    page = await openBrowserPage({
      name: 'settings-sidebar-badge-browser',
      width: 715,
      height: 500,
      ready: `document.querySelectorAll('[data-settings-ready]').length === 1`,
      body: `
<script client>
const open = state('general')
const unread = state(0)
const note = state('')
window.probe = { open, unread, note }
</script>
<SettingsWindow id="win" v-model:pane="open">
  <template #sidebar>
    <SettingsSidebarGroup>
      <SettingsSidebarItem id="general" label="General" />
      <SettingsSidebarItem id="updates" label="Updates" badge="1" />
      <SettingsSidebarItem id="inbox" label="Inbox" :badge="unread() || ''" />
      <SettingsSidebarItem id="news" label="News" :badge="note()" />
    </SettingsSidebarGroup>
  </template>
  <SettingsPane id="general" title="General" active><p>General</p></SettingsPane>
  <SettingsPane id="updates" title="Updates"><p>Updates</p></SettingsPane>
  <SettingsPane id="inbox" title="Inbox"><p>Inbox</p></SettingsPane>
  <SettingsPane id="news" title="News"><p>News</p></SettingsPane>
</SettingsWindow>`,
    })
  }, 60_000)

  afterAll(() => page?.close())

  const badges = `Object.fromEntries(Array.from(document.querySelectorAll('[data-settings-item]')).map(item => {
    const badge = item.querySelector('.stx-settings-item-badge')
    return [item.getAttribute('data-settings-item'), badge && badge.getBoundingClientRect().width > 0 ? badge.textContent.trim() : null]
  }))`
  const after = (change: string): Promise<any> => page.json(`${change}; return new Promise(done => setTimeout(() => done(${badges}), 120))`)

  it('shows a fixed badge, and hides a bound one while it is empty', async () => {
    expect(await page.errors()).toEqual([])
    expect(await after('')).toEqual({ general: null, updates: '1', inbox: null, news: null })
  })

  it('follows a bound badge as it appears, changes and goes away', async () => {
    expect(await after('probe.unread.set(3); probe.note.set("New")')).toEqual({ general: null, updates: '1', inbox: '3', news: 'New' })
    expect(await after('probe.unread.set(12)')).toMatchObject({ inbox: '12', news: 'New' })
    expect(await after('probe.unread.set(0); probe.note.set("")')).toEqual({ general: null, updates: '1', inbox: null, news: null })
  })

  it('opens its pane like any other row', async () => {
    const opened = await page.json(`document.querySelector('[data-settings-item="inbox"]').click()
      return new Promise(done => setTimeout(() => done({ pane: probe.open(), selected: Array.from(document.querySelectorAll('[data-settings-item][aria-selected="true"]')).map(item => item.getAttribute('data-settings-item')) }), 120))`)
    expect(opened).toEqual({ pane: 'inbox', selected: ['inbox'] })
    expect(await page.errors()).toEqual([])
  })
})

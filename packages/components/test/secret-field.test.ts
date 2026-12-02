/**
 * `<SecretField>` shows a secret's ends and keeps its middle off the page
 * until asked (stacksjs/stx#2320).
 *
 * The first case is the one the component exists for: the HTML a server sends
 * for a masked key must not contain the key. Every prop of a component with a
 * client script used to be serialized into `data-stx-props`, so the mask was
 * cosmetic; `serverOnlyProps` keeps `value` on the server.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, settle, sleep } from '../../stx/test/router/spa-harness'

const SOURCE = readFileSync(path.join(import.meta.dir, '..', 'src', 'ui', 'input', 'SecretField.stx'), 'utf-8')
const KEY = 'mapshq_sk_3f9a8b7c6d5e4f30c21d'
const MIDDLE = KEY.slice(8, -4)

async function mount(markup: string, script = '') {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'components/SecretField.stx': SOURCE,
    'pages/index.stx': page('app', `${script}<div id="host">${markup}</div>`),
  }, { '/': 'pages/index.stx' })
  const html = app.documents.get('/')!
  const browser = await boot(app, '/')
  await settle()
  const win = browser.window as any
  const doc = win.document
  const copied: string[] = []
  win.navigator.clipboard = { writeText: async (text: string) => { copied.push(text) } }
  win.toast = { success: () => {} }
  return {
    html,
    win,
    doc,
    copied,
    value: () => doc.querySelector('[data-stx-secret-value]').textContent.trim(),
    reveal: () => doc.querySelector('[data-stx-secret-reveal]'),
    copyButton: () => doc.querySelector('[data-stx-secret-copy]'),
    click: async (el: any) => {
      el.click()
      await sleep(0)
      await settle()
    },
    dispose: () => app.dispose(),
  }
}

const RESOLVER = `<script client>
window.events = []
window.asked = 0
function loadKey() { window.asked++; return Promise.resolve('${KEY}') }
function onReveal() { window.events.push('reveal') }
function onHide() { window.events.push('hide') }
function onCopy() { window.events.push('copy') }
</script>`

afterEach(() => {
  closeBrowser()
})

// The first render compiles the runtime; give every case room for that.
const SLOW = 20_000

describe('SecretField (#2320)', () => {
  it('sends no part of the masked middle in the server HTML', async () => {
    const m = await mount(`<SecretField value="${KEY}" label="API key" src="/keys/1/secret" />`)
    try {
      expect(m.html).not.toContain(MIDDLE)
      expect(m.html).not.toContain(KEY)
      expect(m.value()).toBe('mapshq_s…c21d')
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('masks a value too short to keep both ends whole', async () => {
    const m = await mount(`<SecretField value="abcdefghij" />`)
    try {
      expect(m.html).not.toContain('abcdefghij')
      expect(m.value()).toBe('••••••••••')
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('honours visiblePrefix and visibleSuffix', async () => {
    const m = await mount(`<SecretField value="${KEY}" :visiblePrefix="14" :visibleSuffix="2" />`)
    try {
      expect(m.value()).toBe('mapshq_sk_3f9a…1d')
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('names its buttons without the secret, and hides them when there is no way to fetch it', async () => {
    const m = await mount(`<SecretField value="${KEY}" label="API key" />`)
    try {
      expect(m.reveal().getAttribute('aria-label')).toBe('Show API key')
      expect(m.copyButton().getAttribute('aria-label')).toBe('Copy API key')
      expect(m.reveal().hasAttribute('hidden')).toBe(true)
      expect(m.copyButton().hasAttribute('hidden')).toBe(true)
      for (const el of m.doc.querySelectorAll('[aria-label]'))
        expect(el.getAttribute('aria-label')).not.toContain('3f9a')
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('reveals through :resolve, then re-masks after revealTimeout', async () => {
    const m = await mount(
      `<SecretField value="${KEY}" label="API key" :resolve="loadKey" :revealTimeout="0.05" @reveal="onReveal" @hide="onHide" />`,
      RESOLVER,
    )
    try {
      expect(m.reveal().hasAttribute('hidden')).toBe(false)
      expect(m.reveal().tagName).toBe('BUTTON')
      await m.click(m.reveal())
      expect(m.value()).toBe(KEY)
      expect(m.reveal().getAttribute('aria-pressed')).toBe('true')
      expect(m.reveal().getAttribute('aria-label')).toBe('Hide API key')
      await sleep(80)
      await settle()
      expect(m.value()).toBe('mapshq_s…c21d')
      expect(m.reveal().getAttribute('aria-pressed')).toBe('false')
      expect(m.win.events).toEqual(['reveal', 'hide'])
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('copies the full value and fires copy, without revealing it', async () => {
    const m = await mount(`<SecretField value="${KEY}" :resolve="loadKey" @copy="onCopy" />`, RESOLVER)
    try {
      await m.click(m.copyButton())
      expect(m.copied).toEqual([KEY])
      expect(m.win.events).toEqual(['copy'])
      expect(m.value()).toBe('mapshq_s…c21d')
    }
    finally {
      await m.dispose()
    }
  }, SLOW)

  it('shows a once key in full with the warning, and copies it', async () => {
    const m = await mount(`<SecretField value="${KEY}" once @copy="onCopy" />`, RESOLVER)
    try {
      expect(m.value()).toBe(KEY)
      expect(m.doc.querySelector('[data-stx-secret-warning]').textContent).toContain('will not be shown again')
      expect(m.reveal()).toBeNull()
      expect(m.copyButton().hasAttribute('hidden')).toBe(false)
      await m.click(m.copyButton())
      expect(m.copied).toEqual([KEY])
      expect(m.win.asked).toBe(0)
    }
    finally {
      await m.dispose()
    }
  }, SLOW)
})

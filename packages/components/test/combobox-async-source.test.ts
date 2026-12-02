/**
 * `<Combobox :source>` asks a function for suggestions as the user types
 * (stacksjs/stx#2319).
 *
 * The timing rules (debounce, abort, out-of-order answers) are useSuggestions'
 * and pinned on a fake clock in packages/stx/test/composables. These cases pin
 * the component half: the remote options land in the listbox as real options,
 * the keyboard reaches them exactly as it reaches static ones, and the
 * loading / empty / error slots show at the right times.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { boot, closeBrowser, layout, page, renderApp, settle, sleep } from '../../stx/test/router/spa-harness'

const UI = path.join(import.meta.dir, '..', 'src', 'ui', 'combobox')
const read = (name: string) => readFileSync(path.join(UI, name), 'utf-8')

const PAGE = `
<script client>
window.calls = []
window.pending = []
function search(query, ctx) {
  window.calls.push({ query, signal: ctx.signal })
  return new Promise((resolve, reject) => window.pending.push({ query, resolve, reject }))
}
window.changes = []
window.events = []
function onChange(value) { window.changes.push(value) }
function onSearch(query) { window.events.push('search:' + query) }
function onResults(query, options) { window.events.push('results:' + query + ':' + options.length) }
function onFailed(error, query) { window.events.push('error:' + query + ':' + error.message) }
</script>
<div id="host">
  <Combobox :source="search" :debounce="0" @change="onChange" @search="onSearch" @results="onResults" @error="onFailed">
    <ComboboxInput placeholder="Find a city" />
    <ComboboxOptions>
      <p slot="empty" id="custom-empty">Nothing matched</p>
    </ComboboxOptions>
  </Combobox>
</div>`

async function mount() {
  const app = await renderApp({
    'layouts/app.stx': layout(''),
    'components/Combobox.stx': read('Combobox.stx'),
    'components/ComboboxInput.stx': read('ComboboxInput.stx'),
    'components/ComboboxButton.stx': read('ComboboxButton.stx'),
    'components/ComboboxOptions.stx': read('ComboboxOptions.stx'),
    'components/ComboboxOption.stx': read('ComboboxOption.stx'),
    'pages/index.stx': page('app', PAGE),
  }, { '/': 'pages/index.stx' })
  const browser = await boot(app, '/')
  await settle()

  const win = browser.window as any
  const doc = win.document
  const root = doc.querySelector('[data-stx-combobox]')
  const input = doc.querySelector('[data-stx-combobox-input]')
  const list = doc.querySelector('[data-stx-combobox-options]')
  return {
    win,
    doc,
    root,
    input,
    list,
    type: async (value: string) => {
      input.value = value
      input.dispatchEvent(new win.Event('input', { bubbles: true }))
      await sleep(5)
      await settle()
    },
    answer: async (index: number, results: unknown[]) => {
      win.pending[index].resolve(results)
      await sleep(0)
      await settle()
    },
    options: () => Array.from<any>(list.querySelectorAll('[data-stx-combobox-option]')).map(o => o.textContent.trim()),
    state: () => root.getAttribute('data-async-state'),
    live: () => doc.querySelector('[data-stx-combobox-live]').textContent.trim(),
    press: async (key: string) => {
      input.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }))
      await settle()
    },
    active: () => {
      const id = input.getAttribute('aria-activedescendant')
      return id ? doc.getElementById(id)?.textContent?.trim() : null
    },
    dispose: () => app.dispose(),
  }
}

afterEach(() => {
  closeBrowser()
})

describe('Combobox with a source (#2319)', () => {
  it('asks the source as the user types and draws the answer as options', async () => {
    const m = await mount()
    try {
      expect(m.state()).toBe('idle')
      await m.type('par')
      expect(m.win.calls.map((c: any) => c.query)).toEqual(['par'])
      expect(m.state()).toBe('loading')
      expect(m.list.getAttribute('aria-busy')).toBe('true')

      await m.answer(0, ['Paris', { label: 'Parma', value: 'parma', description: 'Italy' }])
      expect(m.state()).toBe('results')
      expect(m.list.getAttribute('aria-busy')).toBe('false')
      expect(m.options()).toEqual(['Paris', 'ParmaItaly'])
      expect(m.live()).toBe('2 results available.')
      expect(m.win.events).toEqual(['search:par', 'results:par:2'])
    }
    finally {
      await m.dispose()
    }
  })

  it('draws a suggestion as text, never as markup', async () => {
    const m = await mount()
    try {
      await m.type('x')
      await m.answer(0, ['<img src=x onerror="window.pwned=1">'])
      expect(m.list.querySelector('img')).toBeNull()
      expect(m.options()).toEqual(['<img src=x onerror="window.pwned=1">'])
    }
    finally {
      await m.dispose()
    }
  })

  it('aborts the earlier request and ignores its late answer', async () => {
    const m = await mount()
    try {
      await m.type('ma')
      await m.type('mad')
      expect(m.win.calls[0].signal.aborted).toBe(true)
      await m.answer(1, ['Madrid'])
      await m.answer(0, ['Manchester', 'Marseille'])
      expect(m.options()).toEqual(['Madrid'])
    }
    finally {
      await m.dispose()
    }
  })

  it('walks remote options with the arrow keys and selects with Enter', async () => {
    const m = await mount()
    try {
      await m.type('b')
      await m.answer(0, [{ label: 'Berlin', value: { lat: 52.5, lng: 13.4 } }, 'Bern'])
      await m.press('ArrowDown')
      expect(m.active()).toBe('Berlin')
      await m.press('ArrowDown')
      expect(m.active()).toBe('Bern')
      await m.press('ArrowDown')
      expect(m.active(), 'wraps').toBe('Berlin')
      await m.press('Enter')
      expect(m.win.changes).toEqual([{ lat: 52.5, lng: 13.4 }])
      expect(m.input.value).toBe('Berlin')
      expect(m.root.getAttribute('data-state')).toBe('closed')
    }
    finally {
      await m.dispose()
    }
  })

  it('shows the empty slot, with the author\'s content, when nothing matches', async () => {
    const m = await mount()
    try {
      await m.type('zzz')
      await m.answer(0, [])
      expect(m.state()).toBe('empty')
      expect(m.doc.getElementById('custom-empty')).not.toBeNull()
      expect(m.doc.querySelector('[data-stx-combobox-status="empty"]').textContent.trim()).toBe('Nothing matched')
      expect(m.live()).toBe('No results.')
    }
    finally {
      await m.dispose()
    }
  })

  it('shows the error slot when the source fails', async () => {
    const m = await mount()
    try {
      await m.type('q')
      m.win.pending[0].reject(new Error('503'))
      await sleep(0)
      await settle()
      expect(m.state()).toBe('error')
      expect(m.doc.querySelector('[data-stx-combobox-status="error"]').textContent).toContain('could not be loaded')
      expect(m.live()).toBe('Suggestions could not be loaded.')
      expect(m.win.events).toEqual(['search:q', 'error:q:503'])
    }
    finally {
      await m.dispose()
    }
  })
})

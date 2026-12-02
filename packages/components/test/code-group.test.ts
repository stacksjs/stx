/**
 * `<CodeGroup>` shows one snippet in several languages as tabs, remembers the
 * reader's choice and keeps every group with the same `syncKey` on it
 * (stacksjs/stx#2321).
 *
 * Rendered from the components' own directory: CodeBlock's server script
 * imports the highlighter by a relative path (see codeblock-payload.test.ts).
 */
import path from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { defaultTabIndex, readCodeTabs } from '../src/components/code-group'
import { boot, closeBrowser, layout, page, renderApp, settle } from '../../stx/test/router/spa-harness'

const COMPONENTS = path.join(import.meta.dir, '..', 'src', 'components')
const SLOW = 30_000

const GROUP = (extra = '') => `<CodeGroup ${extra}>
  <CodeBlock language="bash" label="curl" code="curl https://api.example.com/v1/ping" />
  <CodeBlock language="typescript" label="TypeScript" code="await client.ping()" />
  <CodeBlock language="python" label="Python" code="client.ping()" />
</CodeGroup>`

async function app(body: string) {
  return renderApp({
    'layouts/app.stx': layout(''),
    'pages/index.stx': page('app', `<div id="host">${body}</div>`),
  }, { '/': 'pages/index.stx' }, { componentsDir: COMPONENTS })
}

afterEach(() => {
  closeBrowser()
})

describe('readCodeTabs', () => {
  it('reads rendered CodeBlock roots', () => {
    const tabs = readCodeTabs('<div data-stx-code-block data-language="bash" data-label="curl"></div><div class="x" data-stx-code-block data-language="python" data-label="" data-default></div>')
    expect(tabs).toEqual([
      { index: 0, language: 'bash', label: 'curl', isDefault: false },
      { index: 1, language: 'python', label: 'python', isDefault: true },
    ])
    expect(defaultTabIndex(tabs)).toBe(1)
  })

  it('reads CodeBlock tags from source, a > inside a value included', () => {
    const tabs = readCodeTabs('<CodeBlock language="bash" code="a > b" /><CodeBlock language="go" label="Go" default="false" />')
    expect(tabs.map(t => [t.language, t.label, t.isDefault])).toEqual([['bash', 'bash', false], ['go', 'Go', false]])
    expect(defaultTabIndex(tabs)).toBe(0)
  })
})

describe('CodeGroup (#2321)', () => {
  it('renders a tab per language with tab roles, the first selected, on the server', async () => {
    const a = await app(GROUP())
    try {
      const html = a.documents.get('/')!
      expect(html).toMatch(/role="tablist" aria-label="Code examples"/)
      const tabs = [...html.matchAll(/<button[^>]*role="tab"[^>]*>([^<]*)<\/button>/g)]
      expect(tabs.map(t => t[1])).toEqual(['curl', 'TypeScript', 'Python'])
      expect(tabs.map(t => /aria-selected="true"/.test(t[0]))).toEqual([true, false, false])
      expect(tabs.map(t => /tabindex="0"/.test(t[0]))).toEqual([true, false, false])
      // Readable without script: the active block is chosen by data-active and the stylesheet.
      expect(html).toContain('data-active="0"')
      expect(html).toContain('[data-stx-code-group][data-active="0"] [data-stx-code-panels] > div:not(:nth-of-type(1))')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('starts on the block marked default', async () => {
    const a = await app(`<CodeGroup>
  <CodeBlock language="bash" code="curl x" />
  <CodeBlock language="python" code="x()" default />
</CodeGroup>`)
    try {
      const html = a.documents.get('/')!
      expect(html).toContain('data-active="1"')
      expect(html).toMatch(/aria-selected="true"[^>]*>python</)
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('wires tabs to panels, syncs every group with the key, and remembers the choice', async () => {
    const a = await app(`${GROUP()}${GROUP()}${GROUP('syncKey="other"')}`)
    try {
      const browser = await boot(a, '/')
      await settle()
      const win = browser.window as any
      const doc = win.document
      const groups = Array.from<any>(doc.querySelectorAll('[data-stx-code-group]'))
      expect(groups).toHaveLength(3)
      const visible = (g: any) => Array.from<any>(g.querySelectorAll('[data-stx-code-block]')).filter(b => !b.hidden).map(b => b.getAttribute('data-language'))

      const [first, second, third] = groups
      const tabs = Array.from<any>(first.querySelectorAll('[role="tab"]'))
      const panel = doc.getElementById(tabs[0].getAttribute('aria-controls'))
      expect(panel.getAttribute('role')).toBe('tabpanel')
      expect(panel.getAttribute('aria-labelledby')).toBe(tabs[0].id)
      expect(visible(first)).toEqual(['bash'])

      tabs[2].click()
      await settle()
      expect(visible(first)).toEqual(['python'])
      expect(visible(second), 'same key follows').toEqual(['python'])
      expect(visible(third), 'other key does not').toEqual(['bash'])
      expect(win.localStorage.getItem('code-language')).toBe('python')
      expect(tabs[2].getAttribute('aria-selected')).toBe('true')

      // The keyboard: ArrowLeft moves focus and selection.
      tabs[2].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      await settle()
      expect(visible(first)).toEqual(['typescript'])
      expect(visible(second)).toEqual(['typescript'])
      expect(doc.activeElement).toBe(tabs[1])

      // Another tab of the site chose a language.
      win.dispatchEvent(new win.StorageEvent('storage', { key: 'other', newValue: 'python' }))
      await settle()
      expect(visible(third)).toEqual(['python'])
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('restores the stored language on load', async () => {
    const a = await app(GROUP())
    try {
      const store = new Map<string, string>([['code-language', 'typescript']])
      const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) }
      const browser = await boot(a, '/', { globals: { localStorage } })
      await settle()
      const doc = (browser.window as any).document
      const shown = Array.from<any>(doc.querySelectorAll('[data-stx-code-block]')).filter(b => !b.hidden)
      expect(shown.map(b => b.getAttribute('data-language'))).toEqual(['typescript'])
      expect(doc.querySelector('[data-stx-code-group]').getAttribute('data-active')).toBe('1')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('copies only the visible snippet: each block keeps its own payload and button', async () => {
    const a = await app(GROUP())
    try {
      const browser = await boot(a, '/')
      await settle()
      const doc = (browser.window as any).document
      const blocks = Array.from<any>(doc.querySelectorAll('[data-stx-code-block]'))
      const visible = blocks.filter(b => !b.hidden)
      expect(visible).toHaveLength(1)
      const buttons = blocks.map(b => b.querySelector('button[aria-label="Copy code"]'))
      expect(buttons.every(Boolean)).toBe(true)
      // A hidden block's button is not reachable; the visible one is the active snippet's.
      expect(visible[0].textContent).toContain('curl https://api.example.com/v1/ping')
      expect(visible[0].textContent).not.toContain('client.ping()')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)

  it('leaves a lone CodeBlock as it was', async () => {
    const a = await app(`<CodeBlock language="bash" code="ls" />`)
    try {
      const html = a.documents.get('/')!
      expect(html).not.toContain('role="tablist"')
      expect(html).not.toContain('role="tabpanel"')
      expect(html).toContain('aria-label="Copy code"')
    }
    finally {
      await a.dispose()
    }
  }, SLOW)
})

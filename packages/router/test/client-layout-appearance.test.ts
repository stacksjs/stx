/**
 * A layout's own `@appearanceBootstrap` runs when client navigation arrives
 * from a layout without it. Head scripts are not re-run on a layout change, so
 * a stored theme used to be missing until the next full page load.
 *
 * very-happy-dom does not execute inserted scripts, so the test runs what the
 * router inserted.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { processAppearanceBootstrapDirective } from '../../stx/src/appearance-bootstrap'
import { getRouterScript } from '../src/client'

const names = ['window', 'document', 'location', 'history', 'fetch', 'CustomEvent', 'Event', 'DOMParser', 'localStorage'] as const
const originals = Object.fromEntries(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))

afterEach(() => {
  for (const name of names) {
    if (originals[name])
      Object.defineProperty(globalThis, name, originals[name])
    else
      delete (globalThis as Record<string, unknown>)[name]
  }
})

const bootstrap = processAppearanceBootstrapDirective(`@appearanceBootstrap({
  storageKey: 'themes',
  choices: [{ key: 'light', attribute: 'light-theme', allowed: ['default', 'mint'], default: 'default' }],
})`, {})

const page = (layout: string, body: string, head = ''): string => `<html lang="en"><head>
  <meta name="stx-layout" content="layouts/${layout}.stx"><meta name="stx-layout-group" content="app">${head}
</head><body><main>${body}</main></body></html>`

describe('router: a layout\'s appearance bootstrap', () => {
  it('restores stored choices on a layout change, and keeps one runtime however often it runs', async () => {
    const window = new Window({ url: 'http://localhost/' }) as any
    window.document.write(page('site', 'Landing'))
    window.stx = {}
    window.__stxRouterConfig = { cache: false, prefetch: false, progress: false, viewTransitions: false }
    window.localStorage.setItem('themes', JSON.stringify({ light: 'mint' }))
    const pages: Record<string, string> = {
      '/app': page('app', 'Dashboard', bootstrap),
      '/admin': page('admin', 'Admin', bootstrap),
      '/': page('site', 'Landing'),
    }
    const values: Record<string, unknown> = {
      window,
      fetch: async (url: string) => new Response(pages[new URL(String(url), 'http://localhost/').pathname]!, { headers: { 'Content-Type': 'text/html' } }),
    }
    for (const name of names)
      Object.defineProperty(globalThis, name, { value: values[name] ?? window[name], configurable: true, writable: true })
    new Function(getRouterScript())()

    const root = window.document.documentElement
    /** Navigate, run the appearance script the router inserted, and say whether there was one. */
    async function visit(path: string): Promise<boolean> {
      await window.stxRouter.navigate(path)
      await new Promise(resolve => setTimeout(resolve, 180))
      const inserted = [...window.document.querySelectorAll('script')].map((script: any) => String(script.textContent)).filter(text => text.includes('__stxAppearance'))
      for (const text of inserted)
        new Function(text)()
      return inserted.length > 0
    }

    expect(await visit('/app')).toBe(true)
    expect(root.getAttribute('data-light-theme')).toBe('mint')
    const running = window.__stxAppearance

    // Another layout with the same settings keeps the one that is running.
    window.localStorage.setItem('themes', JSON.stringify({ light: 'default' }))
    expect(await visit('/admin')).toBe(true)
    expect(window.__stxAppearance).toBe(running)
    expect(root.getAttribute('data-light-theme')).toBe('default')

    expect(await visit('/')).toBe(false)
  })
})

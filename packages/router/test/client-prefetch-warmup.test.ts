import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { getRouterScript } from '../src/client'

const originalGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  location: globalThis.location,
  history: globalThis.history,
  fetch: globalThis.fetch,
  CustomEvent: globalThis.CustomEvent,
  Event: globalThis.Event,
  DOMParser: globalThis.DOMParser,
}

afterEach(() => {
  Object.assign(globalThis, originalGlobals)
})

describe('router: prefetch() warms cross-layout documents, stylesheets, and module registries', () => {
  it('upgrades cross-layout prefetch() to a full document and preloads CSS and module registries without running route params early', async () => {
    const requests: string[] = []
    const createdScripts: string[] = []
    const createdLinks: string[] = []

    const window = new Window({ url: 'http://localhost/' })
    window.document.write(`
      <html>
        <head>
          <meta name="stx-layout" content="layouts/app">
          <meta name="stx-layout-group" content="app">
        </head>
        <body><main data-stx-content>Home</main></body>
      </html>
    `)
    ;(window as any).stx = {}
    ;(window as any).__stxRouterConfig = {
      cache: true,
      prefetch: true,
      prefetchVisible: false,
      progress: false,
      viewTransitions: false,
      revalidate: false,
      keepOpening: false,
    }

    const appendChild = window.document.head.appendChild.bind(window.document.head)
    ;(window.document.head as any).appendChild = (node: any) => {
      const tag = String(node?.tagName || '').toLowerCase()
      if (tag === 'script')
        createdScripts.push(String(node.getAttribute?.('src') || ''))
      if (tag === 'link')
        createdLinks.push(String(node.getAttribute?.('href') || ''))
      return appendChild(node)
    }

    Object.assign(globalThis, {
      window,
      document: window.document,
      location: window.location,
      history: window.history,
      CustomEvent: window.CustomEvent,
      Event: window.Event,
      DOMParser: window.DOMParser,
      fetch: async (input: string, init?: any) => {
        const wantsFragment = Boolean(init?.headers?.['X-STX-Router'])
        requests.push(`${wantsFragment ? 'fragment' : 'document'}:${input}`)
        if (wantsFragment) {
          return new Response('<main data-stx-content>Settings</main>', {
            headers: {
              'Content-Type': 'text/html',
              'X-STX-Fragment': 'true',
              'X-STX-Layout': 'layouts/settings',
              'X-STX-Layout-Group': 'settings',
            },
          })
        }
        return new Response(
          '<!DOCTYPE html><html><head>'
          + '<meta name="stx-layout" content="layouts/settings">'
          + '<meta name="stx-layout-group" content="settings">'
          + '<link data-css="generated" rel="stylesheet" href="/_stx/css.1111111111111111.css">'
          + '<script data-stx-scoped data-stx-run="always" data-stx-modules defer src="/_stx/modules.aaaaaaaaaaaaaaaa.js"></script>'
          + '<script data-stx-route-params defer src="/_stx/modules.bbbbbbbbbbbbbbbb.js"></script>'
          + '</head><body><main data-stx-content>Settings Full</main></body></html>',
          { headers: { 'Content-Type': 'text/html' } },
        )
      },
    })

    new Function(getRouterScript())()

    await (window as any).stxRouter.prefetch('/settings')

    expect(requests).toEqual(['fragment:/settings', 'document:/settings'])
    expect((window as any).stxRouter.cache['/settings']).toContain('Settings Full')
    expect(createdLinks.some(href => href.includes('css.1111111111111111.css'))).toBe(true)
    expect(createdScripts.some(src => src.includes('modules.aaaaaaaaaaaaaaaa.js'))).toBe(true)
    // Route params must remain deferred until actual navigation.
    expect(createdScripts.some(src => src.includes('modules.bbbbbbbbbbbbbbbb.js'))).toBe(false)
  })
})

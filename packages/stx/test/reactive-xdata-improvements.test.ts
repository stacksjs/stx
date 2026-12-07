import { afterEach, describe, expect, it } from 'bun:test'
import { Window } from 'very-happy-dom'
import { minifyHtml } from '../src/build-optimizer'
import { processReactiveDirectives, stripJsLineComments } from '../src/reactive'
import { generateSignalsRuntime } from '../src/signals'

const originalGlobals = {
  window: globalThis.window,
  document: globalThis.document,
  Node: globalThis.Node,
  Element: globalThis.Element,
  HTMLElement: globalThis.HTMLElement,
  CustomEvent: globalThis.CustomEvent,
  Event: globalThis.Event,
}

afterEach(() => {
  Object.assign(globalThis, originalGlobals)
})

function mountReactive(template: string) {
  const win: any = new Window({ url: 'http://localhost/' })
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
  })

  const html = processReactiveDirectives(template, {})
  win.document.write(`<html><head></head><body>${html}</body></html>`)

  // Run signals runtime first, then reactive script emitted by processReactiveDirectives
  new Function(generateSignalsRuntime())()
  for (const script of Array.from(win.document.querySelectorAll('script')) as any[]) {
    if (script.textContent) new Function(script.textContent)()
  }
  return win
}

describe('x-data improvements: comments, in-place mutations, destroy(), and stx.getScope()', () => {
  it('stripJsLineComments strips // comments without corrupting URLs, strings, or regexes', () => {
    const src = `{
      // leading comment
      url: 'https://example.com/a//b', // trailing comment
      pattern: /https?:\\/\\/foo/,
      /* block comment stays */
      count: 0,
    }`
    const stripped = stripJsLineComments(src)
    expect(stripped).not.toContain('leading comment')
    expect(stripped).not.toContain('trailing comment')
    expect(stripped).toContain("'https://example.com/a//b'")
    expect(stripped).toContain('/https?:\\/\\/foo/')
    expect(stripped).toContain('/* block comment stays */')
    const evaluated = new Function(`return (${stripped})`)()
    expect(evaluated.url).toBe('https://example.com/a//b')
    expect(evaluated.count).toBe(0)
  })

  it('minifyHtml preserves newlines inside data-stx-xdata and x-data', () => {
    const html = `<div data-stx-xdata="{\n  count: 0,\n  items: []\n}">\n  <span>Hi</span>\n</div>`
    const minified = minifyHtml(html)
    expect(minified).toContain('data-stx-xdata="{\n  count: 0,\n  items: []\n}"')
  })

  it('tracks in-place array push/splice and plain-object key set/delete reactively in x-data', () => {
    const win = mountReactive(`
      <div id="app" x-data="{
        // Comments inside x-data now work safely
        selected: [],
        cleaning: {},
        add(id) { this.selected.push(id); },
        removeFirst() { this.selected.splice(0, 1); },
        mark(k) { this.cleaning[k] = true; },
        unmark(k) { delete this.cleaning[k]; }
      }">
        <span id="count" x-text="selected.length">0</span>
        <span id="busy" x-text="Object.keys(cleaning).length">0</span>
      </div>
    `)

    const scope = win.stx.getScope('#app')
    expect(scope).toBeTruthy()
    expect(win.document.getElementById('app').$data).toBe(scope)

    // Watch via stx.effect to verify signal notifications fire on in-place mutations
    const counts: number[] = []
    const busyCounts: number[] = []
    win.stx.effect(() => { counts.push(scope.selected.length) })
    win.stx.effect(() => { busyCounts.push(Object.keys(scope.cleaning).length) })

    scope.add('a')
    scope.add('b')
    scope.removeFirst()
    expect(counts).toEqual([0, 1, 2, 1])

    scope.mark('/tmp/foo')
    scope.mark('/tmp/bar')
    scope.unmark('/tmp/foo')
    expect(busyCounts).toEqual([0, 1, 2, 1])
  })

  it('registers x-data destroy() method on scope teardown hooks', () => {
    let tornDown = false
    const win = mountReactive(`
      <div id="panel" x-data="{
        active: true,
        destroy() { window.__destroyed = true; }
      }"></div>
    `)
    const el = win.document.getElementById('panel')
    const scopeId = el.getAttribute('data-stx-scope')
    const hooks = win.stx._scopes[scopeId].__destroyHooks
    expect(Array.isArray(hooks)).toBe(true)
    for (const h of hooks) h()
    tornDown = Boolean(win.__destroyed)
    expect(tornDown).toBe(true)
  })
})

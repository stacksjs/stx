import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { markProjectedRefs } from '../../src/misc-directives'
import { generateSignalsRuntimeDev } from '../../src/signals'
import { setupStxTestDom } from '../../src/testing'

// eslint-disable-next-line ts/no-explicit-any
declare const window: any

function bootRuntime(): void {
  setupStxTestDom()
  // eslint-disable-next-line no-new-func
  new Function(generateSignalsRuntimeDev())()
}

describe('template ref ownership', () => {
  beforeEach(() => {
    bootRuntime()
    document.body.innerHTML = ''
  })

  afterEach(() => {
    window.__STX_CURRENT_ELEMENT__ = null
    window.stx._cleanupContainer(document.body)
    document.body.innerHTML = ''
    delete window.__stx_setup_projected_ref
  })

  it('marks projected refs without claiming existing component or opaque content', () => {
    const template = `<section>
<input ref="page" title="a > b">
<div data-stx-scope="child"><div><input ref="child"></div></div>
<button x-ref='footer'></button>
<!-- <input ref="comment"> -->
<script>const html = '<input ref="script">'</script>
<input ref="forwarded" data-stx-ref-caller="original">
</section>`
    expect(markProjectedRefs(template, 'shell')).toBe(`<section>
<input ref="page" title="a > b" data-stx-ref-caller="shell">
<div data-stx-scope="child"><div><input ref="child"></div></div>
<button x-ref='footer' data-stx-ref-caller="shell"></button>
<!-- <input ref="comment"> -->
<script>const html = '<input ref="script">'</script>
<input ref="forwarded" data-stx-ref-caller="original">
</section>`)
  })

  it('binds a page accessor to its captured map after a shell replaces the compatibility scope', () => {
    document.body.innerHTML = '<main data-stx="__stx_setup_projected_ref"><section data-stx-scope="shell"><button data-stx-ref="control" data-stx-ref-caller="shell">Page</button></section></main>'
    window.__STX_CURRENT_ELEMENT__ = null
    let pageRef: { current: HTMLElement | null } | undefined
    window.__stx_setup_projected_ref = () => {
      pageRef = window.stx.useRef('control')
      return { pageRef }
    }
    window.stx._scopes.shell = { $refs: {} }

    window.__stxDomReadyHandler()

    expect(pageRef?.current).toBe(document.querySelector('button'))
  })

  it('forwards caller refs through rendered children while retaining refs authored by those children', () => {
    const template = `<section data-stx-scope="panel">
<input data-stx-ref="control">
<input data-stx-ref="control" data-stx-ref-caller="panel">
<article data-stx-scope="nested">
<input data-stx-ref="control" data-stx-ref-caller="nested">
<input data-stx-ref="control" data-stx-ref-caller="panel">
</article>
</section>`
    const expected = `<section data-stx-scope="panel">
<input data-stx-ref="control">
<input data-stx-ref="control" data-stx-ref-caller="dialog">
<article data-stx-scope="nested">
<input data-stx-ref="control" data-stx-ref-caller="nested">
<input data-stx-ref="control" data-stx-ref-caller="dialog">
</article>
</section>`
    expect(markProjectedRefs(template, 'dialog')).toBe(expected)
    const forwarded = markProjectedRefs(`<main data-stx-scope="dialog">${expected}</main>`, 'page-shell')
    expect(forwarded).toBe(`<main data-stx-scope="dialog">${expected.replaceAll('data-stx-ref-caller="dialog"', 'data-stx-ref-caller="page-shell"')}</main>`)
  })

  it('retains page refs when a queued layout mount creates its own ref map', () => {
    document.body.innerHTML = '<main data-stx="__stx_setup_projected_ref"><div data-stx-ref="control">Map</div></main><footer><span>Language</span><script id="layout-script"></script></footer>'
    window.__STX_CURRENT_ELEMENT__ = null
    let pageRef: { current: HTMLElement | null } | undefined
    let atMount: HTMLElement | null = null
    window.__stx_setup_projected_ref = () => {
      pageRef = window.stx.useRef('control')
      window.stx.onMount(() => { atMount = pageRef!.current })
      return { pageRef }
    }
    const ready = Object.getOwnPropertyDescriptor(document, 'readyState')
    const current = Object.getOwnPropertyDescriptor(document, 'currentScript')
    try {
      Object.defineProperty(document, 'readyState', { value: 'loading', configurable: true })
      Object.defineProperty(document, 'currentScript', { value: document.getElementById('layout-script'), configurable: true })
      window.stx.mount(() => ({ language: window.stx.state('en') }))
      window.__stxDomReadyHandler()
      expect(pageRef?.current).toBe(document.querySelector('[data-stx-ref="control"]'))
      expect(atMount).toBe(pageRef?.current)
    }
    finally {
      if (ready) Object.defineProperty(document, 'readyState', ready)
      else delete (document as any).readyState
      if (current) Object.defineProperty(document, 'currentScript', current)
      else delete (document as any).currentScript
    }
  })

  it('keeps each useRef bound to the component scope that created it', () => {
    const firstRoot = document.createElement('div')
    const secondRoot = document.createElement('div')
    firstRoot.setAttribute('data-stx-scope', 'first')
    secondRoot.setAttribute('data-stx-scope', 'second')
    document.body.append(firstRoot, secondRoot)

    const firstElement = document.createElement('button')
    const secondElement = document.createElement('input')
    const firstScope = { $refs: {} as Record<string, HTMLElement> }
    const secondScope = { $refs: {} as Record<string, HTMLElement> }
    window.stx._scopes = { first: firstScope, second: secondScope }

    window.__STX_CURRENT_ELEMENT__ = firstRoot
    const firstRef = window.stx.useRef('control')
    window.__STX_CURRENT_ELEMENT__ = secondRoot
    const secondRef = window.stx.useRef('control')

    firstScope.$refs.control = firstElement
    secondScope.$refs.control = secondElement

    expect(firstRef.current).toBe(firstElement)
    expect(firstRef.value).toBe(firstElement)
    expect(secondRef.current).toBe(secondElement)
    expect(secondRef.value).toBe(secondElement)
  })

  it('does not overwrite a sibling ref when one component hydrates again', async () => {
    document.body.innerHTML = `<section data-stx-scope="first"><button data-stx-ref="control">First</button></section>
      <section data-stx-scope="second"><button data-stx-ref="control">Second</button></section>`
    const firstRoot = document.querySelector('[data-stx-scope="first"]')!
    const secondRoot = document.querySelector('[data-stx-scope="second"]')!
    window.stx._scopes = { first: { $refs: {} }, second: { $refs: {} } }
    window.__STX_CURRENT_ELEMENT__ = firstRoot
    const firstRef = window.stx.useRef('control')
    window.__STX_CURRENT_ELEMENT__ = secondRoot
    const secondRef = window.stx.useRef('control')
    window.__STX_CURRENT_ELEMENT__ = null
    window.__stxDomReadyHandler()

    firstRoot.innerHTML = '<button data-stx-ref="control">Deferred first</button>'
    await window.stx.hydrate(firstRoot)

    expect(firstRef.current).toBe(firstRoot.querySelector('button'))
    expect(secondRef.current).toBe(secondRoot.querySelector('button'))
  })

  it('resolves a ref revealed by :if before nextTick completes', async () => {
    const root = document.createElement('section')
    root.setAttribute('data-stx-scope', 'conditional')
    root.innerHTML = '<div :if="show()"><button data-stx-ref="control">Ready</button></div>'
    document.body.append(root)

    const show = window.stx.state(false)
    const scope = { $refs: {} as Record<string, HTMLElement>, show }
    window.stx._scopes = { conditional: scope }
    window.__STX_CURRENT_ELEMENT__ = root
    const control = window.stx.useRef('control')

    window.__stxDomReadyHandler()
    expect(control.current).toBeNull()

    show.set(true)
    await window.stx.nextTick()

    expect(control.current).toBe(root.querySelector('button'))
    expect(control.current?.textContent).toBe('Ready')
  })

  it('resolves projected caller refs to an intervening SPA route container while preserving nested receivers (#2278)', async () => {
    document.body.innerHTML = `<div data-stx-scope="shell">
      <main data-stx-content>
        <section data-stx-scope="deferred-v1"><div id="host-v1"></div></section>
      </main>
    </div>`

    let visit1Canvas: { current: HTMLElement | null } | undefined
    window.stx._latestSetup = () => {
      visit1Canvas = window.stx.useRef('chartCanvas')
      return { visit1Canvas }
    }
    window.stx._scopes = {
      'shell': { $refs: {} },
      'deferred-v1': { $refs: {} },
    }
    window.__stxDomReadyHandler()

    const hostV1 = document.getElementById('host-v1')!
    hostV1.innerHTML = '<canvas id="canvas-v1" data-stx-ref="chartCanvas" data-stx-ref-caller="shell"></canvas>'
    await window.stx.hydrate(hostV1)
    expect(visit1Canvas?.current).toBe(document.getElementById('canvas-v1'))

    // SPA navigation away to /queue (retaining outer shell).
    const container = document.querySelector('main[data-stx-content]')!
    window.stx._cleanupContainer(container)
    container.innerHTML = '<section data-stx-scope="queue-panel"><input id="queue-input" data-stx-ref="filter"></section>'
    window.stx._scopes['queue-panel'] = { $refs: {} }
    let queueRef: { current: HTMLElement | null } | undefined
    window.stx._latestSetup = () => {
      queueRef = window.stx.useRef('chartCanvas')
      return { queueRef }
    }
    window.dispatchEvent(new CustomEvent('stx:load'))
    window.stx._flushLoad()
    expect(queueRef?.current).toBeNull()

    // SPA revisit to /analytics with deferred fragment + nested receiver inside a route component.
    window.stx._cleanupContainer(container)
    container.innerHTML = `<section data-stx-scope="deferred-v2">
      <div id="host-v2"></div>
    </section>`
    window.stx._scopes['deferred-v2'] = { $refs: {} }
    let visit2Canvas: { current: HTMLElement | null } | undefined
    window.stx._latestSetup = () => {
      visit2Canvas = window.stx.useRef('chartCanvas')
      return { visit2Canvas }
    }
    window.dispatchEvent(new CustomEvent('stx:load'))
    window.stx._flushLoad()

    // Before the deferred fragment hydrates, Visit 2's ref map must be empty (not Visit 1's detached canvas).
    expect(visit2Canvas?.current).toBeNull()

    const hostV2 = document.getElementById('host-v2')!
    hostV2.innerHTML = `<article data-stx-scope="card">
      <div data-stx-scope="inner-frame">
        <span id="nested-badge" data-stx-ref="badge" data-stx-ref-caller="inner-frame">OK</span>
      </div>
    </article>
    <canvas id="canvas-v2" data-stx-ref="chartCanvas" data-stx-ref-caller="shell"></canvas>`
    const cardScope = { $refs: {} as Record<string, HTMLElement> }
    window.stx._scopes.card = cardScope
    window.stx._scopes['inner-frame'] = { $refs: {} }
    window.__STX_CURRENT_ELEMENT__ = hostV2.querySelector('[data-stx-scope="card"]')
    const nestedBadge = window.stx.useRef('badge')
    window.__STX_CURRENT_ELEMENT__ = null

    await window.stx.hydrate(hostV2)

    expect(visit2Canvas?.current).toBe(document.getElementById('canvas-v2'))
    expect(nestedBadge.current).toBe(document.getElementById('nested-badge'))
    expect(cardScope.$refs.chartCanvas).toBeUndefined()
  })
})

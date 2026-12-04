import { describe, expect, it } from 'bun:test'
import { extractStyleFromTemplate, generateComponentId, generateShadowDomCss, injectScopedCss, scopeCss } from '../../src/web-components/css-scoping'
import { generateReactiveComponentJS, generateReactiveComponentTS, generateReactiveMixin, generateReactiveRuntime } from '../../src/web-components/reactive-generator'

const flushMicrotasks = () => new Promise<void>(resolve => queueMicrotask(resolve))

describe('web-components css-scoping', () => {
  describe('generateComponentId', () => {
    it('generates deterministic base-36 IDs prefixed with stx- and varies with salt/name', () => {
      const id1 = generateComponentId('MyButton')
      const id2 = generateComponentId('MyButton')
      const idSalted = generateComponentId('MyButton', 'v2')
      const idOther = generateComponentId('OtherButton')
      const idEmpty = generateComponentId('')

      expect(id1).toBe(id2)
      expect(id1).toMatch(/^stx-[0-9a-z]+$/)
      expect(idSalted).not.toBe(id1)
      expect(idOther).not.toBe(id1)
      expect(idEmpty).toBe('stx-0')
    })
  })

  describe('scopeCss', () => {
    it('returns empty string for empty or whitespace-only CSS and strips comments', () => {
      expect(scopeCss('', 'stx-1')).toBe('')
      expect(scopeCss('   \n\t  ', 'stx-1')).toBe('')

      const scoped = scopeCss('/* header comment */\n.btn { color: red; }', 'stx-1')
      expect(scoped).not.toContain('header comment')
      expect(scoped).toBe('.stx-1 .btn, .btn.stx-1 { color: red; }')
    })

    it('emits descendant and root-compound forms and places scope marker before pseudo-elements and combinators', () => {
      const css = [
        '.rim::after { content: ""; }',
        'button:hover > span { opacity: 0.8; }',
        '[data-state="on"] .row { display: flex; }',
        '.a, .b { margin: 0; }',
      ].join('\n')

      const scoped = scopeCss(css, 'stx-abc')
      expect(scoped).toContain('.stx-abc .rim::after, .rim.stx-abc::after { content: ""; }')
      expect(scoped).toContain('.stx-abc button:hover > span, button.stx-abc:hover > span { opacity: 0.8; }')
      expect(scoped).toContain('.stx-abc [data-state="on"] .row, [data-state="on"].stx-abc .row { display: flex; }')
      expect(scoped).toContain('.stx-abc .a, .a.stx-abc, .stx-abc .b, .b.stx-abc { margin: 0; }')
    })

    it('handles :host, ::slotted, :root, and prefix option', () => {
      const css = `
        :host { display: block; }
        :host(.active) { border: 1px solid blue; }
        ::slotted(span) { font-weight: bold; }
        :root { --accent: teal; }
        .card { padding: 8px; }
      `

      const preserved = scopeCss(css, 'stx-h1', { preserveHost: true, prefix: '#app' })
      expect(preserved).toContain(':host { display: block; }')
      expect(preserved).toContain(':host(.active) { border: 1px solid blue; }')
      expect(preserved).toContain('::slotted(span) { font-weight: bold; }')
      expect(preserved).toContain(':root .stx-h1 { --accent: teal; }')
      expect(preserved).toContain('#app .stx-h1 .card, #app .card.stx-h1 { padding: 8px; }')

      const replaced = scopeCss(':host { display: block; } :host(.active) { color: green; } :host([disabled]) span { opacity: 0.5; }', 'stx-h2', {
        preserveHost: false,
      })
      expect(replaced).toContain('.stx-h2 { display: block; }')
      expect(replaced).toContain('.stx-h2.active { color: green; }')
      expect(replaced).toContain('.stx-h2[disabled] span { opacity: 0.5; }')
    })

    it('scopes @keyframes definitions and references unless scopeKeyframes is false', () => {
      const css = `
        @keyframes fade-in { from { opacity: 0; } to { opacity: 1; } }
        .modal { animation: fade-in 200ms ease; }
      `

      const scoped = scopeCss(css, 'stx-k1')
      expect(scoped).toContain('@keyframes stx-k1_fade-in { from { opacity: 0; } to { opacity: 1; } }')
      expect(scoped).toContain('animation: stx-k1_fade-in 200ms ease;')

      const unscoped = scopeCss(css, 'stx-k1', { scopeKeyframes: false })
      expect(unscoped).toContain('@keyframes fade-in {')
      expect(unscoped).toContain('animation: fade-in 200ms ease;')
    })

    it('recursively scopes @media, @supports, and @container while preserving @font-face', () => {
      const css = `
        @media (min-width: 768px) {
          .grid { display: grid; }
        }
        @supports (display: flex) {
          .flex { display: flex; }
        }
        @container (min-width: 400px) {
          .item { width: 50%; }
        }
        @font-face {
          font-family: Inter;
        }
      `

      const scoped = scopeCss(css, 'stx-at')
      expect(scoped).toContain('@media (min-width: 768px) {\n  .stx-at .grid, .grid.stx-at { display: grid; }\n}')
      expect(scoped).toContain('@supports (display: flex) {\n  .stx-at .flex, .flex.stx-at { display: flex; }\n}')
      expect(scoped).toContain('@container (min-width: 400px) {\n  .stx-at .item, .item.stx-at { width: 50%; }\n}')
      expect(scoped).toContain('@font-face { font-family: Inter; }')
    })

    it('optionally scopes CSS custom properties when scopeCustomProperties is true', () => {
      const css = '.box { --bg-color: #fff; background: var(--bg-color); }'
      const defaultScoped = scopeCss(css, 'stx-cp')
      expect(defaultScoped).toContain('--bg-color: #fff; background: var(--bg-color);')

      const customScoped = scopeCss(css, 'stx-cp', { scopeCustomProperties: true })
      expect(customScoped).toContain('--stx-cp-bg-color: #fff; background: var(--stx-cp-bg-color);')
    })
  })

  describe('extractStyleFromTemplate, injectScopedCss, and generateShadowDomCss', () => {
    it('extracts style block and removes it from template, or returns empty css when absent', () => {
      const tpl = '<div>Hello</div><style scoped>.a { color: red; }</style><p>World</p>'
      const extracted = extractStyleFromTemplate(tpl)
      expect(extracted.css).toBe('.a { color: red; }')
      expect(extracted.templateWithoutStyle).toBe('<div>Hello</div><p>World</p>')

      const noStyle = extractStyleFromTemplate('<div>Plain</div>')
      expect(noStyle.css).toBe('')
      expect(noStyle.templateWithoutStyle).toBe('<div>Plain</div>')
    })

    it('injects scoped CSS at head, body-start, body-end, and handles missing tags and empty CSS', () => {
      const doc = '<html><head><title>T</title></head><body class="main"><p>Hi</p></body></html>'

      expect(injectScopedCss(doc, '   ')).toBe(doc)

      const inHead = injectScopedCss(doc, '.x { color: red; }', 'head')
      expect(inHead).toContain('<style data-stx-scoped>\n.x { color: red; }\n</style>')
      expect(inHead.indexOf('data-stx-scoped')).toBeLessThan(inHead.indexOf('</head>'))

      const inHeadFallback = injectScopedCss('<div>no head</div>', '.x {}', 'head')
      expect(inHeadFallback.startsWith('<style data-stx-scoped>')).toBe(true)

      const inBodyStart = injectScopedCss(doc, '.x {}', 'body-start')
      expect(inBodyStart).toContain('<body class="main">\n<style data-stx-scoped>')

      const inBodyStartFallback = injectScopedCss('<div>no body</div>', '.x {}', 'body-start')
      expect(inBodyStartFallback.startsWith('<style data-stx-scoped>')).toBe(true)

      const inBodyEnd = injectScopedCss(doc, '.x {}', 'body-end')
      expect(inBodyEnd).toContain('</style>\n</body>')

      const inBodyEndFallback = injectScopedCss('<div>no body</div>', '.x {}', 'body-end')
      expect(inBodyEndFallback.endsWith('</style>')).toBe(true)

      expect(generateShadowDomCss('  :host { display: block; }  ')).toBe(':host { display: block; }')
    })
  })
})

describe('web-components reactive-generator', () => {
  it('generates a working StxReactive mixin with state, reflection, watchers, computed, and batching', async () => {
    const mixinSrc = generateReactiveMixin()
    const StxReactive = new Function(`${mixinSrc}; return StxReactive;`)() as <T extends new (...args: never[]) => object>(base: T) => T

    class FakeElement {
      attrs = new Map<string, string>()
      renderCount = 0

      setAttribute(name: string, val: string) {
        this.attrs.set(name, val)
      }

      removeAttribute(name: string) {
        this.attrs.delete(name)
      }

      render() {
        this.renderCount++
      }
    }

    interface ReactiveTestInstance extends FakeElement {
      count: number
      isActive: boolean
      labelText: string
      doubled: number
      $watch: (prop: string, fn: (next: unknown, prev: unknown) => void, opts?: { immediate?: boolean }) => () => void
      $computed: (name: string, deps: string[], getter: () => unknown) => void
      $set: (prop: string, val: unknown) => void
      $batch: (fn: () => void) => void
    }

    const BaseClass = StxReactive(FakeElement as unknown as new () => object) as unknown as new () => ReactiveTestInstance

    class CounterElement extends BaseClass {
      static reactiveProperties = {
        count: { type: 'number', default: 1, reflect: true },
        isActive: { type: 'boolean', default: false, reflect: true },
        labelText: { type: 'string', default: 'hi', reflect: true },
      }

      constructor() {
        super()
        this.$computed('doubled', ['count'], () => this.count * 2)
      }
    }

    const el = new CounterElement()
    expect(el.count).toBe(1)
    expect(el.doubled).toBe(2)

    // Watch with immediate + change + unwatch
    const watched: Array<[unknown, unknown]> = []
    const unwatch = el.$watch('count', (next, prev) => watched.push([next, prev]), { immediate: true })
    expect(watched).toEqual([[1, undefined]])

    // Setting same value does nothing
    el.count = 1
    expect(watched).toEqual([[1, undefined]])

    // Setting new value updates state, reflects attribute, notifies watchers, schedules render
    el.$set('count', 5)
    expect(el.attrs.get('count')).toBe('5')
    expect(watched).toEqual([[1, undefined], [5, 1]])

    await flushMicrotasks()
    expect(el.doubled).toBe(10)
    expect(el.renderCount).toBe(1)

    // Boolean & kebab-case attribute reflection
    el.isActive = true
    expect(el.attrs.get('is-active')).toBe('')
    el.isActive = false
    expect(el.attrs.has('is-active')).toBe(false)

    el.labelText = 'updated'
    expect(el.attrs.get('label-text')).toBe('updated')
    await flushMicrotasks()
    expect(el.renderCount).toBe(2)

    // $batch coalesces multiple mutations into a single render
    unwatch()
    el.$batch(() => {
      el.count = 6
      el.count = 7
      el.labelText = 'batched'
    })
    await flushMicrotasks()
    expect(el.renderCount).toBe(3)
    expect(el.doubled).toBe(14)
    expect(watched).toEqual([[1, undefined], [5, 1]])
  })

  it('generates executable JS web component with attribute type coercion, shadow/light DOM, and template escaping', async () => {
    const code = generateReactiveComponentJS(
      {
        name: 'MyWidget',
        tag: 'my-widget',
        file: 'my-widget.stx',
        attributes: ['count', 'enabled', 'config', 'items'],
        shadowDOM: true,
      },
      '<div>`escaped` \\ $price</div>',
      {
        properties: [
          { name: 'count', type: 'number', default: 0, reflect: true },
          { name: 'enabled', type: 'boolean' },
          { name: 'config', type: 'object' },
          { name: 'items', type: 'array' },
          { name: 'title', type: 'string' },
        ],
        computed: [
          { name: 'summary', dependencies: ['count'], getter: 'function() { return `n=${this.count}`; }' },
        ],
        watchers: [
          { property: 'count', handler: 'function(n) { this._last = n; }', immediate: true },
        ],
        methods: {
          increment: '() { this.count += 1; }',
        },
        lifecycle: {
          connected: 'this._connected = true;',
          disconnected: 'this._disconnected = true;',
          adopted: 'this._adopted = true;',
          attributeChanged: 'this._attrChanged = name;',
        },
      },
    )

    expect(code).toContain("customElements.define('my-widget', MyWidget);")
    expect(code).toContain('export { MyWidget };')
    expect(code).toContain("this.#shadowRoot = this.attachShadow({ mode: 'open' });")

    // Execute generated JS in an isolated harness
    const defined: Record<string, unknown> = {}
    class MockHTMLElement {
      innerHTML = ''
      attrs = new Map<string, string>()
      shadow: { innerHTML: string } | null = null

      attachShadow() {
        this.shadow = { innerHTML: '' }
        return this.shadow
      }

      setAttribute(k: string, v: string) { this.attrs.set(k, v) }
      removeAttribute(k: string) { this.attrs.delete(k) }
    }

    const runnable = code.replace(/export\s*\{[^}]*\};/, 'return MyWidget;')
    const WidgetClass = new Function('HTMLElement', 'customElements', runnable)(
      MockHTMLElement,
      { define: (tag: string, cls: unknown) => { defined[tag] = cls } },
    ) as new () => MockHTMLElement & Record<string, unknown> & {
      connectedCallback: () => void
      disconnectedCallback: () => void
      adoptedCallback: () => void
      attributeChangedCallback: (n: string, o: string | null, v: string | null) => void
      increment: () => void
    }

    expect(defined['my-widget']).toBe(WidgetClass)

    const instance = new WidgetClass()
    instance.connectedCallback()
    expect(instance._connected).toBe(true)
    expect(instance.shadow?.innerHTML).toBe('<div>`escaped` \\ $price</div>')

    // Attribute coercion for number, boolean, JSON object/array, and malformed JSON fallback
    instance.attributeChangedCallback('count', null, '42')
    expect(instance.count).toBe(42)
    expect(instance._attrChanged).toBe('count')

    instance.attributeChangedCallback('enabled', null, '')
    expect(instance.enabled).toBe(true)
    instance.attributeChangedCallback('enabled', '', null)
    expect(instance.enabled).toBe(false)

    instance.attributeChangedCallback('config', null, '{"theme":"dark"}')
    expect(instance.config).toEqual({ theme: 'dark' })
    instance.attributeChangedCallback('config', null, '{invalid-json')
    expect(instance.config).toEqual({})

    instance.attributeChangedCallback('items', null, '[1,2,3]')
    expect(instance.items).toEqual([1, 2, 3])

    instance.increment()
    expect(instance.count).toBe(43)
    await flushMicrotasks()
    expect(instance.summary).toBe('n=43')

    instance.disconnectedCallback()
    instance.adoptedCallback()
    expect(instance._disconnected).toBe(true)
    expect(instance._adopted).toBe(true)

    // Light DOM mode (shadowDOM: false)
    const lightCode = generateReactiveComponentJS(
      { name: 'LightBox', tag: 'light-box', file: 'light.stx', shadowDOM: false },
      '<p>Light</p>',
    )
    expect(lightCode).not.toContain('attachShadow')
    expect(lightCode).toContain('const root = this;')
  })

  it('generates TypeScript component code with prop interfaces and exports', () => {
    const tsCode = generateReactiveComponentTS(
      { name: 'UserBadge', tag: 'user-badge', file: 'badge.stx', attributes: ['name'] },
      '<span>Badge</span>',
      {
        properties: [
          { name: 'name', type: 'string', default: 'Guest' },
          { name: 'score', type: 'number' },
          { name: 'verified', type: 'boolean', reflect: true },
          { name: 'tags', type: 'array' },
          { name: 'meta', type: 'object' },
        ],
        watchers: [
          { property: 'name', handler: '() => {}', deep: true },
        ],
      },
    )

    expect(tsCode).toContain('interface UserBadgeProps')
    expect(tsCode).toContain('  name: string;')
    expect(tsCode).toContain('  score: number;')
    expect(tsCode).toContain('  verified: boolean;')
    expect(tsCode).toContain('  tags: unknown[];')
    expect(tsCode).toContain('  meta: Record<string, unknown>;')
    expect(tsCode).toContain("type: 'boolean' as const")
    expect(tsCode).toContain('export { UserBadge };')
    expect(tsCode).toContain('export type { UserBadgeProps };')
  })

  it('generates syntactically valid, executable browser runtime exposing window.StxReactive and window.createReactiveComponent', () => {
    const runtime = generateReactiveRuntime()
    expect(runtime).toContain('window.StxReactive = StxReactive;')
    expect(runtime).toContain('window.createReactiveComponent = function(tag, config)')
    expect(runtime).toContain('customElements.define(tag, DynamicComponent);')

    // Runtime must parse and execute without syntax or ReferenceError
    const fakeWindow: Record<string, unknown> = {}
    const defined = new Map<string, unknown>()
    class BaseEl {
      innerHTML = ''
      attachShadow() {
        return { innerHTML: '' }
      }
    }
    const runner = new Function('window', 'HTMLElement', 'customElements', runtime)
    runner(fakeWindow, BaseEl, { define: (tag: string, cls: unknown) => defined.set(tag, cls) })

    expect(typeof fakeWindow.StxReactive).toBe('function')
    expect(typeof fakeWindow.createReactiveComponent).toBe('function')

    const createFn = fakeWindow.createReactiveComponent as (tag: string, cfg: Record<string, unknown>) => new () => Record<string, unknown>
    const Comp = createFn('x-runtime-test', {
      shadow: false,
      properties: { count: { type: 'number', default: 3 } },
      template() { return `<span>${(this as { count: number }).count}</span>` },
    })
    expect(defined.get('x-runtime-test')).toBe(Comp)
    const inst = new Comp()
    expect(inst.count).toBe(3)
    ;(inst.connectedCallback as () => void)()
    expect(inst.innerHTML).toBe('<span>3</span>')
  })
})

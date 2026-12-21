// @ts-nocheck - Skip type checking due to test utility type conflicts
/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * STX Testing Utilities
 *
 * Provides utilities for testing STX components and templates.
 *
 * @module testing
 *
 * @example
 * ```typescript
 * import { mount, render, fireEvent } from 'stx/testing'
 *
 * describe('MyComponent', () => {
 *   it('renders correctly', async () => {
 *     const wrapper = await mount('<MyComponent title="Hello" />')
 *     expect(wrapper.text()).toContain('Hello')
 *   })
 *
 *   it('handles click events', async () => {
 *     const wrapper = await mount('<Button @click="onClick">Click me</Button>')
 *     await fireEvent.click(wrapper.find('button'))
 *     expect(wrapper.emitted('click')).toHaveLength(1)
 *   })
 * })
 * ```
 */

import type { StxOptions } from './types'
import path from 'node:path'
import { getServeModuleBundle, servedClientAssetContent } from './caching'
import { processDirectives } from './process'
import { extractVariables } from './variable-extractor'

// =============================================================================
// DOM Runtime Shim (happy-dom <-> browser parity)
// =============================================================================
//
// The client signals runtime is written against real-browser DOM semantics.
// happy-dom / very-happy-dom diverge in two ways that make the runtime's
// `processElement` un-drivable in a unit test:
//
//   1. `Node.ELEMENT_NODE` / `TEXT_NODE` / etc. are `undefined`, so the
//      runtime's `el.nodeType !== Node.ELEMENT_NODE` gate is always true and
//      processElement bails on every element.
//   2. `el.attributes` is a `Map`, not a `NamedNodeMap`, so the runtime's
//      `Array.from(el.attributes).forEach(a => a.name…)` yields `[k, v]` pairs
//      and `a.name` is undefined — the attribute loop throws.
//
// These helpers close both gaps so a component's reactive directives
// (:if/:else/:for/:show/x-*) can be driven and asserted in a unit test.
// See stacksjs/stx#1741 (and #1737, which surfaced the need).
//
// Quick start:
//   import { setupStxTestDom, shimAttributes, flushEffects } from 'stx/testing'
//   setupStxTestDom()                              // once, before the runtime
//   // … inject the generated runtime, set innerHTML …
//   shimAttributes(document.body)                  // after each innerHTML write
//   document.dispatchEvent(new Event('DOMContentLoaded'))
//   await flushEffects()                           // drain deferred work

/** Define the standard Node.nodeType constants happy-dom omits. Idempotent. */
export function installNodeConstants(): void {
  const N: any = (globalThis as any).Node || ((globalThis as any).Node = {})
  if (N.ELEMENT_NODE == null) N.ELEMENT_NODE = 1
  if (N.TEXT_NODE == null) N.TEXT_NODE = 3
  if (N.COMMENT_NODE == null) N.COMMENT_NODE = 8
  if (N.DOCUMENT_NODE == null) N.DOCUMENT_NODE = 9
  if (N.DOCUMENT_FRAGMENT_NODE == null) N.DOCUMENT_FRAGMENT_NODE = 11
}

/**
 * Replace each element's `attributes` Map with a NamedNodeMap-shaped accessor
 * (array-like of `{ name, value }`) while still delegating get/set/delete/has/
 * keys/values/entries/forEach/size to the backing Map — so the runtime's
 * `Array.from(el.attributes)` works AND happy-dom's own getAttribute/
 * setAttribute keep working. Walk root + descendants; call again after
 * inserting new markup. Each element is shimmed once (guarded).
 */
export function shimAttributes(root: any): void {
  if (!root)
    return
  const els: any[] = [root, ...(root.querySelectorAll ? Array.from(root.querySelectorAll('*')) : [])]
  for (const el of els) {
    if (!el || el.nodeType !== 1 || el.__attrShimmed)
      continue
    const map: Map<string, string> = el.attributes
    if (!(map instanceof Map))
      continue
    // very-happy-dom omits this live input property. Unlike checked, it
    // never reflects an HTML attribute; initialize it only on shimmed inputs.
    if (el.tagName === 'INPUT' && !('indeterminate' in el))
      el.indeterminate = false
    el.__attrMap = map
    Object.defineProperty(el, 'attributes', {
      configurable: true,
      get() {
        const m: Map<string, string> = el.__attrMap
        const arr: any = []
        let i = 0
        for (const [name, value] of m) {
          arr[i++] = {
            name,
            value,
            *[Symbol.iterator]() {
              yield name
              yield value
            },
          }
        }
        arr.length = i
        arr.get = (k: string) => m.get(k)
        arr.set = (k: string, v: string) => m.set(k, v)
        arr.delete = (k: string) => m.delete(k)
        arr.has = (k: string) => m.has(k)
        arr.keys = () => m.keys()
        arr.values = () => m.values()
        arr.entries = () => m.entries()
        arr.forEach = (cb: any) => m.forEach(cb)
        Object.defineProperty(arr, 'size', { get: () => m.size })
        arr.item = (n: number) => arr[n] || null
        arr.getNamedItem = (k: string) => (m.has(k) ? { name: k, value: m.get(k) } : null)
        return arr
      },
    })
    el.__attrShimmed = true
  }
}

/**
 * One-call setup: install the Node constants and (if available) a
 * requestAnimationFrame polyfill the runtime uses for deferred work. Call once
 * before executing the signals runtime. `shimAttributes` must still be called
 * after each `innerHTML` assignment (it operates per-element).
 */
export function setupStxTestDom(): void {
  installNodeConstants()
  if (typeof (globalThis as any).requestAnimationFrame === 'undefined') {
    (globalThis as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0)
  }
}

/**
 * Drain the runtime's deferred work: microtasks plus the `setTimeout(0)`
 * deferred child-processing the runtime schedules (bindIf/bindIfChain defer
 * subtree processing). Await this after a mount or a directive-triggering
 * change before asserting on the DOM.
 */
export function flushEffects(ms = 30): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// =============================================================================
// Client scripts (what a browser runs, for a test DOM that runs nothing)
// =============================================================================
//
// happy-dom and very-happy-dom parse <script> elements but execute none, so a
// rendered page's client side never starts: no signals runtime, no module
// registry, no `<script client>` setup, so no state, handlers or lifecycle.
// `runClientScripts` does what a browser does with them:
//
//   - each script runs once, in document order, with document.currentScript
//     set, a script that throws reported without stopping the rest
//   - `src="/_stx/<kind>.<hash>.js"` (the runtime, the router, a module
//     registry) runs the file this process serves under that name; any other
//     src is skipped, as there is nothing to fetch it from
//   - a script made with createElement runs when it is inserted, which is how
//     the runtime and a lazy module loader run what they add; markup set
//     through innerHTML stays inert, as in a browser
//   - what the runtime publishes on `window` is mirrored onto globalThis when
//     the two differ, since a script here runs against the global object
//
// Elements brought in by createElement, cloneNode or innerHTML get the
// attribute shim. `dispose` undoes every patch.

/** Runners `mount({ runScripts: true })` started, for `cleanup` to dispose. */
const activeClientScripts = new Set<ClientScripts>()

/** `/_stx/<kind>.<hash>.js`, as serve mode names the files it links. */
const SERVED_SCRIPT = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/

/**
 * The code a `/_stx/` script src names, as this process would answer for it:
 * the runtime or router (`servedClientAssetContent`) or a module registry.
 * Undefined for any other src, or a file this process does not serve.
 */
export function servedScriptContent(src: string): string | undefined {
  let pathname = src
  try {
    pathname = new URL(src, 'http://localhost').pathname
  }
  catch {
    // Not a URL at all: matched as written.
  }
  const match = SERVED_SCRIPT.exec(pathname)
  if (!match)
    return undefined
  return match[1] === 'modules' ? getServeModuleBundle(match[2]) : servedClientAssetContent(match[1] as 'runtime' | 'router', match[2])
}

/**
 * A classic script's top-level function declarations become properties of
 * window in a browser. Run through `new Function` they stay local, so a page
 * setup emitted as `function __stx_setup_x() {...}` and named on
 * `<body data-stx="__stx_setup_x">` was invisible to the runtime's
 * `window[setupName]` lookup. Declarations start a line in the emitted code;
 * the typeof guard keeps a nested one that happens to start a line from being
 * misread as one.
 */
function exposeTopLevelFunctions(code: string): string {
  const names = new Set(Array.from(code.matchAll(/^function\s+([A-Z_$][\w$]*)\s*\(/gim), match => match[1]))
  return Array.from(names, name => `\n;if (typeof ${name} === 'function') window[${JSON.stringify(name)}] = ${name};`).join('')
}

/** Inside a <template>'s content, whose scripts a browser never runs at load. */
function inTemplateContent(node: any): boolean {
  for (let cursor = node.parentNode; cursor; cursor = cursor.parentNode) {
    if (cursor.nodeType === 11)
      return true
  }
  return false
}

export interface ClientScriptOptions {
  /** The window the scripts run in. Defaults to the global `window`. */
  window?: any
  /** Its document. Defaults to `window.document`. */
  document?: any
}

export interface ClientScripts {
  /** Every script that threw, the way a browser reports them: without stopping anything. A throw the runtime caught and logged (in a hook, an effect, a destroy callback) is one too, as `runtime: <its log line>`. */
  errors: string[]
  /** Run one script element now, unless it has run already. */
  run: (script: any) => void
  /** Run every script under `root` (the document by default) in document order. */
  runAll: (root?: any) => void
  /** Stop running inserted scripts, undo the DOM patches and the mirrored globals. */
  dispose: () => void
}

/**
 * Make a test DOM run client scripts the way a browser does (see above).
 * Install it before the markup whose scripts should run is inserted.
 */
export function runClientScripts(options: ClientScriptOptions = {}): ClientScripts {
  const window: any = options.window ?? (globalThis as any).window ?? globalThis
  const document: any = options.document ?? window.document ?? (globalThis as any).document
  if (!document)
    throw new Error('runClientScripts needs a DOM: create a window (happy-dom, very-happy-dom) first')
  setupStxTestDom()
  const errors: string[] = []
  const mirrored = new Map<string, PropertyDescriptor | undefined>()
  const restores: Array<() => void> = []

  // The runtime catches what a hook, an effect or a destroy callback throws
  // and reports it on the console ('[stx] scope destroy error:', '[stx]
  // onMount error:', ...), so it never reached the list above: a component
  // whose onDestroy threw left scriptErrors() empty. Each such report is
  // recorded as it is logged, and still logged.
  for (const level of ['error', 'warn'] as const) {
    const original = console[level]
    console[level] = function (this: unknown, ...args: unknown[]) {
      const thrown = args.find(arg => arg instanceof Error)
      if (thrown && typeof args[0] === 'string' && args[0].startsWith('[stx]'))
        errors.push(`runtime: ${args[0]} ${String(thrown)}`)
      return original.apply(this, args)
    }
    restores.push(() => {
      console[level] = original
    })
  }

  let currentScript: any = null
  const currentScriptDescriptor = Object.getOwnPropertyDescriptor(document, 'currentScript')
  Object.defineProperty(document, 'currentScript', { configurable: true, get: () => currentScript })
  restores.push(() => {
    if (currentScriptDescriptor)
      Object.defineProperty(document, 'currentScript', currentScriptDescriptor)
    else
      delete document.currentScript
  })

  const EventType: any = window.Event ?? (globalThis as any).Event
  /** Fire `type` at a script element, reaching its on<type> property whether or not the DOM routes it there. */
  const fire = (el: any, type: 'load' | 'error'): void => {
    const property = `on${type}`
    const handler = el[property]
    let reached = false
    if (typeof handler === 'function') {
      el[property] = function (this: any, event: unknown) {
        reached = true
        return handler.call(this, event)
      }
    }
    try {
      el.dispatchEvent?.(new EventType(type))
    }
    catch {
      // A DOM without script events: the property below still hears it.
    }
    if (typeof handler === 'function') {
      el[property] = handler
      if (!reached)
        handler.call(el, new EventType(type))
    }
  }

  // The module registry a page's scripts fill (client-module-registry.ts):
  // each module once, kept across SPA navigations as a browser keeps them.
  // A mount is a page load, so dispose takes the registry the scripts made
  // with it. Kept, the next mount's page got the first one's modules and
  // whatever state they held: an account lookup a page made while signed
  // out answered a later page that was signed in.
  const registries = ['__stxModules', '__stxModuleBundles'].filter(key => !Object.prototype.hasOwnProperty.call(globalThis, key))

  const executed = new WeakSet<object>()
  const run = (el: any): void => {
    if (!el || executed.has(el))
      return
    executed.add(el)
    const type = (el.getAttribute('type') || '').trim().toLowerCase()
    if (type && type !== 'text/javascript' && type !== 'application/javascript' && type !== 'module')
      return
    const src = el.getAttribute('src')
    const code = src ? servedScriptContent(src) : (el.textContent || '')
    // A script with a src tells its loader how it went, as a browser does: a
    // lazy module loader waits for that load event.
    if (src)
      setTimeout(() => fire(el, code === undefined ? 'error' : 'load'), 0)
    if (!code || !code.trim())
      return
    const previous = currentScript
    currentScript = el
    // In a browser `window[name] = fn` makes a bare global. A script here runs
    // against the global object, so what the runtime and the framework
    // composables publish on a separate window is mirrored onto it: a bundled
    // composable calls `state` bare.
    const before = window !== globalThis ? new Set(Object.keys(window)) : null
    try {
      // eslint-disable-next-line no-new-func
      new Function(code + exposeTopLevelFunctions(code))()
      if (before) {
        for (const key of Object.keys(window)) {
          if (before.has(key) || key in globalThis)
            continue
          mirrored.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
          Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true, enumerable: true })
        }
      }
    }
    catch (error) {
      errors.push(`${(el.getAttribute('data-stx-route-script') || el.getAttribute('data-stx-page') !== null) ? 'injected' : 'parsed'} script: ${String(error)}`)
    }
    finally {
      currentScript = previous
    }
  }

  // Scripts a browser runs on insertion: those made by createElement.
  const created = new WeakSet<object>()
  const originalCreateElement = document.createElement
  document.createElement = function (this: any, tag: string, ...rest: unknown[]) {
    const el = originalCreateElement.call(this, tag, ...rest)
    if (String(tag).toLowerCase() === 'script')
      created.add(el)
    shimAttributes(el)
    return el
  }
  restores.push(() => {
    document.createElement = originalCreateElement
  })
  const runInserted = (node: any): void => {
    if (node && node.tagName === 'SCRIPT' && created.has(node) && node.isConnected)
      run(node)
  }

  // The element prototype is shared by every window in the process, so each
  // patch is undone by dispose.
  const proto = Object.getPrototypeOf(document.body ?? document.createElement('div'))
  const wrap = (name: string, after: (args: any[], result: any) => void): void => {
    const original = proto[name]
    if (typeof original !== 'function')
      return
    proto[name] = function (this: any, ...args: any[]) {
      const result = original.apply(this, args)
      after(args, result)
      return result
    }
    restores.push(() => {
      proto[name] = original
    })
  }
  wrap('appendChild', args => runInserted(args[0]))
  wrap('insertBefore', args => runInserted(args[0]))
  wrap('replaceChild', args => runInserted(args[0]))
  wrap('cloneNode', (_args, result) => shimAttributes(result))
  const innerHTML = Object.getOwnPropertyDescriptor(proto, 'innerHTML')
  if (innerHTML?.set) {
    Object.defineProperty(proto, 'innerHTML', {
      ...innerHTML,
      set(this: any, value: string) {
        innerHTML.set!.call(this, value)
        shimAttributes(this)
      },
    })
    restores.push(() => Object.defineProperty(proto, 'innerHTML', innerHTML))
  }

  let disposed = false
  return {
    errors,
    run,
    runAll(root: any = document) {
      for (const script of Array.from(root.querySelectorAll('script'))) {
        if (!inTemplateContent(script))
          run(script)
      }
    },
    dispose() {
      if (disposed)
        return
      disposed = true
      for (const restore of restores.reverse())
        restore()
      for (const [key, descriptor] of mirrored) {
        if (descriptor)
          Object.defineProperty(globalThis, key, descriptor)
        else
          delete (globalThis as any)[key]
      }
      for (const key of registries)
        delete (globalThis as any)[key]
    },
  }
}

// =============================================================================
// Types
// =============================================================================

/** Mount options */
export interface MountOptions {
  /** Props to pass to the component */
  props?: Record<string, unknown>
  /** Slots content */
  slots?: Record<string, string>
  /** Global context/variables */
  context?: Record<string, unknown>
  /** STX options */
  stxOptions?: Partial<StxOptions>
  /**
   * Where the template lives: its imports (in `<script server>` and
   * `<script client>`), `@include`s and relative components resolve from
   * here, as they do when that file is served. Pass a view's own path to
   * mount the view as written. Defaults to `test.stx` in the working
   * directory.
   */
  filePath?: string
  /** Whether to attach to document */
  attachTo?: HTMLElement | string
  /** Mock functions/modules */
  mocks?: Record<string, unknown>
  /** Stub components */
  stubs?: Record<string, string | boolean>
  /** Global plugins */
  plugins?: unknown[]
  /**
   * Run the rendered client side, as a browser would (`runClientScripts`):
   * the signals runtime, the module registry and each `<script client>`
   * setup, so state, handlers, effects and lifecycle hooks are live. The
   * container is attached to the document first, then DOMContentLoaded and
   * load fire. Needs a DOM (happy-dom, very-happy-dom). Off by default.
   */
  runScripts?: boolean
}

/** Render result */
export interface RenderResult {
  /** Rendered HTML string */
  html: string
  /** Parsed document */
  document: Document
  /** Container element */
  container: HTMLElement
  /** Context used during rendering */
  context: Record<string, unknown>
  /** Dependencies tracked */
  dependencies: Set<string>
}

/** Wrapper for mounted component */
export interface ComponentWrapper {
  /** Get the root element */
  element: HTMLElement
  /** Get rendered HTML */
  html(): string
  /** Get text content */
  text(): string
  /** Find element by selector */
  find<T extends HTMLElement = HTMLElement>(selector: string): ElementWrapper<T> | null
  /** Find all elements by selector */
  findAll<T extends HTMLElement = HTMLElement>(selector: string): ElementWrapper<T>[]
  /** Find component by name */
  findComponent(name: string): ComponentWrapper | null
  /** Find all components by name */
  findAllComponents(name: string): ComponentWrapper[]
  /** Check if element exists, or if selector matches */
  exists(selector?: string): boolean
  /** Check if element is visible */
  isVisible(): boolean
  /** Get attributes of root or element matching selector */
  attributes(selectorOrName?: string): Record<string, string> | string | null
  /** Get classes of root or element matching selector */
  classes(selectorOrName?: string): string[] | boolean
  /** Get props */
  props(): Record<string, unknown>
  /** Get specific prop */
  props<T = unknown>(name: string): T | undefined
  /** Get emitted events */
  emitted(): Record<string, unknown[][]>
  /** Get specific emitted event */
  emitted(event: string): unknown[][] | undefined
  /** Set props and re-render */
  setProps(props: Record<string, unknown>): Promise<void>
  /** Set data/state */
  setData(data: Record<string, unknown>): Promise<void>
  /** Trigger an event */
  trigger(event: string, payload?: unknown): Promise<void>
  /** Get value (for inputs) */
  getValue(): string | boolean | string[]
  /** Set value (for inputs) */
  setValue(value: string | boolean): Promise<void>
  /** Unmount the component */
  unmount(): void
  /** Client scripts that threw, and throws the runtime caught in a hook, effect or destroy callback, with `runScripts` (empty without it) */
  scriptErrors(): string[]
  /** Wait for updates */
  vm: {
    $nextTick(): Promise<void>
  }
}

/** Wrapper for DOM elements */
export interface ElementWrapper<T extends HTMLElement = HTMLElement> {
  /** The underlying element */
  element: T
  /** Get HTML */
  html(): string
  /** Get text */
  text(): string
  /** Find child element */
  find<E extends HTMLElement = HTMLElement>(selector: string): ElementWrapper<E> | null
  /** Find all children */
  findAll<E extends HTMLElement = HTMLElement>(selector: string): ElementWrapper<E>[]
  /** Check if exists */
  exists(): boolean
  /** Check if visible */
  isVisible(): boolean
  /** Get attributes */
  attributes(): Record<string, string>
  attributes(name: string): string | null
  /** Get classes */
  classes(): string[]
  classes(name: string): boolean
  /** Trigger event */
  trigger(event: string, payload?: unknown): Promise<void>
  /** Get value */
  getValue(): string | boolean | string[]
  /** Set value */
  setValue(value: string | boolean): Promise<void>
}

/** Fire event options */
export interface FireEventOptions {
  /** Event bubbles */
  bubbles?: boolean
  /** Event is cancelable */
  cancelable?: boolean
  /** Custom event detail */
  detail?: unknown
}

// =============================================================================
// Render Function
// =============================================================================

/** The path a template is processed as: its own when the test names one. */
function templatePath(options: MountOptions): string {
  return options.filePath ? path.resolve(options.filePath) : 'test.stx'
}

/**
 * Render an STX template to HTML.
 *
 * @example
 * ```typescript
 * const { html, container } = await render('<h1>{{ title }}</h1>', {
 *   context: { title: 'Hello World' }
 * })
 * expect(html).toContain('Hello World')
 * ```
 */
export async function render(
  template: string,
  options: MountOptions = {},
): Promise<string> {
  const filePath = templatePath(options)
  const context: Record<string, unknown> = {
    ...options.context,
    props: options.props || {},
  }

  // Add mocks to context
  if (options.mocks) {
    Object.assign(context, options.mocks)
  }

  // Process slots
  if (options.slots) {
    context.__slots__ = options.slots
  }

  // Extract variables from <script server> blocks
  let processedTemplate = template
  const serverScriptRe = /<script\s+server\b[^>]*>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = serverScriptRe.exec(template)) !== null) {
    const scriptBody = match[1]
    await extractVariables(scriptBody, context, filePath)
    processedTemplate = processedTemplate.replace(match[0], '')
  }

  // Strip <template> wrapper tags
  processedTemplate = processedTemplate
    .replace(/<template\b[^>]*>/gi, '')
    .replace(/<\/template>/gi, '')

  const dependencies = new Set<string>()

  const stxOptions: StxOptions = {
    debug: false,
    ...options.stxOptions,
  } as StxOptions

  // Process the template
  const html = await processDirectives(
    processedTemplate,
    context,
    filePath,
    stxOptions,
    dependencies,
  )

  // Create DOM
  return html
}

// =============================================================================
// Mount Function
// =============================================================================

/**
 * Mount an STX component for testing.
 *
 * @example
 * ```typescript
 * const wrapper = await mount('<Button @click="handleClick">Click me</Button>', {
 *   props: { disabled: false },
 *   context: { handleClick: vi.fn() }
 * })
 *
 * await wrapper.find('button')?.trigger('click')
 * expect(wrapper.emitted('click')).toBeDefined()
 * ```
 */
export async function mount(
  template: string,
  options: MountOptions = {},
): Promise<ComponentWrapper> {
  const filePath = templatePath(options)
  const emittedEvents: Record<string, unknown[][]> = {}
  let currentProps = { ...options.props }
  let currentData: Record<string, unknown> = {}

  // Create event capture function
  const captureEvent = (event: string, payload: unknown) => {
    if (!emittedEvents[event]) {
      emittedEvents[event] = []
    }
    emittedEvents[event].push([payload])
  }

  // Enhanced context with event capture
  const context: Record<string, unknown> = {
    ...options.context,
    props: currentProps,
    $emit: captureEvent,
  }

  // Extract variables from <script server> blocks
  let processedTemplate = template
  const serverScriptRe = /<script\s+server\b[^>]*>([\s\S]*?)<\/script>/gi
  let scriptMatch: RegExpExecArray | null
  while ((scriptMatch = serverScriptRe.exec(template)) !== null) {
    const scriptBody = scriptMatch[1]
    await extractVariables(scriptBody, context, filePath)
    processedTemplate = processedTemplate.replace(scriptMatch[0], '')
  }

  // Also handle <script> blocks (without server attribute) that define variables
  const plainScriptRe = /<script\b(?!\s+(?:server|client|src))[^>]*>([\s\S]*?)<\/script>/gi
  while ((scriptMatch = plainScriptRe.exec(processedTemplate)) !== null) {
    const scriptBody = scriptMatch[1]
    await extractVariables(scriptBody, context, filePath)
    processedTemplate = processedTemplate.replace(scriptMatch[0], '')
  }

  // Strip <template> wrapper tags
  processedTemplate = processedTemplate
    .replace(/<template\b[^>]*>/gi, '')
    .replace(/<\/template>/gi, '')

  const dependencies = new Set<string>()

  const stxOptions: StxOptions = {
    debug: false,
    ...options.stxOptions,
  } as StxOptions

  // Process template
  let html = await processDirectives(
    processedTemplate,
    context,
    filePath,
    stxOptions,
    dependencies,
  )

  // Create container
  let container: HTMLElement

  if (options.attachTo) {
    container = typeof options.attachTo === 'string'
      ? document.querySelector(options.attachTo) || document.createElement('div')
      : options.attachTo
  }
else {
    container = document.createElement('div')
    container.id = `stx-test-${Date.now()}`
  }

  container.innerHTML = html

  let scripts: ClientScripts | null = null
  if (options.runScripts) {
    // The runtime finds its scopes through the document.
    if (!container.isConnected)
      document.body.appendChild(container)
    shimAttributes(container)
    scripts = runClientScripts()
    activeClientScripts.add(scripts)
    const readyState = Object.getOwnPropertyDescriptor(document, 'readyState')
    const setReadyState = (value: string): void => {
      Object.defineProperty(document, 'readyState', { configurable: true, get: () => value })
    }
    setReadyState('loading')
    scripts.runAll(container)
    setReadyState('interactive')
    const EventType: any = (globalThis as any).window?.Event ?? Event
    document.dispatchEvent(new EventType('DOMContentLoaded', { bubbles: true }))
    setReadyState('complete')
    ;((globalThis as any).window ?? globalThis).dispatchEvent(new EventType('load'))
    if (readyState)
      Object.defineProperty(document, 'readyState', readyState)
    else
      delete document.readyState
    await flushEffects(60)
  }

  // Helper to re-render
  const rerender = async () => {
    context.props = currentProps
    Object.assign(context, currentData)

    html = await processDirectives(
      template,
      context,
      filePath,
      stxOptions,
      dependencies,
    )
    container.innerHTML = html
  }

  // Create element wrapper
  const createElementWrapper = <T extends HTMLElement>(el: T): ElementWrapper<T> => ({
    element: el,
    html: () => el.innerHTML,
    text: () => el.textContent || '',
    find: <E extends HTMLElement>(selector: string) => {
      const found = el.querySelector<E>(selector)
      return found ? createElementWrapper(found) : null
    },
    findAll: <E extends HTMLElement>(selector: string) => {
      return Array.from(el.querySelectorAll<E>(selector)).map(createElementWrapper)
    },
    exists: () => document.body.contains(el),
    isVisible: () => {
      const style = window.getComputedStyle(el)
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
    },
    attributes: ((name?: string) => {
      if (name) {
        return el.getAttribute(name)
      }
      const attrs: Record<string, string> = {}
      for (const attr of el.attributes) {
        attrs[attr.name] = attr.value
      }
      return attrs
    }) as ElementWrapper<T>['attributes'],
    classes: ((name?: string) => {
      if (name) {
        return el.classList.contains(name)
      }
      return Array.from(el.classList)
    }) as ElementWrapper<T>['classes'],
    trigger: async (event: string, payload?: unknown) => {
      const evt = new CustomEvent(event, {
        bubbles: true,
        cancelable: true,
        detail: payload,
      })
      el.dispatchEvent(evt)
      captureEvent(event, payload)
      await nextTick()
    },
    getValue: () => {
      if (el instanceof HTMLInputElement) {
        if (el.type === 'checkbox') return el.checked
        if (el.type === 'radio') return el.checked
        return el.value
      }
      if (el instanceof HTMLSelectElement) {
        if (el.multiple) {
          return Array.from(el.selectedOptions).map(o => o.value)
        }
        return el.value
      }
      if (el instanceof HTMLTextAreaElement) {
        return el.value
      }
      return ''
    },
    setValue: async (value: string | boolean) => {
      if (el instanceof HTMLInputElement) {
        if (el.type === 'checkbox' || el.type === 'radio') {
          el.checked = value as boolean
        }
else {
          el.value = value as string
        }
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
else if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        el.value = value as string
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      await nextTick()
    },
  })

  // Create component wrapper
  const wrapper: ComponentWrapper = {
    element: container.firstElementChild as HTMLElement || container,

    html: () => container.innerHTML,

    text: () => container.textContent || '',

    find: <T extends HTMLElement>(selector: string) => {
      const el = container.querySelector<T>(selector)
      return el ? createElementWrapper(el) : null
    },

    findAll: <T extends HTMLElement>(selector: string) => {
      return Array.from(container.querySelectorAll<T>(selector)).map(createElementWrapper)
    },

    findComponent: (name: string) => {
      const el = container.querySelector(`[data-component="${name}"], ${name.toLowerCase()}, ${toKebabCase(name)}`)
      if (el) {
        // Return a simplified wrapper for the component
        return wrapper // For now, return the main wrapper
      }
      return null
    },

    findAllComponents: (name: string) => {
      const els = container.querySelectorAll(`[data-component="${name}"], ${name.toLowerCase()}, ${toKebabCase(name)}`)
      return Array.from(els).map(() => wrapper) // Simplified
    },

    exists: (selector?: string) => {
      if (selector) return container.querySelector(selector) !== null
      return container.children.length > 0
    },

    isVisible: () => {
      const el = container.firstElementChild as HTMLElement
      if (!el) return false
      const style = window.getComputedStyle(el)
      return style.display !== 'none' && style.visibility !== 'hidden'
    },

    attributes: ((selectorOrName?: string) => {
      if (!selectorOrName) {
        const el = container.firstElementChild
        if (!el) return {}
        const attrs: Record<string, string> = {}
        for (const attr of el.attributes) {
          attrs[attr.name] = attr.value
        }
        return attrs
      }
      // Try as a CSS selector first
      const found = container.querySelector(selectorOrName)
      if (found) {
        const attrs: Record<string, string> = {}
        for (const attr of found.attributes) {
          attrs[attr.name] = attr.value
        }
        return attrs
      }
      // Fall back to attribute name lookup on root element
      const el = container.firstElementChild
      return el ? el.getAttribute(selectorOrName) : null
    }) as ComponentWrapper['attributes'],

    classes: ((selectorOrName?: string) => {
      const getClasses = (el: Element) => (el.className || '').split(/\s+/).filter(Boolean)
      if (!selectorOrName) {
        const el = container.firstElementChild
        if (!el) return []
        return getClasses(el)
      }
      // Try as a CSS selector first
      const found = container.querySelector(selectorOrName)
      if (found) {
        return getClasses(found)
      }
      // Fall back to class name check on root element
      const el = container.firstElementChild
      if (el) return getClasses(el).includes(selectorOrName)
      return false
    }) as ComponentWrapper['classes'],

    props: ((name?: string) => {
      if (name) {
        return currentProps[name]
      }
      return { ...currentProps }
    }) as ComponentWrapper['props'],

    emitted: ((event?: string) => {
      if (event) {
        return emittedEvents[event]
      }
      return { ...emittedEvents }
    }) as ComponentWrapper['emitted'],

    setProps: async (props: Record<string, unknown>) => {
      currentProps = { ...currentProps, ...props }
      await rerender()
    },

    setData: async (data: Record<string, unknown>) => {
      currentData = { ...currentData, ...data }
      await rerender()
    },

    trigger: async (event: string, payload?: unknown) => {
      const el = container.firstElementChild as HTMLElement
      if (el) {
        const evt = new CustomEvent(event, {
          bubbles: true,
          cancelable: true,
          detail: payload,
        })
        el.dispatchEvent(evt)
        captureEvent(event, payload)
      }
      await nextTick()
    },

    getValue: () => {
      const el = container.querySelector('input, select, textarea')
      if (el) {
        return createElementWrapper(el as HTMLElement).getValue()
      }
      return ''
    },

    setValue: async (value: string | boolean) => {
      const el = container.querySelector('input, select, textarea')
      if (el) {
        await createElementWrapper(el as HTMLElement).setValue(value)
      }
    },

    unmount: () => {
      // Released the way an SPA navigation releases the page it leaves:
      // destroy hooks, effects and scopes, before the markup goes.
      const stx = scripts ? ((globalThis as any).window ?? globalThis).stx : null
      if (stx) {
        if (typeof stx._cleanupContainer === 'function')
          stx._cleanupContainer(container)
        // The page-level ones: onDestroy in the template's own script.
        const departing = Array.isArray(stx._destroyCallbacks) ? stx._destroyCallbacks.splice(0) : []
        for (const fn of departing) {
          try {
            fn()
          }
          catch (error) {
            scripts!.errors.push(`destroy callback: ${String(error)}`)
          }
        }
      }
      container.innerHTML = ''
      if (container.parentElement) {
        container.parentElement.removeChild(container)
      }
      if (scripts) {
        scripts.dispose()
        activeClientScripts.delete(scripts)
      }
    },

    scriptErrors: () => scripts?.errors ?? [],

    vm: {
      $nextTick: nextTick,
    },
  }

  return wrapper
}

// =============================================================================
// Fire Event Utilities
// =============================================================================

/**
 * Fire events on elements.
 */
export const fireEvent = {
  /**
   * Fire a click event.
   */
  async click(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    options?: MouseEventInit,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ...options,
    })
    el.dispatchEvent(event)
    await nextTick()
  },

  /**
   * Fire a double click event.
   */
  async dblClick(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    options?: MouseEventInit,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new MouseEvent('dblclick', {
      bubbles: true,
      cancelable: true,
      ...options,
    })
    el.dispatchEvent(event)
    await nextTick()
  },

  /**
   * Fire an input event.
   */
  async input(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    value: string,
  ): Promise<void> {
    const el = getElement(target) as HTMLInputElement | HTMLTextAreaElement | null
    if (!el) return

    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
  },

  /**
   * Fire a change event.
   */
  async change(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    value?: string,
  ): Promise<void> {
    const el = getElement(target) as HTMLInputElement | HTMLSelectElement | null
    if (!el) return

    if (value !== undefined) {
      el.value = value
    }
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
  },

  /**
   * Fire a submit event.
   */
  async submit(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new Event('submit', { bubbles: true, cancelable: true })
    el.dispatchEvent(event)
    await nextTick()
  },

  /**
   * Fire a focus event.
   */
  async focus(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    el.focus()
    el.dispatchEvent(new FocusEvent('focus', { bubbles: true }))
    await nextTick()
  },

  /**
   * Fire a blur event.
   */
  async blur(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    el.blur()
    el.dispatchEvent(new FocusEvent('blur', { bubbles: true }))
    await nextTick()
  },

  /**
   * Fire a keydown event.
   */
  async keyDown(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    key: string,
    options?: KeyboardEventInit,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      ...options,
    })
    el.dispatchEvent(event)
    await nextTick()
  },

  /**
   * Fire a keyup event.
   */
  async keyUp(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    key: string,
    options?: KeyboardEventInit,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new KeyboardEvent('keyup', {
      bubbles: true,
      cancelable: true,
      key,
      ...options,
    })
    el.dispatchEvent(event)
    await nextTick()
  },

  /**
   * Fire a custom event.
   */
  async custom(
    target: HTMLElement | ElementWrapper | ComponentWrapper | null,
    eventName: string,
    options?: FireEventOptions,
  ): Promise<void> {
    const el = getElement(target)
    if (!el) return

    const event = new CustomEvent(eventName, {
      bubbles: options?.bubbles ?? true,
      cancelable: options?.cancelable ?? true,
      detail: options?.detail,
    })
    el.dispatchEvent(event)
    await nextTick()
  },
}

// =============================================================================
// Assertion Helpers
// =============================================================================

/**
 * Create custom matchers for testing.
 */
export const matchers = {
  /**
   * Check if wrapper contains text.
   */
  toContainText(wrapper: ComponentWrapper | ElementWrapper, text: string): boolean {
    return wrapper.text().includes(text)
  },

  /**
   * Check if wrapper has class.
   */
  toHaveClass(wrapper: ComponentWrapper | ElementWrapper, className: string): boolean {
    return wrapper.classes(className) as boolean
  },

  /**
   * Check if wrapper has attribute.
   */
  toHaveAttribute(
    wrapper: ComponentWrapper | ElementWrapper,
    name: string,
    value?: string,
  ): boolean {
    const attr = wrapper.attributes(name) as string | null
    if (value !== undefined) {
      return attr === value
    }
    return attr !== null
  },

  /**
   * Check if wrapper is visible.
   */
  toBeVisible(wrapper: ComponentWrapper | ElementWrapper): boolean {
    return wrapper.isVisible()
  },

  /**
   * Check if wrapper exists.
   */
  toExist(wrapper: ComponentWrapper | ElementWrapper | null): boolean {
    return wrapper !== null && wrapper.exists()
  },

  /**
   * Check if event was emitted.
   */
  toHaveEmitted(wrapper: ComponentWrapper, event: string, times?: number): boolean {
    const emitted = wrapper.emitted(event)
    if (!emitted) return false
    if (times !== undefined) {
      return emitted.length === times
    }
    return emitted.length > 0
  },

  /**
   * Check if event was emitted with payload.
   */
  toHaveEmittedWith(wrapper: ComponentWrapper, event: string, payload: unknown): boolean {
    const emitted = wrapper.emitted(event)
    if (!emitted) return false
    return emitted.some((args) => JSON.stringify(args[0]) === JSON.stringify(payload))
  },
}

// =============================================================================
// Utilities
// =============================================================================

/**
 * Wait for the next tick.
 */
export function nextTick(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => resolve())
    }
else {
      setTimeout(resolve, 0)
    }
  })
}

/**
 * Wait for a condition to be true.
 */
export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  options: { timeout?: number; interval?: number } = {},
): Promise<void> {
  const { timeout = 1000, interval = 50 } = options
  const start = Date.now()

  while (Date.now() - start < timeout) {
    if (await condition()) {
      return
    }
    await new Promise((r) => setTimeout(r, interval))
  }

  throw new Error(`waitFor timed out after ${timeout}ms`)
}

/**
 * Wait for element to appear.
 */
export async function waitForElement(
  wrapper: ComponentWrapper,
  selector: string,
  options: { timeout?: number } = {},
): Promise<ElementWrapper | null> {
  const { timeout = 1000 } = options

  await waitFor(() => wrapper.find(selector) !== null, { timeout })
  return wrapper.find(selector)
}

/**
 * Flush all pending promises.
 */
export async function flushPromises(): Promise<void> {
  await new Promise((r) => setTimeout(r, 0))
  await nextTick()
}

/**
 * Create a mock function.
 */
export function createMockFn<T extends (...args: unknown[]) => unknown>(impl?: T): MockFn<T> {
  const calls: unknown[][] = []
  const results: unknown[] = []
  let implementation: T | undefined = impl

  const fn = ((...args: unknown[]) => {
    calls.push(args)
    if (implementation) {
      const result = implementation(...args)
      results.push(result)
      return result
    }
    return undefined
  }) as MockFn<T>

  fn.mock = {
    calls,
    results,
  }

  // Convenience aliases
  fn.calls = calls
  fn.reset = () => {
    calls.length = 0
    results.length = 0
    implementation = impl
    return fn
  }

  fn.mockImplementation = (newImpl: T) => {
    implementation = newImpl
    return fn
  }

  fn.mockReturnValue = (value: unknown) => {
    implementation = (() => value) as T
    return fn
  }

  fn.mockClear = () => {
    calls.length = 0
    results.length = 0
    return fn
  }

  fn.mockReset = () => {
    calls.length = 0
    results.length = 0
    implementation = undefined
    return fn
  }

  return fn
}

/** Mock function type */
export interface MockFn<T extends (...args: unknown[]) => unknown = (...args: unknown[]) => unknown> {
  (...args: Parameters<T>): ReturnType<T> | undefined
  mock: {
    calls: unknown[][]
    results: unknown[]
  }
  /** Convenience alias for mock.calls */
  calls: unknown[][]
  /** Convenience alias for mockReset */
  reset(): MockFn<T>
  mockImplementation(impl: T): MockFn<T>
  mockReturnValue(value: unknown): MockFn<T>
  mockClear(): MockFn<T>
  mockReset(): MockFn<T>
}

/** Mock store interface */
export interface MockStore<T extends Record<string, unknown>> {
  /** Get current state */
  getState(): T
  /** Update state */
  setState(partial: Partial<T>): void
  /** Reset to initial state */
  reset(): void
  /** Get state change history */
  getHistory(): T[]
  /** Subscribe to state changes */
  subscribe(listener: (state: T) => void): () => void
}

/**
 * Create a mock store for testing.
 *
 * @example
 * ```ts
 * const store = createMockStore({ count: 0, user: null })
 *
 * store.setState({ count: 5 })
 * expect(store.getState().count).toBe(5)
 *
 * // Check history
 * expect(store.getHistory()).toEqual([
 *   { count: 0, user: null },
 *   { count: 5, user: null }
 * ])
 *
 * // Reset
 * store.reset()
 * expect(store.getState().count).toBe(0)
 * ```
 */
export function createMockStore<T extends Record<string, unknown>>(initialState: T): MockStore<T> {
  const initial = { ...initialState }
  let state = { ...initialState }
  const history: T[] = [{ ...state }]
  const listeners = new Set<(state: T) => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener({ ...state })
    }
  }

  return {
    getState(): T {
      return { ...state }
    },

    setState(partial: Partial<T>): void {
      state = { ...state, ...partial }
      history.push({ ...state })
      notify()
    },

    reset(): void {
      state = { ...initial }
      history.length = 0
      history.push({ ...state })
      notify()
    },

    getHistory(): T[] {
      return history.map(s => ({ ...s }))
    },

    subscribe(listener: (state: T) => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

// =============================================================================
// Helper Functions
// =============================================================================

function getElement(
  target: HTMLElement | ElementWrapper | ComponentWrapper | null,
): HTMLElement | null {
  if (!target) return null
  if (target instanceof HTMLElement) return target
  return target.element
}

function toKebabCase(str: string): string {
  return str.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()
}

// =============================================================================
// Test Setup Helpers
// =============================================================================

/**
 * Create a test context with common setup.
 */
export function createTestContext(options: {
  props?: Record<string, unknown>
  context?: Record<string, unknown>
  mocks?: Record<string, unknown>
} = {}): {
  props: Record<string, unknown>
  context: Record<string, unknown>
  mocks: Record<string, MockFn>
} {
  return {
    props: options.props || {},
    context: options.context || {},
    mocks: Object.entries(options.mocks || {}).reduce((acc, [key, value]) => {
      acc[key] = typeof value === 'function' ? createMockFn() : value as MockFn
      return acc
    }, {} as Record<string, MockFn>),
  }
}

/**
 * Clean up after tests.
 */
export function cleanup(): void {
  // Remove all test containers
  document.querySelectorAll('[id^="stx-test-"]').forEach((el) => el.remove())
  for (const scripts of activeClientScripts)
    scripts.dispose()
  activeClientScripts.clear()
}

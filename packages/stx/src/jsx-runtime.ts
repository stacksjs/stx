/**
 * STX JSX Runtime
 *
 * Self-made JSX runtime for stx — no React, no Preact, no external dependencies.
 * This module provides the jsx/jsxs/Fragment functions that Bun's JSX transpiler calls,
 * plus renderToString() for SSR and renderToDOM() for client-side rendering.
 *
 * Usage in tsconfig.json:
 * ```json
 * {
 *   "compilerOptions": {
 *     "jsx": "react-jsx",
 *     "jsxImportSource": "@stacksjs/stx"
 *   }
 * }
 * ```
 *
 * @module jsx-runtime
 */

// =============================================================================
// Types
// =============================================================================

/** Virtual DOM node representation */
export interface VNode {
  type: string | ComponentFunction<any> | typeof Fragment
  props: Record<string, any> | null
  children: Array<VNode | string>
  key?: string | number | null
  // eslint-disable-next-line pickier/no-unused-vars
  ref?: string | ((el: any) => void) | null
}

/** Function component type */
// eslint-disable-next-line pickier/no-unused-vars
export type ComponentFunction<P = Record<string, any>> = (props: P) => VNode | string | null

/** Fragment symbol - renders children without a wrapper element */
export const Fragment: unique symbol = Symbol.for('stx.Fragment')

// =============================================================================
// HTML Constants
// =============================================================================

/** Void elements that have no closing tag */
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/** Boolean attributes where presence = true */
const BOOLEAN_ATTRS = new Set([
  'allowfullscreen', 'async', 'autofocus', 'autoplay', 'checked', 'controls',
  'default', 'defer', 'disabled', 'disablepictureinpicture', 'disableremoteplayback',
  'formnovalidate', 'inert', 'ismap', 'itemscope', 'loop', 'multiple', 'muted',
  'nomodule', 'novalidate', 'open', 'playsinline', 'readonly', 'required',
  'reversed', 'selected',
])

/** Map of JSX prop names to HTML attribute names */
const PROP_ALIASES: Record<string, string> = {
  className: 'class',
  htmlFor: 'for',
  tabIndex: 'tabindex',
  autoFocus: 'autofocus',
  autoPlay: 'autoplay',
  crossOrigin: 'crossorigin',
  dateTime: 'datetime',
  encType: 'enctype',
  formAction: 'formaction',
  formEncType: 'formenctype',
  formMethod: 'formmethod',
  formNoValidate: 'formnovalidate',
  formTarget: 'formtarget',
  frameBorder: 'frameborder',
  hrefLang: 'hreflang',
  httpEquiv: 'http-equiv',
  inputMode: 'inputmode',
  maxLength: 'maxlength',
  mediaGroup: 'mediagroup',
  minLength: 'minlength',
  noModule: 'nomodule',
  noValidate: 'novalidate',
  playsInline: 'playsinline',
  readOnly: 'readonly',
  rowSpan: 'rowspan',
  colSpan: 'colspan',
  srcDoc: 'srcdoc',
  srcLang: 'srclang',
  srcSet: 'srcset',
  useMap: 'usemap',
}

// =============================================================================
// HTML Escaping
// =============================================================================

/**
 * Escape special HTML characters in text content (Vue-compatible).
 */
export function escapeHtml(str: unknown): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Strip HTML comment open/close sequences safely (Vue-compatible).
 */
const commentStripRE = /^-?>|<!--|-->|--!>|<!-$/g
export function escapeHtmlComment(src: string): string {
  let prev: string
  let result = src
  do {
    prev = result
    result = result.replace(commentStripRE, '')
  } while (result !== prev)
  return result
}

/**
 * Escape a value for use in an HTML attribute.
 */
function escapeAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const UNSAFE_ATTR_NAME_RE = /[\s"'<>\/=]/

// =============================================================================
// VNode Creation (called by Bun's JSX transpiler)
// =============================================================================

/**
 * Normalize children into a flat array of VNodes and strings.
 */
function normalizeChildren(children: any): Array<VNode | string> {
  if (children == null || typeof children === 'boolean')
    return []
  if (!Array.isArray(children))
    return [normalizeChild(children)]
  return children.flat(Infinity).map(normalizeChild).filter(c => c !== '')
}

/**
 * Normalize a single child value.
 */
function normalizeChild(child: any): VNode | string {
  if (child == null || typeof child === 'boolean')
    return ''
  if (typeof child === 'string')
    return child
  if (typeof child === 'number')
    return String(child)
  return child as VNode
}

/**
 * Create a VNode. This is the function Bun's JSX transpiler calls.
 *
 * @param type - Tag name string, component function, or Fragment symbol
 * @param props - Props object (may include children)
 * @param key - Optional key for list reconciliation
 */
export function jsx(type: string | ComponentFunction<any> | typeof Fragment, props: Record<string, any> | null, key?: string | number | null): VNode {
  const { children, ref, key: _key, ...restProps } = props || {} as any
  return {
    type,
    props: Object.keys(restProps).length > 0 ? restProps : null,
    children: normalizeChildren(children),
    key: key ?? _key ?? undefined,
    ref: ref ?? undefined,
  }
}

/**
 * Same as jsx — Bun's transpiler uses jsxs when there are multiple static children.
 */
export const jsxs = jsx

/**
 * Development version of jsx with extra validation.
 */
export const jsxDEV = jsx

// =============================================================================
// Server-Side Rendering (renderToString)
// =============================================================================

const UNITLESS_STYLES = new Set([
  'opacity', 'z-index', 'flex-grow', 'flex-shrink', 'order', 'font-weight',
  'line-height', 'column-count', 'fill-opacity', 'stroke-opacity', 'zoom',
  '-webkit-line-clamp', 'line-clamp',
])

/**
 * Strip CSS comments while preserving quoted strings and escaped characters.
 */
function stripCssComments(cssText: string): string {
  let out = ''
  let quote: string | null = null
  for (let i = 0; i < cssText.length; i++) {
    const ch = cssText[i]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < cssText.length) {
        out += cssText[++i]
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '\\' && i + 1 < cssText.length) {
      out += ch + cssText[++i]
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      out += ch
      continue
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 1
      continue
    }
    out += ch
  }
  return out
}

const listDelimiterRE = /;(?![^(]*\))/g
const propertyDelimiterRE = /:([^]+)/

/**
 * Parse a CSS inline style string into an object (Vue-compatible).
 */
export function parseStringStyle(cssText: string): Record<string, string> {
  const ret: Record<string, string> = {}
  const cleaned = stripCssComments(cssText)
  for (const item of cleaned.split(listDelimiterRE)) {
    if (!item) continue
    const tmp = item.split(propertyDelimiterRE)
    if (tmp.length > 1) {
      const key = tmp[0].trim()
      if (key) ret[key] = tmp[1].trim()
    }
  }
  return ret
}

/**
 * Stringify a normalized Vue style value into an inline CSS string (Vue-compatible).
 */
export function stringifyStyle(styles: string | Record<string, string | number | null | undefined> | undefined): string {
  let ret = ''
  if (!styles || typeof styles === 'string') {
    return styles || ret
  }
  for (const key in styles) {
    const value = styles[key]
    if (typeof value === 'string' || typeof value === 'number') {
      const normalizedKey = key.startsWith('--')
        ? key
        : key.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)
      ret += `${normalizedKey}:${value};`
    }
  }
  return ret
}

/**
 * Normalize a VNode props object's `class` and `style` fields (Vue-compatible).
 */
export function normalizeProps(props: Record<string, any> | null): Record<string, any> | null {
  if (!props) return null
  const { class: klass, style } = props
  if (klass && typeof klass !== 'string') {
    props.class = normalizeClass(klass)
  }
  if (style) {
    props.style = normalizeStyle(style)
  }
  return props
}

/**
 * Normalize a Vue class binding (string, object, or nested array) into a class string.
 */
export function normalizeClass(value: unknown): string {
  let res = ''
  if (typeof value === 'string') {
    res = value
  }
  else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const normalized = normalizeClass(value[i])
      if (normalized) {
        res += `${normalized} `
      }
    }
  }
  else if (typeof value === 'object' && value !== null) {
    for (const [name, active] of Object.entries(value)) {
      if (active) {
        res += `${name} `
      }
    }
  }
  return res.trim()
}

/**
 * Normalize a Vue style binding (string, object, or array) into a string or merged object.
 */
export function normalizeStyle(value: unknown): string | Record<string, string | number> | undefined {
  if (Array.isArray(value)) {
    const res: Record<string, string | number> = {}
    for (let i = 0; i < value.length; i++) {
      const item = value[i]
      const normalized = typeof item === 'string'
        ? parseStringStyle(item)
        : normalizeStyle(item)
      if (normalized && typeof normalized === 'object') {
        for (const key in normalized) {
          res[key] = normalized[key]
        }
      }
    }
    return res
  }
  if (typeof value === 'string' || (typeof value === 'object' && value !== null)) {
    return value as string | Record<string, string | number>
  }
  return undefined
}

/**
 * Merge multiple VNode props objects with Vue-compatible handling for `class`, `style`, and `on*` listeners.
 */
export function mergeProps(...args: Array<Record<string, any> | null | undefined>): Record<string, any> {
  const ret: Record<string, any> = {}
  for (let i = 0; i < args.length; i++) {
    const toMerge = args[i]
    if (!toMerge) continue
    for (const key in toMerge) {
      if (key === 'class') {
        if (ret.class !== toMerge.class) {
          ret.class = normalizeClass([ret.class, toMerge.class])
        }
      }
      else if (key === 'style') {
        ret.style = normalizeStyle([ret.style, toMerge.style])
      }
      else if (/^on[A-Z]/.test(key)) {
        const existing = ret[key]
        const incoming = toMerge[key]
        if (incoming && existing !== incoming && !(Array.isArray(existing) && existing.includes(incoming))) {
          ret[key] = existing ? ([] as any[]).concat(existing, incoming) : incoming
        }
        else if (!(key in ret)) {
          ret[key] = incoming
        }
      }
      else if (key !== '') {
        ret[key] = toMerge[key]
      }
    }
  }
  return ret
}

/**
 * Render CSS style value (string, object, or array) to string.
 */
function renderStyle(style: string | Record<string, any> | Array<any>): string {
  if (typeof style === 'string') return style
  const normalized = Array.isArray(style) ? normalizeStyle(style) : style
  if (!normalized) return ''
  if (typeof normalized === 'string') return normalized
  return Object.entries(normalized)
    .filter(([, v]) => v != null && v !== false)
    .map(([k, v]) => {
      // Preserve CSS custom properties (--var) and kebab-case properties
      const prop = k.startsWith('--') ? k : k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)
      const value = typeof v === 'number' && !prop.startsWith('--') && !UNITLESS_STYLES.has(prop)
        ? `${v}px`
        : String(v)
      return `${prop}: ${value}`
    })
    .join('; ')
}

/**
 * Render a class value (string, array, or object) to a class string.
 */
function renderClass(value: any): string {
  return normalizeClass(value)
}

/**
 * Render props/attributes to an HTML string.
 */
function renderAttributes(props: Record<string, any> | null): string {
  if (!props)
    return ''

  const parts: string[] = []

  for (const [key, value] of Object.entries(props)) {
    // Skip internal / reserved props
    if (
      key === 'key' || key === 'ref' || key === 'ref_key' || key === 'ref_for'
      || key === 'children' || key === 'innerHTML' || key === 'dangerouslySetInnerHTML'
    ) {
      continue
    }

    // Skip event handlers in SSR
    if (key.startsWith('on') && (typeof value === 'function' || Array.isArray(value)))
      continue

    // Reject unsafe attribute names (Vue SSR XSS hardening)
    if (UNSAFE_ATTR_NAME_RE.test(key)) {
      console.warn(`Skipped rendering unsafe attribute name: ${key}`)
      continue
    }

    // Resolve the actual attribute name (avoid Object.prototype collisions like `toString`)
    const attrName = Object.prototype.hasOwnProperty.call(PROP_ALIASES, key) ? PROP_ALIASES[key] : key

    // Handle special cases
    if (attrName === 'class' || attrName === 'className') {
      const classStr = renderClass(value)
      if (classStr) {
        parts.push(` class="${escapeAttr(classStr)}"`)
      }
      continue
    }

    if (attrName === 'style') {
      const styleStr = renderStyle(value)
      if (styleStr) {
        parts.push(` style="${escapeAttr(styleStr)}"`)
      }
      continue
    }

    // Enumerated `hidden` attribute (supports hidden="until-found" as well as boolean)
    if (attrName === 'hidden') {
      if (value === true || value === '') {
        parts.push(' hidden')
      }
      else if (typeof value === 'string') {
        parts.push(` hidden="${escapeAttr(value)}"`)
      }
      else if (typeof value === 'number' && !Number.isNaN(value) && value !== 0) {
        parts.push(' hidden')
      }
      continue
    }

    // Boolean attributes (empty string counts as true in HTML/Vue)
    if (BOOLEAN_ATTRS.has(attrName)) {
      if (value === '' || Boolean(value)) {
        parts.push(` ${attrName}`)
      }
      continue
    }

    // Ignore non-renderable values (objects, arrays, functions)
    if (value == null || value === false || typeof value === 'object' || typeof value === 'function') {
      continue
    }

    // Regular attributes
    parts.push(` ${attrName}="${escapeAttr(String(value))}"`)
  }

  return parts.join('')
}

/**
 * Render a VNode tree to an HTML string.
 * This is the primary SSR function.
 *
 * @param vnode - The VNode or string to render
 * @returns HTML string
 */
export function renderToString(vnode: VNode | string | null | undefined | boolean | number): string {
  // Primitives
  if (vnode == null || typeof vnode === 'boolean')
    return ''
  if (typeof vnode === 'string')
    return escapeHtml(vnode)
  if (typeof vnode === 'number')
    return String(vnode)

  // Array of vnodes
  if (Array.isArray(vnode))
    return vnode.map(renderToString).join('')

  // Fragment
  if (vnode.type === Fragment) {
    return vnode.children.map(renderToString).join('')
  }

  // Function component
  if (typeof vnode.type === 'function') {
    const result = vnode.type({
      ...vnode.props,
      children: vnode.children.length === 1 ? vnode.children[0] : vnode.children.length > 0 ? vnode.children : undefined,
    })
    return renderToString(result as any)
  }

  // HTML element
  const tag = vnode.type as string
  const attrs = renderAttributes(vnode.props)

  // Handle innerHTML / dangerouslySetInnerHTML
  const innerHTML = vnode.props?.innerHTML ?? vnode.props?.dangerouslySetInnerHTML?.__html
  if (innerHTML != null) {
    return `<${tag}${attrs}>${innerHTML}</${tag}>`
  }

  // Void elements
  if (VOID_ELEMENTS.has(tag)) {
    return `<${tag}${attrs}>`
  }

  // Regular element with children
  const childHtml = vnode.children.map(renderToString).join('')
  return `<${tag}${attrs}>${childHtml}</${tag}>`
}

/**
 * Render a VNode tree to a readable stream for streaming SSR.
 */
export function renderToStream(vnode: VNode | string): ReadableStream<string> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(renderToString(vnode))
      controller.close()
    },
  })
}

// =============================================================================
// Client-Side Rendering (renderToDOM)
// =============================================================================

/**
 * Apply props to a DOM element.
 */
function applyProps(el: Element, props: Record<string, any> | null): void {
  if (!props)
    return

  for (const [key, value] of Object.entries(props)) {
    if (key === 'key' || key === 'ref' || key === 'children' || key === 'innerHTML' || key === 'dangerouslySetInnerHTML')
      continue

    const attrName = PROP_ALIASES[key] || key

    // Event handlers
    if (key.startsWith('on') && typeof value === 'function') {
      const eventName = key.slice(2).toLowerCase()
      el.addEventListener(eventName, value)
      continue
    }

    // Special handling
    if (attrName === 'class' || attrName === 'className') {
      const classStr = renderClass(value)
      if (classStr) {
        el.setAttribute('class', classStr)
      }
      continue
    }

    if (attrName === 'style') {
      const styleStr = typeof value === 'string' ? value : renderStyle(value)
      if (styleStr) {
        el.setAttribute('style', styleStr)
      }
      continue
    }

    if (BOOLEAN_ATTRS.has(attrName)) {
      if (value) {
        el.setAttribute(attrName, '')
      }
      continue
    }

    if (value != null && value !== false) {
      el.setAttribute(attrName, String(value))
    }
  }
}

/**
 * Render a VNode tree to real DOM nodes.
 *
 * @param vnode - The VNode or string to render
 * @param container - The parent DOM element to append to
 */
export function renderToDOM(vnode: VNode | string | null | undefined | boolean | number, container: Element): void {
  if (vnode == null || typeof vnode === 'boolean')
    return

  if (typeof vnode === 'string') {
    container.appendChild(document.createTextNode(vnode))
    return
  }

  if (typeof vnode === 'number') {
    container.appendChild(document.createTextNode(String(vnode)))
    return
  }

  if (Array.isArray(vnode)) {
    for (const child of vnode) {
      renderToDOM(child, container)
    }
    return
  }

  // Fragment
  if (vnode.type === Fragment) {
    for (const child of vnode.children) {
      renderToDOM(child, container)
    }
    return
  }

  // Function component
  if (typeof vnode.type === 'function') {
    const result = vnode.type({
      ...vnode.props,
      children: vnode.children.length === 1 ? vnode.children[0] : vnode.children.length > 0 ? vnode.children : undefined,
    })
    renderToDOM(result as any, container)
    return
  }

  // HTML element
  const el = document.createElement(vnode.type as string)
  applyProps(el, vnode.props)

  // Handle innerHTML
  const innerHTML = vnode.props?.innerHTML ?? vnode.props?.dangerouslySetInnerHTML?.__html
  if (innerHTML != null) {
    el.innerHTML = innerHTML
  }
  else {
    for (const child of vnode.children) {
      renderToDOM(child, el)
    }
  }

  // Handle ref
  if (vnode.ref) {
    if (typeof vnode.ref === 'function') {
      vnode.ref(el)
    }
  }

  container.appendChild(el)
}

// =============================================================================
// Utility Components (for directive-like patterns in JSX)
// =============================================================================

/**
 * Conditional rendering component — equivalent to v-if / @if.
 *
 * ```tsx
 * <Show when={isVisible} fallback={<p>Hidden</p>}>
 *   <div>Visible content</div>
 * </Show>
 * ```
 */
export function Show(props: { when: any, fallback?: VNode | string | null, children?: any }): VNode | string | null {
  if (props.when) {
    return jsx(Fragment, { children: props.children })
  }
  return (props.fallback as any) ?? null
}

/**
 * List rendering component — equivalent to v-for / @foreach.
 *
 * ```tsx
 * <For each={items}>
 *   {(item, index) => <div key={item.id}>{item.name}</div>}
 * </For>
 * ```
 */
export function For<T>(props: { each: T[] | undefined | null, fallback?: VNode | string | null, children: ((item: T, index: number) => VNode | string) | Array<(item: T, index: number) => VNode | string> }): VNode | string | null {
  const items = props.each
  if (!items || items.length === 0) {
    return (props.fallback as any) ?? null
  }

  const renderFn = Array.isArray(props.children) ? props.children[0] : props.children
  const children = items.map((item, index) => renderFn(item, index))
  return jsx(Fragment, { children })
}

/**
 * Portal/Teleport component — renders children to a different DOM target.
 * Only effective on client-side; SSR renders children inline.
 *
 * ```tsx
 * <Portal to="body">
 *   <div class="modal">Modal content</div>
 * </Portal>
 * ```
 */
export function Portal(props: { to: string, children?: any }): VNode | string | null {
  // In SSR, just render children inline (will be moved on hydration)
  return jsx(Fragment, { children: props.children })
}

// =============================================================================
// createElement (h function) - alternative API
// =============================================================================

/**
 * Create a VNode using the h() function syntax (alternative to JSX).
 *
 * ```ts
 * import { h } from '@stacksjs/stx/jsx-runtime'
 *
 * const vnode = h('div', { class: 'container' },
 *   h('h1', null, 'Hello'),
 *   h('p', null, 'World')
 * )
 * ```
 */
function isVNodeLike(value: unknown): value is VNode {
  return Boolean(
    value
    && typeof value === 'object'
    && 'type' in value
    && 'props' in value
    && Array.isArray((value as VNode).children),
  )
}

/**
 * Create a VNode using Vue's h() function syntax (supports 1, 2, or 3+ arguments).
 *
 * ```ts
 * h('div')
 * h('div', 'Hello')
 * h('div', [h('span', 'A'), h('span', 'B')])
 * h('div', { class: 'container' }, 'Hello')
 * h('div', { class: 'container' }, h('h1', 'Title'), h('p', 'Body'))
 * ```
 */
export function h(
  type: string | ComponentFunction | typeof Fragment | Record<string, any>,
  propsOrChildren?: any,
  ...children: any[]
): VNode {
  const argCount = arguments.length

  if (argCount === 1) {
    return {
      type: type as any,
      props: {},
      children: [],
      key: undefined,
      ref: undefined,
    }
  }

  if (argCount === 2) {
    const isPropsObject = propsOrChildren !== null
      && typeof propsOrChildren === 'object'
      && !Array.isArray(propsOrChildren)
      && !isVNodeLike(propsOrChildren)

    if (isPropsObject) {
      const { key, ref, ...restProps } = propsOrChildren
      return {
        type: type as any,
        props: Object.keys(restProps).length > 0 ? restProps : {},
        children: [],
        key: key ?? undefined,
        ref: ref ?? undefined,
      }
    }

    return {
      type: type as any,
      props: {},
      children: normalizeChildren(propsOrChildren),
      key: undefined,
      ref: undefined,
    }
  }

  const { key, ref, ...restProps } = (propsOrChildren || {}) as any
  return {
    type: type as any,
    props: Object.keys(restProps).length > 0 ? restProps : {},
    children: normalizeChildren(children.length === 1 ? children[0] : children),
    key: key ?? undefined,
    ref: ref ?? undefined,
  }
}

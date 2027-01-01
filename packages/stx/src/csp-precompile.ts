import { parse, type Node } from 'acorn'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { createHash } from 'node:crypto'
import { parseAttributes, decodeAttributeEntities } from './component-processing'
import { compileCspExpressionPartsCached, emitCspGlobalAccessors } from './csp-expression'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { splitByPipe } from './parser'
import { LRUCache } from './performance-utils'
import { hasPlanMark } from './plan-marks'
import { escapeScriptBody } from './script-emit'
import { staticFragmentRanges } from './static-fragments'

/**
 * A registry holding what one response's data was written into. It only fills
 * a table the runtime reads, before or after the runtime itself has run, so it
 * stays inline wherever other scripts are deferred or served as files.
 */
export const REQUEST_SCRIPT_ATTRIBUTE = 'data-stx-request'

const STRUCTURAL_ATTRIBUTE = /^(?:@|:|x-)(?:for|if|else-if|else)$/
const SPECIAL_CSP_ATTR_HINT_RE = /[@:]|x-|data-stx-/i
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const EXECUTABLE_CSP_SCRIPT_TYPES = new Set([
  '', 'module', 'text/javascript', 'application/javascript',
  'text/ecmascript', 'application/ecmascript',
  'importmap', 'speculationrules', 'stx/island',
])

type ScriptAstCacheEntry =
  | { ok: true, calls: ReadonlyArray<readonly [string, string]>, bytes: number }
  | { ok: false, error: string, bytes: number }

const scriptAstCache = new LRUCache<string, ScriptAstCacheEntry>(512, {
  maxBytes: 2 * 1024 * 1024,
  sizeOf: entry => entry.bytes,
})

const setupHashCache = new LRUCache<string, { hash: string, bytes: number }>(512, {
  maxBytes: 1024 * 1024,
  sizeOf: entry => entry.bytes,
})

let cspRegistryMinifier: Bun.Transpiler | undefined

function hashSetupBody(text: string): string {
  const cached = setupHashCache.get(text)
  if (cached !== undefined)
    return cached.hash
  const hash = createHash('sha256').update(text).digest('hex')
  setupHashCache.set(text, { hash, bytes: text.length * 2 + 160 })
  return hash
}

function scanScriptLoweredCalls(text: string, sourceType: 'module' | 'script', strict: boolean): ReadonlyArray<readonly [string, string]> | null {
  const hasLoweredCall = text.includes('__stx_runHandler') || text.includes('__stx_execute') || text.includes('initScope')
  if (!strict && !hasLoweredCall)
    return null

  const cacheKey = `${sourceType}\0${text}`
  const cached = scriptAstCache.get(cacheKey)
  if (cached !== undefined) {
    if (!cached.ok) {
      if (strict) throw new SyntaxError(cached.error)
      return null
    }
    return cached.calls
  }

  let ast: Node
  try {
    ast = parse(text, { ecmaVersion: 'latest', sourceType })
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    scriptAstCache.set(cacheKey, { ok: false, error: message, bytes: text.length * 2 + message.length * 2 + 64 })
    if (strict) throw error
    return null
  }

  if (!hasLoweredCall) {
    scriptAstCache.set(cacheKey, { ok: true, calls: [], bytes: text.length * 2 + 64 })
    return null
  }

  const calls: Array<readonly [string, string]> = []
  const visit = (node: Node): void => {
    if (node.type === 'CallExpression') {
      const call = node as Node & { callee: { name?: string, property?: { name?: string } }, arguments: Array<{ value?: unknown }> }
      const literal = (index: number): string | null => typeof call.arguments[index]?.value === 'string' ? call.arguments[index].value as string : null
      if (call.callee.name === '__stx_runHandler' && literal(0) != null) {
        const decoded = decodeAttributeEntities(literal(0)!)
        calls.push(['event:' + decoded, decoded])
      }
      if (call.callee.property?.name === '__stx_execute' && literal(0) != null) {
        const expr = literal(0)!
        calls.push(['reactive:' + expr, expr + ';'])
      }
      if (call.callee.property?.name === 'initScope' && literal(1) != null) {
        const stateExpr = literal(1)!
        calls.push(['return (' + stateExpr + ')', 'return (' + stateExpr + ')'])
        const initExpr = literal(4)
        if (initExpr) calls.push(['reactive:' + initExpr, initExpr + ';'])
      }
    }
    for (const key in node) {
      const value = (node as unknown as Record<string, unknown>)[key]
      if (!value || typeof value !== 'object') continue
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const child = value[i]
          if (child && typeof child === 'object' && typeof (child as { type?: unknown }).type === 'string')
            visit(child as Node)
        }
      }
      else if (typeof (value as { type?: unknown }).type === 'string') {
        visit(value as Node)
      }
    }
  }
  visit(ast)
  let callBytes = 0
  for (let i = 0; i < calls.length; i++)
    callBytes += (calls[i]![0].length + calls[i]![1].length) * 2 + 32
  scriptAstCache.set(cacheKey, { ok: true, calls, bytes: text.length * 2 + callBytes + 64 })
  return calls
}

function cspRegistry() {
  return {
    bodies: new Map<string, string>(),
    /** What each of `bodies` was compiled from. */
    sources: new Map<string, string>(),
    globals: new Map<string, boolean>(),
    setups: new Map<string, string>(),
  }
}

function addGlobals(into: Map<string, boolean>, globals: ReturnType<typeof compileCspExpressionPartsCached>['globals']): void {
  for (let i = 0; i < globals.length; i++) {
    const [name, writes] = globals[i]!
    into.set(name, (into.get(name) ?? false) || writes)
  }
}

function decodeAttrValue(raw: string | boolean | undefined): string {
  if (typeof raw !== 'string' || !raw) return ''
  return raw.includes('&') ? decodeHTMLAttribute(raw) : raw
}

interface BindingSink {
  /** Record an expression under the key the runtime looks it up by. Falsy when it cannot be compiled. */
  add: (key: string, body?: string) => string
  /** Record a second key for an expression `add` has just accepted. */
  alias: (key: string, source: string, compiled: string) => void
  /** The scan has reached this position in the markup. */
  at: (position: number) => void
  /** A scope root, and whether the runtime clones it. */
  scope: (id: string, cloned: boolean) => void
}

/**
 * Report every expression the runtime will look up for some markup. One scan
 * reads both the finished page and the files it was written in
 * (`authoredBindings`), so a binding has the same key in both.
 */
function scanBindings(html: string, { add, alias, at, scope: onScope }: BindingSink): void {
  const ancestors: Array<{ name: string, cloned: boolean }> = []
  const read = (expression: string): void => {
    if (!expression || /^__[A-Z_]+__$/.test(expression.trim())) return
    const parts = splitByPipe(expression)
    const reads = parts.length > 1 ? [parts[0], ...parts.slice(1).flatMap(pipe => pipe.split(':').slice(1).map(arg => arg.trim()))] : [expression]
    for (const expr of reads) {
      // The runtime has both spellings of a read. Keep both lookups, backed
      // by one factory for the same expression.
      const compiled = add('return (' + expr + ')')
      if (!compiled) continue
      const bare = 'return ' + expr
      alias(bare, 'return (' + expr + ')', compiled)
    }
  }
  const handler = (value: string): void => {
    if (!value) return
    add(value)
    const assignment = /^\w+\s*(?:[+\-*/])?=\s*(.+)$/.exec(value.trim())
    if (assignment) add('return ' + assignment[1])
    add('reactive:' + value, value + ';')
  }
  const mustaches = (text: string): void => {
    if (!text || (!text.includes('{') && !text.includes('&'))) return
    // Comments split DOM text nodes. In particular {<!--stx-literal-->{ is an
    // escaped literal, not a binding formed by deleting the comment.
    const segments = text.includes('<!--') ? text.split(/<!--[\s\S]*?-->/g) : [text]
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!
      const decoded = segment.includes('&') ? decodeHTML(segment) : segment
      if (!decoded.includes('{{')) continue
      for (const match of decoded.matchAll(/\{\{\s*([\s\S]+?)\s*\}\}/g)) read(match[1])
    }
  }
  let previousEnd = 0
  let raw = false
  for (const tag of scanHtmlTags(html)) {
    at(previousEnd)
    if (!raw && tag.start > previousEnd) mustaches(html.slice(previousEnd, tag.start))
    at(tag.start)
    previousEnd = tag.end
    const name = tag.name.toLowerCase()
    raw = !tag.closing && (name === 'script' || name === 'style')
    if (tag.closing) {
      const open = ancestors.findLastIndex(ancestor => ancestor.name === name)
      if (open >= 0) ancestors.length = open
      continue
    }
    const parentCloned = ancestors.length > 0 && ancestors[ancestors.length - 1]!.cloned === true
    if (!tag.attributes || !SPECIAL_CSP_ATTR_HINT_RE.test(tag.attributes)) {
      const cloned = name === 'template' || parentCloned
      if (!tag.selfClosing && !VOID_TAGS.has(name)) ancestors.push({ name, cloned })
      continue
    }
    const attrs = parseAttributes(tag.attributes, { html: true })
    const cloned = name === 'template' || parentCloned
      || attrs.some(attr => STRUCTURAL_ATTRIBUTE.test(attr.name))
    const scope = attrs.find(attr => attr.name === 'data-stx-scope')?.value
    if (typeof scope === 'string') onScope(scope, cloned)
    if (!tag.selfClosing && !VOID_TAGS.has(name)) ancestors.push({ name, cloned })
    for (let i = 0; i < attrs.length; i++) {
      const attr = attrs[i]!
      const attrName = attr.name
      const firstCode = attrName.charCodeAt(0)
      // Fast-skip ordinary HTML attributes (class, id, type, href, etc.).
      if (firstCode !== 64 && firstCode !== 58 && firstCode !== 120 && firstCode !== 100) continue
      const base = attrName.includes('.') ? attrName.split('.')[0]! : attrName
      if (base === ':for' || base === '@for' || base === 'x-for') {
        const value = decodeAttrValue(attr.value)
        const list = /^\s*\(?\s*\w+(?:\s*,\s*\w+)?\s*\)?\s+(?:in|of)\s+(.+)\s*$/.exec(value)
        if (list) {
          const expression = list[1]
          read(expression)
          // bindFor retries a callable list as a bare reference while its
          // value is unavailable. The retry must have a compiled read too.
          const bare = expression.replace(/(?:\?\.)?\(\s*\)\s*$/, '')
          if (bare !== expression) add('return ' + bare)
        }
      }
      else if (attrName === 'x-data' || attrName === 'data-stx-xdata') {
        add('return (' + decodeAttrValue(attr.value) + ')')
      }
      else if (attrName === 'x-init' || attrName === 'data-stx-xinit' || attrName === 'x-destroy' || attrName === 'data-stx-xdestroy') {
        const value = decodeAttrValue(attr.value)
        add('reactive:' + value, value + ';')
      }
      else if (attrName === 'data-stx-memo') {
        read(decodeAttrValue(attr.value))
      }
      else if (attrName === 'data-stx-slot-scope') {
        const slot = JSON.parse(decodeAttrValue(attr.value))
        add('const ' + slot.binding + ' = __stx_slot_value; return {' + slot.names.join(',') + '};')
      }
      else if ((firstCode === 64 || firstCode === 58 || (firstCode === 120 && attrName.charCodeAt(1) === 45))
        && !/^(?:::|@@)|^(?:x-ref|x-cloak|x-else|:else|@else|x-transition|x-tooltip)(?:[.:]|$)/.test(attrName)) {
        const value = decodeAttrValue(attr.value)
        if (/^(?:@|x-on:)/.test(attrName) && !/^@(?:if|else-if|show|class|style|text|html|model|bind|key|memo)(?:[.:]|$)/.test(attrName)) handler(value)
        else {
          read(value)
          // evalAttrExpr and the row planner also apply the legacy STX entity
          // decoder after DOM parsing. Other binding paths use the DOM value.
          const legacyValue = decodeAttributeEntities(value)
          if (legacyValue !== value) read(legacyValue)
          if (/^(?:x-|:|@)model(?:\.|$)/.test(attrName)) add('model:' + value, value + ' = __v__')
        }
      }
    }
  }
  if (!raw && previousEnd < html.length) {
    at(previousEnd)
    mustaches(html.slice(previousEnd))
  }
}

/** The part of a page's registry that is served as a file instead (serve-shared-client.ts). */
export interface SharedBindings {
  /** Which of the page's expressions the files register, given every key it needs. */
  take: (keys: ReadonlyMap<string, string>) => ReadonlySet<string>
  /** The tags linking those files, read after `take`. */
  tags: () => string
}

/**
 * The expressions a template file is written with, by the key the runtime
 * looks each up under, with the source it compiles from. Nothing has been
 * interpolated, so an expression holding `{{ }}` keeps its braces and never
 * matches one in a page. `onRead` is told of each place a key is read.
 */
export function authoredBindings(source: string, onRead?: (key: string, position: number) => void): Map<string, string> {
  const bindings = new Map<string, string>()
  let position = 0
  const record = (key: string, body: string): void => {
    if (!bindings.has(key)) bindings.set(key, body)
    onRead?.(key, position)
  }
  scanBindings(source, {
    add(key, body = key) {
      record(key, body)
      // A handler lowered into a script is looked up by its text as an event.
      if (key.startsWith('reactive:')) {
        const event = decodeAttributeEntities(key.slice('reactive:'.length))
        record('event:' + event, event)
      }
      return key
    },
    alias: record,
    at(at) { position = at },
    scope() {},
  })
  return bindings
}

/** The registry script for some expressions, leaving out any that does not compile. */
export function bindingRegistryCode(bindings: ReadonlyMap<string, string>, minify: boolean): { code: string, keys: Set<string> } {
  const registry = cspRegistry()
  for (const [key, source] of bindings) {
    try {
      const compiled = compileCspExpressionPartsCached(source)
      registry.bodies.set(key, compiled.run)
      addGlobals(registry.globals, compiled.globals)
    }
    catch { /* The page compiles it for itself, or reports it. */ }
  }
  return { code: registry.bodies.size ? cspRegistryCode(registry, minify, false) : '', keys: new Set(registry.bodies.keys()) }
}

const WHOLE_NUMBER = String.raw`(?<![\w$.\\&#])(?:0|[1-9]\d{0,14})(?![\w$.])`
const QUOTED_ID = (quotes: string): string => String.raw`(?<=(?<quote>${quotes}|&quot;|&#39;|&#x27;|&apos;))(?=[\w-]*\d)\w[\w-]{6,}\w(?=\k<quote>)`
/**
 * What differs between two rows with one expression: whole numbers, and quoted
 * ids such as 'toolu_01A7'. The quotes around the attribute itself hold code,
 * so they are not among the quotes looked for.
 */
const ROW_VALUE = {
  '"': new RegExp(`${QUOTED_ID('\'')}|${WHOLE_NUMBER}`, 'g'),
  '\'': new RegExp(`${QUOTED_ID('"')}|${WHOLE_NUMBER}`, 'g'),
}
/** The number a pattern has in place of each. */
const NUMBER_SLOT = /7330000(\d{4})9/g
const numberSlot = (index: number): string => `7330000${String(index).padStart(4, '0')}9`

/** What a page plan's attribute registers, by its pattern. The rows of a list have one pattern between them. */
const requestBindings = new LRUCache<string, ReturnType<typeof cspRegistry>>(1024)

function requestBindingsOf(pattern: string): ReturnType<typeof cspRegistry> {
  const cached = requestBindings.get(pattern)
  if (cached) return cached
  const registry = cspRegistry()
  scanBindings(`<i ${pattern}>`, {
    add(key, body = key) {
      const existing = registry.bodies.get(key)
      if (existing !== undefined) return existing
      try {
        const compiled = compileCspExpressionPartsCached(body)
        addGlobals(registry.globals, compiled.globals)
        registry.bodies.set(key, compiled.run)
        return compiled.run
      }
      catch { return '' }
    },
    alias(key, _source, compiled) { if (!registry.bodies.has(key)) registry.bodies.set(key, compiled) },
    at() {},
    scope() {},
  })
  requestBindings.set(pattern, registry)
  return registry
}

/** What an attribute registers with its values in. Most on a page are the same for every request. */
const filledBindings = new LRUCache<string, { bodies: Array<[key: string, run: string]>, globals: Array<[name: string, writes: boolean]> }>(4096)

function filledBindingsOf(attribute: string): { bodies: Array<[key: string, run: string]>, globals: Array<[name: string, writes: boolean]> } {
  const cached = filledBindings.get(attribute)
  if (cached) return cached
  const values: string[] = []
  const pattern = attribute.search(NUMBER_SLOT) === -1
    ? attribute.replace(ROW_VALUE[attribute[attribute.indexOf('=') + 1] === '\'' ? '\'' : '"'], value => values.length < 10_000 ? numberSlot(values.push(value) - 1) : value)
    : attribute
  const fill = (text: string): string => values.length > 0 ? text.replace(NUMBER_SLOT, (_, index) => values[Number(index)]!) : text
  const { bodies, globals } = requestBindingsOf(pattern)
  const filled = { bodies: Array.from(bodies, ([key, run]): [string, string] => [fill(key), fill(run)]), globals: Array.from(globals) }
  filledBindings.set(attribute, filled)
  return filled
}

/**
 * The registry tag for attributes a page plan wrote request values into.
 *
 * Compiling copies a number or a string as it is written, so an attribute is
 * compiled once with slots for them, and `open(7)` and `open(8)` are filled in.
 */
export function requestBindingsTag(attributes: readonly string[], minify: boolean): string {
  const registry = cspRegistry()
  for (const attribute of new Set(attributes)) {
    const { bodies, globals } = filledBindingsOf(attribute)
    for (const [key, run] of bodies) {
      if (!registry.bodies.has(key)) registry.bodies.set(key, run)
    }
    addGlobals(registry.globals, globals)
  }
  return registry.bodies.size ? emitCspRegistry(registry, minify, false, false, true) : ''
}

/** Compile the finished author template, never data later written by a binding. */
export function precompileCspBindings(html: string, minify = false, emitIslandChunks = false, deferFragments: boolean | 'named' = false, strict = true, shared?: SharedBindings): string {
  if (html.includes('data-stx-csp')) {
    const existingScripts = scanHtmlScriptElements(html)
    let stripChunks: string[] | null = null
    let stripCursor = 0
    for (let i = 0; i < existingScripts.length; i++) {
      const script = existingScripts[i]!
      if (script.attrs.includes('data-stx-csp') && parseAttributes(script.attrs, { html: true }).some(attr => attr.name === 'data-stx-csp')) {
        if (stripChunks === null) stripChunks = []
        stripChunks.push(html.slice(stripCursor, script.start))
        stripCursor = script.end
      }
    }
    if (stripChunks !== null) {
      stripChunks.push(html.slice(stripCursor))
      html = stripChunks.join('')
    }
  }
  const page = cspRegistry()
  const fragments = emitIslandChunks || deferFragments ? staticFragmentRanges(html) : []
  const deferred = fragments.filter(fragment => deferFragments === true || (deferFragments === 'named' && fragment.key))
  const registries = deferred.map(cspRegistry)
  const registryAt = (position: number) => {
    if (!deferred.length) return page
    const index = deferred.findIndex(fragment => position >= fragment.openEnd && position < fragment.closeStart)
    return registries[index] ?? page
  }
  let current = page
  const setupKeys = new Map<number, string>()
  const eagerOwners = new Set<string>()
  const cloneOwners = new Set<string>()
  const add = (key: string, body = key): string => {
    const { bodies, globals, sources } = current
    const existing = bodies.get(key)
    if (existing !== undefined) return existing
    // A page plan compiles these for each request, with the values in place.
    if (hasPlanMark(body)) return ''
    let compiled: ReturnType<typeof compileCspExpressionPartsCached>
    try {
      compiled = compileCspExpressionPartsCached(body)
    }
    catch (error) {
      if (strict) throw error
      return ''
    }
    addGlobals(globals, compiled.globals)
    bodies.set(key, compiled.run)
    sources.set(key, body)
    return compiled.run
  }
  scanBindings(html, {
    add,
    alias(key, source, compiled) {
      if (current.bodies.has(key)) return
      current.bodies.set(key, compiled)
      current.sources.set(key, source)
    },
    at(position) { current = registryAt(position) },
    scope(id, cloned) { (cloned ? cloneOwners : eagerOwners).add(id) },
  })

  // The x-data bridge and non-reactive event emitter have already lowered
  // their author strings into literal call arguments. Read those structurally,
  // rather than trying to recover JS with a regex after minification.
  const scripts = html.includes('<script') || /<script\b/i.test(html) ? scanHtmlScriptElements(html) : []
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i]!
    const attrs = Object.fromEntries(parseAttributes(script.attrs, { html: true }).map(attr => [attr.name, attr.value]))
    if (attrs.src || 'data-stx-runtime' in attrs || 'data-stx-router' in attrs) continue
    const text = html.slice(script.bodyStart, script.bodyEnd)
    const type = typeof attrs.type === 'string' ? attrs.type : ''
    if (type && !['module', 'text/javascript', 'application/javascript', 'stx/island'].includes(type)) continue
    current = registryAt(script.start)
    // The browser executes eager page setup and shared modules directly.
    // Component clones and inline islands need callable setup factories.
    const owner = attrs['data-stx-owner']
    const externalIsland = emitIslandChunks && type === 'stx/island' && typeof owner === 'string'
      && attrs['data-stx-island'] === owner && eagerOwners.has(owner) && !cloneOwners.has(owner)
      // Islands fetched with protected markup still use the inline CSP factory.
      && !fragments.some(({ openEnd, closeStart }) => script.start >= openEnd && script.end <= closeStart)
    if (!externalIsland && (type === 'stx/island' || (typeof owner === 'string' && (!eagerOwners.has(owner) || cloneOwners.has(owner))))) {
      const key = hashSetupBody(text)
      current.setups.set(key, `function(){\n${text}\n}`)
      setupKeys.set(script.start, key)
    }
    const loweredCalls = scanScriptLoweredCalls(text, type === 'module' ? 'module' : 'script', strict)
    if (loweredCalls) {
      for (let c = 0; c < loweredCalls.length; c++) {
        const [callKey, callBody] = loweredCalls[c]!
        add(callKey, callBody)
      }
    }
  }

  // Linear single-pass script tag stamping (#1945) — replaces the quadratic
  // per-script full-document splice loop that materialised O(N * S) strings.
  let output = html
  if (scripts.length > 0) {
    let chunks: string[] | null = null
    let cursor = 0
    for (let i = 0; i < scripts.length; i++) {
      const entry = scripts[i]!
      const open = html.slice(entry.start, entry.bodyStart)
      if (/\bsrc\s*=/i.test(open)) continue
      const openAttrs = parseAttributes(entry.attrs, { html: true })
      const rawType = openAttrs.find(attr => attr.name.toLowerCase() === 'type')?.value
      const scriptType = typeof rawType === 'string' ? rawType.split(';', 1)[0]!.trim().toLowerCase() : ''
      if (!EXECUTABLE_CSP_SCRIPT_TYPES.has(scriptType))
        continue
      const key = setupKeys.get(entry.start)
      let attributes = ''
      if (!/\bdata-stx-csp-script\b/.test(open)) attributes += ' data-stx-csp-script'
      if (key && !/\bdata-stx-csp-setup\b/.test(open)) attributes += ` data-stx-csp-setup="${key}"`
      if (attributes) {
        if (chunks === null) chunks = []
        chunks.push(html.slice(cursor, entry.start), open.replace(/^<script\b/i, tag => tag + attributes))
        cursor = entry.bodyStart
      }
    }
    if (chunks !== null) {
      chunks.push(html.slice(cursor))
      output = chunks.join('')
    }
  }

  const firstScriptStart = scripts[0]?.start
  const head = firstScriptStart === undefined ? /<head\b[^>]*>/i.exec(output) : null
  const updated = registries.length ? staticFragmentRanges(output) : []
  const owningFragment = firstScriptStart !== undefined ? updated.find(fragment => firstScriptStart >= fragment.openEnd && firstScriptStart < fragment.closeStart) : undefined
  const at = owningFragment?.openStart ?? firstScriptStart ?? (head ? head.index + head[0].length : 0)
  const updatedDeferred = updated.filter(fragment => deferFragments === true || (deferFragments === 'named' && fragment.key))
  const insertions: Array<{ pos: number, text: string }> = []
  for (let index = 0; index < updatedDeferred.length; index++) {
    const registry = registries[index]!
    if (!registry.bodies.size && !registry.setups.size) continue
    insertions.push({ pos: updatedDeferred[index]!.openEnd, text: emitCspRegistry(registry, minify, true, strict) })
  }
  if (shared) {
    const taken = shared.take(page.sources)
    if (taken.size) {
      page.globals.clear()
      for (const [key, source] of page.sources) {
        if (taken.has(key)) page.bodies.delete(key)
        else addGlobals(page.globals, compileCspExpressionPartsCached(source).globals)
      }
    }
    const tags = shared.tags()
    if (tags) insertions.push({ pos: at, text: tags })
  }
  if (strict || page.bodies.size || page.setups.size)
    insertions.push({ pos: at, text: emitCspRegistry(page, minify, false, strict, shared !== undefined) })
  if (!insertions.length)
    return output
  if (insertions.length === 1) {
    const only = insertions[0]!
    return output.slice(0, only.pos) + only.text + output.slice(only.pos)
  }
  insertions.sort((a, b) => a.pos - b.pos)
  const finalChunks: string[] = []
  let finalCursor = 0
  for (let i = 0; i < insertions.length; i++) {
    const ins = insertions[i]!
    finalChunks.push(output.slice(finalCursor, ins.pos), ins.text)
    finalCursor = ins.pos
  }
  finalChunks.push(output.slice(finalCursor))
  return finalChunks.join('')
}

function registryContainsToken(
  bodies: ReadonlyMap<string, string>,
  setups: ReadonlyMap<string, string>,
  accessors: string,
  token: string,
): boolean {
  if (accessors.includes(token)) return true
  for (const body of bodies.values()) {
    if (body.includes(token)) return true
  }
  for (const setup of setups.values()) {
    if (setup.includes(token)) return true
  }
  return false
}

function cspRegistryCode({ bodies, globals, setups }: ReturnType<typeof cspRegistry>, minify: boolean, strict: boolean): string {
  let registry = '__stxCspRegistry__'
  let sharedGlobals = '__stxCspGlobals__'
  const accessors = emitCspGlobalAccessors(globals)
  while (registryContainsToken(bodies, setups, accessors, registry)) registry += '_'
  while (registryContainsToken(bodies, setups, accessors, sharedGlobals)) sharedGlobals += '_'
  const aliases = new Map<string, string[]>()
  for (const [key, compiled] of bodies) {
    const keys = aliases.get(compiled)
    if (keys) keys.push(key)
    else aliases.set(compiled, [key])
  }
  const entries = [...aliases].map(([compiled, keys]) =>
    `${keys.map(key => `${registry}.expressions[${JSON.stringify(key)}]=`).join('')}{run:${compiled},globals:${sharedGlobals}};`,
  ).join('\n')
  const factories = [...setups].map(([key, value]) => `${registry}.setups[${JSON.stringify(key)}]=${value};`).join('\n')
  const strictFlag = strict ? `${registry}.strict=true;\n` : ''
  const code = `(function(){var ${registry}=window.__STX_CSP__||(window.__STX_CSP__={expressions:Object.create(null),setups:Object.create(null)});\nif(!${registry}.run&&window.__STX_CSP_RUN__)${registry}.run=window.__STX_CSP_RUN__;\n${strictFlag}var ${sharedGlobals}=${accessors};\n${entries}\n${factories}\n})();`
  if (!minify) return code
  cspRegistryMinifier ??= new Bun.Transpiler({ loader: 'js', minify: { whitespace: true, identifiers: true, syntax: true } } as ConstructorParameters<typeof Bun.Transpiler>[0])
  return cspRegistryMinifier.transformSync(code)
}

function emitCspRegistry(registry: ReturnType<typeof cspRegistry>, minify: boolean, fragment = false, strict = true, local = false): string {
  // The router must preserve these bytes: wrapping or appending completion
  // markers changes their CSP hash. Registry ordering also applies to fragments.
  const source = cspRegistryCode(registry, minify, strict)
  const scope = fragment ? ' data-stx-scoped data-stx-run="always"' : ''
  // What shared files left out is this response's own data, so the passes that
  // turn inline scripts into files leave it in the document.
  const own = local ? ` ${REQUEST_SCRIPT_ATTRIBUTE}` : ''
  return `<script data-stx-csp data-stx-modules data-stx-csp-script${own}${scope}>${escapeScriptBody(source)}</script>`
}

import { parse, type Node } from 'acorn'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { createHash } from 'node:crypto'
import { parseAttributes, decodeAttributeEntities } from './component-processing'
import { compileCspExpressionPartsCached, emitCspGlobalAccessors } from './csp-expression'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { splitByPipe } from './parser'
import { LRUCache } from './performance-utils'
import { escapeScriptBody } from './script-emit'
import { staticFragmentRanges } from './static-fragments'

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
  return { bodies: new Map<string, string>(), globals: new Map<string, boolean>(), setups: new Map<string, string>() }
}

function decodeAttrValue(raw: string | boolean | undefined): string {
  if (typeof raw !== 'string' || !raw) return ''
  return raw.includes('&') ? decodeHTMLAttribute(raw) : raw
}

/** Compile the finished author template, never data later written by a binding. */
export function precompileCspBindings(html: string, minify = false, emitIslandChunks = false, deferFragments: boolean | 'named' = false, strict = true): string {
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
  const ancestors: Array<{ name: string, cloned: boolean }> = []
  const add = (key: string, body = key): string => {
    const { bodies, globals } = current
    const existing = bodies.get(key)
    if (existing !== undefined) return existing
    let compiled: ReturnType<typeof compileCspExpressionPartsCached>
    try {
      compiled = compileCspExpressionPartsCached(body)
    }
    catch (error) {
      if (strict) throw error
      return ''
    }
    for (let i = 0; i < compiled.globals.length; i++) {
      const [name, writes] = compiled.globals[i]!
      globals.set(name, (globals.get(name) ?? false) || writes)
    }
    bodies.set(key, compiled.run)
    return compiled.run
  }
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
      if (!current.bodies.has(bare)) current.bodies.set(bare, compiled)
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
    current = registryAt(previousEnd)
    if (!raw && tag.start > previousEnd) mustaches(html.slice(previousEnd, tag.start))
    current = registryAt(tag.start)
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
    if (typeof scope === 'string') (cloned ? cloneOwners : eagerOwners).add(scope)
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
    current = registryAt(previousEnd)
    mustaches(html.slice(previousEnd))
  }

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
  if (strict || page.bodies.size || page.setups.size)
    insertions.push({ pos: at, text: emitCspRegistry(page, minify, false, strict) })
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

function emitCspRegistry({ bodies, globals, setups }: ReturnType<typeof cspRegistry>, minify: boolean, fragment = false, strict = true): string {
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
  // The router must preserve these bytes: wrapping or appending completion
  // markers changes their CSP hash. Registry ordering also applies to fragments.
  let source = code
  if (minify) {
    cspRegistryMinifier ??= new Bun.Transpiler({ loader: 'js', minify: { whitespace: true, identifiers: true, syntax: true } } as ConstructorParameters<typeof Bun.Transpiler>[0])
    source = cspRegistryMinifier.transformSync(code)
  }
  const scope = fragment ? ' data-stx-scoped data-stx-run="always"' : ''
  return `<script data-stx-csp data-stx-modules data-stx-csp-script${scope}>${escapeScriptBody(source)}</script>`
}

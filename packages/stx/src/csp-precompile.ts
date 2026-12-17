import { parse, type Node } from 'acorn'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { createHash } from 'node:crypto'
import { parseAttributes, decodeAttributeEntities } from './component-processing'
import { compileCspExpressionParts, emitCspGlobalAccessors } from './csp-expression'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { splitByPipe } from './parser'
import { escapeScriptBody } from './script-emit'
import { staticFragmentRanges } from './static-fragments'

const STRUCTURAL_ATTRIBUTE = /^(?:@|:|x-)(?:for|if|else-if|else)$/
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

function cspRegistry() {
  return { bodies: new Map<string, string>(), globals: new Map<string, boolean>(), setups: new Map<string, string>() }
}

/** Compile the finished author template, never data later written by a binding. */
export function precompileCspBindings(html: string, minify = false, emitIslandChunks = false, deferFragments: boolean | 'named' = false, strict = true): string {
  for (const script of scanHtmlScriptElements(html).reverse()) {
    if (parseAttributes(script.attrs, { html: true }).some(attr => attr.name === 'data-stx-csp')) html = html.slice(0, script.start) + html.slice(script.end)
  }
  const page = cspRegistry()
  const fragments = emitIslandChunks || deferFragments ? staticFragmentRanges(html) : []
  const deferred = fragments.filter(fragment => deferFragments === true || (deferFragments === 'named' && fragment.key))
  const registries = deferred.map(cspRegistry)
  const registryAt = (position: number) => {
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
    let compiled: ReturnType<typeof compileCspExpressionParts>
    try {
      compiled = compileCspExpressionParts(body)
    }
    catch (error) {
      if (strict) throw error
      return ''
    }
    for (const [name, writes] of compiled.globals) globals.set(name, (globals.get(name) ?? false) || writes)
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
    // Comments split DOM text nodes. In particular {<!--stx-literal-->{ is an
    // escaped literal, not a binding formed by deleting the comment.
    for (const segment of text.split(/<!--[\s\S]*?-->/g)) {
      for (const match of decodeHTML(segment).matchAll(/\{\{\s*([\s\S]+?)\s*\}\}/g)) read(match[1])
    }
  }
  let previousEnd = 0
  let raw = false
  for (const tag of scanHtmlTags(html)) {
    current = registryAt(previousEnd)
    if (!raw) mustaches(html.slice(previousEnd, tag.start))
    current = registryAt(tag.start)
    previousEnd = tag.end
    const name = tag.name.toLowerCase()
    raw = !tag.closing && (name === 'script' || name === 'style')
    if (tag.closing) {
      const open = ancestors.findLastIndex(ancestor => ancestor.name === name)
      if (open >= 0) ancestors.length = open
      continue
    }
    const attrs = parseAttributes(tag.attributes, { html: true })
    const cloned = name === 'template' || ancestors.at(-1)?.cloned === true
      || attrs.some(attr => STRUCTURAL_ATTRIBUTE.test(attr.name))
    const scope = attrs.find(attr => attr.name === 'data-stx-scope')?.value
    if (typeof scope === 'string') (cloned ? cloneOwners : eagerOwners).add(scope)
    if (!tag.selfClosing && !VOID_TAGS.has(name)) ancestors.push({ name, cloned })
    for (const attr of attrs) {
      const value = decodeHTMLAttribute(typeof attr.value === 'string' ? attr.value : '')
      const name = attr.name
      const base = name.split('.')[0]
      if ([':for', '@for', 'x-for'].includes(base)) {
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
      else if (['x-data', 'data-stx-xdata'].includes(name)) add('return (' + value + ')')
      else if (['x-init', 'data-stx-xinit', 'x-destroy', 'data-stx-xdestroy'].includes(name)) add('reactive:' + value, value + ';')
      else if (name === 'data-stx-memo') read(value)
      else if (name === 'data-stx-slot-scope') {
        const slot = JSON.parse(value)
        add('const ' + slot.binding + ' = __stx_slot_value; return {' + slot.names.join(',') + '};')
      }
      else if (/^(?:@|:|x-)/.test(name) && !/^(?:::|@@)|^(?:x-ref|x-cloak|x-else|:else|@else|x-transition|x-tooltip)(?:[.:]|$)/.test(name)) {
        if (/^(?:@|x-on:)/.test(name) && !/^@(?:if|else-if|show|class|style|text|html|model|bind|key|memo)(?:[.:]|$)/.test(name)) handler(value)
        else {
          read(value)
          // evalAttrExpr and the row planner also apply the legacy STX entity
          // decoder after DOM parsing. Other binding paths use the DOM value.
          const legacyValue = decodeAttributeEntities(value)
          if (legacyValue !== value) read(legacyValue)
          if (/^(?:x-|:|@)model(?:\.|$)/.test(name)) add('model:' + value, value + ' = __v__')
        }
      }
    }
  }
  if (!raw) {
    current = registryAt(previousEnd)
    mustaches(html.slice(previousEnd))
  }

  // The x-data bridge and non-reactive event emitter have already lowered
  // their author strings into literal call arguments. Read those structurally,
  // rather than trying to recover JS with a regex after minification.
  for (const script of scanHtmlScriptElements(html)) {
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
      const key = createHash('sha256').update(text).digest('hex')
      current.setups.set(key, `function(){\n${text}\n}`)
      setupKeys.set(script.start, key)
    }
    let ast: Node
    try {
      ast = parse(text, { ecmaVersion: 'latest', sourceType: type === 'module' ? 'module' : 'script' })
    }
    catch (error) {
      if (strict) throw error
      continue
    }
    const visit = (node: Node): void => {
      if (node.type === 'CallExpression') {
        const call = node as Node & { callee: { name?: string, property?: { name?: string } }, arguments: Array<{ value?: unknown }> }
        const literal = (index: number): string | null => typeof call.arguments[index]?.value === 'string' ? call.arguments[index].value as string : null
        if (call.callee.name === '__stx_runHandler' && literal(0) != null) add('event:' + decodeAttributeEntities(literal(0)!), decodeAttributeEntities(literal(0)!))
        if (call.callee.property?.name === '__stx_execute' && literal(0) != null) add('reactive:' + literal(0), literal(0) + ';')
        if (call.callee.property?.name === 'initScope' && literal(1) != null) {
          add('return (' + literal(1) + ')')
          if (literal(4)) add('reactive:' + literal(4), literal(4) + ';')
        }
      }
      for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          if (child && typeof child === 'object' && typeof child.type === 'string') visit(child)
        }
      }
    }
    visit(ast)
  }

  let output = html
  for (const entry of scanHtmlScriptElements(html).reverse()) {
    const open = output.slice(entry.start, entry.bodyStart)
    if (/\bsrc\s*=/i.test(open)) continue
    const openAttrs = parseAttributes(entry.attrs, { html: true })
    const rawType = openAttrs.find(attr => attr.name.toLowerCase() === 'type')?.value
    const scriptType = typeof rawType === 'string' ? rawType.split(';', 1)[0]!.trim().toLowerCase() : ''
    if (scriptType && !['module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript', 'importmap', 'speculationrules', 'stx/island'].includes(scriptType))
      continue
    const key = setupKeys.get(entry.start)
    let attributes = ''
    if (!/\bdata-stx-csp-script\b/.test(open)) attributes += ' data-stx-csp-script'
    if (key && !/\bdata-stx-csp-setup\b/.test(open)) attributes += ` data-stx-csp-setup="${key}"`
    if (attributes)
      output = output.slice(0, entry.start) + open.replace(/^<script\b/i, tag => tag + attributes) + output.slice(entry.bodyStart)
  }
  const firstScript = scanHtmlScriptElements(output)[0]
  const head = /<head\b[^>]*>/i.exec(output)
  const updated = registries.length ? staticFragmentRanges(output) : []
  const owningFragment = firstScript && updated.find(fragment => firstScript.start >= fragment.openEnd && firstScript.start < fragment.closeStart)
  const at = owningFragment?.openStart ?? firstScript?.start ?? (head ? head.index + head[0].length : 0)
  const updatedDeferred = updated.filter(fragment => deferFragments === true || (deferFragments === 'named' && fragment.key))
  for (let index = updatedDeferred.length - 1; index >= 0; index--) {
    const registry = registries[index]!
    if (!registry.bodies.size && !registry.setups.size) continue
    const position = updatedDeferred[index]!.openEnd
    output = output.slice(0, position) + emitCspRegistry(registry, minify, true, strict) + output.slice(position)
  }
  if (!strict && !page.bodies.size && !page.setups.size) return output
  return output.slice(0, at) + emitCspRegistry(page, minify, false, strict) + output.slice(at)
}

function emitCspRegistry({ bodies, globals, setups }: ReturnType<typeof cspRegistry>, minify: boolean, fragment = false, strict = true): string {
  let registry = '__stxCspRegistry__'
  let sharedGlobals = '__stxCspGlobals__'
  const accessors = emitCspGlobalAccessors(globals)
  const definitions = [...bodies.values(), ...setups.values(), accessors].join('\n')
  while (definitions.includes(registry)) registry += '_'
  while (definitions.includes(sharedGlobals)) sharedGlobals += '_'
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
  const source = minify
    ? new Bun.Transpiler({ loader: 'js', minify: { whitespace: true, identifiers: true, syntax: true } } as ConstructorParameters<typeof Bun.Transpiler>[0]).transformSync(code)
    : code
  const scope = fragment ? ' data-stx-scoped data-stx-run="always"' : ''
  return `<script data-stx-csp data-stx-modules data-stx-csp-script${scope}>${escapeScriptBody(source)}</script>`
}

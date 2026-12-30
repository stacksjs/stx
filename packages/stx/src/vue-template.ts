/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Vue Template Directive Transformer
 *
 * Pre-processing transform that converts Vue template syntax into existing stx directives.
 * This runs early in the processing pipeline, before any directive processing,
 * allowing users to write Vue-style templates that leverage stx's existing infrastructure.
 *
 * Supported Vue directives:
 * - v-if, v-else-if, v-else → @if/@elseif/@else/@endif
 * - v-for → @foreach/@endforeach
 * - v-show → @show attribute
 * - v-model → @model (native) or :modelValue + @update:modelValue (components)
 * - v-bind: / : → @bind: attribute
 * - v-on: / @ (in Vue context) → @ event directives
 * - v-html → {!! expr !!}
 * - v-text → {{ expr }}
 * - v-pre → data-stx-skip
 * - v-once → @once/@endonce wrapper
 * - v-cloak → preserved, removed by runtime
 * - v-memo → data-stx-memo attribute
 *
 * @module vue-template
 */

import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { contentKey, renderMemo } from './render-memo'
import { isRuntimeOwnedColonAttr } from './runtime-globals'
import { scriptAttributes, scriptContainsCode } from './script-attributes'
import { stripCommentsAndLiterals } from './strip-literals'

const vueSetupApis = new Set([
  'computed', 'customRef', 'defineEmits', 'defineExpose', 'defineProps', 'defineSlots',
  'effectScope', 'getCurrentInstance', 'getCurrentScope', 'hasInjectionContext',
  'inject', 'isProxy', 'isReactive', 'isReadonly', 'isRef', 'isShallow', 'markRaw',
  'mergeProps', 'nextTick', 'normalizeClass', 'normalizeStyle', 'onBeforeMount',
  'onBeforeUnmount', 'onBeforeUpdate', 'onErrorCaptured', 'onMounted', 'onScopeDispose',
  'onUnmounted', 'onUpdated', 'onWatcherCleanup', 'provide', 'proxyRefs', 'reactive',
  'readonly', 'ref', 'shallowReactive', 'shallowReadonly', 'shallowRef', 'toRaw',
  'toRef', 'toRefs', 'toValue', 'triggerRef', 'unref', 'useAttrs', 'useModel',
  'useSlots', 'watch', 'watchEffect', 'watchPostEffect', 'watchSyncEffect', 'withDefaults',
])

/** Resolve supported named Vue imports in .stx setup blocks through the STX client runtime. */
export function normalizeVueSetupScripts(template: string, filePath: string): string {
  if (!filePath.endsWith('.stx') || !template.includes('vue') || !template.includes('setup')) return template

  const declaration = /^([ \t]*import\s*\{)([^}]*)(\}\s*from\s*)(['"])vue\4/gm
  const specifier = /^([A-Za-z_$][\w$]*)(?:\s+as\s+[A-Za-z_$][\w$]*)?$/
  const parts: string[] = []
  let cursor = 0
  for (const block of scanHtmlScriptElements(template)) {
    const attrs = scriptAttributes(block.attrs)
    if (!attrs.has('setup') || attrs.has('server') || attrs.has('src') || !scriptContainsCode(attrs)) continue
    const source = template.slice(block.bodyStart, block.bodyEnd)
    if (!source.includes('vue')) continue
    const tokens = stripCommentsAndLiterals(source)
    const result = source.replace(declaration, (statement, start: string, imports: string, from: string, quote: string, offset: number) => {
      if (tokens.slice(offset, offset + start.length).trimStart().slice(0, 6) !== 'import') return statement
      const supported = imports.split(',').filter(name => name.trim()).every((name) => {
        const exported = specifier.exec(name.trim())?.[1]
        return exported !== undefined && vueSetupApis.has(exported)
      })
      return supported ? start + imports + from + quote + 'stx' + quote : statement
    })
    if (result === source) continue
    parts.push(template.slice(cursor, block.bodyStart), result)
    cursor = block.bodyEnd
  }
  return parts.length ? parts.join('') + template.slice(cursor) : template
}

// =============================================================================
// Constants
// =============================================================================

/** HTML void elements that don't have closing tags */
const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

/** Native HTML elements (used to distinguish from components for v-model) */
const NATIVE_ELEMENTS = new Set([
  'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio', 'b', 'base',
  'bdi', 'bdo', 'blockquote', 'body', 'br', 'button', 'canvas', 'caption',
  'cite', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del',
  'details', 'dfn', 'dialog', 'div', 'dl', 'dt', 'em', 'embed', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5',
  'h6', 'head', 'header', 'hgroup', 'hr', 'html', 'i', 'iframe', 'img',
  'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map',
  'mark', 'menu', 'meta', 'meter', 'nav', 'noscript', 'object', 'ol',
  'optgroup', 'option', 'output', 'p', 'param', 'picture', 'pre', 'progress',
  'q', 'rp', 'rt', 'ruby', 's', 'samp', 'script', 'search', 'section',
  'select', 'slot', 'small', 'source', 'span', 'strong', 'style', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot',
  'th', 'thead', 'time', 'title', 'tr', 'track', 'u', 'ul', 'var', 'video', 'wbr',
])

// =============================================================================
// Tag Parsing Utilities
// =============================================================================

interface ParsedTag {
  /** Full match string */
  full: string
  /** Tag name */
  tag: string
  /** Raw attributes string */
  attrs: string
  /** Whether self-closing */
  selfClosing: boolean
  /** Start index in source */
  start: number
  /** End index in source (exclusive) */
  end: number
}

/**
 * Find the next HTML opening tag starting from a given position.
 * Returns the parsed tag info or null if none found.
 */
function findNextOpenTag(html: string, startFrom: number): ParsedTag | null {
  // The attribute pattern handles > inside quoted strings: [^>"'] or "..." or '...'
  const tagRegex = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)(\s*\/?)>/g
  tagRegex.lastIndex = startFrom

  const match = tagRegex.exec(html)
  if (!match)
    return null

  const selfClosing = /\/\s*>$/.test(match[0])
    || (match[1] === match[1].toLowerCase() && VOID_ELEMENTS.has(match[1]))
  const attrs = selfClosing
    ? match[2].replace(/\/\s*$/, '')
    : match[2]

  return {
    full: match[0],
    tag: match[1],
    attrs,
    selfClosing,
    start: match.index,
    end: match.index + match[0].length,
  }
}

const tagPairRegexCache = new Map<string, { openPattern: RegExp, closePattern: RegExp }>()

interface DirectiveRegexSet {
  hasRe: RegExp
  dblRe: RegExp
  sglRe: RegExp
  rmDblRe: RegExp
  rmSglRe: RegExp
  rmBareRe: RegExp
}
const vueDirectiveRegexCache = new Map<string, DirectiveRegexSet>()

// eslint-disable-next-line no-control-regex
const V_IF_TRIVIA_RE = /(?:\s|<!--[\s\S]*?-->|\x00STX_HTML_COMMENT_\d+\x00)*/y

function getDirectiveRegexSet(directive: string): DirectiveRegexSet {
  let set = vueDirectiveRegexCache.get(directive)
  if (!set) {
    const escaped = directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    set = {
      hasRe: new RegExp(`(?:^|\\s)${escaped}(?:=|\\s|$|>|/)`),
      dblRe: new RegExp(`${escaped}="([^"]*)"`, 's'),
      sglRe: new RegExp(`${escaped}='([^']*)'`, 's'),
      rmDblRe: new RegExp(`\\s*${escaped}="[^"]*"`, 'g'),
      rmSglRe: new RegExp(`\\s*${escaped}='[^']*'`, 'g'),
      rmBareRe: new RegExp(`\\s*${escaped}(?=\\s|$|>|/)`, 'g'),
    }
    vueDirectiveRegexCache.set(directive, set)
  }
  return set
}

/**
 * Find the closing tag that matches an opening tag, handling nesting.
 * Returns the end index (after the closing tag) or -1 if not found.
 */
function findClosingTag(html: string, tagName: string, afterOpenTag: number): number {
  let depth = 1
  let pos = afterOpenTag
  const key = tagName.toLowerCase()
  let pair = tagPairRegexCache.get(key)
  if (!pair) {
    if (tagPairRegexCache.size >= 256) {
      const oldest = tagPairRegexCache.keys().next().value
      if (oldest !== undefined) tagPairRegexCache.delete(oldest)
    }
    pair = {
      openPattern: new RegExp(`<${key}(?:\\s(?:[^>"']|"[^"]*"|'[^']*')*)?>`, 'gi'),
      closePattern: new RegExp(`</${key}\\s*>`, 'gi'),
    }
    tagPairRegexCache.set(key, pair)
  }
  const { openPattern, closePattern } = pair

  while (depth > 0 && pos < html.length) {
    openPattern.lastIndex = pos
    closePattern.lastIndex = pos

    const nextOpen = openPattern.exec(html)
    const nextClose = closePattern.exec(html)

    if (!nextClose)
      return -1

    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++
      pos = nextOpen.index + nextOpen[0].length
    }
    else {
      depth--
      if (depth === 0) {
        return nextClose.index + nextClose[0].length
      }
      pos = nextClose.index + nextClose[0].length
    }
  }

  return -1
}

/**
 * Get the full outer HTML of an element (opening tag through closing tag).
 */
function getElementRange(html: string, parsed: ParsedTag): { outerStart: number, outerEnd: number, innerHTML: string } {
  if (parsed.selfClosing) {
    return {
      outerStart: parsed.start,
      outerEnd: parsed.end,
      innerHTML: '',
    }
  }

  const closeEnd = findClosingTag(html, parsed.tag, parsed.end)
  if (closeEnd === -1) {
    // Treat as self-closing if no closing tag found
    return {
      outerStart: parsed.start,
      outerEnd: parsed.end,
      innerHTML: '',
    }
  }

  return {
    outerStart: parsed.start,
    outerEnd: closeEnd,
    innerHTML: html.slice(parsed.end, closeEnd - `</${parsed.tag}>`.length),
  }
}

// =============================================================================
// Attribute Parsing
// =============================================================================

/**
 * Check if an attribute string contains a specific Vue directive.
 */
function hasVueDirective(attrs: string, directive: string): boolean {
  if (!attrs.includes(directive))
    return false
  return getDirectiveRegexSet(directive).hasRe.test(attrs)
    || attrs.includes(` ${directive}=`)
    || attrs.includes(` ${directive} `)
    || attrs.trimEnd().endsWith(` ${directive}`)
}

/**
 * Extract the value of a Vue directive from an attribute string.
 * Returns the value or null if not found.
 */
function extractDirectiveValue(attrs: string, directive: string): string | null {
  if (!attrs.includes(directive))
    return null
  const { dblRe, sglRe } = getDirectiveRegexSet(directive)
  const match = dblRe.exec(attrs) || sglRe.exec(attrs)
  return match ? match[1] : null
}

/**
 * Remove a Vue directive from an attribute string.
 */
function removeDirective(attrs: string, directive: string): string {
  if (!attrs.includes(directive))
    return attrs
  const { rmDblRe, rmSglRe, rmBareRe } = getDirectiveRegexSet(directive)
  return attrs
    .replace(rmDblRe, '')
    .replace(rmSglRe, '')
    .replace(rmBareRe, '')
}

/**
 * Replace the attributes portion of a tag in the source HTML.
 */
function replaceTagAttrs(html: string, parsed: ParsedTag, newAttrs: string): string {
  const cleaned = newAttrs.trimEnd()
  const selfClose = parsed.selfClosing ? ' /' : ''
  const newTag = `<${parsed.tag}${cleaned}${selfClose}>`
  return html.slice(0, parsed.start) + newTag + html.slice(parsed.end)
}

// =============================================================================
// Core Transformers
// =============================================================================

/**
 * Check if template contains any Vue-style directives.
 * Quick check to avoid unnecessary processing.
 */
export function hasVueTemplateSyntax(template: string): boolean {
  if (template.includes('v-') && /\bv-(?:if|else-if|else|for|show|model|html|text|pre|once|cloak|memo|bind|on|slot)\b/.test(template))
    return true
  return hasSameNameBinding(template)
}

const sameNameBinding = /\s(?:v-bind)?:[a-zA-Z_][\w-]*(?=[\s/>])(?!\s*=)/

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13)
}

/**
 * Single-pass `indexOf(':')` equivalent of `sameNameBinding.test(text)` that
 * rejects CSS `prop: val`, URLs (`https://`), and utility prefixes (`hover:`)
 * in one integer check without regex backtracking (#1945).
 */
function hasSameNameBinding(text: string): boolean {
  const len = text.length
  let idx = text.indexOf(':')
  while (idx !== -1) {
    if (idx > 0 && idx + 1 < len) {
      const first = text.charCodeAt(idx + 1)
      if ((first >= 65 && first <= 90) || (first >= 97 && first <= 122) || first === 95) {
        const before = text.charCodeAt(idx - 1)
        let prefixOk = isAsciiWhitespace(before)
        if (!prefixOk && before >= 160)
          return sameNameBinding.test(text)
        if (!prefixOk && idx >= 7 && before === 100 && text.startsWith('v-bind', idx - 6)) {
          const pre = text.charCodeAt(idx - 7)
          if (isAsciiWhitespace(pre))
            prefixOk = true
          else if (pre >= 160)
            return sameNameBinding.test(text)
        }
        if (prefixOk) {
          let p = idx + 2
          while (p < len) {
            const c = text.charCodeAt(p)
            if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 45)
              p++
            else
              break
          }
          if (p < len) {
            const delim = text.charCodeAt(p)
            if (delim === 47 || delim === 62) // '/' or '>'
              return true
            if (isAsciiWhitespace(delim)) {
              let q = p + 1
              while (q < len && isAsciiWhitespace(text.charCodeAt(q)))
                q++
              if (q >= len)
                return true
              const next = text.charCodeAt(q)
              if (next >= 160)
                return sameNameBinding.test(text)
              if (next !== 61) // not '='
                return true
            }
            else if (delim >= 160) {
              return sameNameBinding.test(text)
            }
          }
        }
      }
    }
    idx = text.indexOf(':', idx + 1)
  }
  return false
}

/** Normalize Vue 3.4 same-name bindings into the ordinary expression form. */
function expandSameNameBindings(html: string): string {
  if (!hasSameNameBinding(html)) return html

  const attribute = /([^\s="'<>]+)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>]+))?/g
  const bindingName = /^(?:v-bind)?:([a-zA-Z_][\w-]*)$/
  const parts: string[] = []
  let cursor = 0
  for (const tag of scanHtmlTags(html, undefined, (s, start, end) => {
    const colon = s.indexOf(':', start)
    return colon !== -1 && colon < end
  })) {
    if (tag.closing || !tag.attributes.includes(':')) continue
    const attrs = tag.attributes.replace(attribute, (original, name: string, value?: string) => {
      const binding = value === undefined ? bindingName.exec(name)?.[1] : undefined
      if (!binding || isRuntimeOwnedColonAttr(binding)) return original
      const expression = binding.replace(/-([a-zA-Z0-9])/g, (_, letter: string) => letter.toUpperCase())
      return `:${binding}="${expression}"`
    })
    if (attrs === tag.attributes) continue
    const start = tag.start + tag.name.length + 1
    parts.push(html.slice(cursor, start), attrs)
    cursor = start + tag.attributes.length
  }
  return parts.length ? parts.join('') + html.slice(cursor) : html
}

/**
 * Transform v-for directives into @foreach blocks.
 *
 * Vue syntax: `<div v-for="item in items">` or `<div v-for="(item, index) in items">`
 * stx syntax: `@foreach(items as item)` or `@foreach(items as index => item)`
 */
function transformVFor(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    const vForValue = extractDirectiveValue(tag.attrs, 'v-for')
    if (vForValue === null) {
      searchFrom = tag.end
      continue
    }

    // Parse v-for expression:
    // - "item in items" / "(item) in items"
    // - "(item, index) in items" / "item, index in items"
    // - "(value, key, index) in object" / "value, key, index in object"
    // - "({ id, name }, index) in items"
    // - "n in 5" (numeric range)
    const forMatch = vForValue.match(/^\s*([\s\S]+?)\s+(?:in|of)\s+([\s\S]+?)\s*$/)
    if (!forMatch) {
      searchFrom = tag.end
      continue
    }

    let rawAlias = forMatch[1].trim()
    if (rawAlias.startsWith('(') && rawAlias.endsWith(')')) {
      rawAlias = rawAlias.slice(1, -1).trim()
    }
    let collection = forMatch[2].trim()
    // Vue numeric range: `v-for="n in 5"` iterates 1..5
    if (/^\d+$/.test(collection)) {
      collection = `Array.from({ length: ${collection} }, (_, _i) => _i + 1)`
    }

    // Split top-level comma-separated alias parts (respecting `{ ... }` / `[ ... ]` destructuring)
    const aliasParts: string[] = []
    let depth = 0
    let current = ''
    for (let i = 0; i < rawAlias.length; i++) {
      const ch = rawAlias[i]
      if (ch === '{' || ch === '[' || ch === '(') depth++
      else if (ch === '}' || ch === ']' || ch === ')') depth--
      if (ch === ',' && depth === 0) {
        aliasParts.push(current.trim())
        current = ''
      }
      else {
        current += ch
      }
    }
    if (current.trim()) aliasParts.push(current.trim())

    // Convert Vue for syntax to stx foreach syntax
    let foreachExpr: string
    if (aliasParts.length >= 2) {
      // (item, index) in items → items as index => item
      const item = aliasParts[0]
      const indexOrKey = aliasParts[1]
      foreachExpr = `${collection} as ${indexOrKey} => ${item}`
    }
    else {
      // item in items → items as item
      foreachExpr = `${collection} as ${aliasParts[0] || rawAlias}`
    }

    // Remove v-for from attributes
    const newAttrs = removeDirective(tag.attrs, 'v-for')

    // Also check for :key / v-bind:key and remove it (stx handles keys differently)
    const cleanAttrs = removeDirective(newAttrs, ':key')
      .replace(/\s*v-bind:key="[^"]*"/g, '')
      .replace(/\s*v-bind:key='[^']*'/g, '')

    // Get the element range
    const range = getElementRange(result, tag)

    // Unwrap <template v-for="..."> just like Vue (emits inner content without <template> wrapper)
    const isTemplateWrapper = tag.tag === 'template' && cleanAttrs.trim() === ''
    let bodyContent: string
    if (isTemplateWrapper) {
      bodyContent = range.innerHTML
    }
    else {
      const element = result.slice(range.outerStart, range.outerEnd)
      bodyContent = replaceTagAttrs(element, {
        ...tag,
        start: 0,
        end: tag.end - tag.start,
      }, cleanAttrs)
    }

    const foreachPrefix = `@foreach(${foreachExpr})\n`
    const replacement = `${foreachPrefix}${bodyContent}\n@endforeach`

    result = result.slice(0, range.outerStart) + replacement + result.slice(range.outerEnd)
    // Advance past the @foreach prefix so inner v-for directives are still found
    searchFrom = range.outerStart + foreachPrefix.length
  }

  return result
}

/**
 * Transform v-if/v-else-if/v-else chains into @if/@elseif/@else/@endif blocks.
 *
 * This handles consecutive sibling elements with v-if, v-else-if, v-else
 * (including `<template v-if>` wrappers, nested `v-if`, and comments between branches).
 */
function transformVIfChain(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    const vIfValue = extractDirectiveValue(tag.attrs, 'v-if')
    if (vIfValue === null) {
      searchFrom = tag.end
      continue
    }

    // Found a v-if element - collect the chain
    const chain: Array<{
      type: 'if' | 'else-if' | 'else'
      expr?: string
      outerStart: number
      outerEnd: number
      element: string
      parsedTag: ParsedTag
    }> = []

    const formatBranchElement = (branchTag: ParsedTag, range: { outerStart: number, outerEnd: number, innerHTML: string }, cleanedAttrs: string): string => {
      if (branchTag.tag === 'template' && cleanedAttrs.trim() === '') {
        return range.innerHTML
      }
      return replaceTagAttrs(result.slice(range.outerStart, range.outerEnd), {
        ...branchTag,
        start: 0,
        end: branchTag.end - branchTag.start,
      }, cleanedAttrs)
    }

    // First element (v-if)
    const ifRange = getElementRange(result, tag)
    const ifAttrs = removeDirective(tag.attrs, 'v-if')
    const ifElement = formatBranchElement(tag, ifRange, ifAttrs)

    chain.push({
      type: 'if',
      expr: vIfValue,
      outerStart: ifRange.outerStart,
      outerEnd: ifRange.outerEnd,
      element: ifElement,
      parsedTag: tag,
    })

    // Look for consecutive v-else-if and v-else siblings (skipping whitespace and HTML comments)
    let nextSearchPos = ifRange.outerEnd
    let chainContinues = true

    while (chainContinues) {
      // Skip whitespace, raw HTML comments, and stx's masked HTML comment tokens between branches
      V_IF_TRIVIA_RE.lastIndex = nextSearchPos
      const trivia = V_IF_TRIVIA_RE.exec(result)
      const triviaLength = trivia ? trivia[0].length : 0

      const nextTag = findNextOpenTag(result, nextSearchPos + triviaLength)
      if (!nextTag || nextTag.start !== nextSearchPos + triviaLength) {
        chainContinues = false
        break
      }

      const elseIfValue = extractDirectiveValue(nextTag.attrs, 'v-else-if')
      const hasElse = hasVueDirective(nextTag.attrs, 'v-else')

      if (elseIfValue !== null) {
        const elseIfRange = getElementRange(result, nextTag)
        const elseIfAttrs = removeDirective(nextTag.attrs, 'v-else-if')
        const elseIfElement = formatBranchElement(nextTag, elseIfRange, elseIfAttrs)

        chain.push({
          type: 'else-if',
          expr: elseIfValue,
          outerStart: nextSearchPos,
          outerEnd: elseIfRange.outerEnd,
          element: elseIfElement,
          parsedTag: nextTag,
        })
        nextSearchPos = elseIfRange.outerEnd
      }
      else if (hasElse) {
        const elseRange = getElementRange(result, nextTag)
        const elseAttrs = removeDirective(nextTag.attrs, 'v-else')
        const elseElement = formatBranchElement(nextTag, elseRange, elseAttrs)

        chain.push({
          type: 'else',
          outerStart: nextSearchPos,
          outerEnd: elseRange.outerEnd,
          element: elseElement,
          parsedTag: nextTag,
        })
        chainContinues = false
      }
      else {
        chainContinues = false
      }
    }

    // Build the replacement
    const parts: string[] = []
    for (const item of chain) {
      if (item.type === 'if') {
        parts.push(`@if(${item.expr})\n${item.element}`)
      }
      else if (item.type === 'else-if') {
        parts.push(`@elseif(${item.expr})\n${item.element}`)
      }
      else {
        parts.push(`@else\n${item.element}`)
      }
    }
    parts.push('@endif')

    const replacement = parts.join('\n')
    const chainStart = chain[0].outerStart
    const chainEnd = chain[chain.length - 1].outerEnd

    result = result.slice(0, chainStart) + replacement + result.slice(chainEnd)
    // Advance just past `@if(expr)\n` so nested `v-if` inside any branch is also transformed
    searchFrom = chainStart + `@if(${chain[0].expr})\n`.length
  }

  return result
}

/**
 * Transform v-show directives into @show attributes.
 */
function transformVShow(html: string): string {
  return html
    .replace(/\bv-show="([^"]*)"/g, '@show="$1"')
    .replace(/\bv-show='([^']*)'/g, "@show='$1'")
}

/**
 * Transform v-model directives.
 * - On native elements: converts to @model="expr"
 * - On components: converts to :modelValue="expr" @update:modelValue="expr = $event"
 * - Named v-model: v-model:name="expr" → :name="expr" @update:name="expr = $event"
 */
function transformVModel(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    const isNative = NATIVE_ELEMENTS.has(tag.tag)
    // Consume complete attributes, including their quoted values. A v-model
    // example inside a title attribute must not become a real binding.
    const newAttrs = tag.attrs.replace(/([^\s=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s]+))?/g, (attribute, name: string, value: string | undefined) => {
      const model = /^v-model(?::([a-zA-Z_][a-zA-Z0-9_]*))?((?:\.[a-zA-Z]+)*)$/.exec(name)
      if (!model || !value || !/^["']/.test(value))
        return attribute

      const prop = model[1] || 'modelValue'
      const suffix = model[2]
      if (isNative && !model[1])
        return `@model${suffix}=${value}`

      const quote = value[0]
      const expression = value.slice(1, -1)
      let binding = `:${prop}=${value} @update:${prop}=${quote}${expression} = $event${quote}`
      if (suffix) {
        const modifierProp = model[1] ? `${prop}Modifiers` : 'modelModifiers'
        // Component authors receive every modifier, including custom ones.
        // Coercion and event timing belong to the component model helper.
        const modifiers = suffix.slice(1).split('.').map(modifier => `${modifier}: true`).join(', ')
        binding += ` :${modifierProp}="{ ${modifiers} }"`
      }
      return binding
    })

    if (newAttrs === tag.attrs) {
      searchFrom = tag.end
      continue
    }
    const opening = replaceTagAttrs(tag.full, { ...tag, start: 0, end: tag.full.length }, newAttrs)
    result = result.slice(0, tag.start) + opening + result.slice(tag.end)
    // Visit descendants too: a model on a parent must not skip child models.
    searchFrom = tag.start + opening.length
  }

  return result
}

/**
 * Transform v-bind:attr="expr" (explicit prefix form only) into @bind:attr="expr".
 *
 * Note: The `:attr="expr"` shorthand is NOT transformed here because stx already
 * natively supports it in the component system and loop processing (processPropBindings).
 * Only the explicit `v-bind:attr` prefix form is transformed.
 */
function transformVBind(html: string): string {
  // Only transform explicit v-bind:attr="expr" / v-bind:attr='expr' → @bind:attr="..."
  return html
    .replace(/\bv-bind:([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"/g, '@bind:$1="$2"')
    .replace(/\bv-bind:([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*'([^']*)'/g, "@bind:$1='$2'")
}

/**
 * Transform v-on: and Vue @ shorthand into stx event directives.
 * Note: stx already uses @ for both directives and events, so v-on: is the main transform.
 */
function transformVOn(html: string): string {
  // v-on:event="handler" → @event="handler"
  return html
    .replace(/\bv-on:([a-zA-Z_][a-zA-Z0-9_.-]*)\s*=\s*"([^"]*)"/g, '@$1="$2"')
    .replace(/\bv-on:([a-zA-Z_][a-zA-Z0-9_.-]*)\s*=\s*'([^']*)'/g, "@$1='$2'")
}

/**
 * Transform v-html directives.
 * Replaces element content with raw expression output (including self-closing non-void elements).
 */
function transformVHtml(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    const vHtmlValue = extractDirectiveValue(tag.attrs, 'v-html')
    if (vHtmlValue === null) {
      searchFrom = tag.end
      continue
    }

    if (VOID_ELEMENTS.has(tag.tag.toLowerCase())) {
      searchFrom = tag.end
      continue
    }

    const range = getElementRange(result, tag)
    const newAttrs = removeDirective(tag.attrs, 'v-html').trimEnd()
    const newElement = `<${tag.tag}${newAttrs}>{!! ${vHtmlValue} !!}</${tag.tag}>`

    result = result.slice(0, range.outerStart) + newElement + result.slice(range.outerEnd)
    searchFrom = range.outerStart + newElement.length
  }

  return result
}

/**
 * Transform v-text directives.
 * Replaces element content with escaped expression output (including self-closing non-void elements).
 */
function transformVText(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    const vTextValue = extractDirectiveValue(tag.attrs, 'v-text')
    if (vTextValue === null) {
      searchFrom = tag.end
      continue
    }

    if (VOID_ELEMENTS.has(tag.tag.toLowerCase())) {
      searchFrom = tag.end
      continue
    }

    const range = getElementRange(result, tag)
    const newAttrs = removeDirective(tag.attrs, 'v-text').trimEnd()
    const newElement = `<${tag.tag}${newAttrs}>{{ ${vTextValue} }}</${tag.tag}>`

    result = result.slice(0, range.outerStart) + newElement + result.slice(range.outerEnd)
    searchFrom = range.outerStart + newElement.length
  }

  return result
}

/**
 * Transform v-pre directives.
 * Marks elements as skip for directive processing.
 */
function transformVPre(html: string): string {
  return html.replace(
    /(<[a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)\s+v-pre([^>]*>)/g,
    '$1$2 data-stx-skip$3',
  ).replace(
    /(<[a-zA-Z][a-zA-Z0-9-]*)\s+v-pre(\s[^>]*>|>)/g,
    '$1 data-stx-skip$2',
  )
}

/**
 * Transform v-once directives.
 * Wraps element in @once/@endonce block.
 */
function transformVOnce(html: string): string {
  let result = html
  let searchFrom = 0

  while (searchFrom < result.length) {
    const tag = findNextOpenTag(result, searchFrom)
    if (!tag)
      break

    if (!hasVueDirective(tag.attrs, 'v-once')) {
      searchFrom = tag.end
      continue
    }

    const newAttrs = removeDirective(tag.attrs, 'v-once')
    const range = getElementRange(result, tag)
    const element = result.slice(range.outerStart, range.outerEnd)
    const cleanElement = replaceTagAttrs(element, {
      ...tag,
      start: 0,
      end: tag.end - tag.start,
    }, newAttrs)

    const replacement = `@once\n${cleanElement}\n@endonce`

    result = result.slice(0, range.outerStart) + replacement + result.slice(range.outerEnd)
    searchFrom = range.outerStart + replacement.length
  }

  return result
}

/**
 * Transform v-memo directives into data-stx-memo attributes.
 */
function transformVMemo(html: string): string {
  return html
    .replace(/\bv-memo="([^"]*)"/g, 'data-stx-memo="$1"')
    .replace(/\bv-memo='([^']*)'/g, "data-stx-memo='$1'")
}

/**
 * Transform v-slot and # shorthand syntax.
 * This is already supported in stx, but ensure v-slot: prefix works.
 */
function transformVSlot(html: string): string {
  // v-slot:name="props" → #name="props" (stx already handles #name)
  return html
    .replace(/\bv-slot:([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"/g, '#$1="$2"')
    .replace(/\bv-slot:([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*'([^']*)'/g, "#$1='$2'")
    .replace(/\bv-slot:([a-zA-Z_][a-zA-Z0-9_-]*)(?=[\s>/])/g, '#$1')
    .replace(/\bv-slot\s*=\s*"([^"]*)"/g, '#default="$1"')
    .replace(/\bv-slot\s*=\s*'([^']*)'/g, "#default='$1'")
}

// =============================================================================
// Main Export
// =============================================================================

/**
 * Process Vue template syntax and convert to stx directives.
 *
 * This is designed to be called early in the processing pipeline,
 * before any stx directive processing. It transforms Vue-style syntax
 * into stx's native directive format.
 *
 * @param template - The template string potentially containing Vue directives
 * @returns The template with Vue directives converted to stx equivalents
 */
export function processVueTemplate(template: string): string {
  // Quick check - skip processing if no Vue syntax found
  if (template.length < TRANSFORM_MEMO_MIN_LENGTH)
    return hasVueTemplateSyntax(template) ? transformVueTemplate(template) : template

  // This runs before any value is written into the page, so a large view comes
  // in with the same text on every request.
  const key = contentKey(template)
  const known = transformedTemplates.get(key)
  if (known !== undefined)
    return known.text ?? template
  const text = hasVueTemplateSyntax(template) ? transformVueTemplate(template) : template
  transformedTemplates.set(key, { text: text === template ? null : text })
  return text
}

const TRANSFORM_MEMO_MIN_LENGTH = 16 * 1024

/** What large templates were transformed to; null for one that stayed as it was. */
const transformedTemplates = renderMemo<{ text: string | null }>(256, {
  maxBytes: 8 * 1024 * 1024,
  sizeOf: ({ text }) => 64 + (text?.length ?? 0) * 2,
})

function transformVueTemplate(template: string): string {
  let result = expandSameNameBindings(template)

  // Order matters:
  // 1. v-for first (wraps elements in blocks)
  // 2. v-if/v-else-if/v-else chains (wraps elements in blocks)
  // 3. Simple attribute transforms
  // 4. Content transforms (v-html, v-text)

  // The transforms move authored bindings and emit stx syntax. One discovery
  // pass selects the transforms without scanning the full page for each name.
  const directives = new Set<string>()
  for (const match of result.matchAll(/v-(?:for|if|once|bind:|on:|model|show|slot|html|text|pre|memo)/g))
    directives.add(match[0])

  // Each transform can scan the entire document. Pages that mix stx with a
  // single Vue binding only need the passes whose directives are present.
  // Structural directives
  if (directives.has('v-for'))
    result = transformVFor(result)
  if (directives.has('v-if'))
    result = transformVIfChain(result)
  if (directives.has('v-once'))
    result = transformVOnce(result)

  // Binding directives
  if (directives.has('v-bind:'))
    result = transformVBind(result)
  if (directives.has('v-on:'))
    result = transformVOn(result)
  if (directives.has('v-model'))
    result = transformVModel(result)
  if (directives.has('v-show'))
    result = transformVShow(result)
  if (directives.has('v-slot'))
    result = transformVSlot(result)

  // Content directives
  if (directives.has('v-html'))
    result = transformVHtml(result)
  if (directives.has('v-text'))
    result = transformVText(result)

  // Attribute directives
  if (directives.has('v-pre'))
    result = transformVPre(result)
  if (directives.has('v-memo'))
    result = transformVMemo(result)

  // v-cloak is left as-is — it's a CSS-based directive handled by the runtime
  // Just ensure the CSS is injected (done in signals runtime)

  return result
}

/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Signal Processing Module
 *
 * Handles detection, conversion, and setup of STX signals in templates.
 * Converts directive-style syntax (@if, @for) to attribute-style for the
 * client-side signals runtime, and wraps signal scripts in setup functions.
 *
 * @module signal-processing
 */

import type { VendorCssImport } from './client-script'
import path from 'node:path'
import type { StxOptions } from './types'
import { collectServerDataBindings, extractAndStripCssImports, injectBrowserCoreAutoImports, renderBundledCssTags, renderVendorStyleTags, serverDataBridge } from './client-script'
import { isProduction, minifiesClientCode, minifyClassicScript } from './env'
import { findIfBlocks } from './parser'
import { buildRuntimeGlobalsDestructure, templateNeedsRuntime, usesReactiveRuntime } from './runtime-globals'
import { escapeScriptBody } from './script-emit'
import { transformStoreImports } from './store-imports'
import { eraseClientExpressionTypes } from './client-expression-types'
import { shouldTranspileTypeScript, transpileTypeScript } from './utils'
import { applyRuntimeEdits, hasInjectedSignalsRuntime, injectSignalsRuntime, type RuntimeDocumentEdit } from './runtime-injection'
import { findFirstScriptTag } from './first-script-tag'
import { evictOldest, getRenderScriptTagCache, matchScriptElement, matchStyleElement, scanAtElementPosition, scanHtmlScriptElements, scanHtmlTags, tagsHolding } from './html-masking'
import { importOnce } from './lazy-module'
import { findBodyOpenTag } from './find-body-tag'
import { bracketDepths, stripCommentsAndLiterals } from './strip-literals'
import { isMemberDot } from './member-dot'
import { extractExports, scopeObject, withBridgedNames } from './client-scope-bindings'
import { requiresAsyncBody } from './module-syntax'
import { namesFormat, persistedMemo } from './persisted-memo'
import { contentKey, renderMemo } from './render-memo'
import { scriptAttributes, scriptContainsCode } from './script-attributes'
export { extractExports } from './client-scope-bindings'

// Counter for unique signal setup function names (avoids Date.now() collisions)
let signalSetupCounter = 0

// Module-level regex constants for patterns used in non-nested
// iteration contexts. The `g` flag makes them stateful (lastIndex), so
// they're only safe to hoist when each function reads through them
// linearly without sharing the iterator across nested loops. Patterns
// used in nested-loop contexts (e.g. inner @endif scan inside outer @if
// scan in convertSignalDirectivesToAttributes) intentionally stay local
// because two iterators on the same regex object would trample each
// other's lastIndex.
//
// The non-`g` SINGLE_ELEMENT_RE is fully safe to hoist.
/**
 * The attribute run of an opening tag: quoted strings, or any character that
 * isn't a quote or `>`.
 *
 * A bare `[^>]*` truncates at the first `>` even when it sits INSIDE a quoted
 * attribute value, so `<button @click="flag.update(v => !v)">` was parsed as
 * ending at the arrow's `>`. Anything injected into that tag then landed in the
 * middle of the handler — `<button @click="flag.update(v = data-stx="…">` — and
 * the handler died silently, with no console output and no parse error (#1771).
 *
 * Consuming quoted spans as a unit keeps `>` inside an attribute value from
 * closing the tag, matching how a browser tokenizes it.
 */
const TAG_ATTR_RUN = `(?:"[^"]*"|'[^']*'|[^>"'])*`

const SINGLE_ELEMENT_RE = /^<([a-zA-Z][a-zA-Z0-9-]*)\b((?:\s+[^=\s>]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?)*\s*)>([\s\S]*)<\/\1>$/s

/**
 * Scan a template for `<script>` tags in browser order: each opening tag is
 * closed by the **first** subsequent `</script>` (case-insensitive), and the
 * scanner then continues from after that close tag. This matches how HTML
 * parsers tokenize `<script>` as a RAWTEXT element — they don't re-scan the
 * body for more `<script` openings.
 *
 * A plain regex like `/<script[^>]*>([\s\S]*?)<\/script>/g` doesn't give you
 * this property: if a script body contains the literal text `<script client>`
 * (e.g. inside a JS comment), the regex matches it as a fresh script tag,
 * which breaks downstream TypeScript transpilation and directive parsing.
 *
 * `skipAttrs` lets callers drop tags whose attribute string contains certain
 * patterns (e.g. `server`, `src=`, `data-stx-scoped`).
 */
export interface ScannedScriptTag {
  readonly fullMatch: string
  readonly attrs: string
  readonly body: string
  readonly bodyStart: number
  readonly start: number
  readonly end: number
}

/**
 * Scans for the few large documents a render walks more than once.
 *
 * One render of the #1945 fixture scans the SAME document three times: twice at
 * full size from `processOtherDirectives` (the server-script sweep and the
 * client-script sweep) and once from `processScriptSetup`. Each walk sliced out
 * every script tag and then sliced each body out of that — 481KB of token text
 * per render to answer the same question three times.
 *
 * Keyed on the document itself, like the stash cache: a hash collision here
 * would hand one page's script bodies to another, and the key has to be
 * retained to compare against anyway. Small inputs are not cached — they are
 * cheap to redo, and caching them would make the retention unbounded.
 */
const SCRIPT_SCAN_CACHE_MIN_BYTES = 65536
const SCRIPT_SCAN_CACHE_MAX_ENTRIES = 4
const scriptScanCache = new Map<string, readonly ScannedScriptTag[]>()

/**
 * Drop cached script scans.
 *
 * Nothing in the framework calls this, and nothing needs to. Entries are keyed
 * on the input document itself, so an edited template is a different key and
 * can never be answered with a stale result -- there is no invalidation to
 * perform. It exists for callers that want a cold cache, such as tests.
 */
export function clearScriptScanCache(): void {
  scriptScanCache.clear()
  getRenderScriptTagCache()?.clear()
}

function scanScriptTagsUncached(html: string): ScannedScriptTag[] {
  return scanHtmlScriptElements(html).map(({ start, end, bodyStart, bodyEnd, attrs }) => {
    // Attribute-only sweeps and filters do not need to materialize script text.
    let fullMatch: string | undefined
    let body: string | undefined
    return Object.freeze({
      get fullMatch() { return fullMatch ??= html.slice(start, end) },
      attrs,
      get body() { return body ??= html.slice(bodyStart, bodyEnd) },
      bodyStart,
      start,
      end,
    })
  })
}

export function scanScriptTags(
  html: string,
  opts: { skipAttrs?: RegExp } = {},
): ScannedScriptTag[] {
  // `skipAttrs` filters what the walk already found, so it is applied after the
  // memo rather than being part of its key — three callers with three different
  // filters still share one walk.
  //
  // Inside a render (`withHtmlMaskMemos`), store full-document script scans on
  // the request-local memo so old 100 KB–4 MB documents are never pinned in
  // module state across requests (#1945). Outside a render (direct callers /
  // tests), fall back to the bounded module cache.
  const cacheable = html.length >= SCRIPT_SCAN_CACHE_MIN_BYTES
  const cache = cacheable
    ? (getRenderScriptTagCache() as Map<string, readonly ScannedScriptTag[]> | undefined) ?? scriptScanCache
    : undefined
  let all = cache ? cache.get(html) : undefined
  if (all === undefined) {
    all = scanScriptTagsUncached(html)
    if (cache) {
      evictOldest(cache, SCRIPT_SCAN_CACHE_MAX_ENTRIES)
      cache.set(html, all)
    }
  }

  const skip = opts.skipAttrs
  if (!skip)
    return all.slice()

  const out: ScannedScriptTag[] = []
  for (const tag of all) {
    skip.lastIndex = 0
    if (!skip.test(tag.attrs))
      out.push(tag)
  }
  return out
}

/**
 * Parsed form of a loop expression (`@for` / `@foreach` argument).
 *
 * `style: 'as'` — "iterable as item" / "iterable as idx => item" / "iterable as (item, idx)"
 * `style: 'in'` — "item in iterable" / "(item, idx) in iterable" / "item of iterable"
 * `style: 'unknown'` — fell through all parsers; iterable is `null`
 */
export interface ParsedLoopExpression {
  style: 'as' | 'in' | 'unknown'
  iterable: string | null
  itemVar: string | null
  indexVar: string | null
}

/**
 * Parse a loop argument — accepts every syntax stx supports at runtime.
 *
 * ```
 * parseLoopExpression('items as item')                → { style:'as', iterable:'items',     itemVar:'item', indexVar:null }
 * parseLoopExpression('items as idx => item')         → { style:'as', iterable:'items',     itemVar:'item', indexVar:'idx' }
 * parseLoopExpression('items as item, idx')           → { style:'as', iterable:'items',     itemVar:'item', indexVar:'idx' }
 * parseLoopExpression('items as (item, idx)')         → { style:'as', iterable:'items',     itemVar:'item', indexVar:'idx' }
 * parseLoopExpression('obj.list as item')             → { style:'as', iterable:'obj.list',  itemVar:'item', indexVar:null }
 * parseLoopExpression('item in items')                → { style:'in', iterable:'items',     itemVar:'item', indexVar:null }
 * parseLoopExpression('(item, idx) in items')         → { style:'in', iterable:'items',     itemVar:'item', indexVar:'idx' }
 * parseLoopExpression('item of items')                → { style:'in', iterable:'items',     itemVar:'item', indexVar:null }
 * ```
 */
export function parseLoopExpression(expr: string): ParsedLoopExpression {
  const trimmed = expr.trim()

  // Blade-style: <iterable> as <item-spec>
  // The item-spec is parsed permissively (anything goes) — we split it afterwards.
  const asMatch = trimmed.match(/^([\s\S]+?)\s+as\s+(.+)$/)
  if (asMatch) {
    const iterable = asMatch[1].trim()
    const spec = asMatch[2].trim()
    const { itemVar, indexVar } = parseItemSpec(spec)
    if (itemVar) {
      return { style: 'as', iterable, itemVar, indexVar }
    }
  }

  // JS-style: <item-spec> in <iterable> | <item-spec> of <iterable>
  const inMatch = trimmed.match(/^(\([^)]+\)|\w+(?:\s*,\s*\w+)?)\s+(?:in|of)\s+([\s\S]+)$/)
  if (inMatch) {
    const spec = inMatch[1].trim()
    const iterable = inMatch[2].trim()
    const { itemVar, indexVar } = parseItemSpec(spec)
    if (itemVar) {
      return { style: 'in', iterable, itemVar, indexVar }
    }
  }

  return { style: 'unknown', iterable: null, itemVar: null, indexVar: null }
}

/**
 * Parse the item portion of a loop expression (everything after `as` or before `in`).
 * Supports:
 *   - `item`               → { itemVar: 'item', indexVar: null }
 *   - `idx => item`        → { itemVar: 'item', indexVar: 'idx' }
 *   - `item, idx`          → { itemVar: 'item', indexVar: 'idx' }
 *   - `(item, idx)`        → { itemVar: 'item', indexVar: 'idx' }
 */
function parseItemSpec(spec: string): { itemVar: string | null, indexVar: string | null } {
  const trimmed = spec.trim()

  // `idx => item` — Blade-style "key => value"
  const arrow = trimmed.match(/^(\w+)\s*=>\s*(\w+)$/)
  if (arrow) return { itemVar: arrow[2], indexVar: arrow[1] }

  // `(item, idx)` — parenthesized
  const paren = trimmed.match(/^\(\s*(\w+)(?:\s*,\s*(\w+))?\s*\)$/)
  if (paren) return { itemVar: paren[1], indexVar: paren[2] || null }

  // `item, idx` — JS destructure-ish
  const pair = trimmed.match(/^(\w+)\s*,\s*(\w+)$/)
  if (pair) return { itemVar: pair[1], indexVar: pair[2] }

  // `item` — just a name
  const single = trimmed.match(/^(\w+)$/)
  if (single) return { itemVar: single[1], indexVar: null }

  return { itemVar: null, indexVar: null }
}

/**
 * Check if template uses STX signals syntax.
 *
 * STX directives work seamlessly on both server and client:
 * - `@if`, `@else` - Conditional rendering
 * - `@for` - List iteration
 * - `@show` - Toggle visibility (keeps element in DOM)
 * - `@model` - Two-way binding
 * - `@bind:attr` - Dynamic attribute binding
 * - `@class`, `@style` - Dynamic class/style binding
 * - `@click`, `@submit` - Event handling
 * - Scripts containing `state(`, `derived(`, `effect(` - Signal APIs
 *
 * Server-side directives are processed at build time.
 * Remaining directives with reactive values are handled by the client runtime.
 */
export function hasSignalsSyntax(template: string, filePath?: string): boolean {
  // Delegates. The patterns and the reactive-globals check moved to
  // runtime-globals.ts so that this decision, the auto-mount test in
  // client-script.ts, and the event-stripping gate in events.ts are one
  // function rather than three lists that drift (#1819, #1820, #1824).
  //
  // `filePath` lets the delegate follow a script's imports, for the page whose
  // signals are declared in a module rather than inline (stacksjs/stacks#2394).
  return templateNeedsRuntime(template, filePath)
}

/**
 * Scan content (the inside of an @if/@endif block) for a top-level @else or
 * @elseif. Nested @if ... @endif blocks are skipped so their inner @else
 * doesn't count as a branch for the outer block.
 */
function hasTopLevelElseBranch(content: string): boolean {
  const tokenRegex = /@(if\s*\(|endif|elseif\s*\(|else\b)/g
  let depth = 0
  let m: RegExpExecArray | null
  while ((m = tokenRegex.exec(content)) !== null) {
    const tok = m[1]
    if (tok.startsWith('if')) depth++
    else if (tok === 'endif') depth--
    else if (depth === 0) return true // @else or @elseif at top level
  }
  return false
}

// Only the declarations depend on the script body. Nearby markup and inherited
// component bindings can change on every render.
const signalDeclarations = persistedMemo('signal-declarations', 64, namesFormat, {
  maxBytes: 1024 * 1024,
  sizeOf: names => names.reduce((bytes, name) => bytes + 32 + 2 * name.length, 32),
})

/**
 * Collect the names of signals declared locally in a template's client `<script>`
 * blocks — `const open = state(false)`, `let count = derived(...)`, etc. Used to
 * decide whether an `@if`/`@elseif`/`@else` chain is driven by client signals (so
 * it should become a reactive attribute chain) or by server/loop data (so it must
 * stay a textual directive for `processConditionals` to evaluate server-side).
 *
 * Server-only loop variables (`@foreach(rows as b)` → `b.status`) are NOT declared
 * via `state()`/etc., so they never land in this set — which is exactly why a
 * server-loop `@if/@else` chain is left alone.
 */
export function extractClientSignalNames(template: string, context?: Record<string, unknown>): Set<string> {
  const inherited = context?.__stx_client_signal_names
  // Components pass their client declarations separately after extracting scripts.
  const names = new Set<string>(Array.isArray(inherited) ? inherited.filter(name => typeof name === 'string') : [])
  for (const { attrs, body } of scanScriptTags(template)) {
    if (!body) continue
    const attributes = scriptAttributes(attrs)
    if (attributes.has('server') || attributes.has('src') || !scriptContainsCode(attributes)) continue

    const key = body.length >= 4096 ? contentKey(body) : null
    let declared = key !== null ? signalDeclarations.get(key) : undefined
    if (declared === undefined) {
      declared = Array.from(
        body.matchAll(/\b(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*(?:state|derived|computed|ref|reactive|signal|useModel)\s*(?:<[^>]*>)?\s*\(/g),
        match => match[1],
      )
      if (key !== null) signalDeclarations.set(key, declared)
    }
    for (const name of declared) names.add(name)
  }
  return names
}

interface ClientLoopScope {
  start: number
  end: number
  vars: Set<string>
}

/**
 * Locate attribute-form client loops and the aliases they bind.
 *
 * A loop alias exists only inside its owning element. Keeping exact element
 * ranges prevents an alias such as `field` from making a later, unrelated
 * server conditional look reactive. Nested loops naturally contribute both
 * their own aliases and the aliases of their parents.
 */
const CLIENT_LOOP_OPENING_TAG_RE = new RegExp(`<([a-zA-Z][\\w-]*)\\b(${TAG_ATTR_RUN})>`, 'iy')
const CLIENT_LOOP_ATTR_RE = /(?:^|\s)(?::for|@for|x-for)\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const CLIENT_LOOP_ANY_RE = /(?:[:@]|x-)for\s*=/gi
const CLIENT_LOOP_TEST_COLON_AT = /[:@]for\s*=/
const CLIENT_LOOP_TEST_XFOR = /\bx-for\s*=/
const SELF_CLOSE_END_RE = /\/\s*>$/
const CONDITION_ID_RE = /([a-zA-Z_$][\w$]*)/g
const CONDITION_GETTER_RE = /([a-zA-Z_$][\w$]*)(?:\.[a-zA-Z_$][\w$]*)*\s*\(\s*\)/g
const SINGLE_QUOTE_STR_RE = /'(?:\\.|[^'\\])*'/g
const DOUBLE_QUOTE_STR_RE = /"(?:\\.|[^"\\])*"/g
const TEMPLATE_STR_RE = /`(?:\\.|[^`\\])*`/g
const balancedTagReCache = new Map<string, RegExp>()

function isPrecededByDot(expr: string, index: number): boolean {
  let j = index - 1
  while (j >= 0) {
    const ch = expr.charCodeAt(j)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 11) {
      j--
      continue
    }
    return isMemberDot(expr, j)
  }
  return false
}

function collectClientLoopScopes(template: string): ClientLoopScope[] {
  if (!template.includes('for'))
    return []
  if (!CLIENT_LOOP_TEST_COLON_AT.test(template) && !CLIENT_LOOP_TEST_XFOR.test(template))
    return []

  const mayLoop = tagsHolding(template, CLIENT_LOOP_ANY_RE)
  const starts = scanAtElementPosition(template, (html, index) => {
    if (!mayLoop(index)) return -1
    CLIENT_LOOP_OPENING_TAG_RE.lastIndex = index
    const match = CLIENT_LOOP_OPENING_TAG_RE.exec(html)
    if (!match || match.index !== index || !CLIENT_LOOP_ATTR_RE.test(match[2]))
      return -1
    return CLIENT_LOOP_OPENING_TAG_RE.lastIndex
  })

  const scopes: ClientLoopScope[] = []
  for (const start of starts) {
    CLIENT_LOOP_OPENING_TAG_RE.lastIndex = 0
    const match = CLIENT_LOOP_OPENING_TAG_RE.exec(start.token)
    if (!match)
      continue

    const attrMatch = match[2].match(CLIENT_LOOP_ATTR_RE)
    const parsed = parseLoopExpression(attrMatch?.[1] ?? attrMatch?.[2] ?? '')
    const vars = [parsed.itemVar, parsed.indexVar].filter(Boolean) as string[]
    if (vars.length === 0)
      continue

    const tag = match[1]
    const isVoid = SELF_CLOSE_END_RE.test(start.token) || VOID_ELEMENT_TAGS.has(tag.toLowerCase())
    const end = isVoid ? start.end : findElementEnd(template, start.start, tag, start.end)
    if (end !== -1)
      scopes.push({ start: start.start, end, vars: new Set(vars) })
  }

  return scopes
}

// Identifiers that are JS globals / keywords — never client signals or server vars.
const JS_NON_VARS = new Set([
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'typeof', 'instanceof',
  'in', 'of', 'new', 'void', 'delete', 'this', 'Math', 'JSON', 'Date', 'Number',
  'String', 'Boolean', 'Array', 'Object', 'RegExp', 'Map', 'Set', 'Symbol',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'window', 'document', 'console',
])

/** Blank out string/template literals so identifiers inside them aren't counted. */
function stripExprStrings(expr: string): string {
  let out = expr
  if (out.includes('\'')) out = out.replace(SINGLE_QUOTE_STR_RE, '\'\'')
  if (out.includes('"')) out = out.replace(DOUBLE_QUOTE_STR_RE, '""')
  if (out.includes('`')) out = out.replace(TEMPLATE_STR_RE, '``')
  return out
}

/**
 * Decide whether a single conditional expression should run client-reactive
 * (wired into the signals runtime) or stay server-side. The keyword (`@if` vs
 * `:if`) does not matter — the data the condition reads does:
 *
 *   client-reactive  ⇐  references a declared local signal, OR calls a getter-style
 *                        identifier that isn't a server-side value (signal/store getter)
 *   server-side      ⇐  the only thing it reads is server data (a `<script server>`
 *                        var or a `@foreach` loop variable), or it mixes a bare
 *                        server var into the condition
 *
 * Returns true ⇒ convert to a reactive attribute; false ⇒ leave for
 * `processConditionals`. With no `context` (e.g. unit tests, or pages without a
 * `<script server>`), server-var detection simply finds nothing and the verdict
 * rests on signal references / getter calls.
 */
function conditionIsClientReactive(
  condition: string | undefined,
  signalNames: Set<string>,
  context: Record<string, any> | undefined,
  clientLoopVars?: Set<string>,
): boolean {
  if (!condition)
    return false
  const expr = stripExprStrings(condition)

  let refsSignal = false
  let refsServerVar = false
  let refsZeroArgGetter = false

  // Pass 1 — root identifiers (skip `.prop` accesses). A declared signal makes the
  // condition reactive; any server-context var makes it server-bound.
  CONDITION_ID_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CONDITION_ID_RE.exec(expr)) !== null) {
    const id = m[1]
    if (isPrecededByDot(expr, m.index))
      continue // property access — belongs to the root before the dot
    if (JS_NON_VARS.has(id))
      continue
    if (signalNames.has(id) || clientLoopVars?.has(id))
      refsSignal = true
    else if (context && id in context)
      refsServerVar = true
  }

  if (refsServerVar)
    return false
  if (refsSignal)
    return true

  // Pass 2 — ZERO-ARG getter calls. Signals/derived/store getters are read with no
  // arguments (`loading()`, `cart.count()`, `items()`); server helpers take args
  // (`formatDate(x)`, `count($items)`). Requiring empty parens keeps getters
  // reactive while leaving with-arg server-helper calls server-side — avoiding the
  // false positive where a helper that isn't in `context` looked client-reactive.
  if (expr.includes('(')) {
    CONDITION_GETTER_RE.lastIndex = 0
    let c: RegExpExecArray | null
    while ((c = CONDITION_GETTER_RE.exec(expr)) !== null) {
      const root = c[1]
      if (isPrecededByDot(expr, c.index))
        continue // chain root already handled by an earlier match
      if (JS_NON_VARS.has(root) || (context && root in context))
        continue
      refsZeroArgGetter = true
      break
    }
  }

  return refsZeroArgGetter
}

/**
 * Render a single conditional branch as an attribute-carrying element for the
 * client signals runtime. A branch with exactly one root element gets the
 * attribute placed directly on it; anything else (multiple children, text nodes)
 * is wrapped in a `<template>`.
 *
 * Pass `attrValue` for value-carrying attributes (`@if`, `@else-if`); omit it for
 * boolean attributes (`@else`). Double quotes in the value are escaped so they
 * don't break the attribute.
 */
const STRUCTURAL_ELEMENT_ATTR_RE = /(?:^|\s)(?::|@|x-|v-)(?:for|if|else-if|elseif|else)(?=[\s=]|$)/i

function branchToAttrElement(content: string, attrName: string, attrValue?: string): string {
  const attr = attrValue === undefined
    ? ` ${attrName}`
    : ` ${attrName}="${attrValue.replace(/"/g, '&quot;')}"`

  const trimmed = content.trim()
  const singleElementMatch = trimmed.match(SINGLE_ELEMENT_RE)
  // SINGLE_ELEMENT_RE greedily matches up to the LAST </tag>, so same-tag siblings
  // (`<p>a</p><p>b</p>`) falsely look like one element. Verify the inner content is
  // actually balanced for this tag before placing the attribute on it; otherwise a
  // stray sibling would escape the conditional (and break findIfChain in a chain).
  // A component tag is not an element yet: it is replaced by what the component
  // renders, and an `@`-prefixed attribute on it is read as an event the parent
  // listens for. The condition placed there became a listener for an event named
  // `if`, so every branch of the chain showed at once. A component branch keeps
  // its condition on a wrapper the component is rendered inside.
  // An element already carrying a structural directive (`:for`, `@for`, `:if`, ...)
  // also stays inside `<template>` so conditional branch toggling never merges
  // onto or leaks rows created by the inner directive (#2373).
  if (
    singleElementMatch
    && !isComponentTagName(singleElementMatch[1])
    && !singleElementMatch[2].trimEnd().endsWith('/')
    && !STRUCTURAL_ELEMENT_ATTR_RE.test(singleElementMatch[2])
    && isBalancedForTag(singleElementMatch[3], singleElementMatch[1])
  ) {
    const [, tag, attrs, innerContent] = singleElementMatch
    return `<${tag}${attrs}${attr}>${innerContent}</${tag}>`
  }
  return `<template${attr}>${trimmed}</template>`
}

/** A PascalCase tag (`<Button>`) names a component, not an element. */
function isComponentTagName(tag: string): boolean {
  const code = tag.charCodeAt(0)
  return code >= 65 && code <= 90
}

/**
 * Does `inner` contain a `</tag>` that isn't matched by an open `<tag>` within it?
 * If so, SINGLE_ELEMENT_RE matched across sibling elements rather than one root.
 */
function isBalancedForTag(inner: string, tag: string): boolean {
  if (!inner.includes('<'))
    return true
  const key = tag.toLowerCase()
  let tokenRe = balancedTagReCache.get(key)
  if (!tokenRe) {
    if (balancedTagReCache.size >= 256) {
      const oldest = balancedTagReCache.keys().next().value
      if (oldest !== undefined) balancedTagReCache.delete(oldest)
    }
    tokenRe = new RegExp(`<(/)?${key}(?=[\\s/>])(${TAG_ATTR_RUN})>`, 'gi')
    balancedTagReCache.set(key, tokenRe)
  }
  tokenRe.lastIndex = 0
  let depth = 0
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(inner)) !== null) {
    if (m[1]) {
      depth-- // closing </tag>
      if (depth < 0)
        return false // an unmatched close → siblings, not a single root
    }
    else if (!m[2].trimEnd().endsWith('/')) {
      depth++ // non-self-closing opening <tag ...>
    }
  }
  return depth === 0
}

/**
 * Convert @if(expr)...@endif directive blocks to attribute-style for signal templates.
 *
 * This allows the signals runtime to handle reactive conditionals instead of
 * evaluating them at build time with mock values. `@if`/`v-if` (which compiles to
 * `@if`) thus behave as interchangeable sugar for `:if` on signal pages — including
 * `@if`/`@elseif`/`@else` chains, which become a reactive sibling chain driven by
 * the runtime's `findIfChain`/`bindIfChain` (it already understands `@else-if`/`@else`).
 *
 * Converts:
 *   @if(loading())
 *     <div>Loading...</div>
 *   @endif
 *
 * To:
 *   <template @if="loading()">
 *     <div>Loading...</div>
 *   </template>
 *
 * And a branching chain:
 *   @if(a()) <p>A</p> @elseif(b()) <p>B</p> @else <p>C</p> @endif
 *
 * To adjacent siblings the runtime walks via nextElementSibling:
 *   <p @if="a()">A</p>
 *   <p @else-if="b()">B</p>
 *   <p @else>C</p>
 *
 * Note: Uses <template> wrapper for branches with multiple children or text nodes.
 */
const IF_DIRECTIVE_START_PRECHECK_RE = /@if\s*\(/
const CLIENT_LOOP_SCOPE_PRECHECK_RE = /(?::for|x-for|v-for|@for)\s*=/
const EMPTY_CLIENT_LOOP_VARS = new Set<string>()

function hasClientLoopHint(text: string): boolean {
  let idx = text.indexOf('for')
  while (idx !== -1) {
    if (idx > 0) {
      const c1 = text.charCodeAt(idx - 1)
      if (
        c1 === 58 // ':'
        || c1 === 64 // '@'
        || (c1 === 45 && idx > 1 && (text.charCodeAt(idx - 2) === 120 || text.charCodeAt(idx - 2) === 118)) // 'x-' | 'v-'
      ) {
        return true
      }
    }
    idx = text.indexOf('for', idx + 3)
  }
  return false
}

export function convertSignalDirectivesToAttributes(template: string, context?: Record<string, any>, componentSignals: readonly string[] = []): string {
  if (!template.includes('@if') || !IF_DIRECTIVE_START_PRECHECK_RE.test(template))
    return template

  // Names of locally-declared signals — used (together with the server `context`)
  // to tell a client-reactive conditional from a server/loop-data one that must
  // stay textual for processConditionals. Extracted once from the full template
  // (the `<script>` scope) so recursive calls on a branch body — which has no
  // script of its own — still classify nested conditions against the same signals.
  const signalNames = extractClientSignalNames(template)
  for (const name of componentSignals)
    signalNames.add(name)

  // Convert one nesting level of @if(expr)...@endif blocks, recursing into the
  // body of each block we actually rewrite.
  //
  // Recursion (rather than letting the outer regex re-find nested @if blocks) is
  // what keeps a nested reactive @if inside a branch from being pushed as a
  // SEPARATE replacement whose range overlaps the enclosing block's. Two
  // overlapping replacements applied end-to-start corrupt each other — the inner
  // rewrite shifts the string, the outer rewrite then slices at stale indices,
  // dropping the inner branch content and leaving an unbalanced </template>. That
  // malformed markup is silently normalized by the browser on a full page load,
  // but the SPA router's innerHTML swap reproduces it verbatim, nesting a second
  // <main> inside the container and aborting the view transition. See #1784.
  function convert(input: string): string {
    if (!input.includes('@if') || !IF_DIRECTIVE_START_PRECHECK_RE.test(input)) return input
    const output = input
    // Lazily scan HTML tag boundaries only once an `@if(...)` condition is
    // actually client-reactive. When all `@if(...)` blocks in a component or
    // page are server-side, skipping `scanHtmlTags` avoids walking thousands
    // of tags per render (#1945).
    let tags: ReturnType<typeof scanHtmlTags> | null = null
    let tagIndex = 0
    const clientLoopScopes = hasClientLoopHint(input) && CLIENT_LOOP_SCOPE_PRECHECK_RE.test(input) ? collectClientLoopScopes(input) : []
    const loopVarsAt = (position: number): Set<string> => {
      if (clientLoopScopes.length === 0)
        return EMPTY_CLIENT_LOOP_VARS
      const vars = new Set<string>()
      for (const scope of clientLoopScopes) {
        if (position > scope.start && position < scope.end) {
          for (const name of scope.vars)
            vars.add(name)
        }
      }
      return vars
    }

    // Pattern to match @if(expr)...@endif blocks (handles nested parens in expr)
    // We use a simpler approach: find @if( and then parse balanced parens
    const ifDirectiveStart = /@if\s*\(/g
    let match: RegExpExecArray | null
    const replacements: Array<{ start: number, end: number, replacement: string }> = []

    while ((match = ifDirectiveStart.exec(output)) !== null) {
      const startIdx = match.index
      const exprStart = startIdx + match[0].length

      // Find balanced closing paren for the condition
      let depth = 1
      let i = exprStart
      while (i < output.length && depth > 0) {
        if (output[i] === '(') depth++
        else if (output[i] === ')') depth--
        i++
      }

      if (depth !== 0) continue // Unbalanced parens, skip

      const condition = output.substring(exprStart, i - 1).trim()
      const afterCondition = i
      // Both single @if and @if/@elseif/@else chains require the leading branch's
      // condition to be client-reactive. Short-circuit before scanning HTML tags
      // or scanning for @endif / slicing server-side blocks (#1945).
      const clientLoopVars = loopVarsAt(startIdx)
      if (!conditionIsClientReactive(condition, signalNames, context, clientLoopVars))
        continue

      if (tags === null)
        tags = scanHtmlTags(input, undefined, () => false)
      while (tagIndex < tags.length && tags[tagIndex]!.end <= startIdx) tagIndex++
      // Inline attribute directives are evaluated by the server. A reactive
      // template in their place would end the surrounding opening tag.
      if (tags[tagIndex] && tags[tagIndex]!.start < startIdx) continue

      // Find the matching @endif (handle nested @if)
      let ifDepth = 1
      let endIdx = afterCondition
      const endifRegex = /@(if\s*\(|endif)/g
      endifRegex.lastIndex = afterCondition

      let endMatch: RegExpExecArray | null
      while ((endMatch = endifRegex.exec(output)) !== null) {
        if (endMatch[1].startsWith('if')) {
          ifDepth++
        }
        else if (endMatch[1] === 'endif') {
          ifDepth--
          if (ifDepth === 0) {
            endIdx = endMatch.index + endMatch[0].length
            break
          }
        }
      }

      if (ifDepth !== 0) continue // No matching @endif, skip

      // Extract content between ) and @endif
      const content = output.substring(afterCondition, endIdx - '@endif'.length).trim()

      let replacement: string
      if (hasTopLevelElseBranch(content)) {
        // @if/@elseif/@else chain. Promote to a reactive sibling chain only when every
        // value branch is client-reactive; a chain that reads server/loop data (e.g. a
        // status chip inside a server @foreach) stays textual so processConditionals
        // picks one branch server-side. Reuse the robust server-side branch parser so
        // branch boundaries match what processConditionals would see.
        const parsed = findIfBlocks(output.substring(startIdx, endIdx))
        if (parsed.length === 0) continue // Defensive: shouldn't happen, leave for server
        const valueBranches = parsed[0].branches.filter(b => b.type !== 'else')
        const isReactiveChain = valueBranches.length > 0
          && valueBranches.every(b => conditionIsClientReactive(b.condition, signalNames, context, clientLoopVars))
        if (!isReactiveChain) continue // Server/loop-data chain — leave for processConditionals
        const parts = parsed[0].branches.map((branch) => {
          // Recurse so a nested reactive @if inside this branch is converted in
          // place (properly nested) instead of being re-matched by the outer loop
          // as an overlapping replacement.
          const branchContent = convert(branch.content)
          if (branch.type === 'elseif')
            return branchToAttrElement(branchContent, '@else-if', branch.condition ?? '')
          if (branch.type === 'else')
            return branchToAttrElement(branchContent, '@else')
          return branchToAttrElement(branchContent, '@if', branch.condition ?? '')
        })
        // Newline-separated: nextElementSibling skips the whitespace text nodes.
        replacement = parts.join('\n')
      }
      else {
        // Recurse into the body for nested reactive @if blocks (see above).
        replacement = branchToAttrElement(convert(content), '@if', condition)
      }

      replacements.push({ start: startIdx, end: endIdx, replacement })
      // Skip past the block we just consumed so a nested @if isn't re-matched and
      // pushed as a second, overlapping replacement. Only advance on an actual
      // rewrite — a block left for the server (via `continue` above) keeps the
      // cursor where it is so a reactive @if nested inside it is still found.
      ifDirectiveStart.lastIndex = endIdx
    }

    if (replacements.length === 0)
      return output

    // Replacements are strictly disjoint and ordered by ascending `start`
    // because `ifDirectiveStart.lastIndex = endIdx` advances past each match.
    // Reassemble in a single linear pass instead of copying `output` per edit (#1945).
    const chunks = new Array<string>(replacements.length * 2 + 1)
    let cursor = 0
    for (let i = 0; i < replacements.length; i++) {
      const { start, end, replacement } = replacements[i]!
      chunks[i * 2] = output.slice(cursor, start)
      chunks[i * 2 + 1] = replacement
      cursor = end
    }
    chunks[replacements.length * 2] = output.slice(cursor)
    return chunks.join('')
  }

  return convert(template)
}

/**
 * Try to evaluate a `:if` / `:show` attribute value as a literal JavaScript
 * constant. Returns `true` / `false` / `undefined` (undefined ⇒ not a
 * recognizable literal, leave it for the runtime).
 *
 * Phase A of stacksjs/stx#1739 only handles pure literals — `true`, `false`,
 * `1`, `0`, `"x"`, `''`, `null`, `undefined`. Server-resolvable expression
 * analysis (the larger ~75% of `:if` conditions per the issue's bench-review
 * audit) is scoped to Phase B; it needs scope-walk AST analysis that touches
 * the SSR pipeline more deeply.
 *
 * Falsy literals: `false`, `0`, `''`, `""`, `null`, `undefined`, `NaN`.
 * Anything else (identifier references, member access, function calls,
 * operators) returns `undefined` so the runtime keeps owning it.
 */
function evalLiteralCondition(expr: string): boolean | undefined {
  const trimmed = expr.trim()
  if (trimmed === '') return undefined
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return false
  if (trimmed === 'undefined') return false
  if (trimmed === 'NaN') return false

  // Numeric literal — `:if="0"` / `:if="1"` / `:if="3.14"`. Reject anything
  // with a leading sign or surrounding operators.
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed)
    return n !== 0 && !Number.isNaN(n)
  }

  // Quoted string literal — `:if="'foo'"` is truthy iff non-empty.
  // Both quote kinds; reject embedded operators by requiring the full
  // string to be one balanced quoted run.
  const singleQ = trimmed.match(/^'((?:\\.|[^'\\])*)'$/)
  if (singleQ) return singleQ[1].length > 0
  const doubleQ = trimmed.match(/^"((?:\\.|[^"\\])*)"$/)
  if (doubleQ) return doubleQ[1].length > 0

  return undefined
}

/** Void HTML elements with no closing tag — drop just the start tag. */
const VOID_ELEMENT_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

// Raw-text markers used by findElementEnd. Sticky/global matching keeps the
// scan on the original document; lower-casing the whole rendered page once per
// literal conditional or client loop was a full-size temporary copy (#1945).
const RAW_TEXT_OPEN_TAG = /<(script|style)\b/iy
const SCRIPT_CLOSE_PREFIX = /<\/script/gi
const STYLE_CLOSE_PREFIX = /<\/style/gi

/**
 * Find the end index of `<tag ...>...</tag>` whose start tag begins at
 * `output[startIdx]`. Tracks nested same-tag depth so
 * `<div><div>x</div></div>` is one element, not two. Returns the index
 * one past the closing `</tag>`, or `-1` if no balanced close is found.
 *
 * The scan skips over regions where a literal `</tag>` is NOT a real
 * close tag — HTML comments and `<script>` / `<style>` raw-text bodies.
 * Without this, a falsy `<div :if="false">` wrapping
 * `<script>const s = "</div>"</script>` (or a `</div>` in a CSS string or
 * an HTML comment) would terminate at the bogus close, truncating the
 * drop range and emitting malformed HTML (stacksjs/stx#1739 review).
 * A self-closing or void nested same-tag does not increment depth.
 */
function findElementEnd(output: string, startIdx: number, tag: string, startTagEnd: number): number {
  if (VOID_ELEMENT_TAGS.has(tag.toLowerCase())) return startTagEnd
  const lower = tag.toLowerCase()
  const len = output.length
  let depth = 1
  let i = startTagEnd
  while (i < len) {
    const lt = output.indexOf('<', i)
    if (lt === -1) return -1
    i = lt

    // HTML comment — skip to `-->`.
    if (output.startsWith('<!--', i)) {
      const c = output.indexOf('-->', i + 4)
      if (c === -1) return -1
      i = c + 3
      continue
    }

    // Raw-text element (<script> / <style>) — skip its entire body, since a
    // `</tag>` inside it is text, not markup.
    RAW_TEXT_OPEN_TAG.lastIndex = i
    const raw = RAW_TEXT_OPEN_TAG.exec(output)
    if (raw) {
      const startGt = output.indexOf('>', i)
      if (startGt === -1) return -1
      // A `<script .../>` / `<style .../>` written self-closed has no raw-text
      // body, so skip just the start tag. If we instead searched for a
      // `</script>` that isn't there we'd return -1 and defer — and the browser
      // then treats the unclosed <script> as swallowing every following sibling
      // as script text, so a falsy ancestor's removal would delete content that
      // should have survived (the finding-#1 content-loss class). Skip just the
      // tag (stacksjs/stx#1739 review).
      if (output[startGt - 1] === '/') {
        i = startGt + 1
        continue
      }
      const closeRe = raw[1].toLowerCase() === 'script' ? SCRIPT_CLOSE_PREFIX : STYLE_CLOSE_PREFIX
      closeRe.lastIndex = i
      const close = closeRe.exec(output)
      if (close === null) return -1
      const gt = output.indexOf('>', close.index)
      if (gt === -1) return -1
      i = gt + 1
      continue
    }

    // Closing tag.
    if (output[i + 1] === '/') {
      const m = /^<\/([a-z][\w-]*)\s*>/i.exec(output.slice(i, i + 64))
      if (!m) { i++; continue }
      if (m[1].toLowerCase() === lower) {
        depth--
        i += m[0].length
        if (depth === 0) return i
        continue
      }
      i += m[0].length
      continue
    }

    // Opening tag.
    const om = /^<([a-z][\w-]*)\b/i.exec(output.slice(i, i + 64))
    if (!om) { i++; continue }
    const gt = output.indexOf('>', i)
    if (gt === -1) return -1
    if (om[1].toLowerCase() === lower) {
      const tagStr = output.slice(i, gt + 1)
      const selfClosed = /\/\s*>$/.test(tagStr) || VOID_ELEMENT_TAGS.has(lower)
      if (!selfClosed) depth++
    }
    i = gt + 1
  }
  return -1
}

/** Else / else-if attribute names across all three directive prefixes. */
const ELSE_ATTR_RE = /\s(?::else-if|x-else-if|@else-if|:else|x-else|@else)(?=[=\s/>])/

/**
 * Peek at the next element sibling starting at `fromIndex` (skipping
 * whitespace and HTML comments, mirroring the runtime's
 * `nextElementSibling` chain walk) and report whether it carries an
 * `:else` / `:else-if` attribute (any prefix).
 *
 * Used to keep `preEvalLiteralReactiveIfs` from eliminating a `:if`
 * branch that heads an if/else chain — doing so would orphan the
 * sibling `:else`, which the runtime then renders as a plain
 * always-on element. Such chains are deferred to the runtime (and to
 * Phase B's chain-aware rebalancing).
 */
function nextSiblingHasElse(template: string, fromIndex: number): boolean {
  let i = fromIndex
  const len = template.length
  // Skip inter-element content (text, whitespace) + HTML comments — the
  // runtime's `nextElementSibling` chain walk skips text AND comment nodes, so
  // a non-whitespace text node between the `:if` and its `:else` must NOT hide
  // the chain from this guard (stacksjs/stx#1739 review).
  for (;;) {
    while (i < len && template[i] !== '<') i++
    if (i >= len) return false
    if (template.startsWith('<!--', i)) {
      const close = template.indexOf('-->', i + 4)
      if (close === -1) return false
      i = close + 3
      continue
    }
    break
  }
  // Must be the start of an element (not an end-tag closing the parent).
  if (template[i + 1] === '/') return false
  const tagEnd = template.indexOf('>', i)
  if (tagEnd === -1) return false
  const startTag = template.slice(i, tagEnd + 1)
  return ELSE_ATTR_RE.test(startTag)
}

/**
 * SSR pre-eval for literal-valued reactive conditional attributes
 * (stacksjs/stx#1739, Phase A).
 *
 * The reactive `:if` / `:show` family (and the `x-if` / `x-show` /
 * attribute-form `@if` aliases) is normally bound at runtime via
 * `bindIf` / `bindShow`. When the attribute value is a pure literal
 * — feature-flag constants like `:if="false"`, dev-only debug blocks
 * like `:if="true"`, etc. — there's no reason to ship the element +
 * runtime binding. Pre-evaluate and:
 *
 *   - truthy literal ⇒ strip the attribute, keep the element
 *   - falsy literal  ⇒ drop the element entirely (children included)
 *
 * Phase A intentionally handles ONE element at a time — `:else-if` /
 * `:else` chain rebalancing is Phase B. So `:if="false"` with a sibling
 * `:else` still drops the if-element; the else still emits as it would
 * have, and the runtime picks correctly (chains where the first
 * branch is gone become "always show the else branch").
 *
 * Skips:
 *   - non-literal expressions (let the runtime own them)
 *   - the block-form `@if(...)@endif` directive — that has its own
 *     server-side handler (`processConditionals`)
 *   - elements inside `<script>` / `<style>` bodies
 */
// Sound pre-check matching the exact double-quoted literal subset handled by
// `evalLiteralCondition`, so templates with only dynamic `:if="expr"`/`:show="expr"`
// skip full-document tag walking completely (#1945).
const LITERAL_REACTIVE_IF_PRECHECK_RE = /\s(?::if|:show|x-if|x-show|@if|@show)\s*=\s*"\s*(?:true|false|null|undefined|NaN|-?\d+(?:\.\d+)?|'(?:\\.|[^'\\])*')\s*"/
const LITERAL_REACTIVE_IF_STICKY_RE = /\s(?::if|:show|x-if|x-show|@if|@show)\s*=\s*"\s*(?:true|false|null|undefined|NaN|-?\d+(?:\.\d+)?|'(?:\\.|[^'\\])*')\s*"/y

function isAsciiWs(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13)
}

/**
 * Single-pass SIMD pre-check equivalent to `LITERAL_REACTIVE_IF_PRECHECK_RE.test(template)`:
 * scans `if` and `show` once instead of six `includes()` calls plus a backtracking regex (#1945).
 */
function hasLiteralReactiveIf(template: string): boolean {
  const len = template.length
  for (let pass = 0; pass < 2; pass++) {
    const kw = pass === 0 ? 'if' : 'show'
    const kwLen = kw.length
    let idx = template.indexOf(kw)
    while (idx !== -1) {
      if (idx >= 2) {
        const c1 = template.charCodeAt(idx - 1)
        let wsIdx = -1
        if (c1 === 58 || c1 === 64) // ':' | '@'
          wsIdx = idx - 2
        else if (c1 === 45 && idx >= 3 && template.charCodeAt(idx - 2) === 120) // 'x-'
          wsIdx = idx - 3
        if (wsIdx >= 0) {
          const pre = template.charCodeAt(wsIdx)
          if (isAsciiWs(pre) || pre >= 160) {
            let q = idx + kwLen
            while (q < len && isAsciiWs(template.charCodeAt(q)))
              q++
            if (q < len && template.charCodeAt(q) === 61) { // '='
              q++
              while (q < len && isAsciiWs(template.charCodeAt(q)))
                q++
              if (q < len && template.charCodeAt(q) === 34) { // '"'
                q++
                while (q < len && isAsciiWs(template.charCodeAt(q)))
                  q++
                if (q < len) {
                  const v = template.charCodeAt(q)
                  if (v === 116 || v === 102 || v === 110 || v === 117 || v === 78 || v === 45 || v === 39 || (v >= 48 && v <= 57) || v >= 160) {
                    LITERAL_REACTIVE_IF_STICKY_RE.lastIndex = wsIdx
                    if (LITERAL_REACTIVE_IF_STICKY_RE.test(template))
                      return true
                  }
                }
              }
              else if (q < len && template.charCodeAt(q) >= 160) {
                return LITERAL_REACTIVE_IF_PRECHECK_RE.test(template)
              }
            }
            else if (q < len && template.charCodeAt(q) >= 160) {
              return LITERAL_REACTIVE_IF_PRECHECK_RE.test(template)
            }
          }
        }
      }
      idx = template.indexOf(kw, idx + kwLen)
    }
  }
  return false
}

export function preEvalLiteralReactiveIfs(template: string): string {
  if (!hasLiteralReactiveIf(template))
    return template

  // Reuse the element-position walker so quoted attribute contents and raw
  // script/style bodies never become candidate opening tags. A repeated,
  // optional attribute regex backtracks on ordinary expanded input markup;
  // walk each attribute and its quoted value once instead.
  const candidates: Array<{
    start: number
    end: number
    tag: string
    attrName: string
    attrStart: number
    attrEnd: number
    value: string
  }> = []
  const tagName = /<([a-zA-Z][\w-]*)/y
  const whitespace = /\s/
  const conditionalNames = new Set([':if', ':show', 'x-if', 'x-show', '@if', '@show'])
  scanAtElementPosition(template, (html, start) => {
    tagName.lastIndex = start
    const name = tagName.exec(html)
    if (!name || /^(?:script|style)$/i.test(name[1])) return -1
    let i = tagName.lastIndex
    let conditional: { attrName: string, attrStart: number, attrEnd: number, value: string } | undefined
    while (i < html.length) {
      const beforeSpace = i
      while (i < html.length && whitespace.test(html[i])) i++
      // A closing slash is part of the tag, not an attribute. Keep its exact
      // spelling/spacing when a truthy conditional is removed.
      let closing = i
      if (html[closing] === '/') {
        closing++
        while (closing < html.length && whitespace.test(html[closing])) closing++
      }
      if (html[closing] === '>') {
        if (conditional) candidates.push({ start, end: closing + 1, tag: name[1], ...conditional })
        return -1
      }
      // Attributes require a separator. Malformed or incomplete tags stay
      // untouched; the element walker still skips their quoted contents.
      if (i === beforeSpace) return -1
      const attrStart = i
      while (i < html.length && !whitespace.test(html[i]) && html[i] !== '=' && html[i] !== '>') i++
      if (i === attrStart) return -1
      const attrName = html.slice(attrStart, i)
      // Inline server directives can still choose this tag's attributes.
      // Defer the whole opening tag until that syntax has been resolved;
      // in particular, Select retains its first-paint fallback options.
      if (attrName.startsWith('@') && attrName.includes('(')) return -1
      const nameEnd = i
      let valueStart = i
      while (valueStart < html.length && whitespace.test(html[valueStart])) valueStart++
      if (html[valueStart] !== '=') {
        i = nameEnd
        continue
      }
      valueStart++
      while (valueStart < html.length && whitespace.test(html[valueStart])) valueStart++
      const quote = html[valueStart]
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, valueStart + 1)
        if (end === -1) return -1
        // Preserve the existing literal subset: only double-quoted bindings
        // participate, and the first such binding owns this element's pass.
        if (!conditional && quote === '"' && conditionalNames.has(attrName)) {
          conditional = {
            attrName, attrStart: beforeSpace, attrEnd: end + 1,
            value: html.slice(valueStart + 1, end),
          }
        }
        i = end + 1
      }
      else {
        i = valueStart
        while (i < html.length && !whitespace.test(html[i]) && html[i] !== '>') i++
      }
    }
    return -1
  })

  const replacements: Array<{ start: number, end: number, replacement: string }> = []
  let skippedThrough = -1
  for (const candidate of candidates) {
    const { start: startIdx, end: startTagEnd, tag, attrName, value } = candidate
    if (startIdx < skippedThrough) continue
    const verdict = evalLiteralCondition(value)
    if (verdict === undefined) continue

    // Compute the element end up-front for removal and sibling-chain checks.
    // The complete start tag retains the closing slash even with space before
    // it; a self-closed custom element must not need a separate closing tag.
    const isSelfClose = /\/\s*>$/.test(template.slice(startIdx, startTagEnd))
    const isVoid = isSelfClose || VOID_ELEMENT_TAGS.has(tag.toLowerCase())
    const elementEnd = isVoid ? startTagEnd : findElementEnd(template, startIdx, tag, startTagEnd)
    if (elementEnd === -1) continue // Unbalanced — defer to runtime

    // Phase A is single-element only. The `:if` family forms mutually-exclusive
    // if/else(-if) chains; eliminating the head branch would orphan a following
    // `:else` (the runtime renders an orphan else as a plain, always-on element
    // — for `:if="true"` that wrongly shows BOTH branches). So if this `:if`
    // heads a chain, defer the whole thing to the runtime / Phase B. `:show` has
    // no else partner, so it's exempt.
    const isIfFamily = attrName === ':if' || attrName === 'x-if' || attrName === '@if'
    if (isIfFamily && nextSiblingHasElse(template, elementEnd)) {
      continue
    }

    if (verdict === true) {
      // Truthy literal — strip only its original attribute span, retaining the
      // remaining bytes and allowing descendant candidates to be processed.
      const rebuiltStartTag = template.slice(startIdx, candidate.attrStart) + template.slice(candidate.attrEnd, startTagEnd)
      replacements.push({ start: startIdx, end: startTagEnd, replacement: rebuiltStartTag })
      continue
    }

    // Falsy literal — drop the element including children. Skip all candidates
    // inside the dropped element rather than producing overlapping edits:
    // overlapping replacements (an inner range fully contained in this outer
    // one) would corrupt the end-to-start apply pass, since the outer's `end`
    // index goes stale once the inner substring is removed first.
    replacements.push({ start: startIdx, end: elementEnd, replacement: '' })
    skippedThrough = elementEnd
  }

  if (replacements.length === 0) return template

  // Defensive: drop any replacement whose range overlaps an already-kept one.
  // The skippedThrough guard prevents nested matches in the common path, but a
  // belt-and-suspenders filter keeps the apply pass correct no matter what the
  // scanner produced. Sort by start asc, keep a running high-water mark.
  replacements.sort((a, b) => a.start - b.start)
  const safe: typeof replacements = []
  let highWater = -1
  for (const r of replacements) {
    if (r.start < highWater) continue // overlaps a kept replacement — skip
    safe.push(r)
    highWater = r.end
  }

  // Apply end-to-start so earlier offsets stay valid.
  let output = template
  for (let i = safe.length - 1; i >= 0; i--) {
    const { start, end, replacement } = safe[i]
    output = output.substring(0, start) + replacement + output.substring(end)
  }
  return output
}

/**
 * Convert @for(item in items())...@endfor directive blocks to attribute-style.
 *
 * Converts:
 *   @for(item in items())
 *     <div>{{ item.name }}</div>
 *   @endfor
 *
 * To:
 *   <template @for="item in items()">
 *     <div>{{ item.name }}</div>
 *   </template>
 */
/** Loop attributes, in the three spellings that mean the same thing. */
const LOOP_ATTRS = [':for', '@for', 'x-for'] as const

/**
 * `{{ }}` inside a JS string of a reactive attribute, within a client loop.
 *
 * The loop body is evaluated in the browser, where `{{ item.id }}` in an
 * element's text reads the loop's `item`. The value of a `:class`, `@click`
 * or other reactive attribute is not text but a JavaScript expression, and the
 * runtime never looks for a placeholder inside it: `@click="pick('{{ item.id }}')"`
 * passed the literal characters `{{ item.id }}` (stacksjs/stx#2140). The
 * placeholder is rewritten to the expression it names, so the string becomes a
 * template literal that reads the loop variable.
 */
export function bindLoopInterpolations(html: string): string {
  const reactive = /(\s)((?::|@|x-|v-)[\w.:-]+)\s*=\s*"([^"]*\{\{[^"]*)"/g
  return html.replace(reactive, (whole, space: string, name: string, value: string) => {
    const bound = value.replace(/'((?:[^'\\]|\\.)*)'/g, (literal, body: string) => {
      if (!body.includes('{{')) return literal
      const text = body.replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
      return `\`${text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, expression: string) => `\${${expression}}`)}\``
    })
    return `${space}${name}="${bound}"`
  })
}

/**
 * A `:for` over `<script server>` data becomes a server loop (stacksjs/stx#2051).
 *
 * `convertSignalLoopsToAttributes` below already makes this decision in the
 * other direction: an `@foreach` whose iterable is server data is left for
 * `processLoops`, and one whose iterable is a signal becomes a client `:for`.
 * The missing half was an author writing `:for` directly over a server name.
 * That is expanded on the client, against a scope the client script declares,
 * where a `<script server>` const has never existed — so the list rendered
 * **zero rows**, with one console warning and no other signal.
 *
 * It cost a real app its architecture. It iterated monitors fetched in a
 * server block, read a warning that guessed at signals, concluded the whole
 * `:for` pattern was unreliable, and was rebuilt on hand-written
 * `getElementById` wiring.
 *
 * Deliberately narrow. Only an iterable whose ROOT identifier is a server
 * context key is converted, because that is the case that cannot work any
 * other way:
 *
 * - A literal (`:for="n in [1,2,3]"`) already works on the client. Converting
 *   it would move working markup to the server for no gain.
 * - A declared signal stays on the client even when the context happens to
 *   carry the same name, since the signal is what the author is iterating.
 * - A name in neither is left alone, so a typo still reaches the runtime
 *   warning that now names the cause.
 *
 * `<template>` is unwrapped rather than emitted, since a server loop repeats
 * real markup and a template element renders nothing.
 */
const LOOP_ATTR_REGEXES = LOOP_ATTRS.map(attr => ({
  attr,
  execRe: new RegExp(`\\s${attr}="([^"]*)"`),
  stripRe: new RegExp(`\\s${attr}="[^"]*"`),
}))
const SERVER_LOOP_KEY_ATTR_RE = /\s:key="[^"]*"/
const SERVER_LOOP_CLOAK_ATTR_RE = /\sx-cloak(?=\s|$)/
const FOR_END_RE = /@(for(?!each)\s*\(|endfor(?!each))/g
const FOREACH_END_RE = /@(foreach\s*\(|endforeach)/g

export function convertServerLoopAttributesToDirectives(
  template: string,
  context?: Record<string, any>,
): string {
  if (!context)
    return template
  let hasContextKey = false
  for (const _ in context) {
    hasContextKey = true
    break
  }
  if (!hasContextKey)
    return template
  if (!LOOP_ATTRS.some(attr => template.includes(`${attr}=`)))
    return template

  const signalNames = extractClientSignalNames(template, context)
  let output = template

  // Rebuilt from the end so earlier offsets stay valid.
  const replacements: Array<{ start: number, end: number, replacement: string }> = []
  const tagRe = /<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  let match: RegExpExecArray | null

  while ((match = tagRe.exec(output)) !== null) {
    const [openTag, tag, rawAttrs] = match
    const startIdx = match.index
    const startTagEnd = startIdx + openTag.length

    let matchedStripRe: RegExp | null = null
    let matchedExpr: string | null = null
    for (let k = 0; k < LOOP_ATTR_REGEXES.length; k++) {
      const entry = LOOP_ATTR_REGEXES[k]
      if (!rawAttrs.includes(entry.attr))
        continue
      const m = entry.execRe.exec(rawAttrs)
      if (m) {
        matchedStripRe = entry.stripRe
        matchedExpr = m[1]
        break
      }
    }
    if (!matchedStripRe || matchedExpr === null)
      continue

    const parsed = parseLoopExpression(matchedExpr)
    if (!parsed.iterable || !parsed.itemVar)
      continue

    const rootVar = parsed.iterable.trim().split(/[.[(]/)[0].trim()
    if (!rootVar || signalNames.has(rootVar) || !(rootVar in context))
      continue

    const end = findElementEnd(output, startIdx, tag, startTagEnd)
    if (end === -1)
      continue

    // The element minus its loop attribute and its key, which is a client
    // identity hint with nothing to identify once the rows are server markup.
    const cleanedAttrs = rawAttrs
      .replace(matchedStripRe, '')
      .replace(SERVER_LOOP_KEY_ATTR_RE, '')
      .replace(SERVER_LOOP_CLOAK_ATTR_RE, '')
    const inner = output.slice(startTagEnd, end - `</${tag}>`.length)
    // Nested loops over this loop's own binding are server-side too.
    const nestedContext = { ...context, [parsed.itemVar]: undefined }
    if (parsed.indexVar)
      nestedContext[parsed.indexVar] = undefined
    const body = convertServerLoopAttributesToDirectives(inner, nestedContext)

    const binding = parsed.indexVar
      ? `${parsed.iterable} as ${parsed.indexVar} => ${parsed.itemVar}`
      : `${parsed.iterable} as ${parsed.itemVar}`
    const repeated = tag.toLowerCase() === 'template'
      ? body
      : `<${tag}${cleanedAttrs}>${body}</${tag}>`

    replacements.push({
      start: startIdx,
      end,
      replacement: `@foreach(${binding})${repeated}@endforeach`,
    })
    tagRe.lastIndex = end
  }

  for (let i = replacements.length - 1; i >= 0; i--) {
    const { start, end, replacement } = replacements[i]
    output = output.slice(0, start) + replacement + output.slice(end)
  }

  return output
}

export function convertSignalLoopsToAttributes(template: string, context?: Record<string, any>): string {
  if (!template.includes('@for'))
    return template

  let output = template

    // Pattern to match @for(expr)...@endfor or @foreach(expr)...@endforeach
    const forDirectiveStart = /@(for|foreach)\s*\(/g
    let match: RegExpExecArray | null
    const replacements: Array<{ start: number, end: number, replacement: string }> = []
    // Loops left for processLoops, with the variables they bind and the span they
    // cover. A nested loop iterating one of those variables — `@foreach (ev.rows as r)`
    // inside `@foreach (board as ev)` — is server-side too, even though `ev` is a loop
    // binding that never appears in the context object. Matches arrive in document
    // order, so an enclosing loop is always recorded before the loops inside it.
    const serverScopes: Array<{ start: number, end: number, vars: string[] }> = []

    while ((match = forDirectiveStart.exec(output)) !== null) {
    const directive = match[1] // 'for' or 'foreach'
    const startIdx = match.index
    const exprStart = startIdx + match[0].length

    // Find balanced closing paren
    let depth = 1
    let i = exprStart
    while (i < output.length && depth > 0) {
      const ch = output.charCodeAt(i)
      if (ch === 40) depth++ // '('
      else if (ch === 41) depth-- // ')'
      i++
    }

    if (depth !== 0) continue

    let expr = output.substring(exprStart, i - 1).trim()
    const afterExpr = i

    const parsed = parseLoopExpression(expr)

    // Find matching @endfor or @endforeach. The span is needed before the
    // server-side check so a skipped loop can still register its scope.
    const endTag = directive === 'for' ? '@endfor' : '@endforeach'
    let forDepth = 1
    let endIdx = afterExpr
    const endRegex = directive === 'for' ? FOR_END_RE : FOREACH_END_RE
    endRegex.lastIndex = afterExpr

    let endMatch: RegExpExecArray | null
    while ((endMatch = endRegex.exec(output)) !== null) {
      if (endMatch[1].startsWith(directive)) {
        forDepth++
      }
      else {
        forDepth--
        if (forDepth === 0) {
          endIdx = endMatch.index + endMatch[0].length
          break
        }
      }
    }

    if (forDepth !== 0) continue

    // Leave the block for processLoops and remember the variables it binds, so
    // loops nested inside it can recognize their iterable as server-side data.
    const keepServerSide = (): void => {
      const vars = [parsed.itemVar, parsed.indexVar].filter(Boolean) as string[]
      if (vars.length) serverScopes.push({ start: startIdx, end: endIdx, vars })
    }

    if (parsed.iterable) {
      const iter = parsed.iterable.trim()
      // Literal iterables (array/object/string/number) are self-contained and
      // always resolvable server-side — let processLoops handle them.
      if (iter.startsWith('[') || iter.startsWith('{') || iter.startsWith('\'') || iter.startsWith('"') || iter.startsWith('`') || /^-?\d/.test(iter)) {
        keepServerSide()
        continue
      }
      // Extract the root variable name (e.g. "items" from "items" or "obj.items")
      const rootVar = iter.split(/[.[(]/)[0].trim()
      const fromContext = context ? rootVar in context : false
      const fromEnclosingLoop = serverScopes.some(s => startIdx > s.start && startIdx < s.end && s.vars.includes(rootVar))
      if (rootVar && (fromContext || fromEnclosingLoop)) {
        // This iterable is server-side data — skip conversion, let processLoops handle it
        keepServerSide()
        continue
      }
    }

    // Convert Blade-style "iterable as item" / "iterable as idx => item" to
    // JS-style "item in iterable" / "(item, idx) in iterable" for the client runtime
    if (parsed.style === 'as') {
      expr = parsed.indexVar
        ? `(${parsed.itemVar}, ${parsed.indexVar}) in ${parsed.iterable}`
        : `${parsed.itemVar} in ${parsed.iterable}`
    }

    const content = output.substring(afterExpr, endIdx - endTag.length).trim()
    // A client loop owns its aliases. Remove identically-named outer context
    // keys while recursively converting its body so a nested `ev.rows` loop
    // cannot be mistaken for unrelated server context named `ev`.
    const nestedContext = context ? { ...context } : {}
    if (parsed.itemVar) delete nestedContext[parsed.itemVar]
    if (parsed.indexVar) delete nestedContext[parsed.indexVar]
    const convertedContent = bindLoopInterpolations(convertSignalLoopsToAttributes(content, nestedContext))

    // Check for single root element
    // Handle > in attribute values by matching quoted attrs properly.
    // SINGLE_ELEMENT_RE greedily matches up to the last </tag>, so same-tag
    // siblings (`<view>a</view><view>b</view>` or `<view /><view>b</view>`)
    // falsely look like one root and would attach `@for` only to the first
    // element, dropping the loop variable on every later root (#2371).
    const singleElementMatch = convertedContent.match(SINGLE_ELEMENT_RE)

    let replacement: string
    if (singleElementMatch && !singleElementMatch[2].trimEnd().endsWith('/') && isBalancedForTag(singleElementMatch[3], singleElementMatch[1])) {
      const [, tag, attrs, innerContent] = singleElementMatch
      replacement = `<${tag}${attrs} @for="${expr}">${innerContent}</${tag}>`
    }
    else {
      replacement = `<template @for="${expr}">${convertedContent}</template>`
    }

    replacements.push({ start: startIdx, end: endIdx, replacement })
    // Nested loops were converted recursively above. Skipping the outer span
    // prevents overlapping replacements from being collected with offsets into
    // the original string. Applying an inner rewrite first changes its parent's
    // length, so the parent's stale end offset consumes whatever follows it — in
    // practice often the @endif of an enclosing server conditional, which then
    // leaks literal @if/@else text into the rendered DOM.
    forDirectiveStart.lastIndex = endIdx
  }

  // Apply replacements from end to start
  for (let i = replacements.length - 1; i >= 0; i--) {
    const { start, end, replacement } = replacements[i]
    output = output.substring(0, start) + replacement + output.substring(end)
  }

  return output
}

/**
 * Process scripts that use STX signal APIs.
 *
 * Automatically detects scripts using state(), derived(), effect() and
 * transforms them into setup functions for the signals runtime.
 *
 * ```html
 * <script>
 *   const count = state(0)
 *   const doubled = derived(() => count() * 2)
 * </script>
 * ```
 */
// Strip duplicate top-level const/let/var declarations. When merging multiple
// signal scripts (layout + page), the same name can be declared twice — e.g.
// both calling useStore('favorites'). We keep the first occurrence and
// replace later duplicates with a marker comment so `const` doesn't clash.
// Uses the shared position-preserving lexer (`stripCommentsAndLiterals` +
// `bracketDepths`) so comments, strings, template literals, and regex literals
// like `/^image\//` or `/\{/` cannot skew nesting depth or swallow `{` (#2367).
function dedupeTopLevelDeclarations(code: string): string {
  const key = contentKey(code)
  let repeats = repeatedDeclarations.get(key)
  if (repeats === undefined) {
    repeats = findRepeatedDeclarations(code)
    repeatedDeclarations.set(key, repeats)
  }
  if (repeats.length === 0) return code
  // Copy unchanged text in spans and leave a marker for each removed statement.
  const out: string[] = []
  let copiedThrough = 0
  for (const { name, start, end } of repeats) {
    out.push(code.slice(copiedThrough, start), `/* stx: deduped const ${name} */`)
    copiedThrough = end
  }
  out.push(code.slice(copiedThrough))
  return out.join('')
}

interface RepeatedDeclaration { name: string, start: number, end: number }

const repeatedDeclarations = persistedMemo<readonly RepeatedDeclaration[]>('repeated-declarations', 64, {
  write: repeats => repeats.map(({ name, start, end }) => [name, start, end]),
  read: stored => Array.isArray(stored) && stored.every(entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'number' && typeof entry[2] === 'number')
    ? stored.map(([name, start, end]) => ({ name, start, end }))
    : undefined,
})

/** The top-level statements that declare a name an earlier one already did. */
function findRepeatedDeclarations(code: string): RepeatedDeclaration[] {
  const stripped = stripCommentsAndLiterals(code)
  const { depths, balanced } = bracketDepths(stripped)
  if (!balanced)
    return []

  const seen = new Set<string>()
  const repeats: RepeatedDeclaration[] = []
  const declaration = /(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=/y

  let i = 0
  const len = stripped.length

  // Finds the end of a top-level statement starting at `start` (just past `=`).
  // Walks until a top-level `;` (depths[j] === 0) on the stripped source so
  // strings, comments, regex literals, and nested blocks/expressions cannot
  // fool us.
  const findStatementEnd = (start: number): number => {
    let j = start
    while (j < len) {
      if (stripped[j] === ';' && depths[j] === 0) return j + 1
      j++
    }
    return len
  }

  while (i < len) {
    const ch = stripped[i]

    // Only handle declarators at top level.
    if (depths[i] === 0 && (ch === 'c' || ch === 'l' || ch === 'v')) {
      const prev = i > 0 ? stripped[i - 1] : ''
      const atBoundary = prev === '' || /\s/.test(prev) || prev === ';' || prev === '}' || prev === '{'

      if (atBoundary) {
        // Match at the cursor without creating a suffix for every candidate.
        declaration.lastIndex = i
        const m = declaration.exec(stripped)
        if (m) {
          const name = m[1]
          const stmtEnd = findStatementEnd(declaration.lastIndex)
          if (seen.has(name)) {
            repeats.push({ name, start: i, end: stmtEnd })
          }
          else {
            seen.add(name)
          }
          i = stmtEnd
          continue
        }
      }
    }

    i++
  }

  return repeats
}

interface SignalScriptRange {
  start: number
  end: number
}

const SETUP_MARKER_SKIP_TAGS = new Set(['script', 'style', 'html', 'head', 'meta', 'link', 'title', '!doctype'])
const SETUP_MARKER_OPENING_TAG_RE = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)\\b(${TAG_ATTR_RUN})>`, 'iy')

/** Choose an actual element, never tag-like text in comments, raw text or attributes. */
function findSetupMarkerInsertion(template: string): number | null {
  let first: number | null = null
  const hasBody = /<body\b/i.test(template)
  const [body] = scanAtElementPosition(template, (html, index) => {
    // Past the first element only `<body>` is of interest, or nothing at all,
    // and any match ends the scan.
    if (first !== null && !hasBody) return index + 1
    if (first !== null && (html.charCodeAt(index + 1) | 0x20) !== 0x62) return -1
    SETUP_MARKER_OPENING_TAG_RE.lastIndex = index
    const match = SETUP_MARKER_OPENING_TAG_RE.exec(html)
    if (!match) return -1
    const tag = match[1].toLowerCase()
    const end = index + match[0].length
    if (tag === 'body') return end
    if (first === null && !SETUP_MARKER_SKIP_TAGS.has(tag)) first = end - 1
    return -1
  }, { firstOnly: true })
  return hasBody && body ? body.end - 1 : first
}

/** Remove known script ranges and insert the owner marker in one materializing rebuild. */
function rebuildSetupOwner(
  template: string,
  ranges: readonly SignalScriptRange[],
  markerAt: number | null,
  setupFnName: string,
): string {
  const chunks: string[] = []
  const marker = ` data-stx="${setupFnName}"`
  let cursor = 0
  let markerWritten = false

  const appendThrough = (end: number): void => {
    if (markerAt !== null && !markerWritten && markerAt >= cursor && markerAt <= end) {
      chunks.push(template.slice(cursor, markerAt), marker, template.slice(markerAt, end))
      markerWritten = true
    }
    else {
      chunks.push(template.slice(cursor, end))
    }
  }

  for (const range of ranges) {
    if (range.start < cursor)
      continue
    appendThrough(range.start)
    cursor = range.end
  }
  appendThrough(template.length)

  return chunks.join('')
}

export interface PreparedClientSetup {
  source: string
  runtimeGlobals: string
  scope: string
  bytes: number
}

// Room for a few large pages: a setup over the whole budget is not kept at all,
// and then every request prepares and minifies it again.
const preparedClientSetups = renderMemo<PreparedClientSetup>(32, {
  maxBytes: 16 * 1024 * 1024,
  sizeOf: setup => setup.bytes,
})

/** @internal Exported for its test. */
export function prepareClientSetup(mergedSource: string): PreparedClientSetup {
  const key = contentKey(mergedSource)
  const cached = preparedClientSetups.get(key)
  if (cached) return cached

  const source = dedupeTopLevelDeclarations(mergedSource)
  const names = extractExports(source).split(',').map(name => name.trim()).filter(Boolean)
  const runtimeGlobals = buildRuntimeGlobalsDestructure('const', names)
  const scope = scopeObject(source, names)
  const bytes = 2 * (source.length + runtimeGlobals.length + scope.length)
  const setup = { source, runtimeGlobals, scope, bytes }
  preparedClientSetups.set(key, setup)
  return setup
}

// One factory per prepared setup. Its lifetime follows the byte-bounded
// prepared-code cache above. Only binding names and production minification
// state cross into the factory.
const sharedPageFactories = new WeakMap<PreparedClientSetup, { bindings: string, key: string, code: string }>()

function sharedPageFactory(setup: PreparedClientSetup, names: string[]) {
  const production = isProduction()
  const bindings = `${production ? '1' : '0'}\0${names.join('\0')}`
  const remembered = sharedPageFactories.get(setup)
  if (remembered?.bindings === bindings) return remembered

  let parameter = '__stxPageData'
  while (setup.source.includes(parameter)) parameter += '_'
  const readValues = names.map((name, index) => `  var ${name} = ${parameter}[${index}];`).join('\n')
  const rawFactory = `function (${parameter}) {
  return function () {
  ${setup.runtimeGlobals}
${readValues}
${escapeScriptBody(setup.source)}
  return ${withBridgedNames(setup.scope, names)};
  };
}`
  const key = `__stx_page_factory_${Bun.hash(rawFactory).toString(36)}`
  const rawCode = `window.${key}=${rawFactory};\n`
  // Minify the full assignment statement rather than a bare parenthesized
  // function expression (`(${rawFactory})`): Bun's transpiler dead-code-eliminates
  // an unused expression statement to "" in production (stacksjs/stx#2366).
  const minified = production ? minifyClassicScript(rawCode) : ''
  const code = minified ? `${minified}\n` : rawCode
  const shared = { bindings, key, code }
  sharedPageFactories.set(setup, shared)
  return shared
}

async function servePageSetup(setupFnName: string, setup: PreparedClientSetup, serverData?: Record<string, unknown>): Promise<string> {
  const bindings = collectServerDataBindings(setup.source, serverData)
  const { key, code } = sharedPageFactory(setup, bindings.map(({ name }) => name))
  const { registerServeModuleBundle } = await importOnce('stx/caching', () => import('./caching'))
  const src = registerServeModuleBundle(code)
  // Marked as a module bundle, which is what it is to the router: a definition
  // to have before the swap, not page code to run after it.
  return `
<script data-stx-scoped data-stx-run="always" data-stx-modules data-stx-page-factory src="${src}"></script>
<script data-stx-scoped data-stx-page-setup>
function ${setupFnName}() {
  return window.${key}([${bindings.map(({ json, reference }) => reference ?? json).join(',')}]).apply(this, arguments);
}
window.__stx_latestSetup=${setupFnName};
if(window.stx)window.stx._latestSetup=${setupFnName};
</script>`
}

function supportsSharedPageSetup(source: string): boolean {
  if (source.length < 4096 || source.includes('\x00STX_') || /\bimport\s*\.\s*meta\b/.test(source))
    return false
  try {
    return !requiresAsyncBody(source)
  }
  catch {
    return false
  }
}

interface PlannedScriptSetup {
  signalScripts: SignalScriptRange[]
  markerAt: number | null
  setupFnName: string | null
  setupCode: string | null
  sharedSource?: string
}

/** Calls that make a script a signal script: a name, an optional type argument, then the call. */
const SIGNAL_API_RE = /\b(?:state|derived|effect|ref|reactive|computed|watch|watchEffect|useStore|useLocalStorage|useSessionStorage|usePreferences|keptState|useCookie|useId|useModel|useReactiveProp|useFetch|useStream|useEventSource|useRef|useEventListener|useDebounce|useDebouncedValue|useThrottle|useInterval|useTimeout|useToggle|useCounter|useClickOutside|useFocus|useAsync|useAsyncData|useColorMode|useDark|useMediaQuery|useScrollLock|usePreferredDark|usePreferredLight|usePreferredReducedMotion|usePreferredContrast|useWebSocket|useRoute|useSearchParams|onMount|onDestroy|defineProps|withDefaults|defineEmits|defineExpose|defineSlots|useOptimistic)\s*(?:<[^>]*>)?\s*\(/
const signalNamesEnd = SIGNAL_API_RE.source.indexOf(')') + 1
const SIGNAL_CALL = SIGNAL_API_RE.source.slice(signalNamesEnd)
const ALIASED_SIGNAL_API_RE = new RegExp(`${SIGNAL_API_RE.source.slice(0, signalNamesEnd)}\\s+as\\s+([A-Za-z_$][\\w$]*)`, 'g')

/**
 * Whether a bundle calls a signal API under another name.
 *
 * Two modules that each import `state` cannot both keep the name once they are
 * inlined into one scope, so the bundler writes `import { state as state2 }`
 * and calls `state2(…)`. Looking for `state(` alone took such a page for a
 * static one.
 */
export function callsAliasedSignalApi(code: string): boolean {
  for (const [, specifiers] of code.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"]/g)) {
    for (const [, alias] of specifiers!.matchAll(ALIASED_SIGNAL_API_RE)) {
      if (new RegExp(`(?<![\\w$.])${alias!.replace(/\$/g, '\\$')}${SIGNAL_CALL}`).test(code))
        return true
    }
  }
  return false
}

async function planScriptSetup(
  template: string,
  filePath?: string,
  serverData?: Record<string, unknown>,
  options: { forceClientSetup?: boolean, isShareableSource?: (source: string) => boolean, minify?: boolean } = {},
): Promise<PlannedScriptSetup> {
  // Walk the template like a browser: find each `<script>` opening tag, then
  // the FIRST `</script>` that closes it — don't re-scan for nested `<script`
  // substrings inside script bodies. This prevents false matches against
  // literal `<script>` text inside comments or string literals in an
  // already-emitted signals runtime (e.g. a comment like `// partial <script client> blocks`).
  const scripts = scanScriptTags(template, {
    skipAttrs: /\bserver\b|\bsrc\s*=|(?:^|\s)stx-inline(?:\s|=|$)|\bdata-stx-scoped\b|\bdata-stx-router\b/,
  })

  // Broader signal-API detection — layout scripts may use store/composable
  // APIs without bare state/derived calls, and we still want those merged
  // into the single setup function so their reactivity wires into the same
  // componentScope as the page's bindings.
  // (useSessionStorage was already in SIGNAL_API_RE before the runtime
  // shipped — strict-mode hinted at it; the runtime implementation just
  // landed alongside this.)

  // Collect every signal-using script in document order (layout first, page
  // last). They'll all be merged into a single __stx_setup_ function so every
  // signal declaration ends up in the same componentScope. This replaces the
  // old first-script-only behavior that left subsequent signal scripts for
  // processClientScript to stx.mount() wrap — which set __stx_scope on the
  // sibling <main> and blocked processElement from walking page content.
  const signalScripts: { content: string, authoredBody: string, start: number, end: number, bundled?: string }[] = []

  const { hasUserImports, bundleClientScript } = await importOnce('stx/client-script-bundler', () => import('./client-script-bundler'))

  for (const s of scripts) {
    let content = s.body
    if (shouldTranspileTypeScript(s.attrs)) {
      content = transpileTypeScript(content)
    }
    if (options.forceClientSetup || SIGNAL_API_RE.test(content)) {
      signalScripts.push({ content, authoredBody: s.body, start: s.start, end: s.end })
      continue
    }

    // A script that factors its signals into a module names no signal API
    // itself — `const { signal } = makeProbe()` matches nothing above — so the
    // page was treated as static: no setup function, no `data-stx` on <body>,
    // every binding inert with nothing logged. The bundler inlines that
    // module, so ask it. stacksjs/stacks#2394.
    //
    // Only for a script that actually imports something, and the bundle is
    // kept so the resolve pass below does not repeat the work.
    if (!hasUserImports(content))
      continue

    try {
      // Inlined, for the QUESTION only (#1957). A component bundle no longer
      // contains the modules it imports -- the page registry serves them -- so
      // the default bundle would hide the very state() calls this is looking
      // for, and a page whose signals live in a module would render static
      // again. The inlined build is a question, never the emitted script, so
      // it is not reused below.
      const inlined = await bundleClientScript(injectBrowserCoreAutoImports(content).code, filePath || '', {
        projectRoot: process.cwd(),
        externalizeUserModules: false,
      })
      if (SIGNAL_API_RE.test(inlined) || callsAliasedSignalApi(inlined))
        signalScripts.push({ content, authoredBody: s.body, start: s.start, end: s.end })
    }
    catch {
      // A script that cannot be bundled is not a signal script we can prove.
      // The existing per-script bundling below reports the real failure.
    }
  }

  if (signalScripts.length === 0) {
    return { signalScripts, markerAt: null, setupFnName: null, setupCode: null }
  }

  /*
   * The setup function's name, derived rather than stamped (stacksjs/stx#1945).
   *
   * It was `${Date.now()}_${counter++}`, so it changed on every render — the
   * second reason an unchanged page never produced identical bytes, and so
   * could not be cached by anything downstream.
   *
   * Both inputs are what the function actually is: the file it belongs to, and
   * the concatenated bodies of the scripts merged into it. Two different setups
   * therefore get different names, and the same setup gets the same name every
   * time.
   *
   * A collision needs one file to produce two setups whose script bodies are
   * byte-identical, which would also make the two setups themselves identical —
   * so sharing a name is not a scope merge the way a shared component scope id
   * would be. That is why this one can be a pure hash while the component scope
   * id above cannot.
   */
  const setupIdentity = `${filePath ?? ''}\u0000${signalScripts.map(s => s.content).join('\u0000')}`
  const setupFnName = `__stx_setup_${Bun.hash(setupIdentity).toString(36).slice(0, 10)}`

  // Bundle user imports and resolve store imports for each script, then
  // concatenate. Scripts are processed in document order, so later scripts
  // (usually the page) can see earlier declarations (usually the layout).
  const resolvedParts: string[] = []
  // Stylesheets the scripts import, directly or through a bundled module. A
  // side-effect `import 'pkg/styles.css'` is a syntax error inside the setup
  // function and means nothing to the bundler's JS output, so it is taken out
  // here, as `processClientScript` does for a plain client script, and the
  // stylesheet goes on the page next to the setup.
  const vendorStyles: VendorCssImport[] = []
  const seenStyles = new Set<string>()
  const bundledCss: string[] = []
  for (let i = 0; i < signalScripts.length; i++) {
    const css = extractAndStripCssImports(signalScripts[i].bundled ?? signalScripts[i].content, {
      filePath,
      projectRoot: process.cwd(),
    })
    for (const style of css.styles) {
      if (seenStyles.has(style.resolvedPath))
        continue
      seenStyles.add(style.resolvedPath)
      vendorStyles.push(style)
    }
    // Reuse the bundle the detection pass above already produced, if any.
    let scriptContent = signalScripts[i].bundled ? css.code : injectBrowserCoreAutoImports(css.code).code
    if (!signalScripts[i].bundled && hasUserImports(scriptContent)) {
      // Forced native setup uses the same registry as component scripts.
      // Inlining here gave the screen a second instance of imported state
      // and subscriptions, disconnected from the components using it.
      scriptContent = await bundleClientScript(scriptContent, filePath || '', {
        projectRoot: process.cwd(),
        minify: options.minify ?? isProduction(),
        collectCss: bundledCss,
      })
    }
    // Rewrite `import ... from 'stx'|'@stacksjs/stx'|'@stacksjs/browser'`
    // lines that survive the bundle (the stx runtime is external). The merged
    // output is wrapped in `function __stx_setup_XXX() { ... }` where a
    // top-level `import` is a SyntaxError, and the symbols are already
    // destructured from window.stx at the top of that setup function.
    //
    // Aliases must be carried over rather than dropped: when the bundler
    // inlines a composable that also imports `state`, it renames the local to
    // avoid a collision and emits `import { state as state2 } from '…'`.
    // Discarding the whole line left `state2` unbound, so the setup threw
    // "state2 is not defined" the moment it ran — which killed hydration for
    // the entire page, not just that composable.
    scriptContent = stripStxRuntimeImports(scriptContent)
    const resolved = transformStoreImports(scriptContent)
    resolvedParts.push(`// ── merged signal script #${i + 1} ──\n${resolved}`)
  }
  // Dedup top-level `const/let/var NAME = …` across merged scripts. When
  // layout and page both declare `const favorites = useStore('favorites')`,
  // plain concatenation would throw "Identifier 'favorites' has already been
  // declared". We keep the first declaration and strip later duplicates —
  // this is safe for the common useStore()/useLocalStorage() case where both
  // sides resolve to the same singleton. (Intentional shadowing across
  // scripts is a user anti-pattern; name them differently.)
  const setup = prepareClientSetup(resolvedParts.join('\n\n'))

  // Server → client data bridge: inject `var NAME = <json>;` for each
  // `<script server>` value the merged client setup references but does not
  // itself declare. Lets `state(initialLogs)` seed from build-time data with
  // no fetch. Generated against the deduped merged content so a name declared
  // by any signal script is never clobbered.
  // Keep bodies needing document substitutions or module syntax in the
  // existing inline pipeline.
  const isShareableSource = options.isShareableSource
  const external = isShareableSource && signalScripts.every(script => isShareableSource(script.authoredBody))
    && supportsSharedPageSetup(setup.source)
  const bridged = external ? [] : collectServerDataBindings(setup.source, serverData)
  const rawInlineSetup = `function ${setupFnName}() {
  ${setup.runtimeGlobals}
${escapeScriptBody(`${serverDataBridge(bridged)}${setup.source}`)}
  return ${withBridgedNames(setup.scope, bridged.map(({ name }) => name))};
}
window.__stx_latestSetup=${setupFnName};
if(window.stx)window.stx._latestSetup=${setupFnName};`
  const inlineSetup = (options.minify ?? isProduction()) ? minifyClassicScript(rawInlineSetup) : rawInlineSetup
  const setupCode = external ? await servePageSetup(setupFnName, setup, serverData) : `
<script data-stx-scoped data-stx-page-setup>
${inlineSetup}
</script>`

  const markerAt = findSetupMarkerInsertion(template)
  const styleTags = `${renderVendorStyleTags(vendorStyles)}${renderBundledCssTags(bundledCss, filePath ? path.basename(filePath) : 'page-setup')}`

  return {
    signalScripts,
    markerAt,
    setupFnName,
    setupCode: `${styleTags}${setupCode}`,
    ...(external && { sharedSource: setup.source }),
  }
}

export async function processScriptSetup(
  template: string,
  filePath?: string,
  serverData?: Record<string, unknown>,
  options: { forceClientSetup?: boolean, isShareableSource?: (source: string) => boolean, minify?: boolean } = {},
): Promise<{ output: string, setupCode: string | null, sharedSource?: string }> {
  const plan = await planScriptSetup(template, filePath, serverData, options)
  if (!plan.setupCode || !plan.setupFnName)
    return { output: template, setupCode: null }

  // The scanner already knows every source range. Remove those exact scripts
  // positionally and add the owner marker during the same rebuild, instead of
  // split+join once per script followed by a second page-wide replace (#1945).
  const output = rebuildSetupOwner(template, plan.signalScripts, plan.markerAt, plan.setupFnName)
  return { output, setupCode: plan.setupCode, ...(plan.sharedSource !== undefined && { sharedSource: plan.sharedSource }) }
}

function rangeContainsAny(html: string, start: number, end: number, needles: readonly string[]): boolean {
  for (let i = 0; i < needles.length; i++) {
    const needle = needles[i]
    const idx = html.indexOf(needle, start)
    if (idx !== -1 && idx + needle.length <= end)
      return true
  }
  return false
}

const RUNTIME_GUARD_NEEDLES = ['data-stx-runtime', 'window.stx.state', 'STX Signals Runtime'] as const

function canFuseSetupWithRuntime(template: string, signalScripts: readonly SignalScriptRange[]): boolean {
  for (let i = 0; i < signalScripts.length; i++) {
    const range = signalScripts[i]
    if (rangeContainsAny(template, range.start, range.end, RUNTIME_GUARD_NEEDLES))
      return false
  }
  const firstScript = findFirstScriptTag(template)
  if (firstScript === -1)
    return true
  // Only treat firstScript as invariant when it points directly to a <script>
  // tag (not an enclosing <template>) that is NOT being removed.
  if ((template.charCodeAt(firstScript + 1) | 0x20) !== 0x73)
    return false
  for (let i = 0; i < signalScripts.length; i++) {
    const range = signalScripts[i]
    if (firstScript >= range.start && firstScript < range.end)
      return false
  }
  return true
}

function computeSetupInsertion(html: string, setupCode: string): { at: number, text: string } {
  const headIdx = findMarkupIndexOutsideScripts(html, /<\/head>/i)
  if (headIdx !== -1)
    return { at: headIdx, text: `${setupCode}\n` }

  const bodyIdx = findMarkupIndexOutsideScripts(html, /<body[^>]*>/i)
  if (bodyIdx !== -1) {
    const bodyTagRe = /<body[^>]*>/iy
    bodyTagRe.lastIndex = bodyIdx
    const bodyTag = bodyTagRe.exec(html)![0]
    return { at: bodyIdx + bodyTag.length, text: `\n${setupCode}` }
  }

  return { at: html.length, text: `\n${setupCode}` }
}

/**
 * Main orchestrator for signal processing.
 *
 * Detects signal syntax, wraps scripts in setup functions, and injects the
 * signals runtime. Browser helpers and model bootstraps enter the same client
 * bundle as the setup code, so rendered pages never depend on bare specifiers.
 */
export async function processSignals(
  template: string,
  options: StxOptions,
  filePath?: string,
  serverData?: Record<string, unknown>,
  sharedSetup?: { authoredBodies: ReadonlySet<string>, collectSource: (source: string) => void },
  deferRuntime?: {
    markPending: () => void
    collectEdits?: (edits: RuntimeDocumentEdit[], removedScriptStarts?: ReadonlySet<number>) => void
  },
): Promise<string> {
  if (!hasSignalsSyntax(template, filePath)) {
    return template
  }

  // Skip full processing for nested components - they just keep their scripts
  // The parent template will inject the runtime once
  if (options.skipSignalsRuntime) {
    return template
  }

  // Every server directive has run, so the expressions still here are the
  // browser's: hand it JavaScript (stacksjs/stx#2360).
  template = eraseClientExpressionTypes(template)

  // Plan <script setup> extraction without rebuilding the document yet so
  // script removal, owner-marker stamping, runtime injection, and setup
  // insertion can share a single forward rebuild (#1945).
  const plan = await planScriptSetup(template, filePath, serverData, {
    isShareableSource: sharedSetup && (source => sharedSetup.authoredBodies.has(source)),
    minify: minifiesClientCode(options.buildMode, options.minifyClient),
  })
  if (plan.sharedSource)
    sharedSetup?.collectSource(plan.sharedSource)

  if (!plan.setupCode || !plan.setupFnName) {
    // Locate and inspect the real body tag in place, folding `data-stx-auto`
    // into the signals runtime rebuild instead of copying the page twice.
    const body = findBodyOpenTag(template)
    const autoEdit: RuntimeDocumentEdit[] | null = body && !/data-stx/.test(body.attrs) && !/data-stx-auto/.test(body.attrs)
      ? [{ start: body.index + body.tag.length - 1, end: body.index + body.tag.length - 1, text: ' data-stx-auto' }]
      : null
    if (deferRuntime) {
      if (!hasInjectedSignalsRuntime(template))
        deferRuntime.markPending()
      if (!autoEdit)
        return template
      if (deferRuntime.collectEdits) {
        deferRuntime.collectEdits(autoEdit)
        return template
      }
      return applyRuntimeEdits(template, autoEdit)
    }
    return await injectSignalsRuntime(template, options, autoEdit)
  }

  if (deferRuntime) {
    // Defer inlining the ~199KB signals runtime until top-level head + bundle
    // assembly so downstream passes scan half as many bytes and the runtime
    // lands directly in its final position without ever being sliced or moved (#1945).
    const setupInsertion = computeSetupInsertion(template, plan.setupCode)
    const edits: RuntimeDocumentEdit[] = []
    const removedStarts = deferRuntime.collectEdits ? new Set<number>() : undefined
    for (let i = 0; i < plan.signalScripts.length; i++) {
      const range = plan.signalScripts[i]
      edits.push({ start: range.start, end: range.end, text: '' })
      removedStarts?.add(range.start)
    }
    if (plan.markerAt !== null)
      edits.push({ start: plan.markerAt, end: plan.markerAt, text: ` data-stx="${plan.setupFnName}"` })
    edits.push({ start: setupInsertion.at, end: setupInsertion.at, text: setupInsertion.text })
    if (!hasInjectedSignalsRuntime(template))
      deferRuntime.markPending()
    if (deferRuntime.collectEdits) {
      deferRuntime.collectEdits(edits, removedStarts)
      return template
    }
    return applyRuntimeEdits(template, edits)
  }

  if (canFuseSetupWithRuntime(template, plan.signalScripts)) {
    const setupInsertion = computeSetupInsertion(template, plan.setupCode)
    const edits: RuntimeDocumentEdit[] = []
    for (let i = 0; i < plan.signalScripts.length; i++) {
      const range = plan.signalScripts[i]
      edits.push({ start: range.start, end: range.end, text: '' })
    }
    if (plan.markerAt !== null)
      edits.push({ start: plan.markerAt, end: plan.markerAt, text: ` data-stx="${plan.setupFnName}"` })
    edits.push({ start: setupInsertion.at, end: setupInsertion.at, text: setupInsertion.text })
    return await injectSignalsRuntime(template, options, edits)
  }

  // Fallback when a removed <script client> was itself the first script on the
  // page or contained a runtime guard token: materialize the removal first so
  // runtime placement scans the post-removal document.
  const output = rebuildSetupOwner(template, plan.signalScripts, plan.markerAt, plan.setupFnName)
  const setupInsertion = computeSetupInsertion(output, plan.setupCode)
  return await injectSignalsRuntime(output, options, setupInsertion)
}

/**
 * Index of the first `pattern` match in `html` that is not inside a `<script>`
 * or `<style>` block, or -1 when every match is embedded.
 *
 * Markup landmarks cannot be located with a plain `indexOf` / `String.replace`
 * once a runtime has been inlined: those scripts are hundreds of kilobytes of
 * JavaScript that legitimately mention `<body>` and `</head>` in comments,
 * strings and regex literals. Anchoring on the first textual hit splices
 * generated markup into the middle of a script tag, which both corrupts the
 * script and — when the inserted markup contains `</script>` — silently ends
 * the tag early.
 */
export function findMarkupIndexOutsideScripts(html: string, pattern: RegExp): number {
  // `pattern` is caller-owned and may carry the `g`/`y` flags, whose shared
  // `lastIndex` would make repeated calls return different answers for the
  // same input. Search with a stateless global copy so retries never slice
  // the remaining document.
  const probe = new RegExp(pattern.source, `${pattern.flags.replace(/[gy]/g, '')}g`)
  const firstHit = probe.exec(html)
  if (!firstHit) return -1
  if (!html.includes('<s') && !html.includes('<S'))
    return firstHit.index

  // Locate <script> / <style> blocks via SIMD indexOf + matchScriptElement/matchStyleElement
  // instead of a backreferencing `/<(script|style)\b[\s\S]*?<\/\1>/gi` scan (#1945).
  const skipRanges: Array<[number, number]> = []
  let scanPos = 0
  const len = html.length
  while (scanPos < len) {
    const lt = html.indexOf('<', scanPos)
    if (lt === -1) break
    const end = matchScriptElement(html, lt)
    if (end !== -1) {
      skipRanges.push([lt, end])
      scanPos = end
      continue
    }
    const styleEnd = matchStyleElement(html, lt)
    if (styleEnd !== -1) {
      skipRanges.push([lt, styleEnd])
      scanPos = styleEnd
      continue
    }
    scanPos = lt + 1
  }

  let hit: RegExpExecArray | null = firstHit
  while (hit !== null) {
    const absoluteIndex = hit.index
    const insideSkip = skipRanges.some(([start, end]) => absoluteIndex >= start && absoluteIndex < end)
    if (!insideSkip) return absoluteIndex

    probe.lastIndex = absoluteIndex + Math.max(hit[0].length, 1)
    hit = probe.exec(html)
  }

  return -1
}

// A block comment is intentional. Bun can emit consecutive external imports
// without preserving a newline between the regex replacements below. A `//`
// marker could therefore swallow the next generated alias declaration and
// leave bindings such as `ref92` undefined at runtime.
const STX_IMPORT_STRIPPED = '/* [stx import stripped, resolved via window.stx in __stx_setup] */'

/**
 * Turn the specifier list of an `import { … } from 'stx'` into local aliases.
 *
 * The setup function already destructures the stx API from `window.stx`, so a
 * plain `{ state }` specifier needs nothing. A RENAMED one does: when the
 * bundler inlines a composable that imports a name the outer script already
 * binds, it emits `import { state as state2 } from '@stacksjs/stx'`. Dropping
 * that line loses the mapping and every `state2(…)` call in the inlined module
 * throws `state2 is not defined` — which aborts the whole setup, so no
 * directive on the page ever binds.
 *
 * Type-only specifiers are erased: they have no runtime binding to alias.
 */
export function rewriteStxImportSpecifiers(specifiers: string): string {
  const aliases: string[] = []

  for (const raw of specifiers.split(',')) {
    const specifier = raw.trim()
    if (!specifier || specifier.startsWith('type '))
      continue

    const renamed = specifier.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/)
    if (renamed && renamed[1] !== renamed[2])
      aliases.push(`${renamed[2]} = ${renamed[1]}`)
  }

  if (aliases.length === 0)
    return STX_IMPORT_STRIPPED

  // Multiple independently bundled composables are merged into one setup
  // function. Bun can choose the same alias (for example state2) in more than
  // one bundle, so use a repeatable function-scoped declaration. Every alias
  // here points back to the same canonical STX runtime binding.
  return `var ${aliases.join(', ')}; ${STX_IMPORT_STRIPPED}`
}

/**
 * The `import { … } from 'stx'` lines the bundler leaves behind.
 *
 * `bundleClientScript` keeps the stx runtime EXTERNAL, so whenever it inlines
 * a module that imports from it — typically a composable the user's script
 * pulled in, not the user's script itself — it hoists that module's import to
 * the top of the bundle. Every client-script wrapper in stx is a classic
 * IIFE, where an `import` statement is a syntax error.
 */
const STX_RUNTIME_IMPORT_RE = /^\s*import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](?:stx|@stacksjs\/stx|@stacksjs\/browser)['"]\s*;?\s*$/gm

/**
 * Strip the runtime imports a bundled client script carries, keeping aliases.
 *
 * Every wrapper that hosts bundled client code destructures the stx API from
 * `window.stx` first, so a plain specifier needs no binding and the line can
 * go. A renamed one (`state as state2`) must survive as a local alias or the
 * inlined module's calls throw.
 *
 * Shared by all three wrapping paths — the merged page setup below, the
 * component renderer in utils.ts, and the include/partial renderer in
 * includes.ts. It lives in one place because it did not: includes.ts had no
 * strip at all, so a partial whose `<script client>` imported a composable
 * that imports from 'stx' emitted a bare `import` into a classic script and
 * threw `SyntaxError: Cannot use import statement outside a module`, killing
 * that scope's hydration on every page the partial appeared on.
 */
export function stripStxRuntimeImports(code: string): string {
  return code.replace(STX_RUNTIME_IMPORT_RE, (_match, specifiers: string) => rewriteStxImportSpecifiers(specifiers))
}

/**
 * Server-Side Attribute Binding Resolution
 *
 * Resolves `:attr="expr"` bindings server-side when the expression can be
 * evaluated in the server context. This allows Vue-style shorthand binding
 * syntax to work in server-rendered templates without client-side JS.
 *
 * Supported patterns:
 * - `:src="imageUrl"` → `src="https://example.com/image.png"`
 * - `:href="link.url"` → `href="/about"`
 * - `:class="isActive ? 'active' : ''"` → `class="active"`
 * - `:class="{ active: isActive, hidden: !show }"` → `class="active"`
 * - `:class="[baseClass, isActive && 'active']"` → `class="btn active"`
 * - `:disabled="isLoading"` → `disabled` (boolean attributes)
 * - `:id="'item-' + item.id"` → `id="item-42"`
 *
 * Bindings that can't be resolved server-side (e.g., referencing signals or
 * undefined variables) are left intact for client-side processing.
 *
 * @module server-bindings
 */

import { classifyHtmlInterpolation, UnsafeInterpolationContextError } from './interpolation-context'
import { escapeAttributeValue, escapeHtmlValue } from './expressions'
import { inheritedClientLoopNames, loopBoundNames, readsAnyName } from './loop-binding'
import { isRuntimeOwnedColonAttr } from './runtime-globals'
import type { HtmlTagToken } from './html-masking'
import { scanHtmlTags } from './html-masking'
import { parseAttributes } from './component-processing'
import { isUsableParamName } from './safe-evaluator'

/** Boolean HTML attributes that should render as attribute-present/absent */
export const BOOLEAN_ATTRS = new Set([
  'disabled', 'checked', 'readonly', 'required', 'autofocus', 'autoplay',
  'controls', 'default', 'defer', 'formnovalidate', 'hidden', 'inert', 'ismap',
  'loop', 'multiple', 'muted', 'nomodule', 'novalidate', 'open',
  'playsinline', 'reversed', 'selected',
])

const LOOP_ATTRIBUTES = new Set([':for', 'x-for', 'v-for', '@for'])
const LOOP_ASSIGNMENT = /(?::for|x-for|v-for|@for)\s*=/

function hasLoopAssignment(text: string): boolean {
  const len = text.length
  let idx = text.indexOf('for')
  while (idx !== -1) {
    if (idx > 0) {
      const c1 = text.charCodeAt(idx - 1)
      if (
        c1 === 58 // ':'
        || c1 === 64 // '@'
        || (c1 === 45 && idx > 1 && (text.charCodeAt(idx - 2) === 120 || text.charCodeAt(idx - 2) === 118)) // 'x-' | 'v-'
      ) {
        let p = idx + 3
        while (p < len) {
          const ws = text.charCodeAt(p)
          if (ws === 32 || (ws >= 9 && ws <= 13)) {
            p++
          }
          else {
            if (ws === 61) // '='
              return true
            if (ws >= 160)
              return LOOP_ASSIGNMENT.test(text)
            break
          }
        }
      }
    }
    idx = text.indexOf('for', idx + 3)
  }
  return false
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr',
])

/**
 * Find reactive loop regions whose bindings belong to the browser scope.
 *
 * Server scripts may leave placeholder objects for iteration variables in the
 * render context. Evaluating a descendant binding against that placeholder can
 * look successful while producing a permanently wrong value, such as
 * `:href="pathFor(row.id)"` becoming `href="/rows/undefined"`. The loop runtime
 * owns the iteration scope, so bindings on the loop element and its descendants
 * must remain intact until each row is cloned in the browser.
 */
export function reactiveLoopRanges(template: string): Array<[number, number]> {
  return reactiveLoopScopes(template).map(scope => [scope.start, scope.end])
}

/**
 * The same regions, each with the names its loop binds.
 *
 * A component tag inside one of these renders its slot in a separate pass,
 * which needs the names to keep treating them as the loop's.
 */
export function reactiveLoopScopes(template: string): ReactiveLoopScope[] {
  return hasLoopAssignment(template)
    ? collectReactiveLoopScopes(scanHtmlTags(template, undefined, bindingRanges(template, true, false)))
    : []
}

interface ReactiveLoopScope { start: number, end: number, names: string[], tag: string }

function collectReactiveLoopScopes(tags: readonly HtmlTagToken[]): ReactiveLoopScope[] {
  const ranges: ReactiveLoopScope[] = []
  const active = new Map<string, Array<ReactiveLoopScope | null>>()
  for (const tag of tags) {
    const tagName = tag.name.toLowerCase()
    const stack = active.get(tagName)
    if (tag.closing) {
      const scope = stack?.pop()
      if (scope) scope.end = tag.end
      if (stack?.length === 0) active.delete(tagName)
      continue
    }
    const loopAttr = hasLoopAssignment(tag.attributes) ? parseAttributes(tag.attributes).find(attr => LOOP_ATTRIBUTES.has(attr.name)) : undefined
    const loopValue = typeof loopAttr?.value === 'string' ? loopAttr.value : null
    const scope = loopValue !== null
      ? { start: tag.start, end: tag.end, names: loopBoundNames(loopValue), tag: tagName }
      : null
    if (scope) ranges.push(scope)
    // Only a live loop needs same-name descendants recorded. Ordinary
    // elements outside it never contribute to any loop boundary.
    if (tag.selfClosing || VOID_TAGS.has(tagName)) continue
    if (stack) stack.push(scope)
    else if (scope) active.set(tagName, [scope])
  }

  return ranges
}

/** A `space-x-*` / `space-y-*` utility in a static class list, variants included. */
const SIBLING_MARGIN_UTILITY = /(?:^|\s)((?:[\w-]+:)*-?space-[xy]-(?!reverse(?:\s|$))[\w./[\]-]+)(?=\s|$)/

/**
 * Element start offsets that are a LATER child of a sibling-margin stack, with
 * the utility that makes the parent one.
 *
 * `space-y-*` and `space-x-*` put their margin on the parent's direct children
 * after the first. That is the one place a component's scope wrapper is
 * visible: it generates no box, so a margin that lands on it is dropped and the
 * component renders flush against the sibling before it (stacksjs/stx#2178).
 * Only the first child is exempt, because it never receives the margin.
 */
const EMPTY_PARENT_BINDINGS: ReadonlySet<string> = new Set()

function isBindingNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95 || code === 45
}

/**
 * Quote-aware check for unquoted `:attr` bindings or `:for`/`x-for`/`v-for`/`@for`
 * attributes within an opening tag's attribute range `[start, end)`, avoiding
 * false matches on Tailwind variants (`before:`, `dark:`) or CSS properties
 * inside quoted attribute values (#1945).
 */
function rangeHasServerBindingOrLoop(
  html: string,
  start: number,
  end: number,
  checkLoops: boolean,
  checkColonBindings: boolean,
): boolean {
  let quote = 0
  for (let i = start; i < end; i++) {
    const c = html.charCodeAt(i)
    if (quote !== 0) {
      if (c === quote)
        quote = 0
      continue
    }
    if (c === 34 || c === 39) {
      quote = c
      continue
    }
    if (i === start || html.charCodeAt(i - 1) <= 32) {
      if (c === 58) { // ':'
        if (checkColonBindings && i + 1 < end && isBindingNameStart(html.charCodeAt(i + 1)))
          return true
        if (checkLoops && i + 4 <= end
          && html.charCodeAt(i + 1) === 102
          && html.charCodeAt(i + 2) === 111
          && html.charCodeAt(i + 3) === 114) {
          const after = i + 4 < end ? html.charCodeAt(i + 4) : 0
          if (after === 61 || after <= 32)
            return true
        }
      }
      else if (checkLoops) {
        let offset = -1
        if (c === 64) { // '@for'
          offset = i + 1
        }
        else if ((c === 120 || c === 118) && i + 1 < end && html.charCodeAt(i + 1) === 45) { // 'x-for' | 'v-for'
          offset = i + 2
        }
        if (offset !== -1 && offset + 3 <= end
          && html.charCodeAt(offset) === 102
          && html.charCodeAt(offset + 1) === 111
          && html.charCodeAt(offset + 2) === 114) {
          const after = offset + 3 < end ? html.charCodeAt(offset + 3) : 0
          if (after === 61 || after <= 32)
            return true
        }
      }
    }
  }
  return false
}

/**
 * {@link rangeHasServerBindingOrLoop} for the tags of one page, asked in order.
 * One search over the page finds where a binding could start, so only the few
 * tags around those places are read character by character.
 */
function bindingRanges(
  template: string,
  checkLoops: boolean,
  checkColonBindings: boolean,
): (html: string, start: number, end: number) => boolean {
  const candidates = checkColonBindings ? /[\x00-\x20](?::[\w-]|@for|[xv]-for)/g : /[\x00-\x20](?::|@|[xv]-)for/g
  let next = -2
  return (html, start, end) => {
    if (next !== -1 && next < start) {
      candidates.lastIndex = start
      next = candidates.exec(template)?.index ?? -1
    }
    // An attribute can also follow the tag's name without a space.
    if ((next === -1 || next >= end) && html.charCodeAt(start) <= 32) return false
    return rangeHasServerBindingOrLoop(html, start, end, checkLoops, checkColonBindings)
  }
}

function rangeHasAscii(html: string, needle: string, start: number, end: number): boolean {
  const limit = end - needle.length
  const first = needle.charCodeAt(0)
  for (let i = start; i <= limit; i++) {
    if (html.charCodeAt(i) !== first)
      continue
    let matched = true
    for (let j = 1; j < needle.length; j++) {
      if (html.charCodeAt(i + j) !== needle.charCodeAt(j)) {
        matched = false
        break
      }
    }
    if (matched)
      return true
  }
  return false
}

export function siblingMarginChildren(template: string): Map<number, string> {
  const later = new Map<number, string>()
  const stack: Array<{ name: string, utility: string | null, children: number }> = []
  const tags = scanHtmlTags(
    template,
    undefined,
    (html, start, end) => rangeHasAscii(html, 'space-', start, end) || rangeHasAscii(html, 'hidden', start, end),
  )
  for (const tag of tags) {
    const tagName = tag.name.toLowerCase()
    if (tag.closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === tagName) {
          stack.length = i
          break
        }
      }
      continue
    }
    const parent = stack.at(-1)
    if (parent) {
      if (parent.utility && parent.children > 0)
        later.set(tag.start, parent.utility)
      // `[hidden]` siblings are skipped by the utility's own selector.
      if (!/(?:^|\s)hidden(?=[\s=]|$)/.test(tag.attributes))
        parent.children++
    }
    if (!tag.selfClosing && !VOID_TAGS.has(tagName)) {
      const classes = /(?:^|\s)class\s*=\s*(["'])([\s\S]*?)\1/.exec(tag.attributes)?.[2]
      stack.push({ name: tagName, utility: classes ? (SIBLING_MARGIN_UTILITY.exec(classes)?.[1] ?? null) : null, children: 0 })
    }
  }
  return later
}

export const SERVER_BINDING_BUILTINS = new Set([
  'true', 'false', 'null', 'undefined', 'Math', 'JSON', 'String', 'Number',
  'Array', 'Object', 'Date', 'parseInt', 'parseFloat',
])

function bindingCacheKey(contextKeys: readonly string[], expression: string): string {
  if (expression.includes('\u0000') || expression.includes('\u0001'))
    return JSON.stringify([contextKeys, expression])
  let key = `${expression}\u0001`
  for (let i = 0; i < contextKeys.length; i++) {
    const k = contextKeys[i]
    if (k.includes('\u0000') || k.includes('\u0001'))
      return JSON.stringify([contextKeys, expression])
    key += i === 0 ? k : `\u0000${k}`
  }
  return key
}

/**
 * Resolve a :class binding value to a class string.
 * Supports object syntax, array syntax, and string expressions.
 */
export function resolveClassBinding(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (let i = 0; i < value.length; i++) {
      const item = value[i]
      if (item) {
        const resolved = resolveClassBinding(item)
        if (resolved) parts.push(resolved)
      }
    }
    return parts.join(' ')
  }
  if (value && typeof value === 'object') {
    const parts: string[] = []
    const record = value as Record<string, unknown>
    for (const className in record) {
      if (Object.prototype.hasOwnProperty.call(record, className) && record[className])
        parts.push(className)
    }
    return parts.join(' ')
  }
  return value ? String(value) : ''
}

const SERVER_COLON_CANDIDATE_RE = /\s:([a-zA-Z_][\w-]*)\s*=\s*"/g
const SERVER_BINDING_ATTR_RE = /\s:([a-zA-Z_][\w-]*)\s*=\s*"([^"]*)"/g
const ROOT_IDENT_RE = /^([a-zA-Z_$][\w$]*)/
const DATA_NATIVE_RE = /data-native/i

function hasServerColonBindingCandidate(template: string): boolean {
  SERVER_COLON_CANDIDATE_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = SERVER_COLON_CANDIDATE_RE.exec(template)) !== null) {
    if (!isRuntimeOwnedColonAttr(match[1]))
      return true
  }
  return false
}

/**
 * Process server-side `:attr="expr"` bindings in a template.
 *
 * Called after server scripts have executed and before expression processing,
 * so the context contains all server-side variables.
 */
/** Where the `</textarea>` closing a textarea whose text starts at `from` begins, or -1. */
function findTextareaClose(html: string, from: number): number {
  const close = /<\/textarea\s*>/gi
  close.lastIndex = from
  return close.exec(html)?.index ?? -1
}

export function processServerBindings(
  template: string,
  context: Record<string, any>,
): string {
  // Quick check — skip scanning HTML tags completely when no non-runtime
  // double-quoted `:attr="..."` binding candidate exists (#1945).
  if (!template.includes(':') || !hasServerColonBindingCandidate(template)) {
    return template
  }

  // Match :attr="value" on HTML elements, skipping <script> and <style> blocks
  // natively via scanHtmlTags (and slicing attribute strings only for tags
  // that actually carry `:` or loop directives) (#1945).
  let output = template
  const hasLoops = hasLoopAssignment(template)
  const templateHasNative = template.includes('data-native') && DATA_NATIVE_RE.test(template)
  const tags = scanHtmlTags(
    template,
    undefined,
    bindingRanges(template, hasLoops, true),
  )
  const protectedRanges: Array<[number, number]> = []
  if (hasLoops) {
    for (const { start, end } of collectReactiveLoopScopes(tags))
      protectedRanges.push([start, end])
  }
  const clientOwnedNames = new Set([
    ...inheritedClientLoopNames(context),
    ...(Array.isArray(context.__stx_client_declared_names) ? context.__stx_client_declared_names as string[] : []),
  ])

  function isProtected(pos: number): boolean {
    for (let i = 0; i < protectedRanges.length; i++) {
      const range = protectedRanges[i]
      if (pos >= range[0] && pos < range[1])
        return true
    }
    return false
  }

  // Process :attr="expr" bindings on HTML elements
  // Match opening tags with colon-prefixed attributes
  // The shared quote-aware scanner bounds malformed tags and keeps the
  // self-closing slash separate from the attributes (#2043).
  const replacements: Array<{ start: number, end: number, replacement: string }> = []
  // A binding's generated function closes over no render data: values are
  // passed positionally on every call. Reuse identical expression/scope-shape
  // compiles within this render, but retain nothing across renders (#1945).
  const compiledBindings = new Map<string, (...args: unknown[]) => unknown>()
  const maxCompiledBindings = 256
  // The end of a textarea whose bound value replaced its text: nothing the
  // scanner reads inside that text is markup, so none of it is resolved.
  let consumedUntil = 0

  for (const tag of tags) {
    if (tag.closing || tag.start < consumedUntil) continue
    const rawAttrs = tag.attributes
    if (!rawAttrs || !rawAttrs.includes(':')) continue
    const lowerTag = tag.name.toLowerCase()
    if (lowerTag === 'script' || lowerTag === 'style' || isProtected(tag.start)) continue

    const attrs = rawAttrs
    // Native host props are JSON data, including computed option arrays and
    // geometry objects. DOM attributes retain their ordinary string contract.
    const nativeHost = templateHasNative && DATA_NATIVE_RE.test(attrs) && /(?:^|\s)data-native(?:\s|=|$)/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, ''))

    // A component's root carries the bindings its caller owns, named in
    // `data-stx-parent-bindings`: the component renderer already decided they
    // are the browser's (component-renderer.ts, emitClientReactiveAttrs).
    // Resolving them again here, against a context that does not know the
    // names a component's own client script declares, wrote the server's
    // value instead: SearchFilter's `query` became the request's query object,
    // and every dashboard search box showed "[object Object]".
    const parentOwned = attrs.includes('data-stx-parent-bindings')
      ? new Set((/(?:^|\s)data-stx-parent-bindings="([^"]*)"/.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean))
      : EMPTY_PARENT_BINDINGS

    // Find all :attr="expr" in this tag's attributes
    SERVER_BINDING_ATTR_RE.lastIndex = 0
    let attrMatch: RegExpExecArray | null
    let newAttrs = attrs
    let hadReplacement = false
    // A textarea's value is its text: browsers ignore a `value` attribute on
    // one, so `:value` resolved to an attribute rendered an empty field.
    let textareaText: string | undefined

    // eslint-disable-next-line no-cond-assign
    while ((attrMatch = SERVER_BINDING_ATTR_RE.exec(attrs)) !== null) {
      const attrName = attrMatch[1]
      const expression = attrMatch[2]

      /*
       * A directive is not an attribute (stacksjs/stx#1921-adjacent regression).
       *
       * `:href` names a real HTML attribute and resolves to one. `:if` does not
       * — it instructs the conditional processor, and the element never carries
       * an `if` attribute at any point. Resolving it wrote the CONDITION'S VALUE
       * into the markup and left the conditional unapplied, so `:if="empty"`
       * rendered `<p if="">` with the element still there.
       *
       * This pass could not match a real tag until its tag regex was fixed in
       * 0.2.173, which is why it surfaced then rather than when it was written.
       */
      if (isRuntimeOwnedColonAttr(attrName))
        continue

      // A native host takes its props as data from this pass, whoever owns
      // them (`nativeHost` above), so only a DOM root defers here.
      if (parentOwned.has(attrName) && !nativeHost)
        continue

      // Skip bindings that look like they're for client-side (signal calls, $store, etc.)
      if (expression.includes('()') && !expression.includes('.get(')
        || expression.includes('$store')
        || expression.includes('$ref')) {
        continue
      }

      // Check if the expression references any known context variable before
      // classifying attribute-quote context or scanning client-owned names (#1945).
      const identMatch = ROOT_IDENT_RE.exec(expression)
      if (identMatch
        && !Object.prototype.hasOwnProperty.call(context, identMatch[1])
        && !SERVER_BINDING_BUILTINS.has(identMatch[1])) {
        // Root identifier not in context — leave for client-side
        continue
      }

      // Check quote context only for candidates that would actually evaluate server-side.
      if (classifyHtmlInterpolation(attrs, attrMatch.index, true)?.kind === 'attribute')
        continue

      // Client declarations and enclosing loop variables belong to the caller,
      // even when a server/global helper has the same name. Component props
      // already retain that ownership; this later pass must not resolve them
      // again and replace a typed value with a DOM attribute string.
      if (readsAnyName(expression, clientOwnedNames))
        continue

      try {
        const rawKeys = Object.keys(context)
        const contextKeys: string[] = []
        const contextValues: unknown[] = []
        for (let i = 0; i < rawKeys.length; i++) {
          const key = rawKeys[i]
          if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !isUsableParamName(key))
            continue
          contextKeys.push(key)
          contextValues.push(context[key])
        }

        // Preserve parameter order in the key: the caller supplies values in
        // the corresponding contextValues order, and expressions may mutate
        // the context's shape between bindings.
        const compileKey = bindingCacheKey(contextKeys, expression)
        let fn = compiledBindings.get(compileKey)
        if (!fn) {
          // eslint-disable-next-line no-new-func
          fn = new Function(...contextKeys, `return (${expression})`) as (...args: unknown[]) => unknown
          if (compiledBindings.size >= maxCompiledBindings)
            compiledBindings.clear()
          compiledBindings.set(compileKey, fn)
        }
        const value = fn(...contextValues)

        // Handle :class specially (supports object/array syntax)
        if (attrName === 'class') {
          const classStr = escapeHtmlValue(resolveClassBinding(value))
          if (classStr) {
            // Merge with existing static class if present
            const existingClassMatch = newAttrs.match(/\sclass="([^"]*)"/)
            if (existingClassMatch) {
              newAttrs = newAttrs.replace(
                existingClassMatch[0],
                () => ` class="${existingClassMatch[1]} ${classStr}"`,
              )
            }
            else {
              newAttrs = newAttrs.replace(attrMatch[0], () => ` class="${classStr}"`)
            }
          }
          else {
            newAttrs = newAttrs.replace(attrMatch[0], '')
          }
          hadReplacement = true
          continue
        }

        // Handle boolean attributes
        if (BOOLEAN_ATTRS.has(attrName)) {
          if (value) {
            newAttrs = newAttrs.replace(attrMatch[0], ` ${attrName}`)
          }
          else {
            newAttrs = newAttrs.replace(attrMatch[0], '')
          }
          hadReplacement = true
          continue
        }

        if (attrName === 'value' && lowerTag === 'textarea') {
          newAttrs = newAttrs.replace(attrMatch[0], '')
          textareaText = value === null || value === undefined || value === false ? '' : String(value)
          hadReplacement = true
          continue
        }

        // Handle regular attributes
        if (value === null || value === undefined || value === false) {
          newAttrs = newAttrs.replace(attrMatch[0], '')
        }
        else {
          const serialized = nativeHost && typeof value === 'object' ? JSON.stringify(value) : String(value)
          const escaped = escapeAttributeValue(attrName, serialized)
          newAttrs = newAttrs.replace(attrMatch[0], () => ` ${attrName}="${escaped}"`)
        }
        hadReplacement = true
      }
      catch (error) {
        if (error instanceof UnsafeInterpolationContextError)
          throw error
        // Expression can't be evaluated server-side — leave for client
        continue
      }
    }

    if (hadReplacement) {
      const selfClose = tag.selfClosing ? ' /' : ''
      const tagName = tag.name
      const newTag = `<${tagName}${newAttrs.trimEnd()}${selfClose}>`
      const close = textareaText === undefined ? -1 : findTextareaClose(output, tag.end)
      if (close !== -1) {
        // The bound value wins over any text written between the tags, as it
        // does in the browser. A parser drops one newline that opens a
        // textarea's text, so a value starting with one is given another.
        const text = escapeHtmlValue(textareaText!)
        replacements.push({
          start: tag.start,
          end: close,
          replacement: `${newTag}${text.startsWith('\n') ? '\n' : ''}${text}`,
        })
        consumedUntil = close
      }
      else {
        replacements.push({
          start: tag.start,
          end: tag.end,
          replacement: newTag,
        })
      }
    }
  }

  // The tag scanner emitted disjoint ranges in source order. Preserve their
  // gaps and apply all resolved tags in one rebuild instead of materializing
  // the whole page once per binding-bearing tag (#1945).
  if (replacements.length > 0) {
    const chunks = new Array<string>(replacements.length * 2 + 1)
    let cursor = 0
    for (let i = 0; i < replacements.length; i++) {
      const { start, end, replacement } = replacements[i]
      chunks[i * 2] = output.slice(cursor, start)
      chunks[i * 2 + 1] = replacement
      cursor = end
    }
    chunks[replacements.length * 2] = output.slice(cursor)
    output = chunks.join('')
  }

  return output
}

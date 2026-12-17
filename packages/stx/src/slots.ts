/**
 * STX Slots Module
 *
 * Provides Vue-style named slots and scoped slots support.
 *
 * @module slots
 *
 * ## Named Slots
 *
 * Parent component:
 * ```html
 * <Card>
 *   <template #header>
 *     <h1>Title</h1>
 *   </template>
 *
 *   <p>Default slot content</p>
 *
 *   <template #footer>
 *     <button>Submit</button>
 *   </template>
 * </Card>
 * ```
 *
 * Child component (Card.stx):
 * ```html
 * <div class="card">
 *   <header>
 *     <slot name="header">Default Header</slot>
 *   </header>
 *   <main>
 *     <slot />
 *   </main>
 *   <footer>
 *     <slot name="footer" />
 *   </footer>
 * </div>
 * ```
 *
 * ## Scoped Slots
 *
 * Parent component:
 * ```html
 * <DataTable :items="users">
 *   <template #row="{ item, index }">
 *     <td>{{ index + 1 }}</td>
 *     <td>{{ item.name }}</td>
 *   </template>
 * </DataTable>
 * ```
 *
 * Child component (DataTable.stx):
 * ```html
 * <table>
 *   @foreach (items as item, index)
 *     <tr>
 *       <slot name="row" :item="item" :index="index">
 *         <td>{{ item }}</td>
 *       </slot>
 *     </tr>
 *   @endforeach
 * </table>
 * ```
 */

import type { StxOptions } from './types'
import { escapeHtml } from './expressions'
import { isExpressionSafe, createSafeFunction } from './safe-evaluator'
import { loopBoundNames, readsAnyName } from './loop-binding'

// =============================================================================
// Types
// =============================================================================

export interface SlotDefinition {
  /** Slot name (empty string for default slot) */
  name: string
  /** Slot content (the template) */
  content: string
  /** Scoped slot props binding (e.g., "{ item, index }") */
  propsBinding?: string
}

export interface SlotProps {
  [key: string]: unknown
}

export interface ParsedSlots {
  /** Default slot content */
  default: string
  /** Named slots */
  named: Map<string, SlotDefinition>
}

// =============================================================================
// Slot Parsing
// =============================================================================

/**
 * Find the matching closing </template> tag, handling nested templates.
 * Returns the index after the closing tag, or -1 if not found.
 */
function findMatchingTemplateClose(content: string, startIndex: number): number {
  let depth = 1
  let i = startIndex
  const openTag = '<template'
  const closeTag = '</template'

  while (i < content.length && depth > 0) {
    // Use indexOf to jump to next '<' instead of checking every character
    const nextLt = content.indexOf('<', i)
    if (nextLt === -1) break
    i = nextLt

    // Check for opening <template tags
    if (content.startsWith(openTag, i) && (i + openTag.length >= content.length || /[\s>\/]/.test(content[i + openTag.length]))) {
      depth++
      i += openTag.length
      continue
    }

    // Check for closing </template> tags
    if (content.startsWith(closeTag, i)) {
      // Find the closing >
      const closeEnd = content.indexOf('>', i + closeTag.length)
      if (closeEnd !== -1) {
        depth--
        if (depth === 0) {
          return closeEnd + 1
        }
        i = closeEnd + 1
        continue
      }
    }

    i++
  }

  return depth === 0 ? i : -1
}

interface NamedSlotRange {
  start: number
  end: number
  slotName: string
  content: string
  propsBinding?: string
}

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

function findTagEnd(content: string, startIndex: number): number {
  let quote: string | null = null
  for (let index = startIndex; index < content.length; index++) {
    const character = content[index]
    if (quote) {
      if (character === '\\') {
        index++
        continue
      }
      if (character === quote)
        quote = null
      continue
    }
    if (character === '"' || character === '\'') {
      quote = character
      continue
    }
    if (character === '>')
      return index + 1
  }
  return -1
}

/**
 * The index just past the close tag matching an element opened at
 * `startIndex` (the index just past its own open tag), or -1.
 *
 * Nested tags of the same name are counted, and each tag is consumed through
 * findTagEnd so a `>` inside a quoted attribute value does not end it early.
 */
function findMatchingElementClose(content: string, tagName: string, startIndex: number): number {
  const wanted = tagName.toLowerCase()
  let depth = 1
  let cursor = startIndex

  while (cursor < content.length) {
    const tagStart = content.indexOf('<', cursor)
    if (tagStart === -1)
      return -1

    if (content.startsWith('<!--', tagStart)) {
      const commentEnd = content.indexOf('-->', tagStart + 4)
      cursor = commentEnd === -1 ? content.length : commentEnd + 3
      continue
    }

    const tagEnd = findTagEnd(content, tagStart + 1)
    if (tagEnd === -1)
      return -1

    const tag = content.slice(tagStart, tagEnd)
    const tagMatch = tag.match(/^<\s*(\/?)\s*([a-zA-Z][\w-]*)/)
    if (tagMatch && tagMatch[2].toLowerCase() === wanted) {
      if (tagMatch[1] === '/') {
        depth--
        if (depth === 0)
          return tagEnd
      }
      else if (!/\/\s*>$/.test(tag)) {
        depth++
      }
    }
    cursor = tagEnd
  }
  return -1
}

interface SlotAttrRange {
  start: number
  end: number
  slotName: string
  element: string
}

const SLOT_ATTR_RE = /\bslot\s*=\s*(?:"([^"]+)"|'([^']+)')/i
const NAMED_SLOT_OPEN_RE = /^<template\s+(?:#([a-zA-Z][\w-]*)|v-slot:([a-zA-Z][\w-]*)|slot="([a-zA-Z][\w-]*)")(?:\s*=\s*"([^"]*)")?[^>]*>$/i
const TEMPLATE_TAG_PRECHECK_RE = /<template\s/i
const SLOT_TAG_NAME_RE = /^<\s*(\/?)\s*([a-zA-Z][\w-]*)/
const SELF_CLOSING_TAG_RE = /\/\s*>$/
const SCRIPT_CLOSE_TAG_RE = /<\/script>/gi
const STYLE_CLOSE_TAG_RE = /<\/style>/gi

function findRawTextClose(content: string, tagName: 'script' | 'style', fromIndex: number): number {
  const pattern = tagName === 'script' ? SCRIPT_CLOSE_TAG_RE : STYLE_CLOSE_TAG_RE
  pattern.lastIndex = fromIndex
  const match = pattern.exec(content)
  return match ? match.index : -1
}

/**
 * A `slot="name"` attribute names a slot of the component the element is a
 * DIRECT child of -- the rule findDirectNamedSlotTemplates already applies to
 * `<template #name>`.
 *
 * Two global regexes used to collect every `slot=` descendant at any depth, so
 * the outermost component consumed slots belonging to a nested one:
 * `<Outer><Card><i slot="t">X</i>body</Card></Outer>` dropped X entirely, and
 * when Outer declared a slot of the same name it rendered X in Outer instead.
 * An element carrying `slot=` inside a plain wrapper was likewise hoisted out
 * of the wrapper, which was then left empty. That reaches every nesting of two
 * slot-taking components, which is the ordinary Dialog/DialogPanel shape.
 *
 * Returned in source order, which is the order the children must render in.
 */
function findDirectSlotAttrElements(content: string): SlotAttrRange[] {
  if (!content.includes('<') || !SLOT_ATTR_RE.test(content))
    return []

  const found: SlotAttrRange[] = []
  const stack: string[] = []
  let cursor = 0

  while (cursor < content.length) {
    const tagStart = content.indexOf('<', cursor)
    if (tagStart === -1)
      break

    if (content.startsWith('<!--', tagStart)) {
      const commentEnd = content.indexOf('-->', tagStart + 4)
      cursor = commentEnd === -1 ? content.length : commentEnd + 3
      continue
    }

    const tagEnd = findTagEnd(content, tagStart + 1)
    if (tagEnd === -1)
      break

    const tag = content.slice(tagStart, tagEnd)
    const tagMatch = tag.match(SLOT_TAG_NAME_RE)
    if (!tagMatch) {
      cursor = tagEnd
      continue
    }

    const tagName = tagMatch[2].toLowerCase()
    if (tagMatch[1] === '/') {
      const matchingIndex = stack.lastIndexOf(tagName)
      if (matchingIndex !== -1)
        stack.splice(matchingIndex)
      cursor = tagEnd
      continue
    }

    const selfClosing = SELF_CLOSING_TAG_RE.test(tag)
    const slotMatch = stack.length === 0 ? tag.match(SLOT_ATTR_RE) : null
    if (slotMatch) {
      const slotName = slotMatch[1] || slotMatch[2]
      // The element keeps its own open tag, minus the slot= attribute that
      // addressed it. Rebuilding the tag from parsed attributes instead used to
      // reflow whitespace and drop the original quoting.
      const openTag = tag.replace(SLOT_ATTR_RE, '').replace(/\s+(?=\/?>$)/, '').replace(/\s{2,}/g, ' ')
      const closeEnd = selfClosing || VOID_ELEMENTS.has(tagName)
        ? -1
        : findMatchingElementClose(content, tagName, tagEnd)

      if (closeEnd === -1) {
        found.push({ start: tagStart, end: tagEnd, slotName, element: openTag })
        cursor = tagEnd
      }
      else {
        found.push({ start: tagStart, end: closeEnd, slotName, element: openTag + content.slice(tagEnd, closeEnd) })
        cursor = closeEnd
      }
      continue
    }

    if (!selfClosing && !VOID_ELEMENTS.has(tagName)) {
      stack.push(tagName)
      if (tagName === 'script' || tagName === 'style') {
        const rawClose = findRawTextClose(content, tagName, tagEnd)
        if (rawClose !== -1) {
          cursor = rawClose
          continue
        }
      }
    }
    cursor = tagEnd
  }

  return found
}

/**
 * Named slot templates belong to the component they are direct children of.
 * A global regex also collected templates owned by nested components. Removing
 * both an outer slot and one of its nested slots with source indices from the
 * original string corrupted everything after the outer range.
 */
function findDirectNamedSlotTemplates(content: string): NamedSlotRange[] {
  if (!TEMPLATE_TAG_PRECHECK_RE.test(content))
    return []

  const slots: NamedSlotRange[] = []
  const stack: string[] = []
  let cursor = 0

  while (cursor < content.length) {
    const tagStart = content.indexOf('<', cursor)
    if (tagStart === -1)
      break

    if (content.startsWith('<!--', tagStart)) {
      const commentEnd = content.indexOf('-->', tagStart + 4)
      cursor = commentEnd === -1 ? content.length : commentEnd + 3
      continue
    }

    const tagEnd = findTagEnd(content, tagStart + 1)
    if (tagEnd === -1)
      break

    const tag = content.slice(tagStart, tagEnd)
    const tagMatch = tag.match(SLOT_TAG_NAME_RE)
    if (!tagMatch) {
      cursor = tagEnd
      continue
    }

    const closing = tagMatch[1] === '/'
    const tagName = tagMatch[2].toLowerCase()
    if (closing) {
      const matchingIndex = stack.lastIndexOf(tagName)
      if (matchingIndex !== -1)
        stack.splice(matchingIndex)
      cursor = tagEnd
      continue
    }

    if (tagName === 'template' && stack.length === 0) {
      const slotMatch = tag.match(NAMED_SLOT_OPEN_RE)
      if (slotMatch) {
        const closeEnd = findMatchingTemplateClose(content, tagEnd)
        if (closeEnd !== -1) {
          const slotName = slotMatch[1] || slotMatch[2] || slotMatch[3]
          slots.push({
            start: tagStart,
            end: closeEnd,
            slotName,
            content: content.slice(tagEnd, closeEnd - '</template>'.length).trim(),
            propsBinding: slotMatch[4] || undefined,
          })
          cursor = closeEnd
          continue
        }
      }
    }

    const selfClosing = SELF_CLOSING_TAG_RE.test(tag)
    if (!selfClosing && !VOID_ELEMENTS.has(tagName)) {
      stack.push(tagName)
      if (tagName === 'script' || tagName === 'style') {
        const rawClose = findRawTextClose(content, tagName, tagEnd)
        if (rawClose !== -1) {
          cursor = rawClose
          continue
        }
      }
    }
    cursor = tagEnd
  }

  return slots
}

/**
 * Parse slot content from component children.
 *
 * Extracts:
 * - Default slot content (anything not in a template#name)
 * - Named slots from <template #name> or <template v-slot:name>
 * - Scoped slot bindings from <template #name="{ props }">
 */
export function parseSlots(childContent: string): ParsedSlots {
  const result: ParsedSlots = {
    default: '',
    named: new Map(),
  }

  if (!childContent.includes('<')) {
    result.default = childContent.trim()
    return result
  }

  let workingContent = childContent

  const slotsToRemove = findDirectNamedSlotTemplates(childContent)
  for (const slot of slotsToRemove) {
    result.named.set(slot.slotName, {
      name: slot.slotName,
      content: slot.content,
      propsBinding: slot.propsBinding,
    })
  }

  // Remove slots from working content in reverse order to preserve indices
  slotsToRemove.sort((a, b) => b.start - a.start)
  for (const slot of slotsToRemove) {
    workingContent = workingContent.slice(0, slot.start) + workingContent.slice(slot.end)
  }

  // Pass 2: Extract slot="name" attributes on direct children (Web Component style)
  // e.g., <h1 slot="header">Title</h1> or <img slot="icon" src="..." />
  const slotAttrElements = findDirectSlotAttrElements(workingContent)

  // Accumulate in SOURCE order. Several children may target one slot, and they
  // have to arrive in the order they were written; this loop used to run over
  // the descending sort below, which rendered them backwards.
  for (const item of slotAttrElements) {
    const existing = result.named.get(item.slotName)
    if (existing) {
      existing.content += item.element
    }
    else {
      result.named.set(item.slotName, { name: item.slotName, content: item.element })
    }
  }

  // Remove from working content back-to-front, so earlier indices stay valid.
  for (let i = slotAttrElements.length - 1; i >= 0; i--) {
    const item = slotAttrElements[i]
    workingContent = workingContent.slice(0, item.start) + workingContent.slice(item.end)
  }

  // Remaining content is the default slot
  result.default = workingContent.trim()

  return result
}

/**
 * Parse slot props from a slot element.
 *
 * Parses: <slot name="row" :item="item" :index="index" />
 * Returns: { name: 'row', props: { item: 'item', index: 'index' } }
 */
export function parseSlotElement(slotTag: string): {
  name: string
  props: Record<string, string>
  defaultContent: string
} {
  // Extract slot name
  const nameMatch = slotTag.match(/name\s*=\s*["']([^"']+)["']/)
  const name = nameMatch ? nameMatch[1] : ''

  // Extract props (attributes starting with :)
  const props: Record<string, string> = {}
  const propsRegex = /:([a-zA-Z][\w-]*)\s*=\s*["']([^"']+)["']/g
  let propMatch
  while ((propMatch = propsRegex.exec(slotTag)) !== null) {
    props[propMatch[1]] = propMatch[2]
  }

  // Extract default content (for <slot>default</slot>)
  const contentMatch = slotTag.match(/<slot[^>]*>([\s\S]*?)<\/slot>/i)
  const defaultContent = contentMatch ? contentMatch[1].trim() : ''

  return { name, props, defaultContent }
}

// =============================================================================
// Slot Rendering
// =============================================================================

/**
 * Render a slot with its content and props.
 *
 * @param slotDef - The slot definition from the parent
 * @param slotProps - Props passed from the child's <slot :prop="value">
 * @param defaultContent - Default content if no slot provided
 * @param context - The current template context
 */
export async function renderSlot(
  slotDef: SlotDefinition | undefined,
  slotProps: SlotProps,
  defaultContent: string,
  context: Record<string, unknown>,
): Promise<string> {
  // If no slot provided, use default content
  if (!slotDef) {
    return defaultContent
  }

  let content = slotDef.content

  // If this is a scoped slot, we need to inject the props into the content
  if (slotDef.propsBinding && Object.keys(slotProps).length > 0) {
    // Parse the props binding (e.g., "{ item, index }" or "props")
    const binding = slotDef.propsBinding.trim()

    // Create a new context with the slot props
    const slotContext = { ...context }
    const unresolved = new Set<string>()
    const resolved = new Set<string>()

    if (binding.startsWith('{') && binding.endsWith('}')) {
      // Destructured binding: { item, index }
      const propNames = binding
        .slice(1, -1)
        .split(',')
        .map(p => p.trim())
        .filter(Boolean)

      for (const propName of propNames) {
        // Handle renaming: { item: myItem }
        const [key, alias] = propName.split(':').map(s => s.trim())
        const actualKey = alias || key
        slotContext[actualKey] = slotProps[key]
        if (slotProps[key] !== undefined) {
          resolved.add(actualKey)
        }
        else {
          unresolved.add(actualKey)
        }
      }
    }
else {
      // Single binding: slotProps or props
      slotContext[binding] = slotProps
      if (Object.values(slotProps).some(value => value === undefined))
        unresolved.add(binding)
      else
        resolved.add(binding)
    }

    // Process the content with the slot context
    // We need to replace {{ expressions }} with the slot props
    content = processSlotExpressions(content, slotContext, unresolved, resolved)
  }

  return content
}

/**
 * Process expressions in slot content with the slot context.
 */
function processSlotExpressions(
  content: string,
  context: Record<string, unknown>,
  unresolved: Set<string>,
  resolved: Set<string>,
): string {
  // Replace {{ expression }} with evaluated values
  return content.replace(/\{\{\s*([^}]+)\s*\}\}/g, (match, expr: string) => {
    try {
      // Simple property access and expressions
      const trimmedExpr = expr.trim()
      if (readsAnyName(trimmedExpr, unresolved))
        return match
      // The caller already classified these as client expressions. Only a
      // resolved slot-local binding can make this pass their rightful owner.
      if (Array.isArray(context.__stx_preserved_client_expressions)
        && context.__stx_preserved_client_expressions.includes(trimmedExpr)
        && !readsAnyName(trimmedExpr, resolved))
        return match

      // Handle simple property access (item.name, index + 1, etc.)
      const result = evaluateSimpleExpression(trimmedExpr, context)
      // Client loop props and caller signals are unavailable during SSR.
      // Keep their expression for hydration rather than silently erasing it.
      if (result === undefined)
        return match
      return escapeHtml(String(result ?? ''))
    }
catch {
      // If evaluation fails, return the original expression
      return `{{ ${expr} }}`
    }
  })
}

/**
 * Evaluate a simple expression in a context.
 */
function evaluateSimpleExpression(
  expr: string,
  context: Record<string, unknown>,
): unknown {
  // Handle simple cases without creating a function
  // Property access: item.name
  if (/^[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)*$/.test(expr)) {
    const parts = expr.split('.')
    let value: unknown = context
    for (const part of parts) {
      if (value && typeof value === 'object' && part in value) {
        value = (value as Record<string, unknown>)[part]
      }
else {
        return undefined
      }
    }
    return value
  }

  // Simple arithmetic: index + 1
  const arithmeticMatch = expr.match(/^([a-zA-Z_$][\w$]*)\s*([+\-*/])\s*(\d+)$/)
  if (arithmeticMatch) {
    const [, varName, op, numStr] = arithmeticMatch
    const varValue = context[varName]
    const num = parseInt(numStr, 10)
    if (typeof varValue === 'number') {
      switch (op) {
        case '+': return varValue + num
        case '-': return varValue - num
        case '*': return varValue * num
        case '/': return varValue / num
      }
    }
  }

  // For more complex expressions, use safe evaluation
  try {
    if (!isExpressionSafe(expr)) {
      return undefined
    }
    const fn = createSafeFunction(expr, Object.keys(context))
    return fn(...Object.values(context))
  }
catch {
    return undefined
  }
}

// =============================================================================
// Slot Processing in Templates
// =============================================================================

/**
 * Process all slots in a component template.
 *
 * Replaces <slot> elements with the appropriate content from parsed slots.
 */
export async function processSlots(
  template: string,
  parsedSlots: ParsedSlots,
  context: Record<string, unknown>,
  runtimeOwner?: string,
): Promise<string> {
  let result = template

  async function renderOutlet(name: string, attrs: string, defaultContent?: string): Promise<string> {
    const slotDef = parsedSlots.named.get(name)
    const defaultFallback = defaultContent?.trim() || ''

    // Parse props from the slot element
    const propsStr = attrs || ''
    const props: SlotProps = {}
    const expressions: Array<[string, string]> = []
    const propsRegex = /:([a-zA-Z_$][\w$-]*)\s*=\s*["']([^"']+)["']/g
    let propMatch
    while ((propMatch = propsRegex.exec(propsStr)) !== null) {
      const propName = propMatch[1]
      const propExpr = propMatch[2]
      // Evaluate the prop expression in the current context
      props[propName] = evaluateSimpleExpression(propExpr, context)
      expressions.push([propName, propExpr])
    }

    if (runtimeOwner !== undefined && slotDef?.propsBinding && Object.values(props).some(value => value === undefined)) {
      // Lower a reactive outlet to a transparent, keyed singleton scope. The
      // existing loop machinery retains its nodes, updates its prop signal,
      // hydrates nested components and owns disposal on both targets.
      const binding = slotDef.propsBinding.trim()
      const names = loopBoundNames(`${binding} in []`)
      let local = '__stx_slot_props'
      while (names.includes(local)) local += '_'
      const source = expressions.map(([key, expression]) => {
        const value = props[key]
        let serialized: string | undefined
        try { serialized = value === undefined ? undefined : JSON.stringify(value) }
        catch { /* A nonserializable value must be evaluated on the client. */ }
        return `${JSON.stringify(key)}:(${serialized ?? expression})`
      }).join(',')
      const scope = escapeHtml(JSON.stringify({ binding, names, owner: runtimeOwner }))
      const list = escapeHtml(`${local} in [{${source}}]`)
      return `<template :for="${list}" data-stx-slot-binding="${encodeURIComponent(binding)}" data-stx-slot-scope="${scope}">${slotDef.content}</template>`
    }

    return await renderSlot(slotDef, props, defaultFallback, context)
  }

  // Process named slots with props: <slot name="row" :item="item">fallback</slot>
  const namedSlotRegex = /<slot\s+name\s*=\s*["']([^"']+)["']([^>]*?)(?:\/>|>([\s\S]*?)<\/slot>)/gi
  result = await replaceAsync(result, namedSlotRegex, (_match, name, attrs, defaultContent) =>
    renderOutlet(name, attrs, defaultContent))

  /*
   * The default slot: <slot />, <slot></slot>, <slot>fallback</slot>, and the
   * same three carrying bound props - <slot :striped="striped" />.
   *
   * The pattern used to be /<slot\s*(?:\/>|>…)/, which requires the tag name to
   * be followed by nothing but whitespace. A default slot with any attribute
   * therefore matched neither this nor the named-slot pattern above, which
   * requires name=. So it was never substituted: the caller's children were
   * dropped and a literal <slot …> element was emitted into the page. Nine
   * components in @stacksjs/components are written that way, so nine rendered
   * as empty shells - <Table> produced a <table> with no rows in it no matter
   * what you put inside. Silent: no throw, no warning. stacksjs/stx#1975
   *
   * Quoted attribute values are consumed as a unit so a > inside one cannot
   * end the tag early, the same way the component tag matcher does it (#1771).
   */
  const defaultSlotRegex = /<slot\b((?:"[^"]*"|'[^']*'|[^>"'])*?)\s*(?:\/>|>([\s\S]*?)<\/slot>)/gi

  // An explicit #default slot receives the same props as a named slot. Plain
  // child markup has no binding, so it can still use synchronous replacement.
  if (parsedSlots.named.has('default'))
    return replaceAsync(result, defaultSlotRegex, async (match, attrs, defaultContent) =>
      /\bname\s*=/.test(attrs) ? match : renderOutlet('default', attrs, defaultContent))

  result = result.replace(defaultSlotRegex, (match, attrs: string, defaultContent) => {
    // Named slots are handled above. Tested on the ATTRIBUTES rather than on
    // the whole match, which includes the fallback content: a default slot
    // whose fallback contained an input with a name attribute used to be
    // skipped as though it were a named slot.
    if (/\bname\s*=/.test(attrs || '')) return match

    const fallback = defaultContent?.trim() || ''
    return parsedSlots.default || fallback
  })

  return result
}

/**
 * Helper for async regex replacement.
 */
async function replaceAsync(
  str: string,
  regex: RegExp,
  asyncFn: (...args: string[]) => Promise<string>,
): Promise<string> {
  const promises: Promise<string>[] = []
  const matches: { match: string; index: number }[] = []

  str.replace(regex, (match, ...args) => {
    const index = args[args.length - 2] as number
    matches.push({ match, index })
    promises.push(asyncFn(match, ...args.slice(0, -2)))
    return match
  })

  const results = await Promise.all(promises)

  // Replace in reverse order to preserve indices
  let result = str
  for (let i = matches.length - 1; i >= 0; i--) {
    const { match, index } = matches[i]
    result = result.slice(0, index) + results[i] + result.slice(index + match.length)
  }

  return result
}

// =============================================================================
// Integration with Component Rendering
// =============================================================================

/**
 * Extract named slots from component children content.
 * This is called when processing a component to separate slot content.
 */
export function extractSlotContent(childContent: string): {
  defaultSlot: string
  namedSlots: Map<string, SlotDefinition>
} {
  const parsed = parseSlots(childContent)
  return {
    defaultSlot: parsed.default,
    namedSlots: parsed.named,
  }
}

/**
 * Apply slots to a component template.
 * This replaces <slot> elements with the provided slot content.
 */
export async function applySlots(
  componentTemplate: string,
  defaultSlotContent: string,
  namedSlots: Map<string, SlotDefinition>,
  context: Record<string, unknown>,
  runtimeOwner?: string,
): Promise<string> {
  const parsedSlots: ParsedSlots = {
    default: defaultSlotContent,
    named: namedSlots,
  }

  return await processSlots(componentTemplate, parsedSlots, context, runtimeOwner)
}

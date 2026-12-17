/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Module for processing loop directives (@foreach, @for, @while, @forelse)
 *
 * Supports loop control directives:
 * - `@break` - Exit the loop immediately
 * - `@break(condition)` - Exit if condition is true
 * - `@continue` - Skip to next iteration
 * - `@continue(condition)` - Skip if condition is true
 *
 * @foreach syntax variants:
 * - `@foreach(items as item)` - Basic iteration
 * - `@foreach(items as index => item)` - With index variable
 *
 * @example Basic iteration
 * ```html
 * @foreach(items as item)
 *   {{ item.name }}
 * @endforeach
 * ```
 *
 * @example With index variable
 * ```html
 * @foreach(items as index => item)
 *   {{ index }}: {{ item.name }}
 *   @if(index === 0)
 *     (first item)
 *   @endif
 * @endforeach
 * ```
 *
 * @example With loop control
 * ```html
 * @foreach(items as item)
 *   @if(item.skip)
 *     @continue
 *   @endif
 *   @if(item.stop)
 *     @break
 *   @endif
 *   {{ item.name }}
 * @endforeach
 * ```
 */

import { shouldYieldDuringRendering, yieldDuringRendering } from './performance-utils'
import { loopBoundNames, parseLoopBinding, readsAnyName } from './loop-binding'
import { bindLoopValuesForClient, settleElementAttributes } from './loop-client-values'
import { extractClientSignalNames } from './signal-processing'
import type { StxOptions } from './types'
import { processConditionals } from './conditionals'
import { splitTopLevelArgs } from './directive-arguments'
import { ErrorCodes, inlineError } from './error-handling'
import { canUseCompiledDoubleFastPath, escapeInterpolatedHtmlValue, findMustacheEnd, getCompiledDoubleTemplate, processExpressions, renderCompiledDoubleTemplate, replaceInterpolations } from './expressions'
import { findDirectiveBlocks, findMatchingDelimiter, findMatchingEndTag } from './parser'
import { createSafeFunction, freeIdentifiers, isExpressionSafe, isForExpressionSafe, isUsableParamName, SANITIZE_CACHE, safeEvaluate, safeEvaluateObject, SIMPLE_PATH_MISS, tryEvaluateSimplePath } from './safe-evaluator'

function safeContextParams(
  context: Record<string, any>,
  reserved?: ReadonlySet<string>,
): { keys: string[], values: unknown[] } {
  const keys: string[] = []
  const values: unknown[] = []
  for (const key of Object.keys(context)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !isUsableParamName(key))
      continue
    if (reserved?.has(key))
      continue
    keys.push(key)
    values.push(context[key])
  }
  return { keys, values }
}

const FOR_LOOP_RESERVED = new Set(['__stxRenderLoopValue'])
const RECURSIVE_FOR_RESERVED = new Set(['__renderIteration'])
const WHILE_LOOP_RESERVED = new Set(['__stxRenderLoopValue', '__stx_while_result', '__stx_while_max', '__stx_while_iter'])

// Default loop configuration
const DEFAULT_MAX_WHILE_ITERATIONS = 1000
const DEFAULT_USE_ALT_LOOP_VARIABLE = false

/** Decide conditional includes while the loop bindings are still in scope. */
function resolveIterationIncludes(content: string, context: Record<string, any>): string {
  let output = ''
  let cursor = 0

  for (const match of content.matchAll(/@(includeWhen|includeUnless)\s*\(/g)) {
    const start = match.index
    if (start < cursor) continue
    const open = start + match[0].length - 1
    const close = findMatchingDelimiter(content, '(', ')', open)
    if (close < 0) continue
    const [condition, path, data, ...extra] = splitTopLevelArgs(content.slice(open + 1, close))
    if (!condition || !path || !/^(['"])[^'"]+\1$/.test(path) || extra.length) continue

    try {
      const expression = `Boolean(${condition})`
      const result = isExpressionSafe(expression)
        ? createSafeFunction(expression, Object.keys(context))(...Object.values(context))
        : safeEvaluate(expression, context)
      output += content.slice(cursor, start)
      if (Boolean(result) === (match[1] === 'includeWhen'))
        output += `@include(${path}${data ? `, ${data}` : ''})`
      cursor = close + 1
    }
    catch {
      // Let the include pass report invalid conditions as usual.
    }
  }

  return output + content.slice(cursor)
}

/**
 * Resolve `@include('x', { … })` data maps against the current loop iteration.
 *
 * Includes are resolved long after loops expand, against the PAGE context — so
 * a data map naming the loop variable evaluated to nothing and the partial
 * rendered empty, silently (stacksjs/stx#1844). Freezing the map to a literal
 * here is the same trick steps 6 and 7 already use for `:prop` and `@component`
 * props, for the same reason.
 *
 * A map that does not reference anything in the iteration is left untouched, so
 * an include outside a loop, or one passing only page-level values, keeps its
 * original expression and its original behaviour.
 */
function preEvaluateIncludeData(content: string, ctx: Record<string, any>): string {
  content = resolveIterationIncludes(content, ctx)
  const pattern = /@(include|partial)\s*\(\s*(['"])([^'"]+)\2\s*,\s*/g
  let result = ''
  let lastIndex = 0
  let match: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((match = pattern.exec(content)) !== null) {
    const argsStart = match.index + match[0].length
    // findMatchingDelimiter counts depth from startPos, so it has to begin ON
    // the open paren — anywhere after it and depth never reaches 1.
    const openParen = match.index + match[0].indexOf('(')
    const close = findMatchingDelimiter(content, '(', ')', openParen)
    if (close === -1)
      continue

    const varsString = content.slice(argsStart, close).trim()
    if (!varsString)
      continue

    // Only rewrite when the map actually reads something the iteration owns;
    // otherwise leave the author's expression exactly as written.
    let touchesLoopVar = false
    const identRe = /(?:^|[^\w$.])([a-zA-Z_$][\w$]*)(?![\w$])/g
    let identMatch: RegExpExecArray | null
    while ((identMatch = identRe.exec(varsString)) !== null) {
      if (Object.prototype.hasOwnProperty.call(ctx, identMatch[1])) {
        touchesLoopVar = true
        break
      }
    }
    if (!touchesLoopVar)
      continue

    let frozen: string
    try {
      const evaluated = safeEvaluateObject(varsString, ctx)
      if (!evaluated || typeof evaluated !== 'object')
        continue
      frozen = JSON.stringify(evaluated)
    }
    catch {
      continue
    }

    result += content.slice(lastIndex, argsStart) + frozen
    lastIndex = close
    pattern.lastIndex = close
  }

  return lastIndex === 0 ? content : result + content.slice(lastIndex)
}

/**
 * Pre-evaluate @component props during loop iteration so that loop variables
 * are resolved before the component directive is processed later.
 *
 * Transforms: @component('Name', { label: item.label, value: item.count })
 * Into:       @component('Name', { "label": "Active", "value": 42 })
 */
function preEvaluateComponentProps(content: string, ctx: Record<string, any>): string {
  const componentPat = /@component\s*\(/g
  let result = content
  let match: RegExpExecArray | null

  // Process from end to start to preserve indices
  const replacements: Array<{ start: number, end: number, replacement: string }> = []

  while ((match = componentPat.exec(result)) !== null) {
    const cStart = match.index
    const openP = cStart + match[0].length - 1
    let d = 1
    let p = openP + 1
    while (p < result.length && d > 0) {
      if (result[p] === '(') d++
      else if (result[p] === ')') { d--; if (d === 0) break }
      p++
    }
    if (d !== 0) continue
    const innerArgs = result.substring(openP + 1, p)
    const directiveEnd = p + 1

    // Parse: 'componentPath', optional { props }
    const pathMatch = innerArgs.match(/^\s*['"]([^'"]+)['"]/)
    if (!pathMatch) continue
    const componentPath = pathMatch[1]
    const afterPath = innerArgs.slice(pathMatch[0].length)
    const propsMatch = afterPath.match(/^\s*,\s*/)
    if (!propsMatch) continue // no props to evaluate

    const propsString = afterPath.slice(propsMatch[0].length).trim()
    if (!propsString) continue

    try {
      // Evaluate the props object with the current loop context
      const evaluated = safeEvaluateObject(propsString, ctx)
      // Serialize as JSON so that values are literal when processed later
      const serialized = JSON.stringify(evaluated)
      const replacement = `@component('${componentPath}', ${serialized})`
      replacements.push({ start: cStart, end: directiveEnd, replacement })
    }
    catch {
      // If evaluation fails, leave as-is for later error handling
      continue
    }
  }

  // Apply replacements from end to start
  for (let i = replacements.length - 1; i >= 0; i--) {
    const { start, end, replacement } = replacements[i]
    result = result.substring(0, start) + replacement + result.substring(end)
  }

  return result
}

/**
 * Replace directive calls with balanced parenthesis matching.
 * Handles expressions with nested parens like @break(items.find(x => x.done)).
 */
function replaceWithBalancedParens(
  template: string,
  directive: string,
  callback: (expr: string) => string,
): string {
  let result = template
  const pattern = new RegExp(`${directive.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\(`)
  let match: RegExpExecArray | null

  while ((match = pattern.exec(result)) !== null) {
    const start = match.index
    const openParen = start + match[0].length - 1
    let depth = 1
    let pos = openParen + 1
    let inStr: string | null = null
    let esc = false
    while (pos < result.length && depth > 0) {
      const c = result[pos]
      if (esc) { esc = false; pos++; continue }
      if (c === '\\' && inStr) { esc = true; pos++; continue }
      if (inStr) {
        if (c === inStr) inStr = null
        pos++; continue
      }
      if (c === '"' || c === '\'' || c === '`') { inStr = c; pos++; continue }
      if (c === '(') depth++
      else if (c === ')') { depth--; if (depth === 0) break }
      pos++
    }
    if (depth !== 0) break
    const expr = result.substring(openParen + 1, pos)
    const replacement = callback(expr)
    result = result.substring(0, start) + replacement + result.substring(pos + 1)
  }
  return result
}

// =============================================================================
// Dynamic Prop Binding Processing
// =============================================================================

/**
 * Process :prop="expression" and :prop (shorthand) bindings within loop content.
 * Evaluates expressions against the loop context and converts them to
 * __stx_prop="serialized_json" format so components can receive the data.
 *
 * Shorthand syntax: :propName is equivalent to :propName="propName"
 * This allows cleaner code when the prop name matches the variable name.
 *
 * @param content - The content to process
 * @param context - The current loop iteration context
 * @returns Content with bindings evaluated and serialized
 */
const SHORTHAND_PROP_RE = /:([a-zA-Z_][a-zA-Z0-9_-]*)(?=\s+[^=]|\s*\/?>|\s*$)/g
const BOUND_PROP_RE = /:([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*"([^"]*)"/g

function processPropBindings(content: string, context: Record<string, any>): string {
  let result = content

  // First, expand shorthand :prop to :prop="prop"
  // Match :propName that is NOT followed by = (with optional whitespace)
  // The prop must be followed by whitespace, /> or > (end of tag attributes)
  SHORTHAND_PROP_RE.lastIndex = 0
  result = result.replace(SHORTHAND_PROP_RE, (match, propName) => {
    // Only expand if the prop name exists in context
    if (propName in context) {
      return `:${propName}="${propName}"`
    }
    // Keep original if not in context (might be processed later)
    return match
  })

  // Now process all :prop="expression" bindings
  let contextKeys: string[] | null = null
  let contextValues: unknown[] | null = null
  const clientSignals: string[] | undefined = Array.isArray(context.__stx_client_signal_names) && context.__stx_client_signal_names.length > 0
    ? context.__stx_client_signal_names
    : undefined
  BOUND_PROP_RE.lastIndex = 0
  result = result.replace(BOUND_PROP_RE, (match, propName, expression) => {
    try {
      if (clientSignals && readsAnyName(expression, clientSignals))
        return match

      let value: unknown
      const simpleVal = tryEvaluateSimplePath(expression.trim(), context)
      if (simpleVal !== SIMPLE_PATH_MISS && simpleVal !== undefined) {
        value = simpleVal
      }
      else {
        // Evaluate the expression in the loop context using safe evaluation
        if (contextKeys === null || contextValues === null) {
          contextKeys = Object.keys(context)
          contextValues = new Array<unknown>(contextKeys.length)
          for (let i = 0; i < contextKeys.length; i++)
            contextValues[i] = context[contextKeys[i]]
        }
        let missingBinding = false
        const evaluator = createSafeFunction(expression, contextKeys, () => { missingBinding = true })
        value = evaluator(...contextValues)
        // Missing client state can still produce a serializable value: an
        // unknown selection compared with a loop value evaluates to false, and
        // a nullish expression can produce a fallback. Keep those bindings live
        // rather than freezing the evaluator's missing-identifier retry result.
        if (missingBinding)
          return match
      }

      // Serialize the value to JSON, then base64-encode it. base64 contains no
      // quotes, backslashes or angle brackets, so the payload survives both
      // HTML attribute quoting and `parseMultilineAttributes` (which strips
      // backslash escapes) without corruption. The previous HTML-entity scheme
      // lost JSON string escaping like \" — breaking any value containing a
      // double quote. The __stx_ prefix marks it as pre-evaluated.
      const serialized = JSON.stringify(value)

      // `JSON.stringify` returns the VALUE `undefined` — not a string — for
      // undefined, functions and symbols. `Buffer.from(undefined)` then threw,
      // the catch below kept the original `:prop="expr"`, and that raw binding
      // travelled all the way to the browser as a client-reactive prop
      // referencing a loop variable which exists only on the server. stx's own
      // hydration invariant caught it there and logged "expression(s) never
      // evaluated" on every page load, once per absent prop, forever.
      //
      // Two different things produce `undefined` here and they must not be
      // conflated. `item.label` on an item with no label EVALUATED, and the
      // answer is "no value" — dropping the attribute is exactly right, since a
      // prop that is not provided is what `$props.x ?? fallback` expects.
      // `unknownVar.property` did NOT evaluate: the safe evaluator returns
      // undefined for a name it has no binding for rather than throwing, and
      // that binding has to survive for a later pass to resolve.
      //
      // Free identifiers tell them apart. Every name the expression reads from
      // its scope is either in this iteration's context or it is not.
      if (serialized === undefined) {
        const unresolved = freeIdentifiers(expression).some(name => !(name in context))
        if (!unresolved)
          return ''
        return match
      }

      const encoded = Buffer.from(serialized, 'utf8').toString('base64')

      return `__stx_${propName}="${encoded}"`
    }
    catch (error) {
      // If evaluation fails, keep the original binding for later processing
      return match
    }
  })

  return result
}

// =============================================================================
// Loop Control Markers
// =============================================================================

/**
 * Special markers used to communicate break/continue from processed content
 */
const BREAK_MARKER = '<!--__STX_BREAK__-->'
const CONTINUE_MARKER = '<!--__STX_CONTINUE__-->'

/** Resolve controls in source order, outside interpolation expressions.
 * Stop at the first active control so later conditions have no side effects.
 */
function processLoopControl(content: string, context: Record<string, any>): string {
  const tokens = /\{\{\{?|\{!!|@(break|continue)(?![\w$])/g
  let result = ''
  let cursor = 0
  for (let match = tokens.exec(content); match; match = tokens.exec(content)) {
    if (!match[1]) {
      const braces = match[0].length === 3 && match[0] === '{{{' ? 3 : 2
      const end = match[0] === '{!!' ? content.indexOf('!!}', tokens.lastIndex) : findMustacheEnd(content, match.index, braces)
      if (end < 0) break
      tokens.lastIndex = end + (match[0] === '{!!' ? 3 : braces)
      continue
    }
    let end = tokens.lastIndex
    let shouldStop = true
    const suffix = /^\s*\(/.exec(content.slice(end))
    if (suffix) {
      const open = end + suffix[0].length - 1
      const close = findMatchingDelimiter(content, '(', ')', open)
      if (close < 0) break
      end = close + 1
      try {
        const expression = `!!(${content.slice(open + 1, close).trim()})`
        shouldStop = isExpressionSafe(expression)
          ? Boolean(createSafeFunction(expression, Object.keys(context))(...Object.values(context)))
          : Boolean(safeEvaluate(expression, context))
      }
      catch {
        shouldStop = false
      }
    }
    result += content.slice(cursor, match.index)
    if (shouldStop) return result + (match[1] === 'break' ? BREAK_MARKER : CONTINUE_MARKER)
    cursor = end
    tokens.lastIndex = end
  }
  return result + content.slice(cursor)
}

/** Compile authored loop text without changing literal backslashes or bypassing
 * the normal interpolation context escaping. Keep expressions out of the text
 * escaping pass so nested object literals and template strings remain valid.
 */
function compileLoopContent(content: string): string {
  const literal = (text: string) => text.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  let body = ''
  let cursor = 0
  replaceInterpolations(content, (match, expr, offset) => {
    body += convertLoopControlToJS(literal(content.slice(cursor, offset)))
    body += `\${__stxRenderLoopValue(${offset}, (${expr}), ${match.length})}`
    cursor = offset + match.length
    return match
  })
  return body + convertLoopControlToJS(literal(content.slice(cursor)))
}

function renderLoopValue(content: string, offset: number, value: any, length: number): string {
  return escapeInterpolatedHtmlValue(content, offset, value == null ? '' : String(value), false, length)
}

/**
 * Convert @break/@continue directives to JavaScript statements for @for/@while loops.
 * These loops execute as JavaScript, so we need native break/continue.
 *
 * @param content - Loop body content
 * @returns Content with directives converted to JS statements
 */
function convertLoopControlToJS(content: string): string {
  let result = content

  // Convert @break(condition) to JavaScript: if (condition) { break; } — balanced parens
  // Validate conditions through safe evaluator to prevent code injection
  result = replaceWithBalancedParens(result, '@break', (condition) => {
    const trimmed = condition.trim()
    if (!isForExpressionSafe(trimmed)) {
      return '' // Silently skip unsafe break conditions
    }
    return `\`; if (${trimmed}) { break; } result += \``
  })

  // Convert @continue(condition) to JavaScript: if (condition) { continue; } — balanced parens
  result = replaceWithBalancedParens(result, '@continue', (condition) => {
    const trimmed = condition.trim()
    if (!isForExpressionSafe(trimmed)) {
      return '' // Silently skip unsafe continue conditions
    }
    return `\`; if (${trimmed}) { continue; } result += \``
  })

  // Convert unconditional @break to JavaScript break
  result = result.replace(/@break(?!\()/g, '`; break; result += `')

  // Convert unconditional @continue to JavaScript continue
  result = result.replace(/@continue(?!\()/g, '`; continue; result += `')

  return result
}

// =============================================================================
// Forelse Processing (balanced parsing)
// =============================================================================

/**
 * Find the next outermost @forelse block using balanced parsing.
 * Returns null if no (outermost) @forelse found.
 */
function findOutermostForelse(template: string): {
  start: number
  end: number
  arrayExpr: string
  itemVar: string
  foreachContent: string
  emptyContent: string
} | null {
  const forelseRegex = /@forelse\s*\(/g
  let match

  // Pre-compute foreach depth at each position for O(n) performance
  // Build sorted event list once, then binary search for depth at any position
  const foreachEvents: { pos: number, delta: number }[] = []
  const foreachOpenScan = /@foreach\s*\(/g
  const foreachCloseScan = /@endforeach/g
  let scanM: RegExpExecArray | null
  while ((scanM = foreachOpenScan.exec(template)) !== null) foreachEvents.push({ pos: scanM.index, delta: 1 })
  while ((scanM = foreachCloseScan.exec(template)) !== null) foreachEvents.push({ pos: scanM.index, delta: -1 })
  foreachEvents.sort((a, b) => a.pos - b.pos)
  // Build prefix depth array
  const depthAtEvent: { pos: number, depth: number }[] = []
  let runningDepth = 0
  for (const ev of foreachEvents) {
    runningDepth += ev.delta
    depthAtEvent.push({ pos: ev.pos, depth: runningDepth })
  }
  function getForeachDepthAt(position: number): number {
    // Binary search for largest event pos <= position
    let lo = 0, hi = depthAtEvent.length - 1, result = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (depthAtEvent[mid].pos <= position) { result = depthAtEvent[mid].depth; lo = mid + 1 }
      else hi = mid - 1
    }
    return result
  }

  while ((match = forelseRegex.exec(template)) !== null) {
    // Check if this @forelse is inside an unclosed @foreach block (O(log n) lookup)
    if (getForeachDepthAt(match.index) > 0) {
      // This @forelse is inside a @foreach — skip it, let foreach iteration handle it
      continue
    }

  const forelseStart = match.index
  const openParen = match.index + match[0].length - 1

  // Find balanced closing paren
  let parenDepth = 1
  let pos = openParen + 1
  let closeParen = -1
  while (pos < template.length && parenDepth > 0) {
    if (template[pos] === '(') parenDepth++
    else if (template[pos] === ')') {
      parenDepth--
      if (parenDepth === 0) { closeParen = pos; break }
    }
    pos++
  }
  if (closeParen === -1) continue

  const params = template.substring(openParen + 1, closeParen)
  const binding = parseLoopBinding(params)
  if (!binding) continue

  const { arrayExpr, itemVar } = binding
  const contentStart = closeParen + 1

  // Find matching @endforelse using depth tracking
  let depth = 1
  let searchPos = contentStart
  const nestedForelseRegex = /@forelse\s*\(/g
  const endForelseRegex = /@endforelse/g
  let endForelsePos = -1

  while (depth > 0 && searchPos < template.length) {
    nestedForelseRegex.lastIndex = searchPos
    endForelseRegex.lastIndex = searchPos
    const nextOpen = nestedForelseRegex.exec(template)
    const nextClose = endForelseRegex.exec(template)
    if (!nextClose) break
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth++
      searchPos = nextOpen.index + nextOpen[0].length
    }
else {
      depth--
      if (depth === 0) { endForelsePos = nextClose.index; break }
      searchPos = nextClose.index + '@endforelse'.length
    }
  }
  if (endForelsePos === -1) continue

  const fullContent = template.substring(contentStart, endForelsePos)
  const fullEnd = endForelsePos + '@endforelse'.length

  // Find @empty at the top level — use indexOf to jump to @ positions instead of O(n²) per-char
  let emptyPos = -1
  let nestedDepth = 0
  let searchI = 0
  while (searchI < fullContent.length) {
    const atPos = fullContent.indexOf('@', searchI)
    if (atPos === -1) break
    const remaining = fullContent.substring(atPos)
    if (/^@forelse\s*\(/.test(remaining)) {
      nestedDepth++
      searchI = atPos + 1
    }
else if (remaining.startsWith('@endforelse')) {
      nestedDepth--
      searchI = atPos + '@endforelse'.length
    }
else if (nestedDepth === 0 && remaining.startsWith('@empty')) {
      // @empty(expr) ... @endempty in a row is the conditional, not the @forelse separator (#2104)
      const isConditional = /^@empty[ \t]*\(/.test(remaining) && findMatchingEndTag(fullContent, 'empty', 'endempty', atPos + 6) !== -1
      if ((fullContent.length <= atPos + 6 || !/[a-z]/i.test(fullContent[atPos + 6])) && !isConditional) {
        emptyPos = atPos
        break
      }
      searchI = atPos + 1
    }
else {
      searchI = atPos + 1
    }
  }

  if (emptyPos === -1) {
    // No @empty found, skip to next @forelse
    continue
  }

  return {
    start: forelseStart,
    end: fullEnd,
    arrayExpr,
    itemVar,
    foreachContent: fullContent.substring(0, emptyPos),
    emptyContent: fullContent.substring(emptyPos + '@empty'.length),
  }
  } // end while loop over forelseRegex matches

  return null
}

/**
 * Process only outermost @forelse blocks.
 * Inner @forelse blocks are left for the @foreach processor to handle during iteration.
 */
function processForelse(template: string, context: Record<string, any>): string {
  let output = template

  while (true) {
    const found = findOutermostForelse(output)
    if (!found) break

    const { start, end, arrayExpr, itemVar, foreachContent, emptyContent } = found

    try {
      let array: unknown
      const trimmedForelseArray = arrayExpr.trim()
      const fastForelseArray = tryEvaluateSimplePath(trimmedForelseArray, context)
      if (fastForelseArray !== SIMPLE_PATH_MISS) {
        array = fastForelseArray
      }
      else if (isExpressionSafe(trimmedForelseArray)) {
        const arrayFn = createSafeFunction(trimmedForelseArray, Object.keys(context))
        array = arrayFn(...Object.values(context))
      }
      else {
        array = safeEvaluate(trimmedForelseArray, context)
      }

      let replacement: string
      if (!Array.isArray(array) || array.length === 0) {
        replacement = emptyContent
      }
else {
        replacement = `@foreach (${arrayExpr} as ${itemVar})${foreachContent}@endforeach`
      }

      output = output.substring(0, start) + replacement + output.substring(end)
    }
catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error)
      const replacement = inlineError('Forelse', `Error in @forelse(${arrayExpr} as ${itemVar}): ${errMsg}`, ErrorCodes.EVALUATION_ERROR)
      output = output.substring(0, start) + replacement + output.substring(end)
    }
  }

  return output
}

// =============================================================================
// Loop Processing
// =============================================================================

/**
 * Process loops (@foreach, @for, @while, @forelse)
 *
 * Loop Configuration (via options.loops):
 * - maxWhileIterations: Safety limit for @while loops (default: 1000)
 * - useAltLoopVariable: Use $loop instead of loop (default: false)
 *
 * Loop Context Variables:
 * Within @foreach loops, a loop context object is available:
 * - loop.index: Current zero-based index
 * - loop.iteration: Current one-based iteration count
 * - loop.first: Boolean, true if first iteration
 * - loop.last: Boolean, true if last iteration
 * - loop.count: Total number of items
 *
 * If options.loops.useAltLoopVariable is true, use $loop instead of loop
 * to avoid conflicts with user variables named 'loop'.
 *
 * @param template - Template string to process
 * @param context - Template context with variables
 * @param filePath - Path to template file for error messages
 * @param options - Optional stx configuration
 */
export { parseLoopBinding } from './loop-binding'

/**
 * A marker standing in for the "not iterable" build warning until it is known
 * whether the loop is actually part of the page.
 *
 * Loops expand before the conditionals around them are decided: nested loops
 * inside an iteration run before that iteration's `@if`, and page-level loops
 * run before the page's `@if` (both so loop variables are in scope). A loop in
 * an `@elseif` branch that loses is therefore still evaluated, against a value
 * that only exists in the branch that wins -- `@foreach(block.items)` for a
 * block that is a heading, not a list. The output was right, because the
 * conditional removed the branch, but the warning had already been printed:
 * 131 of them per crawl on a real legal page, every one of them false.
 *
 * So the warning rides along in the markup instead. A branch that loses takes
 * the marker with it; `reportDeferredLoopWarnings` prints whatever survives the
 * conditionals and strips the markers. The text is carried in the marker
 * itself, so there is no registry to leak when a branch discards one.
 */
/** The values this iteration binds, by name, for the expressions the browser evaluates. */
function loopValuesOf(itemContext: Record<string, any>, boundNames: ReadonlySet<string>): Record<string, unknown> {
  const values: Record<string, unknown> = {}
  for (const name of boundNames) {
    if (Object.prototype.hasOwnProperty.call(itemContext, name))
      values[name] = itemContext[name]
  }
  return values
}

const NOT_ITERABLE_PREFIX = '<!--stx:foreach-not-iterable:'
const NOT_ITERABLE_MARK = /<!--stx:foreach-not-iterable:([^|>]*)\|([^>]*?)-->/g

function notIterableMark(arrayExpr: string, filePath: string): string {
  // encodeURIComponent escapes `>` and `|`, so neither half can end the
  // comment or split the pair early.
  return `${NOT_ITERABLE_PREFIX}${encodeURIComponent(arrayExpr)}|${encodeURIComponent(filePath)}-->`
}

function warnNotIterable(arrayExpr: string, filePath: string): void {
  // The inline comment is only visible to someone already reading the built
  // HTML, and the reported case was found exactly that way -- by inspecting
  // dist for an attribute that never arrived, after a build that reported
  // success (#1842).
  //
  // The overwhelmingly common cause is naming a value that is not server data:
  // a plain <script> is CLIENT-side in stx, so its `const` is not in scope
  // here, and only <script server> is.
  console.warn(
    `[stx] @foreach(${arrayExpr}) in ${filePath}: `
    + `${arrayExpr} is not iterable server-side, so the loop rendered nothing. `
    + `Values a server loop reads must come from <script server> or the page context — `
    + `a plain <script> runs in the browser.`,
  )
}

/**
 * Print the "not iterable" warning for every loop still in `html`, and strip
 * the markers. Call it after the conditionals around the loops are decided.
 */
export function reportDeferredLoopWarnings(html: string): string {
  if (!html.includes(NOT_ITERABLE_PREFIX))
    return html
  return html.replace(NOT_ITERABLE_MARK, (_, arrayExpr: string, filePath: string) => {
    warnNotIterable(decodeURIComponent(arrayExpr), decodeURIComponent(filePath))
    return ''
  })
}

/**
 * Expand `@forelse`, `@foreach`, `@for` and `@while`.
 *
 * `deferWarnings` is for callers that decide the surrounding conditionals
 * afterwards: the "not iterable" warning is then left in the output as a marker
 * for `reportDeferredLoopWarnings`, so a loop in a branch that loses stays
 * quiet. Without it the warning is reported before this returns, still
 * skipping loops whose branch lost inside an enclosing iteration.
 */
export function processLoops(template: string, context: Record<string, any>, filePath: string, options?: StxOptions, deferWarnings = false): string {
  const steps = processLoopSteps(template, context, filePath, options, deferWarnings)
  let next = steps.next()
  while (!next.done) next = steps.next()
  return next.value
}

/** Same evaluator and output as processLoops, with event-loop turns for SSR. */
export async function processLoopsAsync(template: string, context: Record<string, any>, filePath: string, options?: StxOptions, deferWarnings = false): Promise<string> {
  const steps = processLoopSteps(template, context, filePath, options, deferWarnings)
  let next = steps.next()
  while (!next.done) {
    if (shouldYieldDuringRendering())
      await yieldDuringRendering()
    next = steps.next()
  }
  return next.value
}

function* processLoopSteps(template: string, context: Record<string, any>, filePath: string, options?: StxOptions, deferWarnings = false): Generator<void, string, void> {
  if (!template.includes('@for') && !template.includes('@while'))
    return deferWarnings ? template : reportDeferredLoopWarnings(template)

  let output = template
  const clientSignals = new Set<string>(context.__stx_client_signal_names || [])
  if (template.includes('<script')) {
    for (const name of extractClientSignalNames(template)) clientSignals.add(name)
  }
  if (clientSignals.size)
    context = { ...context, __stx_client_signal_names: [...clientSignals] }

  // Process @forelse loops using balanced parsing (handles nested parens and nested @forelse)
  if (output.includes('@forelse'))
    output = processForelse(output, context)

  // Helper to find matching @foreach/@endforeach pairs using a stack
  function findMatchingForeach(template: string): { start: number, end: number, arrayExpr: string, itemVar: string, content: string } | null {
    // Use regex to find @foreach followed immediately by ( (with optional whitespace)
    const foreachRegex = /@foreach\s*\(/g
    let match

    // Keep searching until we find a valid @foreach directive or run out of matches
    while ((match = foreachRegex.exec(template)) !== null) {
      const foreachStart = match.index
      // The opening paren is at the end of the match (minus 1 since match includes the paren)
      const openParen = match.index + match[0].length - 1

      // Find the matching closing parenthesis, handling nested parens
      let parenDepth = 1
      let pos = openParen + 1
      let closeParen = -1

      while (pos < template.length && parenDepth > 0) {
        if (template[pos] === '(') {
          parenDepth++
        }
        else if (template[pos] === ')') {
          parenDepth--
          if (parenDepth === 0) {
            closeParen = pos
            break
          }
        }
        pos++
      }

      if (closeParen === -1) {
        // No matching closing paren, try next match
        continue
      }

      // Extract the parameters between the parentheses
      const params = template.substring(openParen + 1, closeParen)

      // `items as item` or `item in items`; anything else is not a directive
      // (e.g. prose mentioning "@foreach (Blade-style)") and is left alone.
      const binding = parseLoopBinding(params)
      if (!binding)
        continue

      const start = foreachStart
      const { arrayExpr, itemVar } = binding
      const contentStart = closeParen + 1

      // Now find the matching @endforeach using a stack
      let depth = 1
      let searchPos = contentStart
      // Use pattern that matches actual @foreach directives (with parenthesis) to avoid matching text/comments
      const nestedForeachRegex = /@foreach\s*\(/g
      const endforeachRegex = /@endforeach/g

      while (depth > 0 && searchPos < template.length) {
        nestedForeachRegex.lastIndex = searchPos
        endforeachRegex.lastIndex = searchPos

        const nextForeach = nestedForeachRegex.exec(template)
        const nextEndforeach = endforeachRegex.exec(template)

        if (!nextEndforeach) {
          // No matching @endforeach found for this @foreach, try next match
          break
        }

        if (nextForeach && nextForeach.index < nextEndforeach.index) {
          // Found a nested @foreach
          depth++
          searchPos = nextForeach.index + nextForeach[0].length
        }
        else {
          // Found an @endforeach
          depth--
          if (depth === 0) {
            // This is our matching @endforeach
            const content = template.substring(contentStart, nextEndforeach.index)
            const end = nextEndforeach.index + '@endforeach'.length
            return { start, end, arrayExpr, itemVar, content }
          }
          searchPos = nextEndforeach.index + '@endforeach'.length
        }
      }
      // If we reach here, this @foreach didn't have a matching @endforeach, try next match
    }

    return null
  }

  // Process @foreach loops recursively from outermost to innermost
  function* processForeachWithContext(template: string, ctx: Record<string, any>): Generator<void, string, void> {
    let result = template

    while (true) {
      const match = findMatchingForeach(result)
      if (!match) {
        break
      }

      const { start, end, arrayExpr, itemVar, content } = match

      try {
        // Evaluate array expression using safe evaluation
        const trimmedArrayExpr = arrayExpr.trim()
        let array: unknown
        const fastArray = tryEvaluateSimplePath(trimmedArrayExpr, ctx)
        if (fastArray !== SIMPLE_PATH_MISS) {
          array = fastArray
        }
        else if (isExpressionSafe(trimmedArrayExpr)) {
          const arrayFn = createSafeFunction(trimmedArrayExpr, Object.keys(ctx))
          array = arrayFn(...Object.values(ctx))
        }
        else {
          array = safeEvaluate(trimmedArrayExpr, ctx)
        }

        // Convert non-array iterables to arrays for iteration support
        let isObjectEntries = false
        if (!Array.isArray(array)) {
          if (array instanceof Map) {
            // Map → [[key, value], ...] — treat as entries for key => value syntax
            array = Array.from(array)
            isObjectEntries = true
          }
          else if (array instanceof Set) {
            // Set → [value, ...]
            array = Array.from(array)
          }
          else if (typeof array === 'string') {
            // String → ['c', 'h', 'a', 'r', ...]
            array = Array.from(array)
          }
          else if (array && typeof array === 'object' && !(array instanceof Date) && !(array instanceof RegExp)) {
            // Plain object → [[key, value], ...] for key => value iteration
            array = Object.entries(array)
            isObjectEntries = true
          }
          else {
            // Also say it at build time (#1842) -- but only once the branch
            // this loop sits in is known to have been taken. See
            // `notIterableMark`.
            const errorMsg = notIterableMark(trimmedArrayExpr, filePath)
              + inlineError('Foreach', `Error in @foreach: ${trimmedArrayExpr} is not iterable`, ErrorCodes.TYPE_ERROR)
            result = result.substring(0, start) + errorMsg + result.substring(end)
            continue
          }
        }

        // Get loop configuration (useAltLoopVar reserved for future use when exclusively using $loop)
        const _useAltLoopVar = options?.loops?.useAltLoopVariable ?? DEFAULT_USE_ALT_LOOP_VARIABLE

        // Parse itemVar to detect the binding form. Three are supported:
        //   - `items as item`              → single binding
        //   - `items as index => item`     → Blade-style "key => value"
        //                                    (for arrays, key is numeric;
        //                                    for objects/Maps, key is the
        //                                    entry key — see entry-swap below)
        //   - `items as item, index`       → Vue/v-for-style "value, idx"
        //                                    Always treats `index` as the
        //                                    numeric position, regardless
        //                                    of whether the source is an
        //                                    object/Map (that would invert
        //                                    the variable order).
        // Plus `items as [a, b]` array destructuring, which is detected
        // by the `[` prefix and short-circuits past the comma split.
        const trimmedItemVar = itemVar.trim()
        let indexName: string | null = null
        let itemName: string
        // `commaIsValueIndex` distinguishes the Vue-style `item, index`
        // form (true) from `index => item` (false). Used below to decide
        // whether the entry-key swap for object/Map iteration applies.
        let commaIsValueIndex = false

        if (trimmedItemVar.includes('=>')) {
          // Syntax: @foreach (items as index => item)
          const parts = trimmedItemVar.split('=>').map(p => p.trim())
          if (parts.length === 2 && parts[0] && parts[1]) {
            indexName = parts[0]
            itemName = parts[1]
          }
          else {
            itemName = trimmedItemVar
          }
        }
        else if (
          !trimmedItemVar.startsWith('[')
          && !trimmedItemVar.startsWith('{')
          && trimmedItemVar.includes(',')
        ) {
          // Syntax: @foreach (items as item, index)
          // Skipped when the binding starts with `[` or `{` so we don't
          // misread an array-destructure `[a, b]` or object-destructure
          // `{a, b}` (the latter isn't supported but `{` is reserved so
          // we don't accidentally claim it).
          const parts = trimmedItemVar.split(',').map(p => p.trim())
          if (parts.length === 2 && parts[0] && parts[1]) {
            itemName = parts[0]
            indexName = parts[1]
            commaIsValueIndex = true
          }
          else {
            // Three+ parts or empty parts — surface a clearer error than
            // silently treating the whole binding as one identifier.
            itemName = trimmedItemVar
          }
        }
        else {
          // Syntax: @foreach (items as item) — or destructure `[a, b]`,
          // handled later in itemContext setup.
          itemName = trimmedItemVar
        }

        const boundNames = new Set(loopBoundNames(`${arrayExpr} as ${itemVar}`))
        const items = array as any[]
        const loopChunks = new Array<string>()
        // Pre-compute loop-body feature flags and bindings ONCE before iterating
        // so simple loop bodies skip redundant regex/tag/script scans per row.
        const contentHasAt = content.includes('@')
        const contentHasForelse = contentHasAt && content.includes('@forelse')
        const contentHasInnerLoop = contentHasAt && (content.includes('@for') || content.includes('@while'))
        const contentHasConditional = contentHasAt && /@(?:if|unless|switch|auth|guest|isset|empty|env|production)\b/.test(content)
        const contentHasControl = contentHasAt && (content.includes('@break') || content.includes('@continue'))
        const contentHasExpr = content.includes('{{') || content.includes('{!!')
        const contentHasPropBinding = /:[a-zA-Z_]/.test(content)
        const contentHasComponent = contentHasAt && content.includes('@component')
        const contentHasInclude = contentHasAt && (content.includes('@include') || content.includes('@partial'))
        const filteredClientSignals = Array.isArray(ctx.__stx_client_signal_names)
          ? ctx.__stx_client_signal_names.filter((name: string) => !boundNames.has(name))
          : undefined
        const arrayDestructure = itemName.startsWith('[') && itemName.endsWith(']')
          ? itemName.slice(1, -1).split(',').map(n => n.trim())
          : null
        const objectDestructure = !arrayDestructure && itemName.startsWith('{') && itemName.endsWith('}')
          ? itemName.slice(1, -1).split(',').map(field => field.trim()).filter(Boolean).map((field) => {
              const separator = field.indexOf(':')
              const property = (separator === -1 ? field : field.slice(0, separator)).trim()
              const alias = separator === -1 ? property : field.slice(separator + 1).trim()
              return { property, alias }
            })
          : null

        // One set of sanitized copies for every iteration (see SANITIZE_CACHE);
        // a nested loop inherits its parent's through the spread below.
        const sanitizeCache = (ctx as Record<symbol, unknown>)[SANITIZE_CACHE] ?? new WeakMap<object, unknown>()

        // Fast path for pure expression-only @foreach bodies: compile the loop
        // body's double-mustache slots once and reuse a single iteration context
        // object across rows instead of allocating fresh spreads and rescanning
        // HTML/expression syntax on every item.
        const canUsePureExprFastLoop = !contentHasForelse
          && !contentHasInnerLoop
          && !contentHasConditional
          && !contentHasControl
          && !contentHasPropBinding
          && !contentHasComponent
          && !contentHasInclude
          && contentHasExpr
          && !arrayDestructure
          && !objectDestructure
          && !(filteredClientSignals && filteredClientSignals.length > 0)
          && canUseCompiledDoubleFastPath(content, ctx)
        const compiledBody = canUsePureExprFastLoop ? getCompiledDoubleTemplate(content) : null

        if (compiledBody !== null && compiledBody.allSimplePaths) {
          const count = items.length
          const lastIndex = count - 1
          const fastChunks = new Array<string>(count)
          const loopContext = {
            index: 0,
            iteration: 1,
            first: true,
            last: count === 1,
            count,
          }
          const itemContext: Record<string, any> = {
            ...ctx,
            loop: loopContext,
            $loop: loopContext,
            [SANITIZE_CACHE]: sanitizeCache,
          }
          if (filteredClientSignals)
            itemContext.__stx_client_signal_names = filteredClientSignals

          for (let index = 0; index < count; index++) {
            if (index > 0 && (index & 63) === 0) yield
            const item = items[index]
            loopContext.index = index
            loopContext.iteration = index + 1
            loopContext.first = index === 0
            loopContext.last = index === lastIndex

            if (indexName) {
              if (!commaIsValueIndex && isObjectEntries && Array.isArray(item) && item.length === 2) {
                itemContext[indexName] = item[0]
                itemContext[itemName] = item[1]
              }
              else {
                itemContext[itemName] = item
                itemContext[indexName] = index
              }
            }
            else {
              itemContext[itemName] = item
            }

            let processedContent = renderCompiledDoubleTemplate(compiledBody, itemContext, filePath)
            if (processedContent !== content) {
              if (processedContent.includes(':') && /:[a-zA-Z_]/.test(processedContent))
                processedContent = processPropBindings(processedContent, itemContext)
              if (processedContent.includes('@')) {
                if (processedContent.includes('@component'))
                  processedContent = preEvaluateComponentProps(processedContent, itemContext)
                if (processedContent.includes('@include') || processedContent.includes('@partial'))
                  processedContent = preEvaluateIncludeData(processedContent, itemContext)
              }
            }
            fastChunks[index] = settleElementAttributes(bindLoopValuesForClient(processedContent, loopValuesOf(itemContext, boundNames), filePath))
          }

          result = result.substring(0, start) + fastChunks.join('') + result.substring(end)
          continue
        }

        for (let index = 0; index < items.length; index++) {
          if (index % 16 === 0) yield
          const item = items[index]

          // Create loop context object
          const loopContext = {
            index,
            iteration: index + 1,
            first: index === 0,
            last: index === items.length - 1,
            count: items.length,
          }

          // Create a new context with loop variable for this iteration
          // Always provide both loop and $loop for maximum compatibility
          const itemContext: Record<string, any> = {
            ...ctx,
            loop: loopContext,
            $loop: loopContext, // Alternative name to avoid conflicts with user's 'loop' variable
            [SANITIZE_CACHE]: sanitizeCache,
          }
          // Iteration locals shadow a client signal too. Every other signal
          // stays client-owned even if the server seeded a same-named value.
          if (filteredClientSignals)
            itemContext.__stx_client_signal_names = filteredClientSignals

          // Handle array destructuring syntax: @foreach(items as [key, val])
          if (arrayDestructure) {
            if (Array.isArray(item)) {
              for (let i = 0; i < arrayDestructure.length; i++) {
                const name = arrayDestructure[i]
                if (name) itemContext[name] = item[i]
              }
            }
            else {
              itemContext[itemName] = item
            }
          }
          // Object destructuring: @foreach(items as {id, name}), and
          // @foreach(items as {id: key}) to rename.
          else if (objectDestructure) {
            if (item !== null && typeof item === 'object') {
              for (let i = 0; i < objectDestructure.length; i++) {
                const { property, alias } = objectDestructure[i]
                if (property && alias) itemContext[alias] = (item as Record<string, any>)[property]
              }
            }
            else {
              itemContext[itemName] = item
            }
          }
          else {
            itemContext[itemName] = item
          }

          // Add index variable if using "index => item" or "item, index"
          // syntax.
          if (indexName) {
            if (!commaIsValueIndex && isObjectEntries && Array.isArray(item) && item.length === 2) {
              itemContext[indexName] = item[0]
              itemContext[itemName] = item[1]
            }
            else {
              itemContext[indexName] = index
            }
          }

          // Expand inner loops before evaluating this loop's controls. A
          // conditional break in an inner body belongs to that inner scope.
          let processedContent = content
          if (contentHasForelse)
            processedContent = processForelse(processedContent, itemContext)
          if (contentHasInnerLoop)
            processedContent = yield* processLoopSteps(processedContent, itemContext, filePath, options, true)
          if (contentHasConditional)
            processedContent = processConditionals(processedContent, itemContext, filePath)
          let breakAt = -1
          let stopAt = -1
          if (contentHasControl) {
            processedContent = processLoopControl(processedContent, itemContext)
            // Preserve output before the first control, rendering it while the
            // iteration bindings still exist. Source order decides which wins.
            breakAt = processedContent.indexOf(BREAK_MARKER)
            const continueAt = processedContent.indexOf(CONTINUE_MARKER)
            stopAt = breakAt < 0 ? continueAt : continueAt < 0 ? breakAt : Math.min(breakAt, continueAt)
            if (stopAt >= 0) processedContent = processedContent.slice(0, stopAt)
          }

          // Step 5: Process expressions with the item context
          if (contentHasExpr || processedContent !== content)
            processedContent = processExpressions(processedContent, itemContext, filePath)

          // Step 6: Process :prop="expression" bindings
          if (contentHasPropBinding || (processedContent !== content && /:[a-zA-Z_]/.test(processedContent)))
            processedContent = processPropBindings(processedContent, itemContext)

          // Step 7: Pre-evaluate @component props with the loop context
          if (contentHasComponent || (processedContent !== content && processedContent.includes('@component')))
            processedContent = preEvaluateComponentProps(processedContent, itemContext)

          // Step 8: Pre-evaluate @include data maps with the loop context
          if (contentHasInclude || (processedContent !== content && (processedContent.includes('@include') || processedContent.includes('@partial'))))
            processedContent = preEvaluateIncludeData(processedContent, itemContext)

          // Step 9: what the server left for the browser still names this
          // loop's variables, which the browser never has. Hand it the values.
          processedContent = settleElementAttributes(bindLoopValuesForClient(processedContent, loopValuesOf(itemContext, boundNames), filePath))

          loopChunks.push(processedContent)
          if (stopAt >= 0 && stopAt === breakAt) break
        }
        const loopResult = loopChunks.join('')

        // Replace the @foreach block with the processed result
        result = result.substring(0, start) + loopResult + result.substring(end)
      }
      catch (error: unknown) {
        const errorMsg = inlineError('Foreach', `Error in @foreach(${arrayExpr.trim()} as ${itemVar.trim()}): ${error instanceof Error ? error.message : String(error)}`, ErrorCodes.EVALUATION_ERROR)
        result = result.substring(0, start) + errorMsg + result.substring(end)
      }
    }

    return result
  }

  if (output.includes('@foreach'))
    output = yield* processForeachWithContext(output, context)

  // Process @for loops using proper parsing for nested parentheses.
  // filePath/options threaded through so per-iteration recursive
  // processConditionals and nested processForLoops calls report errors
  // against the right template.
  if (output.includes('@for'))
    output = processForLoops(output, context, filePath, options)

  // Process @while loops using proper parsing for nested parentheses
  // Get configurable max iterations (default: 1000)
  if (output.includes('@while')) {
    const maxWhileIterations = options?.loops?.maxWhileIterations ?? DEFAULT_MAX_WHILE_ITERATIONS
    output = processWhileLoops(output, context, maxWhileIterations)
  }

  return deferWarnings ? output : reportDeferredLoopWarnings(output)
}

// =============================================================================
// @for and @while loop processing with proper parsing
// =============================================================================

/**
 * Validate a for loop expression for basic structure
 * Uses the safe evaluator's isForExpressionSafe for validation
 * Allows: "let i = 0; i < n; i++" or "const x of items" etc.
 */
/**
 * `@for(item of items)` with no `let` / `const`, made a declaration.
 *
 * The head is compiled into a plain `for (…)`, and an undeclared head in a
 * sloppy-mode function ASSIGNS a global. The loop rendered, so nothing looked
 * wrong - but on a server every render wrote `globalThis.item`, shared across
 * requests, and a loop variable named `name`, `status` or `event` overwrote
 * the real global of that name. `let` keeps the variable in the loop, the way
 * `@foreach` and every author reading the template already assume.
 *
 * Only `<identifier|pattern> of|in …` is touched: a C-style head
 * (`i = 0; …`) re-uses a variable on purpose and is left alone.
 */
export function declareBareLoopHead(expr: string): string {
  const head = /^(\s*)([A-Za-z_$][\w$]*|\[[^\]]*\]|\{[^}]*\})(\s+(?:of|in)\s)/.exec(expr)
  if (!head || /^(?:const|let|var)$/.test(head[2]))
    return expr
  return `${head[1]}let ${expr.slice(head[1].length)}`
}

function validateForExpression(expr: string): boolean {
  return isForExpressionSafe(expr)
}

/**
 * Process @for loops with proper parsing for nested parentheses
 */
function processForLoops(
  template: string,
  context: Record<string, any>,
  filePath?: string,
  options?: StxOptions,
): string {
  let output = template
  let processedAny = true

  while (processedAny) {
    processedAny = false

    // Find @for( using proper parsing
    const forMatch = output.match(/@for\s*\(/)
    if (!forMatch || forMatch.index === undefined) {
      break
    }

    const startPos = forMatch.index
    const openParenPos = startPos + forMatch[0].length - 1

    // Use proper delimiter matching for the expression
    const closeParenPos = findMatchingDelimiter(output, '(', ')', openParenPos)
    if (closeParenPos === -1) {
      break
    }

    const forExpr = declareBareLoopHead(output.slice(openParenPos + 1, closeParenPos))
    const _contentStart = closeParenPos + 1 // Used for position tracking

    // Find @endfor using the parser
    const forBlocks = findDirectiveBlocks(output.slice(startPos), 'for', 'endfor')
    if (forBlocks.length === 0) {
      break
    }

    const content = forBlocks[0].content
    const endPos = startPos + forBlocks[0].end

    // Validate the for expression
    if (!validateForExpression(forExpr)) {
      const errorMsg = inlineError('For', `Unsafe expression in @for: ${forExpr}`, ErrorCodes.UNSAFE_EXPRESSION)
      output = output.substring(0, startPos) + errorMsg + output.substring(endPos)
      processedAny = true
      continue
    }

    try {
      const iterVarNames = parseForIterVarNames(forExpr)
      const containsNestedDirectives = /@(?:for|foreach|if|unless|includeWhen|includeUnless)\s*\(/.test(content)

      // When the body contains nested @for/@foreach/@if directives we need
      // to evaluate the loop iteration-by-iteration so each pass can
      // recursively process those directives with the iter-var added to
      // context. The original template-literal compile path doesn't propagate
      // the iter-var into nested directive scopes, which made nested loops
      // and `@if` branching inside a `@for` body silently broken.
      //
      // Iter-var name parsing only handles the common forms: `for (const X
      // of …)`, `for (let X in …)`, and C-style `for (let X = 0; cond;
      // update)`. Destructuring patterns and multi-init (`let i = 0, j =
      // 0; …`) fall back to the legacy fast path so we don't regress
      // anything that was working before this fix.
      if (iterVarNames.length > 0 && containsNestedDirectives) {
        const result = renderForLoopWithRecursion({
          forExpr,
          content,
          iterVarNames,
          context,
          filePath,
          options,
        })
        output = output.substring(0, startPos) + result + output.substring(endPos)
        processedAny = true
        continue
      }

      // Fast path: no nested directives. Compile the body into a JS template
      // literal so {{ expr }} interpolations evaluate inline against the
      // iter-var. This is faster than the recursive path for plain bodies.
      const { keys: loopKeys, values: loopValues } = safeContextParams(context, FOR_LOOP_RESERVED)

      let processedContent = compileLoopContent(content)

      // eslint-disable-next-line no-new-func
      const loopFn = new Function(...loopKeys, '__stxRenderLoopValue', `
        let result = '';
        for (${forExpr}) {
          result += \`${processedContent}\`;
        }
        return result;
      `)

      const result = loopFn(...loopValues, (offset: number, value: any, length: number) => renderLoopValue(content, offset, value, length))
      output = output.substring(0, startPos) + result + output.substring(endPos)
      processedAny = true
    }
    catch (error: unknown) {
      const errorMsg = inlineError('For', `Error in @for(${forExpr}): ${error instanceof Error ? error.message : String(error)}`, ErrorCodes.EVALUATION_ERROR)
      output = output.substring(0, startPos) + errorMsg + output.substring(endPos)
      processedAny = true
    }
  }

  return output
}

/**
 * Extract the iterator variable names declared by an @for expression.
 *
 * Supported forms (covers ~99% of real-world usage):
 *   `const X of arr`     → ['X']
 *   `let X in obj`       → ['X']
 *   `let i = 0; …; …`    → ['i']
 *   `let [a, b] of …`    → ['a', 'b']
 *   `let { a, b } of …`  → ['a', 'b']
 *   `let { a: x } of …`  → ['x']            (renamed binding)
 *
 * Anything more exotic (multi-init `let i = 0, j = 0;`, deeply nested
 * destructuring) returns []. Callers fall back to the legacy fast path
 * when the result is empty so behaviour is preserved.
 */
function parseForIterVarNames(expr: string): string[] {
  const trimmed = expr.trim()

  // `<keyword> [...] of …` or `<keyword> {...} of …`
  const destructureMatch = trimmed.match(/^(?:const|let|var)\s+(\[[^\]]+\]|\{[^}]+\})\s+(?:of|in)\s+/)
  if (destructureMatch) {
    const inner = destructureMatch[1]
    const body = inner.slice(1, -1)
    return body
      .split(',')
      .map((part) => {
        const piece = part.trim()
        if (!piece) return ''
        // Object pattern with rename: `key: alias`. We bind under the
        // alias since that's the local name the body sees.
        const colon = piece.indexOf(':')
        if (colon >= 0 && inner.startsWith('{')) {
          const aliasRaw = piece.slice(colon + 1).trim()
          // Strip any default value: `alias = 5` → `alias`
          const eq = aliasRaw.indexOf('=')
          return (eq >= 0 ? aliasRaw.slice(0, eq) : aliasRaw).trim()
        }
        // Array pattern, or object shorthand `{ x }` which binds `x`
        const eq = piece.indexOf('=')
        const name = (eq >= 0 ? piece.slice(0, eq) : piece).trim()
        return /^[A-Za-z_$][\w$]*$/.test(name) ? name : ''
      })
      .filter(Boolean)
  }

  // `<keyword> X of …` or `<keyword> X in …`
  const ofInMatch = trimmed.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\s+/)
  if (ofInMatch) return [ofInMatch[1]]

  // C-style `<keyword> X = …; cond; update`. We deliberately only return a
  // single iter-var; multi-init forms (`let i = 0, j = 0;`) bail to []
  // so the caller falls back to the legacy template-literal path.
  const cStyleMatch = trimmed.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=[^;]*;/)
  if (cStyleMatch) return [cStyleMatch[1]]

  return []
}

/**
 * Render an @for loop iteration-by-iteration, recursively running the full
 * processor pipeline (loops, conditionals, expression interpolation) on the
 * body with the iter-var(s) added to context. Used when the body contains
 * nested directives that need access to the iter-var — see processForLoops.
 */
function renderForLoopWithRecursion(args: {
  forExpr: string
  content: string
  iterVarNames: string[]
  context: Record<string, any>
  filePath?: string
  options?: StxOptions
}): string {
  const { forExpr, content, iterVarNames, context, filePath, options } = args

  const { keys: contextKeys, values: contextValues } = safeContextParams(context, RECURSIVE_FOR_RESERVED)
  const fp = filePath ?? 'inline.stx'
  let rendered = ''

  // Render during iteration, so a break prevents later conditions and updates
  // from running. Capturing every iteration first loses that control flow.
  // eslint-disable-next-line no-new-func
  const loopFn = new Function(...contextKeys, '__renderIteration', `
    for (${forExpr}) {
      if (!__renderIteration([${iterVarNames.join(', ')}])) break;
    }
  `)
  loopFn(...contextValues, (values: any[]) => {
    const iterContext: Record<string, any> = { ...context }
    iterVarNames.forEach((name, idx) => { iterContext[name] = values[idx] })

    let chunk = processLoops(content, iterContext, fp, options, true)
    chunk = processConditionals(chunk, iterContext, fp)
    chunk = processLoopControl(chunk, iterContext)
    const breakAt = chunk.indexOf(BREAK_MARKER)
    const continueAt = chunk.indexOf(CONTINUE_MARKER)
    const stopAt = breakAt < 0 ? continueAt : continueAt < 0 ? breakAt : Math.min(breakAt, continueAt)
    if (stopAt >= 0) chunk = chunk.slice(0, stopAt)
    rendered += preEvaluateIncludeData(processExpressions(chunk, iterContext, fp), iterContext)
    return stopAt < 0 || stopAt !== breakAt
  })

  return rendered
}

/**
 * Process @while loops with proper parsing for nested parentheses
 */
function processWhileLoops(template: string, context: Record<string, any>, maxIterations: number): string {
  let output = template
  let processedAny = true

  while (processedAny) {
    processedAny = false

    // Find @while( using proper parsing
    const whileMatch = output.match(/@while\s*\(/)
    if (!whileMatch || whileMatch.index === undefined) {
      break
    }

    const startPos = whileMatch.index
    const openParenPos = startPos + whileMatch[0].length - 1

    // Use proper delimiter matching for the condition
    const closeParenPos = findMatchingDelimiter(output, '(', ')', openParenPos)
    if (closeParenPos === -1) {
      break
    }

    const condition = output.slice(openParenPos + 1, closeParenPos)

    // Find @endwhile using the parser
    const whileBlocks = findDirectiveBlocks(output.slice(startPos), 'while', 'endwhile')
    if (whileBlocks.length === 0) {
      break
    }

    const content = whileBlocks[0].content
    const endPos = startPos + whileBlocks[0].end

    // Validate the condition
    if (!validateForExpression(condition)) {
      const errorMsg = inlineError('While', `Unsafe expression in @while: ${condition}`, ErrorCodes.UNSAFE_EXPRESSION)
      output = output.substring(0, startPos) + errorMsg + output.substring(endPos)
      processedAny = true
      continue
    }

    try {
      const { keys: loopKeys, values: loopValues } = safeContextParams(context, WHILE_LOOP_RESERVED)

      // Process break/continue directives
      // Escape backticks AND ${ to prevent template literal injection
      let processedContent = compileLoopContent(content)

      // eslint-disable-next-line no-new-func
      const whileFn = new Function(...loopKeys, '__stxRenderLoopValue', `
        let __stx_while_result = '';
        let __stx_while_max = ${maxIterations}; // Configurable safety limit
        let __stx_while_iter = 0;
        while ((${condition}) && __stx_while_iter < __stx_while_max) {
          __stx_while_iter++;
          __stx_while_result += \`${processedContent}\`;
        }
        if (__stx_while_iter >= __stx_while_max && (${condition})) {
          __stx_while_result += '<!-- [While Error [1104]]: Maximum iterations (${maxIterations}) exceeded in while loop. Configure via options.loops.maxWhileIterations -->';
        }
        return __stx_while_result;
      `)

      const result = whileFn(...loopValues, (offset: number, value: any, length: number) => renderLoopValue(content, offset, value, length))
      output = output.substring(0, startPos) + result + output.substring(endPos)
      processedAny = true
    }
    catch (error: unknown) {
      const errorMsg = inlineError('While', `Error in @while(${condition}): ${error instanceof Error ? error.message : String(error)}`, ErrorCodes.EVALUATION_ERROR)
      output = output.substring(0, startPos) + errorMsg + output.substring(endPos)
      processedAny = true
    }
  }

  return output
}

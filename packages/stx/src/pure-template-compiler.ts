/**
 * Pure Structural Template Compiler
 *
 * Compiles templates composed solely of static standard HTML, safe `{{ expr }}`
 * expressions (both simple paths and general JS expressions), `@if`/`@elseif`/
 * `@else`/`@endif`, and `@foreach`/`@endforeach` into a cached single-pass AST.
 * Executed by `processDirectives` when no layouts, components, scripts, styles,
 * reactive directives, or middleware apply, producing byte-identical output
 * with full HTML-context escaping and template-syntax neutralization.
 *
 * @module pure-template-compiler
 */

import { hasPotentialComponentTag } from './component-renderer'
import { startsDocument } from './document-shell'
import { escapeHtmlValue, escapeWithClassifiedContext, findMustacheEnd, isSafePrimitiveHtmlContext, usesSignalsInScript } from './expressions'
import { classifyHtmlInterpolation, type HtmlInterpolationContext, UnsafeInterpolationContextError } from './interpolation-context'
import { parseLoopBinding } from './loop-binding'
import { extractParenthesizedExpression } from './parser'
import {
  evaluateCompiledExpression,
  evaluateParsedSimplePath,
  getExpressionSafetyRule,
  parseSafeSimplePath,
  safeEvaluateCondition,
  SANITIZE_CACHE,
  SIMPLE_PATH_MISS,
} from './safe-evaluator'

const PURE_TEMPLATE_CACHE_LIMIT = 256
const PURE_TEMPLATE_MAX_LENGTH = 16384

const VALID_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const COLON_BINDING_RE = /\s:[a-z][\w-]*\s*=/i
const AT_EVENT_RE = /\s@[a-z][\w.:-]*\s*=/i
const INLINE_EVENT_RE = /\son[a-z]+\s*=/i
const VUE_DIRECTIVE_RE = /\sv-[a-z]/i
const SCRIPT_OR_STYLE_RE = /<(?:script|style)\b/i
const REF_ATTR_RE = /\sref\s*=/
const X_ATTR_RE = /\bx-/
const SLOT_MUSTACHE_RE = /\{\{\s*slot\s*\}\}/
const PROP_BINDING_TRIGGER_RE = /:[a-zA-Z_]/
const PLACEHOLDER_EXPR_RE = /^__[A-Z_]+__$/
const SINGLE_PIPE_RE = /(?<!\|)\|(?!\|)/

const JS_BUILTIN_ROOTS = new Set([
  'Math', 'JSON', 'Date', 'String', 'Number', 'Boolean', 'Array', 'Object',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'true', 'false', 'null', 'undefined', 'NaN', 'Infinity',
  '$env',
])

interface TextNode {
  type: 'text'
  text: string
}

interface ExprNode {
  type: 'expr'
  offset: number
  matchLen: number
  rawExpr: string
  simplePath: readonly string[] | null
  htmlCtx: HtmlInterpolationContext
  safePrimitiveFastPath: boolean
}

interface IfBranch {
  condition: string | null
  children: PureNode[]
}

interface IfNode {
  type: 'if'
  branches: IfBranch[]
}

interface ForeachNode {
  type: 'foreach'
  arrayPath: readonly string[]
  itemName: string
  indexName: string | null
  commaIsValueIndex: boolean
  children: PureNode[]
}

type PureNode = TextNode | ExprNode | IfNode | ForeachNode

export interface CompiledPureTemplate {
  source: string
  hasTags: boolean
  hasHead: boolean
  startsDoc: boolean
  mayNeedCss: boolean
  nodes: PureNode[]
}

const pureTemplateCache = new Map<string, CompiledPureTemplate | null>()

const PURE_BAILOUT = Symbol('stx.pure-template-bailout')

function isIdentChar(code: number): boolean {
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 48 && code <= 57)
    || code === 95
}

function readDirectiveName(source: string, atPos: number): string | null {
  const len = source.length
  let i = atPos + 1
  if (i >= len)
    return null
  const first = source.charCodeAt(i)
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122)))
    return null
  i++
  while (i < len && isIdentChar(source.charCodeAt(i)))
    i++
  return source.slice(atPos + 1, i)
}

function isDisqualifiedSource(template: string): boolean {
  if (template.length > PURE_TEMPLATE_MAX_LENGTH)
    return true
  if (template.includes('{{--') || template.includes('<!--'))
    return true
  if (template.includes('@@') || template.includes('@{{'))
    return true
  if (template.includes('{{{') || template.includes('{!!'))
    return true
  if (template.includes('definePageMeta'))
    return true
  if ((template.includes('ref=') && REF_ATTR_RE.test(template)) || template.includes('stx-') || template.includes('data-stx') || template.includes('data-animate'))
    return true
  if (template.includes('x-') && X_ATTR_RE.test(template))
    return true
  if (template.includes('v-') && VUE_DIRECTIVE_RE.test(template))
    return true
  if (template.includes('<')) {
    if ((template.includes('<s') || template.includes('<S')) && SCRIPT_OR_STYLE_RE.test(template))
      return true
    if (hasPotentialComponentTag(template))
      return true
    if (template.includes(':') && COLON_BINDING_RE.test(template))
      return true
    if (template.includes('@') && AT_EVENT_RE.test(template))
      return true
    if (template.includes('=') && INLINE_EVENT_RE.test(template))
      return true
  }
  if (template.includes('slot') && template.includes('{{') && SLOT_MUSTACHE_RE.test(template))
    return true
  if (usesSignalsInScript(template))
    return true
  return false
}

function parsePureTemplate(template: string): CompiledPureTemplate | null {
  if (isDisqualifiedSource(template))
    return null

  const hasTags = template.includes('<')
  const len = template.length
  let cursor = 0
  let aborted = false

  function pushText(target: PureNode[], start: number, end: number): void {
    if (end > start)
      target.push({ type: 'text', text: template.slice(start, end) })
  }

  function parseUntil(stopTokens: readonly string[] | null): { nodes: PureNode[], stoppedBy: string | null } {
    const nodes: PureNode[] = []
    let textStart = cursor

    while (cursor < len) {
      const nextBrace = template.indexOf('{{', cursor)
      const nextAt = template.indexOf('@', cursor)

      let nextPos: number
      let kind: 'expr' | 'at'
      if (nextBrace === -1 && nextAt === -1) {
        pushText(nodes, textStart, len)
        cursor = len
        return { nodes, stoppedBy: null }
      }
      else if (nextAt === -1 || (nextBrace !== -1 && nextBrace < nextAt)) {
        nextPos = nextBrace
        kind = 'expr'
      }
      else {
        nextPos = nextAt
        kind = 'at'
      }

      if (kind === 'expr') {
        const close = findMustacheEnd(template, nextPos, 2)
        if (close === -1) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        const rawExpr = template.slice(nextPos + 2, close)
        const trimmedExpr = rawExpr.trim()
        if (
          !trimmedExpr
          || trimmedExpr.includes('$env')
          || PLACEHOLDER_EXPR_RE.test(trimmedExpr)
          || (trimmedExpr.includes('|') && SINGLE_PIPE_RE.test(trimmedExpr))
        ) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        let simplePath = parseSafeSimplePath(trimmedExpr)
        if (simplePath !== null && JS_BUILTIN_ROOTS.has(simplePath[0]))
          simplePath = null
        if (simplePath === null && getExpressionSafetyRule(trimmedExpr) !== null) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        const htmlCtx = hasTags ? classifyHtmlInterpolation(template, nextPos, false) : null
        pushText(nodes, textStart, nextPos)
        nodes.push({
          type: 'expr',
          offset: nextPos,
          matchLen: (close + 2) - nextPos,
          rawExpr: trimmedExpr,
          simplePath,
          htmlCtx,
          safePrimitiveFastPath: isSafePrimitiveHtmlContext(htmlCtx),
        })
        cursor = close + 2
        textStart = cursor
        continue
      }

      // kind === 'at'
      const directiveName = readDirectiveName(template, nextPos)
      if (!directiveName) {
        // Bare `@` not followed by a letter (e.g. `@ `) — literal text
        cursor = nextPos + 1
        continue
      }

      // Any directive inside an open HTML tag (e.g. `<div @if(x) class="a" @endif>`)
      // falls back to the full pipeline so attribute-level conditionals work identically.
      if (hasTags && classifyHtmlInterpolation(template, nextPos, false) !== null) {
        aborted = true
        return { nodes, stoppedBy: null }
      }

      if (stopTokens !== null && stopTokens.includes(directiveName)) {
        pushText(nodes, textStart, nextPos)
        cursor = nextPos + 1 + directiveName.length
        return { nodes, stoppedBy: directiveName }
      }

      if (directiveName === 'if') {
        pushText(nodes, textStart, nextPos)
        const exprRes = extractParenthesizedExpression(template, nextPos + 3)
        if (!exprRes || exprRes.expression.includes('$env')) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        cursor = exprRes.endPos
        const branches: IfBranch[] = []
        let currentCondition: string | null = exprRes.expression

        for (;;) {
          const body = parseUntil(['elseif', 'else', 'endif'])
          if (aborted || body.stoppedBy === null) {
            aborted = true
            return { nodes, stoppedBy: null }
          }
          branches.push({ condition: currentCondition, children: body.nodes })

          if (body.stoppedBy === 'endif') {
            break
          }
          else if (body.stoppedBy === 'elseif') {
            const elseifExpr = extractParenthesizedExpression(template, cursor)
            if (!elseifExpr || elseifExpr.expression.includes('$env')) {
              aborted = true
              return { nodes, stoppedBy: null }
            }
            cursor = elseifExpr.endPos
            currentCondition = elseifExpr.expression
          }
          else {
            // @else
            currentCondition = null
          }
        }

        nodes.push({ type: 'if', branches })
        textStart = cursor
        continue
      }

      if (directiveName === 'foreach') {
        pushText(nodes, textStart, nextPos)
        const exprRes = extractParenthesizedExpression(template, nextPos + 8)
        if (!exprRes) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        const binding = parseLoopBinding(exprRes.expression)
        if (!binding) {
          aborted = true
          return { nodes, stoppedBy: null }
        }
        const arrayPath = parseSafeSimplePath(binding.arrayExpr.trim())
        if (arrayPath === null || JS_BUILTIN_ROOTS.has(arrayPath[0])) {
          aborted = true
          return { nodes, stoppedBy: null }
        }

        const trimmedItemVar = binding.itemVar.trim()
        let itemName: string
        let indexName: string | null = null
        let commaIsValueIndex = false
        if (trimmedItemVar.includes('=>')) {
          const parts = trimmedItemVar.split('=>').map(p => p.trim())
          if (parts.length !== 2 || !VALID_IDENT_RE.test(parts[0]) || !VALID_IDENT_RE.test(parts[1])) {
            aborted = true
            return { nodes, stoppedBy: null }
          }
          indexName = parts[0]
          itemName = parts[1]
        }
        else if (trimmedItemVar.includes(',')) {
          if (trimmedItemVar.startsWith('[') || trimmedItemVar.startsWith('{')) {
            aborted = true
            return { nodes, stoppedBy: null }
          }
          const parts = trimmedItemVar.split(',').map(p => p.trim())
          if (parts.length !== 2 || !VALID_IDENT_RE.test(parts[0]) || !VALID_IDENT_RE.test(parts[1])) {
            aborted = true
            return { nodes, stoppedBy: null }
          }
          itemName = parts[0]
          indexName = parts[1]
          commaIsValueIndex = true
        }
        else {
          if (!VALID_IDENT_RE.test(trimmedItemVar)) {
            aborted = true
            return { nodes, stoppedBy: null }
          }
          itemName = trimmedItemVar
        }

        cursor = exprRes.endPos
        const body = parseUntil(['endforeach'])
        if (aborted || body.stoppedBy !== 'endforeach') {
          aborted = true
          return { nodes, stoppedBy: null }
        }

        nodes.push({
          type: 'foreach',
          arrayPath,
          itemName,
          indexName,
          commaIsValueIndex,
          children: body.nodes,
        })
        textStart = cursor
        continue
      }

      // Any other `@directive` (or stray `@endif`/`@endforeach`/`@else`) aborts
      // so the full pipeline handles it identically.
      aborted = true
      return { nodes, stoppedBy: null }
    }

    pushText(nodes, textStart, len)
    return { nodes, stoppedBy: null }
  }

  const root = parseUntil(null)
  if (aborted)
    return null

  const hasHead = hasTags && /<head\b/i.test(template)
  const mayNeedCss = hasTags && (template.includes('class') || template.includes('data-css'))

  return {
    source: template,
    hasTags,
    hasHead,
    startsDoc: hasTags && startsDocument(template),
    mayNeedCss,
    nodes: root.nodes,
  }
}

export function getCompiledPureTemplate(template: string): CompiledPureTemplate | null {
  if (template.length > PURE_TEMPLATE_MAX_LENGTH)
    return null
  const cached = pureTemplateCache.get(template)
  if (cached !== undefined)
    return cached

  const compiled = parsePureTemplate(template)
  if (pureTemplateCache.size >= PURE_TEMPLATE_CACHE_LIMIT)
    pureTemplateCache.clear()
  pureTemplateCache.set(template, compiled)
  return compiled
}

function renderPureNodes(
  nodes: readonly PureNode[],
  ctx: Record<string, any>,
  plan: CompiledPureTemplate,
  inLoop: boolean,
): string {
  let out = ''
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    switch (node.type) {
      case 'text':
        out += node.text
        break

      case 'expr': {
        let value: unknown
        if (node.simplePath !== null) {
          value = evaluateParsedSimplePath(node.simplePath, ctx)
          if (value === SIMPLE_PATH_MISS || value === undefined || value === null)
            break
        }
        else {
          try {
            value = evaluateCompiledExpression(node.rawExpr, ctx)
          }
          catch {
            throw PURE_BAILOUT
          }
          if (value === undefined || value === null)
            break
        }

        if (node.safePrimitiveFastPath && (typeof value === 'number' || typeof value === 'boolean')) {
          out += String(value)
          break
        }

        const raw = String(value)
        if (inLoop && raw.includes(':') && PROP_BINDING_TRIGGER_RE.test(raw))
          throw PURE_BAILOUT

        if (!plan.hasTags) {
          out += escapeHtmlValue(raw)
        }
        else {
          try {
            out += escapeWithClassifiedContext(plan.source, node.offset, raw, node.htmlCtx, node.matchLen)
          }
          catch (error) {
            if (error instanceof UnsafeInterpolationContextError)
              error.locate(plan.source, node.offset)
            throw error
          }
        }
        break
      }

      case 'if': {
        const branches = node.branches
        for (let b = 0; b < branches.length; b++) {
          const branch = branches[b]
          if (branch.condition === null || safeEvaluateCondition(branch.condition, ctx)) {
            out += renderPureNodes(branch.children, ctx, plan, inLoop)
            break
          }
        }
        break
      }

      case 'foreach': {
        const arr = evaluateParsedSimplePath(node.arrayPath, ctx)
        if (!Array.isArray(arr))
          throw PURE_BAILOUT

        const count = arr.length
        if (count === 0)
          break

        const lastIndex = count - 1
        const sanitizeCache = (ctx as Record<symbol, unknown>)[SANITIZE_CACHE] ?? new WeakMap<object, unknown>()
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

        const itemName = node.itemName
        const indexName = node.indexName
        const children = node.children
        for (let idx = 0; idx < count; idx++) {
          loopContext.index = idx
          loopContext.iteration = idx + 1
          loopContext.first = idx === 0
          loopContext.last = idx === lastIndex
          itemContext[itemName] = arr[idx]
          if (indexName !== null)
            itemContext[indexName] = idx
          out += renderPureNodes(children, itemContext, plan, true)
        }
        break
      }
    }
  }
  return out
}

/**
 * Render a compiled pure template synchronously.
 * Returns `null` if a runtime bailout condition occurs (non-array `@foreach`
 * source, dynamic `:prop` text inside a loop) so the caller falls back cleanly
 * to the full directive pipeline. Rethrows `UnsafeInterpolationContextError`.
 */
export function renderCompiledPureTemplate(
  plan: CompiledPureTemplate,
  context: Record<string, any>,
): string | null {
  try {
    return renderPureNodes(plan.nodes, context, plan, false)
  }
  catch (error) {
    if (error === PURE_BAILOUT)
      return null
    throw error
  }
}

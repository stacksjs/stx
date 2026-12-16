/**
 * Official Pickier plugin for STX templates and client scripts.
 *
 * Provides lint + auto-fix rules enforcing STX reactivity primitives over raw
 * imperative DOM selectors/listeners, limiting component/element attributes per
 * line, and surfacing the `stx-strict` runtime footgun rules directly inside
 * Pickier.
 *
 * Usage in `pickier.config.ts` / `.config/code-style.ts`:
 * ```ts
 * import { stxPickierPlugin, stxRecommendedPluginRules } from '@stacksjs/stx'
 *
 * export default {
 *   plugins: [stxPickierPlugin],
 *   pluginRules: {
 *     ...stxRecommendedPluginRules,
 *     'stx/max-attributes-per-line': ['warn', { singleline: 3, multiline: 1 }],
 *   },
 * }
 * ```
 */
import type { MaxAttributesPerLineOptions } from './formatter'
import { findMaxAttributesViolations, formatMaxAttributesPerLine } from './formatter'
import { lintStxStrict } from './strict-lint'
import { stripCommentsAndLiterals } from './strip-literals'

export interface StxPickierLintIssue {
  filePath: string
  line: number
  column: number
  ruleId: string
  message: string
  severity: 'warning' | 'error'
  help?: string
}

export interface StxPickierRuleContext {
  filePath: string
  config: {
    format?: {
      indent?: number
      indentStyle?: 'spaces' | 'tabs'
    }
  }
  options?: unknown
}

export interface StxPickierRuleMeta {
  docs?: string
  recommended?: boolean
  wip?: boolean
  editsStringContent?: boolean
}

export interface StxPickierRuleModule {
  meta?: StxPickierRuleMeta
  check: (content: string, context: StxPickierRuleContext) => StxPickierLintIssue[]
  fix?: (content: string, context: StxPickierRuleContext) => string
}

export interface StxPickierPlugin {
  name: string
  rules: Record<string, StxPickierRuleModule>
}

interface ClientScriptBlock {
  start: number
  end: number
  bodyStart: number
  bodyEnd: number
  body: string
}

interface ParsedCall {
  openParen: number
  closeParen: number
  args: string[]
}

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
const SERVER_OR_NON_CLIENT_SCRIPT_RE = /\b(?:server|src|data-stx-runtime|data-stx-scoped)\b/i
const NON_JS_SCRIPT_TYPE_RE = /\btype\s*=\s*["'](?!text\/javascript|application\/javascript|module)[^"']+["']/i
const LINE_SUPPRESSION_RE = /(?:\/\/|\/\*)\s*(?:stx-strict-ignore|pickier-disable|eslint-disable)(?:-next-line)?\b/
const NEXT_LINE_SUPPRESSION_RE = /(?:\/\/|\/\*)\s*(?:stx-strict-ignore-next-line|pickier-disable-next-line|eslint-disable-next-line)\b/

function isStxFile(filePath: string): boolean {
  return filePath.endsWith('.stx')
}

function isMarkupFile(filePath: string): boolean {
  return filePath.endsWith('.stx') || filePath.endsWith('.html')
}

function offsetToLineCol(src: string, offset: number): { line: number, column: number } {
  let line = 1
  let lineStart = 0
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) {
      line++
      lineStart = i + 1
    }
  }
  return { line, column: offset - lineStart + 1 }
}

function isSuppressedLine(src: string, offset: number): boolean {
  const lineStart = src.lastIndexOf('\n', offset - 1) + 1
  const lineEndIdx = src.indexOf('\n', offset)
  const currentLine = src.slice(lineStart, lineEndIdx === -1 ? src.length : lineEndIdx)
  if (LINE_SUPPRESSION_RE.test(currentLine) && !NEXT_LINE_SUPPRESSION_RE.test(currentLine))
    return true
  if (lineStart > 0) {
    const prevEnd = lineStart - 1
    const prevStart = src.lastIndexOf('\n', prevEnd - 1) + 1
    const prevLine = src.slice(prevStart, prevEnd)
    if (NEXT_LINE_SUPPRESSION_RE.test(prevLine))
      return true
  }
  return false
}

function findClientScriptBlocks(src: string): ClientScriptBlock[] {
  const blocks: ClientScriptBlock[] = []
  SCRIPT_TAG_RE.lastIndex = 0
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = SCRIPT_TAG_RE.exec(src)) !== null) {
    const attrs = match[1] ?? ''
    if (SERVER_OR_NON_CLIENT_SCRIPT_RE.test(attrs) || NON_JS_SCRIPT_TYPE_RE.test(attrs))
      continue
    const openEnd = src.indexOf('>', match.index)
    if (openEnd === -1)
      continue
    const bodyStart = openEnd + 1
    const body = match[2] ?? ''
    blocks.push({
      start: match.index,
      end: match.index + match[0].length,
      bodyStart,
      bodyEnd: bodyStart + body.length,
      body,
    })
  }
  return blocks
}

/**
 * Parse a JS call's balanced argument list starting at `openParen` (`(`),
 * skipping strings, template literals, and comments so nested callbacks and
 * object literals stay intact.
 */
function parseCallExpression(code: string, openParen: number): ParsedCall | null {
  if (code.charCodeAt(openParen) !== 40 /* ( */)
    return null

  const args: string[] = []
  let depthParen = 1
  let depthBrace = 0
  let depthBracket = 0
  let argStart = openParen + 1
  let i = openParen + 1
  const len = code.length

  while (i < len && depthParen > 0) {
    const ch = code[i]
    const next = i + 1 < len ? code[i + 1] : ''

    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2)
      i = nl === -1 ? len : nl + 1
      continue
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2)
      i = end === -1 ? len : end + 2
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch
      i++
      while (i < len) {
        if (code[i] === '\\') {
          i += 2
          continue
        }
        if (quote === '`' && code[i] === '$' && code[i + 1] === '{') {
          i += 2
          let tplDepth = 1
          while (i < len && tplDepth > 0) {
            if (code[i] === '{') tplDepth++
            else if (code[i] === '}') tplDepth--
            else if (code[i] === '\'' || code[i] === '"') {
              const q = code[i++]
              while (i < len && code[i] !== q) {
                if (code[i] === '\\') i += 2
                else i++
              }
            }
            i++
          }
          continue
        }
        if (code[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === '(') depthParen++
    else if (ch === ')') {
      depthParen--
      if (depthParen === 0) {
        const arg = code.slice(argStart, i).trim()
        if (arg.length > 0 || args.length > 0)
          args.push(arg)
        return { openParen, closeParen: i, args }
      }
    }
    else if (ch === '{') depthBrace++
    else if (ch === '}') depthBrace--
    else if (ch === '[') depthBracket++
    else if (ch === ']') depthBracket--
    else if (ch === ',' && depthParen === 1 && depthBrace === 0 && depthBracket === 0) {
      args.push(code.slice(argStart, i).trim())
      argStart = i + 1
    }

    i++
  }

  return null
}

function unquoteSimpleString(expr: string): string | null {
  const trimmed = expr.trim()
  if (trimmed.length < 2)
    return null
  const q = trimmed[0]
  if ((q !== '\'' && q !== '"') || trimmed[trimmed.length - 1] !== q)
    return null
  const inner = trimmed.slice(1, -1)
  if (inner.includes('\\') || inner.includes('\n'))
    return null
  return inner
}

function toRefName(id: string): string {
  return id.replace(/-([a-zA-Z0-9])/g, (_, ch: string) => ch.toUpperCase())
}

function applyEdits(source: string, edits: Array<{ start: number, end: number, text: string }>): string {
  if (edits.length === 0)
    return source
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.start < sorted[i - 1]!.end)
      return source
  }
  const parts: string[] = []
  let cursor = 0
  for (const edit of sorted) {
    parts.push(source.slice(cursor, edit.start), edit.text)
    cursor = edit.end
  }
  parts.push(source.slice(cursor))
  return parts.join('')
}

function rawNonMarkupSpans(src: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const re = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|\{\{--[\s\S]*?--\}\}/gi
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = re.exec(src)) !== null)
    spans.push([match.index, match.index + match[0].length])
  return spans
}

function isInsideSpans(spans: Array<[number, number]>, offset: number): boolean {
  for (const [start, end] of spans) {
    if (offset >= start && offset < end)
      return true
  }
  return false
}

interface TemplateIdMatch {
  tagStart: number
  tagClose: number
  selfClosing: boolean
  existingRef: string | null
}

function findUniqueTemplateElementById(src: string, id: string): TemplateIdMatch | null {
  const spans = rawNonMarkupSpans(src)
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const idAttrRe = new RegExp(`\\bid\\s*=\\s*(?:"${escaped}"|'${escaped}')`, 'g')
  const matches: TemplateIdMatch[] = []
  let match: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((match = idAttrRe.exec(src)) !== null) {
    if (isInsideSpans(spans, match.index))
      continue
    const tagStart = src.lastIndexOf('<', match.index)
    if (tagStart === -1 || isInsideSpans(spans, tagStart))
      continue
    let tagClose = -1
    for (let i = tagStart + 1; i < src.length; i++) {
      const c = src.charCodeAt(i)
      if (c === 62 /* > */) {
        tagClose = i
        break
      }
      if (c === 34 || c === 39) {
        const close = src.indexOf(c === 34 ? '"' : '\'', i + 1)
        if (close === -1) break
        i = close
      }
    }
    if (tagClose === -1 || tagClose < match.index)
      continue
    const tagSlice = src.slice(tagStart, tagClose + 1)
    const refMatch = /\s(?:data-stx-ref|ref)\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(tagSlice)
    matches.push({
      tagStart,
      tagClose,
      selfClosing: src.charCodeAt(tagClose - 1) === 47 /* / */,
      existingRef: refMatch ? (refMatch[1] ?? refMatch[2] ?? null) : null,
    })
    if (matches.length > 1)
      return null
  }

  return matches.length === 1 ? matches[0]! : null
}

// =============================================================================
// Rule 1: stx/no-dom-selectors
// =============================================================================

const DOM_SELECTOR_RE = /\bdocument\.(getElementById|querySelector|querySelectorAll|getElementsByClassName|getElementsByTagName|getElementsByName)\s*\(/g

const noDomSelectorsRule: StxPickierRuleModule = {
  meta: {
    docs: 'Disallow imperative DOM selector queries in STX client scripts; prefer ref="..." + useRef() or STX reactivity.',
    recommended: true,
  },
  check(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return []
    const issues: StxPickierLintIssue[] = []
    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)
      DOM_SELECTOR_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = DOM_SELECTOR_RE.exec(stripped)) !== null) {
        const absOffset = block.bodyStart + match.index
        if (isSuppressedLine(content, absOffset))
          continue
        const method = match[1]!
        const { line, column } = offsetToLineCol(content, absOffset)
        issues.push({
          filePath: ctx.filePath,
          line,
          column,
          ruleId: 'stx/no-dom-selectors',
          message: `Avoid document.${method}() in STX client scripts; use template refs (ref="..." + useRef()) or STX state/directives instead.`,
          severity: 'error',
          help: method === 'getElementById' || method === 'querySelector'
            ? 'Add ref="name" to the element and read it with useRef("name").current (auto-fixable when an element with a matching id exists in the template).'
            : 'Use STX reactive state(), :for, :show, or useRef() instead of imperative DOM queries.',
        })
      }
    }
    return issues
  },
  fix(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return content
    const edits: Array<{ start: number, end: number, text: string }> = []
    const stampedTagStarts = new Map<number, string>()

    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)
      DOM_SELECTOR_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = DOM_SELECTOR_RE.exec(stripped)) !== null) {
        const absStart = block.bodyStart + match.index
        if (isSuppressedLine(content, absStart))
          continue
        const method = match[1]!
        if (method !== 'getElementById' && method !== 'querySelector')
          continue

        const openParenInBody = match.index + match[0].length - 1
        const parsed = parseCallExpression(block.body, openParenInBody)
        if (!parsed || parsed.args.length !== 1)
          continue

        const rawArg = unquoteSimpleString(parsed.args[0]!)
        if (!rawArg)
          continue

        let targetId: string | null = null
        if (method === 'getElementById' && /^[A-Za-z_][\w-]*$/.test(rawArg))
          targetId = rawArg
        else if (method === 'querySelector' && /^#[A-Za-z_][\w-]*$/.test(rawArg))
          targetId = rawArg.slice(1)

        if (!targetId)
          continue

        const element = findUniqueTemplateElementById(content, targetId)
        if (!element)
          continue

        const refName = element.existingRef ?? stampedTagStarts.get(element.tagStart) ?? toRefName(targetId)
        if (!element.existingRef && !stampedTagStarts.has(element.tagStart)) {
          stampedTagStarts.set(element.tagStart, refName)
          const insertAt = element.selfClosing ? element.tagClose - 1 : element.tagClose
          const needsLeadingSpace = insertAt > 0 && content.charCodeAt(insertAt - 1) > 32
          const prefix = needsLeadingSpace ? ' ' : ''
          const suffix = element.selfClosing ? ' ' : ''
          edits.push({
            start: insertAt,
            end: insertAt,
            text: `${prefix}ref="${refName}"${suffix}`,
          })
        }

        edits.push({
          start: absStart,
          end: block.bodyStart + parsed.closeParen + 1,
          text: `useRef('${refName}').current`,
        })
      }
    }

    return applyEdits(content, edits)
  },
}

// =============================================================================
// Rule 2: stx/no-dom-event-listener
// =============================================================================

const ADD_EVENT_LISTENER_RE = /(?<![.\w$])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.addEventListener\s*\(/g

function buildUseEventListenerCall(target: string, args: string[]): string | null {
  if (args.length < 2 || args.length > 3)
    return null
  const [eventArg, handlerArg, optionsArg] = args
  if (!eventArg || !handlerArg)
    return null

  const unquotedEvent = unquoteSimpleString(eventArg)
  if (unquotedEvent === 'DOMContentLoaded' && (target === 'document' || target === 'window') && !optionsArg) {
    return `onMount(${handlerArg})`
  }

  if (target === 'window') {
    if (!optionsArg || optionsArg === 'false')
      return `useEventListener(${eventArg}, ${handlerArg})`
    if (optionsArg === 'true')
      return `useEventListener(${eventArg}, ${handlerArg}, { capture: true })`
    return `useEventListener(${eventArg}, ${handlerArg}, ${optionsArg})`
  }

  if (!optionsArg || optionsArg === 'false')
    return `useEventListener(${eventArg}, ${handlerArg}, { target: ${target} })`
  if (optionsArg === 'true')
    return `useEventListener(${eventArg}, ${handlerArg}, { target: ${target}, capture: true })`
  if (optionsArg.startsWith('{') && optionsArg.endsWith('}')) {
    const inner = optionsArg.slice(1, -1).trim()
    return inner
      ? `useEventListener(${eventArg}, ${handlerArg}, { target: ${target}, ${inner} })`
      : `useEventListener(${eventArg}, ${handlerArg}, { target: ${target} })`
  }
  return `useEventListener(${eventArg}, ${handlerArg}, { ...${optionsArg}, target: ${target} })`
}

const noDomEventListenerRule: StxPickierRuleModule = {
  meta: {
    docs: 'Disallow manual addEventListener() calls in STX client scripts; use useEventListener(), onMount(), or template @event directives.',
    recommended: true,
  },
  check(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return []
    const issues: StxPickierLintIssue[] = []
    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)
      ADD_EVENT_LISTENER_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = ADD_EVENT_LISTENER_RE.exec(stripped)) !== null) {
        const absOffset = block.bodyStart + match.index
        if (isSuppressedLine(content, absOffset))
          continue
        const target = match[1]!
        const openParenInBody = match.index + match[0].length - 1
        const parsed = parseCallExpression(block.body, openParenInBody)
        const eventName = parsed?.args[0] ? unquoteSimpleString(parsed.args[0]) : null
        const { line, column } = offsetToLineCol(content, absOffset)
        const replacement = eventName === 'DOMContentLoaded' && (target === 'document' || target === 'window')
          ? 'onMount(handler)'
          : target === 'window'
            ? 'useEventListener(event, handler)'
            : target === 'document'
              ? 'useEventListener(event, handler, { target: document })'
              : 'a template @event directive or useEventListener(event, handler, { target })'
        issues.push({
          filePath: ctx.filePath,
          line,
          column,
          ruleId: 'stx/no-dom-event-listener',
          message: `Avoid ${target}.addEventListener() in STX client scripts; use ${replacement} so listeners clean up automatically.`,
          severity: 'error',
          help: `STX automatically cleans up ${replacement} on component unmount/navigation.`,
        })
      }
    }
    return issues
  },
  fix(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return content
    const edits: Array<{ start: number, end: number, text: string }> = []
    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)
      ADD_EVENT_LISTENER_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = ADD_EVENT_LISTENER_RE.exec(stripped)) !== null) {
        const absStart = block.bodyStart + match.index
        if (isSuppressedLine(content, absStart))
          continue
        const target = match[1]!
        const openParenInBody = match.index + match[0].length - 1
        const parsed = parseCallExpression(block.body, openParenInBody)
        if (!parsed)
          continue
        const replacement = buildUseEventListenerCall(target, parsed.args)
        if (!replacement)
          continue
        edits.push({
          start: absStart,
          end: block.bodyStart + parsed.closeParen + 1,
          text: replacement,
        })
      }
    }
    return applyEdits(content, edits)
  },
}

// =============================================================================
// Rule 3: stx/prefer-reactivity
// =============================================================================

const DOCUMENT_TITLE_ASSIGN_RE = /\bdocument\.title\s*=(?!=)/g
const IMPERATIVE_DOM_WRITE_RE = /\.(innerHTML|outerHTML|textContent)\s*=(?!=)/g
const DOCUMENT_CREATE_ELEMENT_RE = /\bdocument\.createElement\s*\(/g

const preferReactivityRule: StxPickierRuleModule = {
  meta: {
    docs: 'Prefer STX reactive primitives (state(), :text, :html, useTitle()) over imperative DOM writes in client scripts.',
    recommended: true,
  },
  check(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return []
    const issues: StxPickierLintIssue[] = []
    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)

      DOCUMENT_TITLE_ASSIGN_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = DOCUMENT_TITLE_ASSIGN_RE.exec(stripped)) !== null) {
        const absOffset = block.bodyStart + match.index
        if (isSuppressedLine(content, absOffset))
          continue
        const { line, column } = offsetToLineCol(content, absOffset)
        issues.push({
          filePath: ctx.filePath,
          line,
          column,
          ruleId: 'stx/prefer-reactivity',
          message: 'Avoid assigning document.title directly; use useTitle(...) instead.',
          severity: 'warning',
          help: 'Replace `document.title = value` with `useTitle(value)`.',
        })
      }

      IMPERATIVE_DOM_WRITE_RE.lastIndex = 0
      // eslint-disable-next-line no-cond-assign
      while ((match = IMPERATIVE_DOM_WRITE_RE.exec(stripped)) !== null) {
        const absOffset = block.bodyStart + match.index
        if (isSuppressedLine(content, absOffset))
          continue
        const prop = match[1]!
        const { line, column } = offsetToLineCol(content, absOffset)
        const directive = prop === 'textContent' ? ':text or {{ signal() }}' : ':html'
        issues.push({
          filePath: ctx.filePath,
          line,
          column,
          ruleId: 'stx/prefer-reactivity',
          message: `Avoid imperative .${prop} assignment in STX client scripts; bind reactive state() with ${directive} instead.`,
          severity: 'warning',
        })
      }

      DOCUMENT_CREATE_ELEMENT_RE.lastIndex = 0
      // eslint-disable-next-line no-cond-assign
      while ((match = DOCUMENT_CREATE_ELEMENT_RE.exec(stripped)) !== null) {
        const absOffset = block.bodyStart + match.index
        if (isSuppressedLine(content, absOffset))
          continue
        const { line, column } = offsetToLineCol(content, absOffset)
        issues.push({
          filePath: ctx.filePath,
          line,
          column,
          ruleId: 'stx/prefer-reactivity',
          message: 'Avoid document.createElement() in STX client scripts; render elements declaratively with :for / :if or components.',
          severity: 'warning',
        })
      }
    }
    return issues
  },
  fix(content, ctx) {
    if (!isStxFile(ctx.filePath))
      return content
    const edits: Array<{ start: number, end: number, text: string }> = []
    for (const block of findClientScriptBlocks(content)) {
      const stripped = stripCommentsAndLiterals(block.body)
      DOCUMENT_TITLE_ASSIGN_RE.lastIndex = 0
      let match: RegExpExecArray | null
      // eslint-disable-next-line no-cond-assign
      while ((match = DOCUMENT_TITLE_ASSIGN_RE.exec(stripped)) !== null) {
        const absStart = block.bodyStart + match.index
        if (isSuppressedLine(content, absStart))
          continue
        const rhsStart = match.index + match[0].length
        const lineEnd = block.body.indexOf('\n', rhsStart)
        const stmtSlice = block.body.slice(rhsStart, lineEnd === -1 ? block.body.length : lineEnd)
        const semiIdx = stmtSlice.indexOf(';')
        const rawExpr = (semiIdx !== -1 ? stmtSlice.slice(0, semiIdx) : stmtSlice).trim()
        // Only auto-fix clean single-line expressions without trailing comments
        if (!rawExpr || rawExpr.includes('//') || rawExpr.includes('/*'))
          continue
        const endInBody = rhsStart + (semiIdx !== -1 ? semiIdx : stmtSlice.trimEnd().length)
        edits.push({
          start: absStart,
          end: block.bodyStart + endInBody,
          text: `useTitle(${rawExpr})`,
        })
      }
    }
    return applyEdits(content, edits)
  },
}

// =============================================================================
// Rule 4: stx/max-attributes-per-line
// =============================================================================

function parseMaxAttributesRuleOptions(raw: unknown): MaxAttributesPerLineOptions {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return { singleline: raw, multiline: 1, componentsOnly: false }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>
    return {
      singleline: typeof obj.singleline === 'number' ? obj.singleline : 3,
      multiline: typeof obj.multiline === 'number' ? obj.multiline : 1,
      componentsOnly: obj.componentsOnly === true,
    }
  }
  return { singleline: 3, multiline: 1, componentsOnly: false }
}

const maxAttributesPerLineRule: StxPickierRuleModule = {
  meta: {
    docs: 'Enforce a maximum number of attributes/props per line on STX components and HTML elements (auto-fixable).',
    recommended: true,
  },
  check(content, ctx) {
    if (!isMarkupFile(ctx.filePath))
      return []
    const opts = parseMaxAttributesRuleOptions(ctx.options)
    return findMaxAttributesViolations(content, opts).map(v => ({
      filePath: ctx.filePath,
      line: v.line,
      column: v.column,
      ruleId: 'stx/max-attributes-per-line',
      message: v.message,
      severity: 'warning',
      help: 'Run Pickier with `--fix` or format with `formatStxContent(src, { maxAttributesPerLine })` to wrap attributes automatically.',
    }))
  },
  fix(content, ctx) {
    if (!isMarkupFile(ctx.filePath))
      return content
    const opts = parseMaxAttributesRuleOptions(ctx.options)
    const indentSize = ctx.config?.format?.indent ?? 2
    const useTabs = ctx.config?.format?.indentStyle === 'tabs'
    return formatMaxAttributesPerLine(content, {
      ...opts,
      indentSize,
      useTabs,
    })
  },
}

// =============================================================================
// Rules 5-8: Bridge stx-strict footgun rules into Pickier
// =============================================================================

function createStrictBridgeRule(
  ruleId:
    | 'stx/no-bare-function-ref-in-event'
    | 'stx/store-value-imports-must-be-local'
    | 'stx/no-signal-call-in-for-iteration-var'
    | 'stx/no-backticks-in-html-comments',
  docs: string,
  fix?: (content: string, context: StxPickierRuleContext) => string,
): StxPickierRuleModule {
  return {
    meta: { docs, recommended: true },
    check(content, ctx) {
      if (ruleId === 'stx/store-value-imports-must-be-local') {
        if (!ctx.filePath.replace(/\\/g, '/').includes('resources/stores/'))
          return []
      }
      else if (!isStxFile(ctx.filePath)) {
        return []
      }
      const allOff = {
        'stx/no-bare-function-ref-in-event': false,
        'stx/store-value-imports-must-be-local': false,
        'stx/no-signal-call-in-for-iteration-var': false,
        'stx/no-backticks-in-html-comments': false,
        [ruleId]: true,
      } as const
      return lintStxStrict(content, { filePath: ctx.filePath, rules: allOff }).map(d => ({
        filePath: ctx.filePath,
        line: d.line,
        column: d.column,
        ruleId: d.ruleId,
        message: d.message,
        severity: d.severity,
      }))
    },
    ...(fix ? { fix } : {}),
  }
}

const DIRECTIVE_EVENT_EXCLUDE = new Set([
  'if', 'else', 'elseif', 'else-if', 'for', 'foreach', 'show', 'model',
  'html', 'text', 'bind', 'key', 'ref', 'once', 'memo', 'slot', 'teleport',
  'cloak', 'pre', 'effect', 'init',
])

function fixBareFunctionRefInEvent(content: string, ctx: StxPickierRuleContext): string {
  if (!isStxFile(ctx.filePath))
    return content
  const spans = rawNonMarkupSpans(content)
  const re = /@([a-z][\w:-]*)((?:\.[a-z][\w-]*)*)\s*=\s*"([^"]*)"/gi
  const edits: Array<{ start: number, end: number, text: string }> = []
  let match: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((match = re.exec(content)) !== null) {
    if (isInsideSpans(spans, match.index))
      continue
    const base = match[1]!.toLowerCase().split(':')[0]!
    if (DIRECTIVE_EVENT_EXCLUDE.has(base))
      continue
    const value = match[3]!.trim()
    if (/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(value)) {
      edits.push({
        start: match.index,
        end: match.index + match[0].length,
        text: `@${match[1]}${match[2]}="${value}($event)"`,
      })
    }
  }
  return applyEdits(content, edits)
}

/**
 * Default Pickier pluginRules preset for STX projects.
 */
export const stxRecommendedPluginRules: Record<string, 'off' | 'warn' | 'error' | ['off' | 'warn' | 'error', unknown]> = {
  'stx/no-dom-selectors': 'error',
  'stx/no-dom-event-listener': 'error',
  'stx/prefer-reactivity': 'warn',
  'stx/max-attributes-per-line': ['warn', { singleline: 3, multiline: 1 }],
  'stx/no-bare-function-ref-in-event': 'error',
  'stx/store-value-imports-must-be-local': 'error',
  'stx/no-signal-call-in-for-iteration-var': 'error',
  'stx/no-backticks-in-html-comments': 'error',
}

/**
 * Create an STX Pickier plugin instance.
 */
export function createStxPickierPlugin(): StxPickierPlugin {
  return {
    name: 'stx',
    rules: {
      'no-dom-selectors': noDomSelectorsRule,
      'no-dom-event-listener': noDomEventListenerRule,
      'prefer-reactivity': preferReactivityRule,
      'max-attributes-per-line': maxAttributesPerLineRule,
      'no-bare-function-ref-in-event': createStrictBridgeRule(
        'stx/no-bare-function-ref-in-event',
        'Require member-path @event handlers to be invoked explicitly (`@click="store.method($event)"`).',
        fixBareFunctionRefInEvent,
      ),
      'store-value-imports-must-be-local': createStrictBridgeRule(
        'stx/store-value-imports-must-be-local',
        'Disallow value imports escaping resources/stores/ inside STX store modules.',
      ),
      'no-signal-call-in-for-iteration-var': createStrictBridgeRule(
        'stx/no-signal-call-in-for-iteration-var',
        'Disallow invoking :for loop iteration variables like signals (`item()`).',
      ),
      'no-backticks-in-html-comments': createStrictBridgeRule(
        'stx/no-backticks-in-html-comments',
        'Disallow backticks inside HTML comments in STX templates.',
      ),
    },
  }
}

/**
 * Prebuilt Pickier plugin for STX (`plugins: [stxPickierPlugin]`).
 */
export const stxPickierPlugin: StxPickierPlugin = createStxPickierPlugin()

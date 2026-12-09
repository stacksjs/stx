import type { ScriptBlock } from './stx-virtual-ts'
import type { TypecheckDiagnostic } from './typecheck'
import { clientLoopScopes } from './expressions'
import { loopBoundNames, readsAnyName } from './loop-binding'
import { getExpressionSafetyRule } from './safe-evaluator'
import { collectSlotScopes } from './slot-scopes'
import { stripCommentsAndLiterals } from './strip-literals'
import { extractTemplateExpressions, maskNonTemplateRegions } from './stx-virtual-ts'
import { componentClientSignalNames } from './utils'

interface ScopedNames {
  start: number
  end: number
  names: Set<string>
}

interface ServerLoopCollection {
  code: string
  line: number
  column: number
}

const BUILD_PLACEHOLDER_RE = /^__[A-Z_]+__$/

function readsEnclosingScope(scopes: readonly ScopedNames[], offset: number, expr: string): boolean {
  if (scopes.length === 0)
    return false
  const searchable = stripCommentsAndLiterals(expr)
  for (const scope of scopes) {
    if (offset < scope.start || offset >= scope.end)
      continue
    if (readsAnyName(searchable, scope.names))
      return true
  }
  return false
}

function lineStarts(source: string): number[] {
  const starts = [0]
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10)
      starts.push(i + 1)
  }
  return starts
}

function offsetToPosition(starts: readonly number[], offset: number): { line: number, column: number } {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid]! <= offset)
      lo = mid
    else
      hi = mid - 1
  }
  return { line: lo + 1, column: offset - starts[lo]! + 1 }
}

/**
 * Extract the collection expression from server `@foreach (collection as item)`
 * directives, mirroring the balanced-paren scan used for `@if` conditions.
 */
function extractForeachCollections(source: string): ServerLoopCollection[] {
  const masked = maskNonTemplateRegions(source)
  const starts = lineStarts(masked)
  const found: ServerLoopCollection[] = []
  const re = /@foreach\b\s*\(/g
  let m: RegExpExecArray | null

  // eslint-disable-next-line no-cond-assign
  while ((m = re.exec(masked)) !== null) {
    const open = m.index + m[0].length - 1
    let depth = 0
    let index = open
    let inString: string | null = null
    let escaped = false
    for (; index < masked.length; index++) {
      const ch = masked[index]!
      if (escaped) {
        escaped = false
        continue
      }
      if (inString) {
        if (ch === '\\')
          escaped = true
        else if (ch === inString)
          inString = null
        continue
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        inString = ch
        continue
      }
      if (ch === '(')
        depth++
      else if (ch === ')') {
        depth--
        if (depth === 0)
          break
      }
    }
    if (depth !== 0)
      continue
    re.lastIndex = index + 1

    const inner = masked.slice(open + 1, index)
    const stripped = stripCommentsAndLiterals(inner)
    // Find top-level `as` separating the collection expression from the loop binding.
    let asIndex = -1
    let paren = 0
    let bracket = 0
    let brace = 0
    for (let i = 0; i < stripped.length; i++) {
      const ch = stripped[i]!
      if (ch === '(') paren++
      else if (ch === ')') paren--
      else if (ch === '[') bracket++
      else if (ch === ']') bracket--
      else if (ch === '{') brace++
      else if (ch === '}') brace--
      else if (paren === 0 && bracket === 0 && brace === 0 && /\s/.test(ch)) {
        const rest = stripped.slice(i)
        const asMatch = /^\s+as\s+/.exec(rest)
        if (asMatch) {
          asIndex = i
          break
        }
      }
    }
    if (asIndex <= 0)
      continue

    const rawCollection = inner.slice(0, asIndex)
    const code = rawCollection.trim()
    if (!code)
      continue
    const start = open + 1 + (rawCollection.length - rawCollection.trimStart().length)
    found.push({
      code,
      ...offsetToPosition(starts, start),
    })
  }

  return found
}

function formatSafetyMessage(rule: string): string {
  if (rule === 'dynamic bracket notation is not allowed') {
    return `Safe evaluator rejects this template expression (${rule}), so it will render empty at runtime. Only numeric indices (arr[0]) or a single identifier binding (map[key]) are allowed inside brackets — precompute the lookup in <script server> or bind the key to a simple variable.`
  }
  if (rule.startsWith('bracket notation with a string key')) {
    return `Safe evaluator rejects this template expression (${rule}), so it will render empty at runtime. Use dot notation (map.key), precompute the value in <script server>, or enable allowBracketNotation in safe evaluator config.`
  }
  return `Safe evaluator rejects this template expression (${rule}), so it will render empty at runtime. Compute this value in <script server> instead.`
}

/**
 * Report server-evaluated template expressions (`{{ }}`, `{!! !!}`,
 * `@if`/`@elseif`/`@unless`, and `@foreach` collections) that the safe
 * evaluator rejects at render time (stacksjs/stx#2337).
 *
 * Client-owned interpolations (those reading a client signal or enclosed in a
 * `:for`/`x-for` client loop or scoped slot) and client attribute directives
 * (`:class`, `@click`, `x-show`) are skipped because they execute in the
 * browser/native runtime rather than the server safe evaluator.
 */
export function stxTemplateSafetyDiagnostics(
  file: string,
  source: string,
  blocks: readonly ScriptBlock[],
): TypecheckDiagnostic[] {
  const diagnostics: TypecheckDiagnostic[] = []
  const expressions = extractTemplateExpressions(source)
  const foreachCollections = extractForeachCollections(source)

  if (expressions.length === 0 && foreachCollections.length === 0)
    return diagnostics

  const clientBodies = blocks.filter(b => b.kind !== 'server').map(b => b.code)
  const clientSignalNames = new Set(componentClientSignalNames(clientBodies))
  const loopScopes: ScopedNames[] = clientLoopScopes(source)
  const slotScopes: ScopedNames[] = collectSlotScopes(source).map(scope => ({
    ...scope,
    names: new Set(loopBoundNames(`${scope.binding} in __slot`)),
  }))

  for (const expr of expressions) {
    if (expr.kind !== 'interpolation' && expr.kind !== 'condition')
      continue

    const code = expr.code.trim()
    if (!code)
      continue

    if (expr.kind === 'interpolation') {
      if (BUILD_PLACEHOLDER_RE.test(code))
        continue
      if (clientSignalNames.size > 0 && readsAnyName(code, clientSignalNames))
        continue
      const offset = expr.offset ?? -1
      if (offset >= 0) {
        if (readsEnclosingScope(slotScopes, offset, code))
          continue
        if (readsEnclosingScope(loopScopes, offset, code))
          continue
      }
    }

    const rule = getExpressionSafetyRule(code)
    if (rule === null)
      continue

    diagnostics.push({
      file,
      line: expr.line,
      column: expr.column,
      code: 0,
      diagnosticId: 'STX_UNSAFE_TEMPLATE_EXPRESSION',
      category: 'error',
      blockKind: 'template',
      expression: code,
      message: formatSafetyMessage(rule),
    })
  }

  for (const collection of foreachCollections) {
    const rule = getExpressionSafetyRule(collection.code)
    if (rule === null)
      continue

    diagnostics.push({
      file,
      line: collection.line,
      column: collection.column,
      code: 0,
      diagnosticId: 'STX_UNSAFE_TEMPLATE_EXPRESSION',
      category: 'error',
      blockKind: 'template',
      expression: collection.code,
      message: formatSafetyMessage(rule),
    })
  }

  return diagnostics
}

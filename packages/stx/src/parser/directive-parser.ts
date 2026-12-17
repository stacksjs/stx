/**
 * Directive Parser
 *
 * Provides utilities for parsing directives with proper handling of
 * nested structures, balanced tags, and expressions.
 *
 * @module parser/directive-parser
 */

import { findMatchingDelimiter } from './tokenizer'

// =============================================================================
// Types
// =============================================================================

export interface DirectiveMatch {
  fullMatch: string
  name: string
  params: string
  content: string
  start: number
  end: number
}

export interface ConditionalBranch {
  type: 'if' | 'elseif' | 'else'
  condition?: string
  content: string
  start: number
  end: number
}

export interface ParsedConditional {
  fullMatch: string
  branches: ConditionalBranch[]
  start: number
  end: number
}

// =============================================================================
// Expression Extraction
// =============================================================================

/**
 * Extract a parenthesized expression from a string, handling nested parens
 * e.g., "func(a, fn(b, c))" -> { expression: "func(a, fn(b, c))", endPos: 17 }
 *
 * Returns `null` for the legacy callers; use `extractParenthesizedExpressionDetailed`
 * when you need to know WHY extraction failed (helpful for directive error
 * messages pointing at the source location of a malformed `@if(`).
 */
export function extractParenthesizedExpression(source: string, startPos: number): {
  expression: string
  endPos: number
} | null {
  const result = extractParenthesizedExpressionDetailed(source, startPos)
  return result.ok ? { expression: result.expression, endPos: result.endPos } : null
}

/**
 * Structured variant of `extractParenthesizedExpression` — returns either a
 * successful parse or a `{ ok: false, reason, pos }` record explaining the
 * failure. Use this when emitting user-facing errors ("missing opening
 * paren", "unclosed paren at column N", etc.).
 */
export type ExtractParenResult =
  | { ok: true, expression: string, endPos: number }
  | { ok: false, reason: 'missing-open-paren' | 'unclosed-paren', pos: number }

export function extractParenthesizedExpressionDetailed(source: string, startPos: number): ExtractParenResult {
  let pos = startPos
  while (pos < source.length && /\s/.test(source[pos])) pos++

  if (source[pos] !== '(') {
    return { ok: false, reason: 'missing-open-paren', pos }
  }

  const closePos = findMatchingDelimiter(source, '(', ')', pos)
  if (closePos === -1) {
    return { ok: false, reason: 'unclosed-paren', pos }
  }

  return { ok: true, expression: source.slice(pos + 1, closePos), endPos: closePos + 1 }
}

// =============================================================================
// Balanced Tag Matching
// =============================================================================

/**
 * Whether `pos` in `source` falls directly inside an open HTML tag's attribute
 * list (e.g. `<template @else>` or `<template @else-if="cond">`) rather than in
 * text content, a quoted attribute value, or after a comparison `<` / `<=`.
 *
 * The reactive-signal pass rewrites a nested reactive conditional into HTML
 * attribute markers before the server conditional pass runs (e.g.
 * `<template @if="isPro()">A</template><template @else>B</template>`). Without
 * this guard the branch scanner matches that `@else` attribute as the enclosing
 * server `@if`'s top-level `@else`, corrupting branch boundaries.
 *
 * Checking only `lastIndexOf('<') > lastIndexOf('>')` misclassifies comparison
 * operators in nested conditions (`@if (a <= b) text @else other @endif`) and
 * inline tag conditionals (`<option @if (a > b) selected @endif>`), so we verify
 * that the nearest `<` actually opens a real HTML tag (`<[A-Za-z]`) separated by
 * whitespace from `pos`, has not closed before `pos`, and that `pos` is not
 * inside a quoted attribute value.
 */
export function isInsideTag(source: string, pos: number): boolean {
  let searchFrom = pos - 1
  while (searchFrom >= 0) {
    const open = source.lastIndexOf('<', searchFrom)
    if (open === -1)
      return false

    const next = open + 1 < source.length ? source.charCodeAt(open + 1) : 0
    const isTagLetter = (next >= 65 && next <= 90) || (next >= 97 && next <= 122)
    if (!isTagLetter) {
      searchFrom = open - 1
      continue
    }

    // Walk forward from `<tagName` to `pos`, respecting quoted attribute values.
    let i = open + 2
    while (i < pos) {
      const ch = source.charCodeAt(i)
      const isNameChar = (ch >= 65 && ch <= 90)
        || (ch >= 97 && ch <= 122)
        || (ch >= 48 && ch <= 57)
        || ch === 45 // -
        || ch === 58 // :
        || ch === 95 // _
      if (!isNameChar)
        break
      i++
    }

    // An attribute inside an opening tag must be separated from the tag name by whitespace.
    if (i >= pos)
      return false
    const sep = source.charCodeAt(i)
    if (sep !== 32 && sep !== 9 && sep !== 10 && sep !== 13) {
      searchFrom = open - 1
      continue
    }

    let quote = 0
    while (i < pos) {
      const ch = source.charCodeAt(i)
      if (quote !== 0) {
        if (ch === quote)
          quote = 0
      }
      else if (ch === 34 || ch === 39) {
        quote = ch
      }
      else if (ch === 62) { // '>'
        return false
      }
      i++
    }

    // Inside a quoted attribute value (e.g. `class="@if (a) x @else y @endif"`)
    // is template content, not a bare reactive HTML attribute.
    return quote === 0
  }
  return false
}

/**
 * Find the matching end tag for a directive, handling nested instances
 *
 * @param source - The source string to search in
 * @param startName - The opening directive name (e.g., "if", "foreach")
 * @param endName - The closing directive name (e.g., "endif", "endforeach")
 * @param startPos - Position to start searching from (after the opening directive)
 * @returns The position of the matching end tag, or -1 if not found
 */
const endTagPatternCache = new Map<string, { open: RegExp, close: RegExp }>()
const directiveOpenPatternCache = new Map<string, RegExp>()
const CONDITIONAL_BRANCH_RE = /@(?:if(?=\s*\()|endif(?![a-z])|elseif(?=\s*\()|else(?![a-z-]))/y
const IF_OPEN_RE = /@if\s*\(/g
const IF_BLOCKS_CACHE_MAX = 64
const IF_BLOCKS_CACHE_MAX_LEN = 64 * 1024
const findIfBlocksCache = new Map<string, ParsedConditional[]>()

export function findMatchingEndTag(
  source: string,
  startName: string,
  endName: string,
  startPos: number,
): number {
  let depth = 1
  let pos = startPos
  const cacheKey = `${startName}\0${endName}`
  let pair = endTagPatternCache.get(cacheKey)
  if (!pair) {
    pair = {
      open: new RegExp(`@${startName}\\s*\\(`, 'g'),
      close: new RegExp(`@${endName}(?![a-z])`, 'g'),
    }
    endTagPatternCache.set(cacheKey, pair)
  }
  const openPattern = pair.open
  const closePattern = pair.close

  while (pos < source.length && depth > 0) {
    // Reset regex lastIndex
    openPattern.lastIndex = pos
    closePattern.lastIndex = pos

    const openMatch = openPattern.exec(source)
    const closeMatch = closePattern.exec(source)

    const nextOpen = openMatch ? openMatch.index : Infinity
    const nextClose = closeMatch ? closeMatch.index : Infinity

    if (nextOpen < nextClose) {
      depth++
      pos = nextOpen + openMatch![0].length
    }
    else if (nextClose < Infinity) {
      depth--
      if (depth === 0) {
        return nextClose
      }
      pos = nextClose + closeMatch![0].length
    }
    else {
      break
    }
  }

  return -1
}

/**
 * Parse a complete conditional block (@if, @elseif, @else, @endif)
 *
 * @param source - The source string
 * @param startPos - Position where @if starts
 * @returns Parsed conditional with all branches, or null if malformed
 */
export function parseConditionalBlock(source: string, startPos: number): ParsedConditional | null {
  if (!source.startsWith('@if', startPos)) {
    return null
  }

  const exprResult = extractParenthesizedExpression(source, startPos + '@if'.length)
  if (!exprResult) {
    return null
  }

  const contentStart = exprResult.endPos

  // Find the matching @endif
  const endIfPos = findMatchingEndTag(source, 'if', 'endif', contentStart)
  if (endIfPos === -1) {
    return null
  }

  const fullContent = source.slice(contentStart, endIfPos)
  const branches: ConditionalBranch[] = []

  // Parse branches within the content
  // Track nesting depth so we only match @elseif/@else at the top level
  // (not inside nested @if blocks)
  let currentPos = 0
  let currentType: 'if' | 'elseif' | 'else' = 'if'
  let currentCondition: string | undefined = exprResult.expression
  let branchStart = 0
  let nestedDepth = 0

  // Match at each candidate offset without creating a suffix of the markup.
  while (currentPos < fullContent.length) {
    const atIdx = fullContent.indexOf('@', currentPos)
    if (atIdx === -1) break
    currentPos = atIdx
    CONDITIONAL_BRANCH_RE.lastIndex = atIdx
    const directive = CONDITIONAL_BRANCH_RE.exec(fullContent)?.[0]

    if (!directive) {
      currentPos++
      continue
    }

    // Track nested @if / @endif depth symmetrically with findMatchingEndTag().
    // `@if` already requires `(?=\s*\()`, so it cannot match reactive HTML
    // attributes like `<template @if="...">`, and `@endif` is never an HTML
    // attribute. Advancing past the parenthesized condition keeps any `<`, `>`,
    // or `@` inside the condition expression from confusing later scans.
    if (directive === '@if') {
      nestedDepth++
      const nestedExpr = extractParenthesizedExpression(fullContent, atIdx + '@if'.length)
      currentPos = nestedExpr ? nestedExpr.endPos : atIdx + '@if'.length
      continue
    }
    if (directive === '@endif') {
      nestedDepth--
      currentPos += '@endif'.length
      continue
    }

    // Only match @elseif/@else at top level (depth 0), ignoring bare reactive
    // HTML attributes such as `<template @else>` emitted by the signal pass.
    if (nestedDepth === 0) {
      if (isInsideTag(fullContent, atIdx)) {
        currentPos += directive.length
        continue
      }
      if (directive === '@elseif') {
        // Save current branch
        branches.push({
          type: currentType,
          condition: currentCondition,
          content: fullContent.substring(branchStart, currentPos),
          start: contentStart + branchStart,
          end: contentStart + currentPos,
        })

        // Parse elseif condition
        const elseifExprStart = currentPos + directive.length
        const elseifExpr = extractParenthesizedExpression(fullContent, elseifExprStart)
        if (!elseifExpr) {
          // Malformed @elseif, skip
          currentPos++
          continue
        }

        currentType = 'elseif'
        currentCondition = elseifExpr.expression
        currentPos = elseifExpr.endPos
        branchStart = currentPos
        continue
      }
      else if (directive === '@else') {
        // Save current branch
        branches.push({
          type: currentType,
          condition: currentCondition,
          content: fullContent.substring(branchStart, currentPos),
          start: contentStart + branchStart,
          end: contentStart + currentPos,
        })

        currentType = 'else'
        currentCondition = undefined
        currentPos += '@else'.length
        branchStart = currentPos
        continue
      }
    }

    currentPos++
  }

  // Save the last branch
  branches.push({
    type: currentType,
    condition: currentCondition,
    content: fullContent.slice(branchStart),
    start: contentStart + branchStart,
    end: contentStart + fullContent.length,
  })

  return {
    fullMatch: source.slice(startPos, endIfPos + '@endif'.length),
    branches,
    start: startPos,
    end: endIfPos + '@endif'.length,
  }
}

/**
 * Find all @if blocks in source (non-nested, outermost only)
 */
export function findIfBlocks(source: string): ParsedConditional[] {
  if (!source.includes('@if'))
    return []

  const cacheable = source.length <= IF_BLOCKS_CACHE_MAX_LEN
  if (cacheable) {
    const cached = findIfBlocksCache.get(source)
    if (cached !== undefined)
      return cached
  }

  const results: ParsedConditional[] = []
  IF_OPEN_RE.lastIndex = 0
  let match = IF_OPEN_RE.exec(source)

  while (match !== null) {
    // Check if this @if is inside a previously found block
    const isNested = results.some(r => match!.index > r.start && match!.index < r.end)
    if (isNested) {
      match = IF_OPEN_RE.exec(source)
      continue
    }

    const parsed = parseConditionalBlock(source, match.index)
    if (parsed) {
      results.push(parsed)
      // Move pattern past this block to avoid re-matching
      IF_OPEN_RE.lastIndex = parsed.end
    }

    match = IF_OPEN_RE.exec(source)
  }

  if (cacheable) {
    if (findIfBlocksCache.size >= IF_BLOCKS_CACHE_MAX) {
      const oldest = findIfBlocksCache.keys().next().value
      if (oldest !== undefined)
        findIfBlocksCache.delete(oldest)
    }
    findIfBlocksCache.set(source, results)
  }

  return results
}

// =============================================================================
// Generic Directive Parsing
// =============================================================================

/**
 * Find a directive with its content
 *
 * @param source - Source string
 * @param directiveName - Name without @ (e.g., "foreach")
 * @param endDirectiveName - End name without @ (e.g., "endforeach")
 * @returns All matches found
 */
export function findDirectiveBlocks(
  source: string,
  directiveName: string,
  endDirectiveName: string,
): DirectiveMatch[] {
  if (!source.includes(`@${directiveName}`))
    return []
  const results: DirectiveMatch[] = []
  let pattern = directiveOpenPatternCache.get(directiveName)
  if (!pattern) {
    pattern = new RegExp(`@${directiveName}\\s*\\(`, 'g')
    directiveOpenPatternCache.set(directiveName, pattern)
  }
  pattern.lastIndex = 0
  let match = pattern.exec(source)

  while (match !== null) {
    // Check if nested in a previous match
    const isNested = results.some(r => match!.index > r.start && match!.index < r.end)
    if (isNested) {
      match = pattern.exec(source)
      continue
    }

    const startPos = match.index
    const exprStart = startPos + match[0].length - 1 // Position of (

    // Extract expression
    const closeParenPos = findMatchingDelimiter(source, '(', ')', exprStart)
    if (closeParenPos === -1) {
      match = pattern.exec(source)
      continue
    }

    const params = source.slice(exprStart + 1, closeParenPos)
    const contentStart = closeParenPos + 1

    // Find matching end tag
    const endPos = findMatchingEndTag(source, directiveName, endDirectiveName, contentStart)
    if (endPos === -1) {
      match = pattern.exec(source)
      continue
    }

    const content = source.slice(contentStart, endPos)
    const fullEnd = endPos + `@${endDirectiveName}`.length

    results.push({
      fullMatch: source.slice(startPos, fullEnd),
      name: directiveName,
      params,
      content,
      start: startPos,
      end: fullEnd,
    })

    pattern.lastIndex = fullEnd
    match = pattern.exec(source)
  }

  return results
}

/**
 * Parse @switch block with proper handling of nested switches
 */
export interface SwitchCase {
  type: 'case' | 'default'
  value?: string
  content: string
}

export interface ParsedSwitch {
  fullMatch: string
  expression: string
  cases: SwitchCase[]
  start: number
  end: number
}

export function parseSwitchBlock(source: string, startPos: number): ParsedSwitch | null {
  // Match @switch
  const switchMatch = source.slice(startPos).match(/^@switch\s*/)
  if (!switchMatch) {
    return null
  }

  // Extract expression
  const exprStart = startPos + switchMatch[0].length
  const exprResult = extractParenthesizedExpression(source, exprStart)
  if (!exprResult) {
    return null
  }

  const contentStart = exprResult.endPos

  // Find matching @endswitch
  const endPos = findMatchingEndTag(source, 'switch', 'endswitch', contentStart)
  if (endPos === -1) {
    return null
  }

  const content = source.slice(contentStart, endPos)
  const cases: SwitchCase[] = []

  // Parse @case and @default within content, tracking nested @switch depth
  let currentPos = 0
  let currentCase: SwitchCase | null = null
  let nestedSwitchDepth = 0

  while (currentPos < content.length) {
    const remaining = content.slice(currentPos)

    // Track nested @switch/@endswitch to avoid treating inner @case as outer
    const nestedSwitchMatch = remaining.match(/^@switch\s*\(/)
    const nestedEndSwitchMatch = remaining.match(/^@endswitch(?![a-z])/)

    if (nestedSwitchMatch) {
      nestedSwitchDepth++
      if (currentCase) currentCase.content += nestedSwitchMatch[0]
      currentPos += nestedSwitchMatch[0].length
      continue
    }
    if (nestedEndSwitchMatch) {
      nestedSwitchDepth--
      if (currentCase) currentCase.content += nestedEndSwitchMatch[0]
      currentPos += nestedEndSwitchMatch[0].length
      continue
    }

    // Only process @case/@default/@break at the top level (not inside nested @switch)
    if (nestedSwitchDepth > 0) {
      if (currentCase) currentCase.content += content[currentPos]
      currentPos++
      continue
    }

    const caseMatch = remaining.match(/^@case\s*/)
    const defaultMatch = remaining.match(/^@default(?![a-z])/)
    const breakMatch = remaining.match(/^@break(?![a-z])/)

    if (caseMatch && remaining.startsWith('@case')) {
      // Save previous case
      if (currentCase) {
        cases.push(currentCase)
      }

      // Extract case value
      const caseExprStart = currentPos + caseMatch[0].length
      const caseExpr = extractParenthesizedExpression(content, caseExprStart)
      if (!caseExpr) {
        currentPos++
        continue
      }

      currentCase = {
        type: 'case',
        value: caseExpr.expression,
        content: '',
      }
      currentPos = caseExpr.endPos
    }
    else if (defaultMatch && remaining.startsWith('@default')) {
      // Save previous case
      if (currentCase) {
        cases.push(currentCase)
      }

      currentCase = {
        type: 'default',
        content: '',
      }
      currentPos += defaultMatch[0].length
    }
    else if (breakMatch && remaining.startsWith('@break')) {
      // End current case content
      currentPos += breakMatch[0].length
    }
    else {
      if (currentCase) {
        currentCase.content += content[currentPos]
      }
      currentPos++
    }
  }

  // Save last case
  if (currentCase) {
    cases.push(currentCase)
  }

  return {
    fullMatch: source.slice(startPos, endPos + '@endswitch'.length),
    expression: exprResult.expression,
    cases,
    start: startPos,
    end: endPos + '@endswitch'.length,
  }
}

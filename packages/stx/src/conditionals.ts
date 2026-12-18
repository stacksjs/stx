/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Module for processing conditional directives (@if, @elseif, @else, @unless)
 *
 * Regex Pattern Reference:
 * ========================
 *
 * NESTED_PARENS_PATTERN: `(?:[^()]|\([^()]*\))*`
 *   - Matches content with one level of nested parentheses
 *   - `[^()]` - Match any character except parentheses
 *   - `\([^()]*\)` - OR match balanced parentheses (one level deep)
 *   - Used in: @switch, @case, @if expressions to handle function calls
 *   - Example matches: `user.role`, `getRole()`, `check(a, b)`
 *   - Limitation: Only handles ONE level of nesting. `fn(a(b))` won't work correctly.
 *
 * DIRECTIVE_WITH_CONTENT: `@directive\s*\(EXPR\)([\s\S]*?)@enddirective`
 *   - `\s*` - Optional whitespace after directive name
 *   - `\(EXPR\)` - Parenthesized expression
 *   - `[\s\S]*?` - Non-greedy match of ANY content (including newlines)
 *   - `?` makes it non-greedy to match shortest possible content
 *
 * IF_ELSEIF_ELSE: Complex multi-branch matching
 *   - Processes from inside-out to handle nesting
 *   - Each @elseif/@else creates a branch in the condition chain
 */

import { evaluateAuthExpression } from './auth'
import { ErrorCodes, inlineError } from './error-handling'
import { extractParenthesizedExpression, findIfBlocks, findMatchingEndTag, parseSwitchBlock } from './parser'
import { createSafeFunction, isExpressionSafe, safeEvaluate, safeEvaluateCondition } from './safe-evaluator'

// =============================================================================
// Pre-compiled Regex Patterns (performance optimization)
// =============================================================================

/**
 * Pattern for matching content with one level of nested parentheses.
 * Used throughout conditionals for expression parsing.
 *
 * Structure: `(?:[^()]|\([^()]*\))*`
 * - `(?:...)` - Non-capturing group
 * - `[^()]` - Any char except parens
 * - `|` - OR
 * - `\([^()]*\)` - Balanced parens with no nested parens inside
 * - `*` - Zero or more of either option
 */
const _NESTED_PARENS_PATTERN = '(?:[^()]|\\([^()]*\\))*'

/**
 * Note on Regex Performance:
 * JavaScript engines already cache inline regex literals, so pre-compiling
 * them provides minimal benefit. The patterns below are documented for
 * reference but defined inline where used to avoid global state issues
 * with the `g` flag and `lastIndex`.
 */

/**
 * Helper function to find balanced @switch/@endswitch pairs
 *
 * @deprecated Use parseSwitchBlock from ./parser instead
 *
 * Uses depth-tracking algorithm:
 * 1. Start with depth=1 (we're inside a @switch)
 * 2. Increment depth for each nested @switch found
 * 3. Decrement depth for each @endswitch found
 * 4. Return when depth reaches 0 (found matching @endswitch)
 */
function _findBalancedSwitch(content: string, startIndex: number): { end: number, switchContent: string } | null {
  let depth = 1
  let currentIndex = startIndex

  while (currentIndex < content.length && depth > 0) {
    // Uses NESTED_PARENS_PATTERN - see module documentation for regex explanation
    const switchMatch = content.substring(currentIndex).match(/@switch\s*\(((?:[^()]|\([^()]*\))*)\)/)
    const endSwitchMatch = content.substring(currentIndex).match(/@endswitch/)

    const nextSwitch = switchMatch ? currentIndex + switchMatch.index! : Infinity
    const nextEnd = endSwitchMatch ? currentIndex + endSwitchMatch.index! : Infinity

    if (nextSwitch < nextEnd) {
      depth++
      currentIndex = nextSwitch + switchMatch![0].length
    }
    else if (nextEnd < Infinity) {
      depth--
      if (depth === 0) {
        return {
          end: nextEnd,
          switchContent: content.substring(startIndex, nextEnd),
        }
      }
      currentIndex = nextEnd + endSwitchMatch![0].length
    }
    else {
      break
    }
  }

  return null
}

/**
 * Process switch statements (@switch, @case, @default)
 *
 * Uses the parser module for proper handling of:
 * - Nested parentheses in expressions (e.g., @switch(fn(a, fn(b))))
 * - Nested @switch blocks
 * - @break directives
 */
export function processSwitchStatements(template: string, context: Record<string, any>, _filePath: string): string {
  let output = template
  let processedAny = true

  // Keep processing until no more switches are found (to handle nested switches)
  while (processedAny) {
    processedAny = false

    // Find the first @switch statement using the new parser
    const switchMatch = output.match(/@switch\s*\(/)
    if (!switchMatch || switchMatch.index === undefined) {
      break
    }

    const switchStart = switchMatch.index

    // Use the parser to properly parse the switch block
    const parsed = parseSwitchBlock(output, switchStart)
    if (!parsed) {
      break
    }

    try {
      // Evaluate the switch expression using safe evaluation
      let switchValue: unknown
      if (isExpressionSafe(parsed.expression)) {
        const exprFn = createSafeFunction(parsed.expression, Object.keys(context))
        switchValue = exprFn(...Object.values(context))
      }
      else {
        // Fall back to safe evaluator for potentially unsafe expressions
        switchValue = safeEvaluate(parsed.expression, context)
      }

      // Find matching case
      let result = ''
      let foundMatch = false

      for (const caseItem of parsed.cases) {
        if (caseItem.type === 'default') {
          if (!foundMatch) {
            // Don't strip @break globally — parseSwitchBlock already excludes
            // depth-0 @break from case content. Remaining @break are inside
            // nested @switch blocks and must be preserved.
            result = caseItem.content.trim()
          }
        }
        else {
          try {
            // Evaluate case value using safe evaluation
            let caseValue: unknown
            if (caseItem.value && isExpressionSafe(caseItem.value)) {
              const caseFn = createSafeFunction(caseItem.value, Object.keys(context))
              caseValue = caseFn(...Object.values(context))
            }
            else if (caseItem.value) {
              caseValue = safeEvaluate(caseItem.value, context)
            }

            if (switchValue === caseValue) {
              result = caseItem.content.trim()
              foundMatch = true
              break
            }
          }
          catch {
            // If case evaluation fails, skip this case
            continue
          }
        }
      }

      // Replace the entire switch block with the result
      output = output.substring(0, switchStart) + result + output.substring(parsed.end)
      processedAny = true
    }
    catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      const errorMessage = inlineError('Switch', `Error evaluating @switch expression: ${msg}`, ErrorCodes.EVALUATION_ERROR)
      output = output.substring(0, switchStart) + errorMessage + output.substring(parsed.end)
      break
    }
  }

  return output
}

/**
 * Process conditionals (@if, @elseif, @else, @unless)
 *
 * Uses the parser module for proper handling of:
 * - Nested parentheses in conditions (e.g., @if(fn(a, fn(b))))
 * - Nested @if blocks
 * - Multiple @elseif branches
 */
/**
 * Hide `<script>` elements from directive scanning, and put them back after.
 *
 * A template directive is just text, and so is the contents of a script tag -
 * so a conditional block that contains JavaScript mentioning `@else` sees a
 * directive that was never written. The scanner then matches the real `@if`
 * against a token inside a string literal, and everything between them is
 * swallowed. The page still answers 200; it is simply missing the middle.
 *
 * That is not hypothetical and it is not only about hand-written scripts. stx
 * injects its own signals runtime, and the runtime has `'@else-if'` and
 * `'@else'` in it - it has to, those are attributes it supports. A component
 * carrying `x-data` inside an `@if` branch would therefore truncate the page it
 * was used on, with no error anywhere.
 *
 * Masking the whole element rather than its body: the opening tag can carry
 * attributes with braces and quotes of its own, and none of it is template.
 */
const HAS_CONDITIONAL_DIRECTIVE = /@(?:if|unless|switch|isset|empty|env|production|development|staging|testing|auth|guest|can|cannot)(?![a-z])/

type IfBlocks = ReturnType<typeof findIfBlocks>

const IF_BLOCKS_CACHE_LIMIT = 256
const IF_BLOCKS_MAX_LENGTH = 65536
const ifBlocksCache = new Map<string, IfBlocks>()

function getCachedIfBlocks(template: string): IfBlocks {
  if (template.length > IF_BLOCKS_MAX_LENGTH)
    return findIfBlocks(template)
  const cached = ifBlocksCache.get(template)
  if (cached !== undefined)
    return cached
  const blocks = findIfBlocks(template)
  if (ifBlocksCache.size >= IF_BLOCKS_CACHE_LIMIT) {
    const oldest = ifBlocksCache.keys().next().value
    if (oldest !== undefined)
      ifBlocksCache.delete(oldest)
  }
  ifBlocksCache.set(template, blocks)
  return blocks
}

const CONDITIONAL_SCRIPT_TOKEN_RE = /@(?:if|else|end|unless|switch|case|default|isset|empty|env|production|development|staging|testing|auth|guest|can)/
const SCRIPT_OPEN_SCAN_RE = /<script\b/gi
const SCRIPT_CLOSE_SCAN_RE = /<\/script\s*>/gi

function maskScripts(template: string): { masked: string, scripts: string[] } {
  if ((!template.includes('<s') && !template.includes('<S')) || !/<script\b/i.test(template))
    return { masked: template, scripts: [] }

  // Only mask `<script>` blocks that actually contain a conditional directive
  // token (`@if`, `@else`, `@end*`, `@switch`, ...). Compiled component setup
  // scripts rarely contain conditional keywords; leaving inert scripts in place
  // avoids copying and restoring hundreds of KB of markup on every pass (#1945).
  const ranges: Array<[number, number]> = []
  SCRIPT_OPEN_SCAN_RE.lastIndex = 0
  let openMatch: RegExpExecArray | null
  // eslint-disable-next-line no-cond-assign
  while ((openMatch = SCRIPT_OPEN_SCAN_RE.exec(template)) !== null) {
    const start = openMatch.index
    SCRIPT_CLOSE_SCAN_RE.lastIndex = start + openMatch[0].length
    const closeMatch = SCRIPT_CLOSE_SCAN_RE.exec(template)
    if (!closeMatch)
      break
    const end = closeMatch.index + closeMatch[0].length
    SCRIPT_OPEN_SCAN_RE.lastIndex = end
    const firstAt = template.indexOf('@', start)
    if (firstAt !== -1 && firstAt < end && CONDITIONAL_SCRIPT_TOKEN_RE.test(template.slice(firstAt, end)))
      ranges.push([start, end])
  }

  if (ranges.length === 0)
    return { masked: template, scripts: [] }

  const scripts = new Array<string>(ranges.length)
  const chunks = new Array<string>(ranges.length * 2 + 1)
  let cursor = 0
  for (let i = 0; i < ranges.length; i++) {
    const [start, end] = ranges[i]!
    scripts[i] = template.slice(start, end)
    chunks[i * 2] = template.slice(cursor, start)
    // `\0` because it cannot appear in a template, cannot be typed, and survives
    // every string operation between here and the restore.
    chunks[i * 2 + 1] = `\u0000stx-script-${i}\u0000`
    cursor = end
  }
  chunks[ranges.length * 2] = template.slice(cursor)

  return { masked: chunks.join(''), scripts }
}

/** Put the scripts back. A placeholder whose branch was dropped simply never returns. */
function restoreScripts(output: string, scripts: string[]): string {
  if (scripts.length === 0)
    return output

  return output.replace(/\u0000stx-script-(\d+)\u0000/g, (match, index) => scripts[Number(index)] ?? match)
}

export function processConditionals(template: string, context: Record<string, any>, filePath: string): string {
  // Skip masking and restoring all <script> blocks when no conditional
  // directive exists anywhere in the document (#1945).
  if (!template.includes('@') || !HAS_CONDITIONAL_DIRECTIVE.test(template))
    return template

  const { masked, scripts } = maskScripts(template)
  // If every conditional keyword lived inside a <script> block (for example
  // the signals runtime), nothing outside scripts can match — return verbatim.
  if (scripts.length > 0 && !HAS_CONDITIONAL_DIRECTIVE.test(masked))
    return template

  const processed = processConditionalsIn(masked, context, filePath)
  if (processed === masked)
    return template

  return restoreScripts(processed, scripts)
}

function processConditionalsIn(template: string, context: Record<string, any>, filePath: string): string {
  let output = template

  // Process @switch statements first
  if (output.includes('@switch'))
    output = processSwitchStatements(output, context, filePath)

  // Process @unless directives with @else support
  // @unless is the inverse of @if - renders content when condition is FALSE
  // Supports @else for content when condition is TRUE
  // Uses balanced parsing to handle nested @unless blocks
  if (output.includes('@unless')) {
    let processedAny = true
    while (processedAny) {
      processedAny = false
      const unlessMatch = output.match(/@unless\s*\(/)
      if (!unlessMatch || unlessMatch.index === undefined) break

      const startPos = unlessMatch.index
      const exprResult = extractParenthesizedExpression(output, startPos + '@unless'.length)
      if (!exprResult) break

      const contentStart = exprResult.endPos
      const endPos = findMatchingEndTag(output, 'unless', 'endunless', contentStart)
      if (endPos === -1) {
        console.warn(`[stx] @unless directive at position ${startPos} has no matching @endunless — the block was skipped. Check for typos or missing closers.`)
        break
      }

      const content = output.slice(contentStart, endPos)
      const condition = exprResult.expression

      // Find top-level @else using event scanning (O(n) instead of O(n²) slicing)
      let elsePos = -1
      if (content.includes('@else')) {
        let depth = 0
        const openRe = /@(?:if|unless)\s*\(/g
        const closeRe = /@(?:endif|endunless)(?![a-z])/g
        const elseRe = /@else(?![a-z])/g
        const events: { pos: number, type: 'open' | 'close' | 'else' }[] = []
        let em: RegExpExecArray | null
        while ((em = openRe.exec(content)) !== null) events.push({ pos: em.index, type: 'open' })
        while ((em = closeRe.exec(content)) !== null) events.push({ pos: em.index, type: 'close' })
        while ((em = elseRe.exec(content)) !== null) events.push({ pos: em.index, type: 'else' })
        events.sort((a, b) => a.pos - b.pos)
        for (const ev of events) {
          if (ev.type === 'open') depth++
          else if (ev.type === 'close') depth--
          else if (ev.type === 'else' && depth === 0) { elsePos = ev.pos; break }
        }
      }

      let replacement: string
      if (elsePos !== -1) {
        const unlessContent = content.slice(0, elsePos)
        const elseContent = content.slice(elsePos + '@else'.length)
        replacement = `@if (${condition})${elseContent}@else ${unlessContent}@endif`
      }
      else {
        replacement = `@if (!(${condition}))${content}@endif`
      }

      output = output.substring(0, startPos) + replacement + output.substring(endPos + '@endunless'.length)
      processedAny = true
    }
  }

  // Process @isset and @empty directives separately
  if (output.includes('@isset') || output.includes('@empty'))
    output = processIssetEmptyDirectives(output, context, filePath)

  // Process @env directives separately
  if (output.includes('@env') || output.includes('@production') || output.includes('@development') || output.includes('@staging') || output.includes('@testing'))
    output = processEnvDirective(output, context, filePath)

  // Process @auth and @guest directives separately
  if (output.includes('@auth') || output.includes('@guest') || output.includes('@can'))
    output = processAuthDirectives(output, context)

  // Process @if, @else, @elseif directives using the new parser. Nested @if
  // blocks inside a winning branch are resolved inline before reassembling the
  // surrounding template, avoiding one full-document rebuild per nesting level (#1945).
  const evaluateIfBlocks = (source: string): string => {
    let current = source
    while (current.includes('@if')) {
      const ifBlocks = getCachedIfBlocks(current)
      if (ifBlocks.length === 0)
        break

      // Evaluate from end to start as before, including any side effects in
      // conditions. The parsed outer blocks are disjoint, so their replacements
      // can then be applied with one forward rebuild instead of one page-sized
      // rebuild per block (#1945).
      const replacements = new Array<string>(ifBlocks.length)
      for (let i = ifBlocks.length - 1; i >= 0; i--) {
        const block = ifBlocks[i]

        try {
          let result = ''
          let foundTrueBranch = false
          let errored = false

          for (const branch of block.branches) {
            if (foundTrueBranch) {
              break
            }

            if (branch.type === 'else') {
              // @else - use this content since no previous branch matched
              result = branch.content
              foundTrueBranch = true
            }
            else {
              // @if or @elseif - evaluate condition using safe evaluation
              try {
                const conditionResult = branch.condition
                  ? safeEvaluateCondition(branch.condition, context)
                  : false

                if (conditionResult) {
                  result = branch.content
                  foundTrueBranch = true
                }
              }
              catch (error: unknown) {
                result = inlineError(
                  branch.type === 'if' ? 'If' : 'Elseif',
                  `Error in @${branch.type}(${branch.condition}): ${error instanceof Error ? error.message : String(error)}`,
                  ErrorCodes.EVALUATION_ERROR,
                )
                foundTrueBranch = true
                errored = true
              }
            }
          }

          if (!errored && result.includes('@if') && result !== current)
            result = evaluateIfBlocks(result)
          replacements[i] = result
        }
        catch (error: unknown) {
          const msg = error instanceof Error ? error.message : String(error)
          replacements[i] = inlineError('If', `Error processing @if block: ${msg}`, ErrorCodes.EVALUATION_ERROR)
        }
      }

      const chunks = new Array<string>(ifBlocks.length * 2 + 1)
      let cursor = 0
      for (let i = 0; i < ifBlocks.length; i++) {
        const block = ifBlocks[i]
        chunks[i * 2] = current.slice(cursor, block.start)
        chunks[i * 2 + 1] = replacements[i]
        cursor = block.end
      }
      chunks[ifBlocks.length * 2] = current.slice(cursor)
      const next = chunks.join('')
      // Non-progress guard: if substitution leaves the template byte-identical,
      // stop so a pathological branch cannot spin forever.
      if (next === current)
        break
      current = next
      if (!current.includes('@if(') && !/@if\s*\(/.test(current))
        break
    }
    return current
  }

  if (output.includes('@if'))
    output = evaluateIfBlocks(output)

  return output
}

// =============================================================================
// Authentication Directive Documentation
// =============================================================================
//
// Auth directives require specific context shapes to work correctly.
//
// REQUIRED CONTEXT STRUCTURE:
// ---------------------------
//
// For @auth / @guest directives:
// ```typescript
// const context = {
//   auth: {
//     check: true,  // Boolean: is user authenticated?
//     user: {       // User object or null
//       id: 1,
//       name: 'John',
//       email: 'john@example.com',
//       // ... any other user properties
//     }
//   }
// }
// ```
//
// For @can / @cannot directives (Option 1 - Simple boolean map):
// ```typescript
// const context = {
//   userCan: {
//     'edit-posts': true,
//     'delete-posts': false,
//     'manage-users': true,
//   }
// }
// ```
//
// For @can / @cannot directives (Option 2 - Function-based):
// ```typescript
// const context = {
//   permissions: {
//     check: (ability: string, type?: string, id?: any) => {
//       // Return true/false based on user's permissions
//       return userHasAbility(ability, type, id)
//     }
//   }
// }
// ```
//
// DIRECTIVE USAGE:
// ----------------
//
// @auth / @endauth - Show content only to authenticated users
//   @auth
//     Welcome, {{ auth.user.name }}!
//   @else
//     Please log in.
//   @endauth
//
// @guest / @endguest - Show content only to unauthenticated users
//   @guest
//     Please log in to continue.
//   @endguest
//
// @can('ability') / @endcan - Show content if user has permission
//   @can('edit-posts')
//     <button>Edit</button>
//   @else
//     <span>Read-only</span>
//   @endcan
//
// @cannot('ability') / @endcannot - Show content if user lacks permission
//   @cannot('delete-posts')
//     <span>Deletion disabled</span>
//   @endcannot
//
// =============================================================================

/**
 * Parse `(  '…'  )` or `(  "…"  )` at the start of `src`, with support for
 * backslash-escaped quotes inside the string. Returns `null` if the leading
 * token doesn't match.
 *
 * @returns `{ value, consumed }` — the unescaped guard name and the number
 * of characters consumed from `src` (including parens and whitespace).
 */
function parseQuotedGuard(src: string): { value: string, consumed: number } | null {
  let i = 0
  while (i < src.length && /\s/.test(src[i])) i++
  if (src[i] !== '(') return null
  i++
  while (i < src.length && /\s/.test(src[i])) i++

  const quote = src[i]
  if (quote !== '\'' && quote !== '"') return null
  i++

  const chunks: string[] = []
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length) {
      chunks.push(src[i + 1])
      i += 2
      continue
    }
    if (ch === quote) { i++; break }
    chunks.push(ch)
    i++
  }

  while (i < src.length && /\s/.test(src[i])) i++
  if (src[i] !== ')') return null
  i++

  return { value: chunks.join(''), consumed: i }
}

/**
 * Process @auth and permissions directives
 *
 * @see Authentication Directive Documentation above for required context shapes
 */
export function processAuthDirectives(template: string, context: Record<string, any>): string {
  if (!template.includes('@auth') && !template.includes('@guest') && !template.includes('@can'))
    return template

  let output = template

  // Helper: find matching end tag for directives that may or may not have parens
  // (e.g., @auth, @auth('admin'), @guest, @guest('web'))
  function findEndTag(src: string, startTag: string, endTag: string, from: number): number {
    let depth = 1
    let pos = from
    const openRe = new RegExp(`@${startTag}(?:\\s*\\(|\\s|$)`, 'g')
    const closeRe = new RegExp(`@${endTag}(?![a-z])`, 'g')
    while (pos < src.length && depth > 0) {
      openRe.lastIndex = pos
      closeRe.lastIndex = pos
      const openMatch = openRe.exec(src)
      const closeMatch = closeRe.exec(src)
      const nextOpen = openMatch ? openMatch.index : Infinity
      const nextClose = closeMatch ? closeMatch.index : Infinity
      if (nextOpen < nextClose) {
        depth++
        pos = nextOpen + openMatch![0].length
      }
else if (nextClose < Infinity) {
        depth--
        if (depth === 0) return nextClose
        pos = nextClose + closeMatch![0].length
      } else break
    }
    return -1
  }

  // Helper: find top-level @else inside balanced content
  // Uses regex with lastIndex scanning instead of O(n²) slice
  function findTopLevelElse(content: string, startTag: string, endTag: string): number {
    let depth = 0
    const openRe = new RegExp(`@${startTag}(?:\\s*\\(|\\s|$)`, 'g')
    const closeRe = new RegExp(`@${endTag}(?![a-z])`, 'g')
    const elseRe = /@else(?![a-z])/g
    // Scan for all directive positions and process in order
    const events: { pos: number, type: 'open' | 'close' | 'else' }[] = []
    let m: RegExpExecArray | null
    while ((m = openRe.exec(content)) !== null) events.push({ pos: m.index, type: 'open' })
    while ((m = closeRe.exec(content)) !== null) events.push({ pos: m.index, type: 'close' })
    while ((m = elseRe.exec(content)) !== null) events.push({ pos: m.index, type: 'else' })
    events.sort((a, b) => a.pos - b.pos)
    for (const ev of events) {
      if (ev.type === 'open') depth++
      else if (ev.type === 'close') depth--
      else if (ev.type === 'else' && depth === 0) return ev.pos
    }
    return -1
  }

  // Process @auth/@endauth using balanced parsing
  if (output.includes('@auth')) {
    let processedAny = true
    while (processedAny) {
      processedAny = false
      const authMatch = output.match(/@auth(?:\s*\(|\s|(?=\n))/)
      if (!authMatch || authMatch.index === undefined) break

      const startPos = authMatch.index
      // Extract optional guard parameter
      let guard: string | undefined
      let contentStart: number

      const afterAuth = output.slice(startPos + '@auth'.length)
      // Quote-aware guard extraction: the opening quote (single or double)
      // closes on the NEXT un-escaped matching quote. The prior lazy
      // regex `/^\s*\(\s*(['"])(.*?)\1\s*\)/` misparsed values like
      // `@auth('admin\'s')` because `\1` matched the first inner quote.
      const parsedGuard = parseQuotedGuard(afterAuth)
      if (parsedGuard) {
        guard = parsedGuard.value
        contentStart = startPos + '@auth'.length + parsedGuard.consumed
      }
else {
        contentStart = startPos + '@auth'.length
      }

      const endPos = findEndTag(output, 'auth', 'endauth', contentStart)
      if (endPos === -1) {
        console.warn(`[stx] @auth directive at position ${startPos} has no matching @endauth — the block was skipped.`)
        break
      }

      const fullContent = output.slice(contentStart, endPos)
      const elsePos = findTopLevelElse(fullContent, 'auth', 'endauth')

      let isAuthenticated: boolean
      if (!context.auth) {
        isAuthenticated = false
      }
else {
        isAuthenticated = guard
          ? evaluateAuthExpression(`auth?.check && auth?.user?.[${guard}]`, context)
          : evaluateAuthExpression('auth?.check', context)
      }

      let replacement: string
      if (elsePos !== -1) {
        const trueContent = fullContent.slice(0, elsePos)
        const falseContent = fullContent.slice(elsePos + '@else'.length)
        replacement = isAuthenticated ? trueContent : falseContent
      }
else {
        replacement = isAuthenticated ? fullContent : ''
      }

      output = output.substring(0, startPos) + replacement + output.substring(endPos + '@endauth'.length)
      processedAny = true
    }
  }

  // Process @guest/@endguest using balanced parsing
  if (output.includes('@guest')) {
    let processedAny = true
    while (processedAny) {
      processedAny = false
      const guestMatch = output.match(/@guest(?:\s*\(|\s|(?=\n))/)
      if (!guestMatch || guestMatch.index === undefined) break

      const startPos = guestMatch.index
      let guard: string | undefined
      let contentStart: number

      const afterGuest = output.slice(startPos + '@guest'.length)
      // Same quote-aware parser as @auth so embedded quotes work.
      const parsedGuestGuard = parseQuotedGuard(afterGuest)
      if (parsedGuestGuard) {
        guard = parsedGuestGuard.value
        contentStart = startPos + '@guest'.length + parsedGuestGuard.consumed
      }
else {
        contentStart = startPos + '@guest'.length
      }

      const endPos = findEndTag(output, 'guest', 'endguest', contentStart)
      if (endPos === -1) {
        console.warn(`[stx] @guest directive at position ${startPos} has no matching @endguest — the block was skipped.`)
        break
      }

      const fullContent = output.slice(contentStart, endPos)
      const elsePos = findTopLevelElse(fullContent, 'guest', 'endguest')

      let isGuest: boolean
      if (!context.auth) {
        isGuest = true
      }
else {
        isGuest = guard
          ? evaluateAuthExpression(`!auth?.check || !auth?.user?.[${guard}]`, context)
          : evaluateAuthExpression('!auth?.check', context)
      }

      let replacement: string
      if (elsePos !== -1) {
        const trueContent = fullContent.slice(0, elsePos)
        const falseContent = fullContent.slice(elsePos + '@else'.length)
        replacement = isGuest ? trueContent : falseContent
      }
else {
        replacement = isGuest ? fullContent : ''
      }

      output = output.substring(0, startPos) + replacement + output.substring(endPos + '@endguest'.length)
      processedAny = true
    }
  }

  // Process @can/@endcan and @cannot/@endcannot with balanced depth tracking
  // Helper to check permission
  function checkPermission(ability: string, type?: string, id?: string): boolean {
    if (context.userCan && typeof context.userCan[ability] === 'boolean') {
      return context.userCan[ability]
    }
    if (context.permissions?.check && typeof context.permissions.check === 'function') {
      try {
        const args: any[] = [ability]
        if (type) args.push(type)
        if (id) {
          const idValue = evaluateAuthExpression(id, context)
          args.push(idValue)
        }
        return context.permissions.check(...args)
      }
      catch { return false }
    }
    return false
  }

  // Helper to parse @can('ability', 'type', id) params
  function parseCanParams(afterDirective: string): { ability: string, type?: string, id?: string, paramsEnd: number } | null {
    const m = afterDirective.match(/^\s*\(\s*'([^']*)'(?:,\s*'([^']*)')?(?:,\s*([^)]*))?\)/)
    if (!m) return null
    return { ability: m[1], type: m[2], id: m[3]?.trim(), paramsEnd: m[0].length }
  }

  // Process @can/@endcan and @cannot/@endcannot using balanced parsing
  // Supports @elsecan/@elsecannot intermediate conditions
  for (const directive of ['can', 'cannot'] as const) {
    if (!output.includes(`@${directive}`))
      continue
    const endDirective = `end${directive}`
    const elseDirective = directive === 'can' ? 'elsecan' : 'elsecannot'
    let processedAny = true
    while (processedAny) {
      processedAny = false
      const canMatch = output.match(new RegExp(`@${directive}\\s*\\(`))
      if (!canMatch || canMatch.index === undefined) break

      const startPos = canMatch.index
      const afterDir = output.slice(startPos + `@${directive}`.length)
      const parsed = parseCanParams(afterDir)
      if (!parsed) break

      const contentStart = startPos + `@${directive}`.length + parsed.paramsEnd
      const endPos = findEndTag(output, directive, endDirective, contentStart)
      if (endPos === -1) {
        console.warn(`[stx] @${directive} directive at position ${startPos} has no matching @${endDirective} — the block was skipped.`)
        break
      }

      const fullContent = output.slice(contentStart, endPos)

      // Find top-level @elsecan/@elsecannot and @else positions using event scanning
      const topLevelBreaks: { pos: number, type: 'elseDirective' | 'else' }[] = []
      let dpt = 0
      const scanOpenRe = new RegExp(`@${directive}\\s*\\(`, 'g')
      const scanCloseRe = new RegExp(`@${endDirective}(?![a-z])`, 'g')
      const scanElseDirRe = new RegExp(`@${elseDirective}\\s*\\(`, 'g')
      const scanElseRe = /@else(?![a-z])/g
      const scanEvents: { pos: number, type: 'open' | 'close' | 'elseDirective' | 'else' }[] = []
      let sm: RegExpExecArray | null
      while ((sm = scanOpenRe.exec(fullContent)) !== null) scanEvents.push({ pos: sm.index, type: 'open' })
      while ((sm = scanCloseRe.exec(fullContent)) !== null) scanEvents.push({ pos: sm.index, type: 'close' })
      while ((sm = scanElseDirRe.exec(fullContent)) !== null) scanEvents.push({ pos: sm.index, type: 'elseDirective' })
      while ((sm = scanElseRe.exec(fullContent)) !== null) scanEvents.push({ pos: sm.index, type: 'else' })
      scanEvents.sort((a, b) => a.pos - b.pos)
      for (const ev of scanEvents) {
        if (ev.type === 'open') { dpt++; continue }
        if (ev.type === 'close') { dpt--; continue }
        if (dpt === 0) topLevelBreaks.push(ev as { pos: number, type: 'elseDirective' | 'else' })
      }

      // Build segments: primary, elseDirective segments, final else
      const segments: { content: string, ability?: string, type?: string, id?: string, isFinalElse?: boolean }[] = []
      let segStart = 0
      for (let brkIdx = 0; brkIdx < topLevelBreaks.length; brkIdx++) {
        const brk = topLevelBreaks[brkIdx]
        segments.push({ content: fullContent.slice(segStart, brk.pos), ability: undefined })
        if (brk.type === 'elseDirective') {
          // Parse the elseDirective params
          const after = fullContent.slice(brk.pos + `@${elseDirective}`.length)
          const ep = parseCanParams(after)
          if (ep) {
            segments[segments.length - 1] = { content: fullContent.slice(segStart, brk.pos) }
            segStart = brk.pos + `@${elseDirective}`.length + ep.paramsEnd
            // Mark the NEXT segment will have these params
            segments.push({ content: '', ability: ep.ability, type: ep.type, id: ep.id })
            // Actually we need to continue collecting content for this segment
            // Remove the placeholder, it will be filled on next iteration
            segments.pop()
            // Look ahead to next break boundary
            const nextBrk = topLevelBreaks[brkIdx + 1]
            const nextEnd = nextBrk ? nextBrk.pos : fullContent.length
            segments.push({ content: fullContent.slice(segStart, nextEnd), ability: ep.ability, type: ep.type, id: ep.id })
            segStart = nextEnd
          }
        }
        else {
          // @else — final else
          segStart = brk.pos + '@else'.length
        }
      }
      // Add remaining content as final segment
      if (segStart < fullContent.length) {
        const lastSeg = segments[segments.length - 1]
        if (topLevelBreaks.length > 0 && topLevelBreaks[topLevelBreaks.length - 1].type === 'else') {
          segments.push({ content: fullContent.slice(segStart), isFinalElse: true })
        }
        else if (segments.length === 0) {
          segments.push({ content: fullContent.slice(segStart) })
        }
      }

      // Evaluate: first segment uses parsed.ability
      const primaryPerm = checkPermission(parsed.ability, parsed.type, parsed.id)
      const primaryResult = directive === 'can' ? primaryPerm : !primaryPerm

      let replacement = ''
      if (primaryResult) {
        replacement = segments[0]?.content || ''
      }
      else {
        // Try elseDirective segments
        let found = false
        for (let si = 1; si < segments.length; si++) {
          const seg = segments[si]
          if (seg.isFinalElse) {
            replacement = seg.content
            found = true
            break
          }
          if (seg.ability) {
            const elsePerm = checkPermission(seg.ability, seg.type, seg.id)
            const elseResult = directive === 'can' ? elsePerm : !elsePerm
            if (elseResult) {
              replacement = seg.content
              found = true
              break
            }
          }
        }
        if (!found && segments.length > 0) {
          const lastSeg = segments[segments.length - 1]
          if (lastSeg.isFinalElse) {
            replacement = lastSeg.content
          }
        }
      }

      output = output.substring(0, startPos) + replacement + output.substring(endPos + `@${endDirective}`.length)
      processedAny = true
    }
  }

  return output
}

/**
 * Process @isset and @empty directives
 */
export function processIssetEmptyDirectives(template: string, context: Record<string, any>, _filePath?: string): string {
  if (!template.includes('@isset') && !template.includes('@empty'))
    return template

  let result = template

  // Helper: process a balanced @directive(expr)...@else...@enddirective block
  function processBalancedDirective(
    output: string,
    directiveName: string,
    endDirectiveName: string,
    evaluator: (variable: string) => boolean,
    errorLabel: string,
  ): string {
    const directiveToken = `@${directiveName}`
    if (!output.includes(directiveToken))
      return output
    const pattern = new RegExp(`@${directiveName}\\s*\\(`)
    let processedAny = true
    while (processedAny) {
      processedAny = false
      if (!output.includes(directiveToken)) break
      const match = output.match(pattern)
      if (!match || match.index === undefined) break

      const startPos = match.index
      const exprResult = extractParenthesizedExpression(output, startPos + `@${directiveName}`.length)
      if (!exprResult) break

      const contentStart = exprResult.endPos
      const endPos = findMatchingEndTag(output, directiveName, endDirectiveName, contentStart)
      if (endPos === -1) {
        console.warn(`[stx] @${directiveName} directive at position ${startPos} has no matching @${endDirectiveName} — the block was skipped.`)
        break
      }

      const fullContent = output.slice(contentStart, endPos)
      const variable = exprResult.expression

      // Find top-level @else without O(n²) slicing — use indexOf to jump to @ positions
      let elsePos = -1
      let depth = 0
      let searchIdx = 0
      while (searchIdx < fullContent.length) {
        const atIdx = fullContent.indexOf('@', searchIdx)
        if (atIdx === -1) break
        const rem = fullContent.substring(atIdx)
        if (/^@(?:if|unless|isset|empty)\s*\(/.test(rem)) { depth++; searchIdx = atIdx + 1; continue }
        if (/^@(?:endif|endunless|endisset|endempty)(?![a-z])/.test(rem)) { depth--; searchIdx = atIdx + 1; continue }
        if (depth === 0 && /^@else(?![a-z])/.test(rem)) { elsePos = atIdx; break }
        searchIdx = atIdx + 1
      }

      try {
        const conditionResult = evaluator(variable.trim())
        let replacement: string
        if (elsePos !== -1) {
          const trueContent = fullContent.slice(0, elsePos)
          const falseContent = fullContent.slice(elsePos + '@else'.length)
          replacement = conditionResult ? trueContent : falseContent
        }
        else {
          replacement = conditionResult ? fullContent : ''
        }
        output = output.substring(0, startPos) + replacement + output.substring(endPos + `@${endDirectiveName}`.length)
        processedAny = true
      }
      catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error)
        const errorMessage = inlineError(errorLabel, `Error processing @${directiveName} directive: ${msg}`, ErrorCodes.EVALUATION_ERROR)
        output = output.substring(0, startPos) + errorMessage + output.substring(endPos + `@${endDirectiveName}`.length)
        break
      }
    }
    return output
  }

  // Process @isset directive with balanced parsing
  if (result.includes('@isset')) {
    result = processBalancedDirective(result, 'isset', 'endisset', (variable) => {
      const value = evaluateAuthExpression(variable, context)
      return value !== undefined && value !== null
    }, 'Isset')
  }

  // Process @empty directive with balanced parsing (Blade semantics: 0, false, '', null, undefined, [], {} are all "empty")
  if (result.includes('@empty')) {
    result = processBalancedDirective(result, 'empty', 'endempty', (variable) => {
      const value = evaluateAuthExpression(variable, context)
      return value === undefined || value === null || value === '' || value === 0 || value === false
        || (Array.isArray(value) && value.length === 0)
        || (typeof value === 'object' && value !== null && Object.keys(value).length === 0)
    }, 'Empty')
  }

  return result
}

/**
 * Process @env directive to conditionally render content based on environment
 */
export function processEnvDirective(template: string, _context: Record<string, any>, _filePath?: string): string {
  let output = template
  const currentEnv = process.env.NODE_ENV || process.env.BUN_ENV || 'development'

  // Helper: process a simple env directive with balanced @else support
  function processEnvBlock(src: string, directiveName: string, endDirectiveName: string, condition: boolean): string {
    const openTag = `@${directiveName}`
    if (!src.includes(openTag)) return src

    const endTag = `@${endDirectiveName}`
    const openTagRe = new RegExp(`${openTag}(?![a-z])`, 'g')
    const branchTags = new RegExp(`${openTag}(?![a-z])|${endTag}(?![a-z])|@else(?![a-z])`, 'g')
    const envArgument = /\s*\(\s*(['"])([^'"]+)\1\s*\)/y

    let result = src
    let processedAny = true
    while (processedAny) {
      processedAny = false
      openTagRe.lastIndex = 0
      const match = openTagRe.exec(result)
      if (!match) break

      const startPos = match.index
      let contentStart = startPos + match[0].length

      // For @env, extract the env name from parens
      if (directiveName === 'env') {
        envArgument.lastIndex = contentStart
        const envParenMatch = envArgument.exec(result)
        if (!envParenMatch) break
        contentStart += envParenMatch[0].length
        condition = currentEnv === envParenMatch[2]
      }

      // Find the matching close and the outer alternative in the same scan.
      branchTags.lastIndex = contentStart
      let depth = 1
      let endPos = -1
      let elsePos = -1
      let branch: RegExpExecArray | null
      while ((branch = branchTags.exec(result)) !== null) {
        if (branch[0] === openTag) depth++
        else if (branch[0] === endTag) {
          depth--
          if (depth === 0) {
            endPos = branch.index
            break
          }
        }
        else if (depth === 1 && elsePos === -1) elsePos = branch.index
      }
      if (endPos === -1) {
        console.warn(`[stx] @${directiveName} directive at position ${startPos} has no matching @${endDirectiveName} — the block was skipped.`)
        break
      }

      let replacement = ''
      if (condition) replacement = result.slice(contentStart, elsePos === -1 ? endPos : elsePos)
      else if (elsePos !== -1) replacement = result.slice(elsePos + '@else'.length, endPos)
      result = result.slice(0, startPos) + replacement + result.slice(endPos + endTag.length)
      processedAny = true
    }
    return result
  }

  output = processEnvBlock(output, 'env', 'endenv', false) // condition set per-match
  output = processEnvBlock(output, 'production', 'endproduction', currentEnv === 'production')
  output = processEnvBlock(output, 'development', 'enddevelopment', currentEnv === 'development')
  output = processEnvBlock(output, 'staging', 'endstaging', currentEnv === 'staging')
  output = processEnvBlock(output, 'testing', 'endtesting', currentEnv === 'testing')

  return output
}

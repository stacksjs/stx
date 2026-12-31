/**
 * Safe expression evaluator that reduces security risks from using new Function()
 */

import { LRUCache } from './performance-utils'
import { LITERAL_END, regexEnd, startsRegex } from './strip-literals'

// =============================================================================
// Configuration
// =============================================================================

/**
 * Safe evaluator configuration options
 */
export interface SafeEvaluatorConfig {
  /** Maximum depth for object sanitization (default: 10) */
  maxSanitizeDepth: number
  /**
   * Allow bracket notation with string literals like `obj["key"]` (default: false).
   *
   * SECURITY WARNING: Enabling bracket notation broadens the attack surface.
   * Bracket notation can access properties that dot-notation filters block
   * (e.g. `obj["__proto__"]`, `obj["constructor"]`), and a dynamic key path
   * assembled at runtime (`obj[userInput]`) cannot be statically proven safe.
   * Only enable when all bracket keys are known string literals authored by
   * the template writer — never based on untrusted input.
   */
  allowBracketNotation: boolean
}

/**
 * Default configuration
 */
const defaultConfig: SafeEvaluatorConfig = {
  maxSanitizeDepth: 10,
  allowBracketNotation: false,
}

/**
 * Current configuration (can be modified via configureSafeEvaluator)
 */
let currentConfig: SafeEvaluatorConfig = { ...defaultConfig }

/**
 * Configure the safe evaluator
 *
 * @example
 * ```typescript
 * configureSafeEvaluator({
 *   maxSanitizeDepth: 20,
 *   allowBracketNotation: true
 * })
 * ```
 */
export function configureSafeEvaluator(config: Partial<SafeEvaluatorConfig>): void {
  currentConfig = { ...currentConfig, ...config }
  expressionPlans.clear()
  candidateSpecs.clear()
  preparedExpressions.clear()
  safeContextPathCache.clear()
}

/**
 * Reset configuration to defaults
 */
export function resetSafeEvaluatorConfig(): void {
  currentConfig = { ...defaultConfig }
  expressionPlans.clear()
  candidateSpecs.clear()
  preparedExpressions.clear()
  safeContextPathCache.clear()
}

/**
 * Get current configuration
 */
export function getSafeEvaluatorConfig(): SafeEvaluatorConfig {
  return { ...currentConfig }
}

// =============================================================================
// Allowed Globals
// =============================================================================

/**
 * List of allowed global functions and methods for expression evaluation
 */
const _ALLOWED_GLOBALS = new Set([
  // Math functions
  'Math',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  // String functions
  'String',
  'encodeURIComponent',
  'decodeURIComponent',
  // Array functions
  'Array',
  // Date functions
  'Date',
  // JSON (safe methods only)
  'JSON',
  // Number
  'Number',
  // Boolean
  'Boolean',
])

// =============================================================================
// Dangerous Patterns
// =============================================================================

/**
 * List of dangerous patterns that should never be allowed
 *
 * Categories:
 * 1. Code execution: eval, Function, timers
 * 2. Module system: process, require, import
 * 3. Global access: window, document, global
 * 4. Prototype manipulation: constructor, prototype, __proto__
 * 5. Reflection/Metaprogramming: Reflect, Proxy, Symbol
 * 6. Weak references: WeakMap, WeakSet (can bypass GC, hide data)
 * 7. Generators/Iterators: potential for infinite loops
 * 8. Dunder methods: __anything__
 */
const NEW_OPERATOR_PATTERN = /\bnew\s+/

/** The parameter that carries SAFE_CONSTRUCTORS into a compiled expression. */
const SAFE_CTOR_PARAM = '__stx_safe_ctors'

/**
 * Host capabilities that a template expression must never inherit from the
 * process running stx.
 *
 * Checking the source is the first line of defence; binding these names to
 * `undefined` in every generated function is the second. The latter matters
 * because `new Function` otherwise resolves free names against Bun's global
 * object, where `Bun.spawn`, `fetch`, `Buffer`, and similar APIs are available.
 */
const BLOCKED_GLOBAL_NAMES = [
  'Bun',
  'Deno',
  'Buffer',
  'fetch',
  'atob',
  'btoa',
  'console',
  'Response',
  'Request',
  'Headers',
  'WebAssembly',
  'structuredClone',
  'queueMicrotask',
  'crypto',
  'performance',
  'navigator',
  'Worker',
  'WebSocket',
  'BroadcastChannel',
  'EventSource',
  'XMLHttpRequest',
  'localStorage',
  'sessionStorage',
] as const

// Not `eval`: strict code cannot declare it, so listing it here breaks every
// expression. It is refused by name before anything is compiled.
const SHADOWED_GLOBAL_NAMES = [
  ...BLOCKED_GLOBAL_NAMES,
  'Function',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'process',
  'require',
  'exports',
  'module',
  'window',
  'document',
  'global',
  'globalThis',
  'Reflect',
  'Proxy',
  'Symbol',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
] as const

const SHADOWED_GLOBAL_DECL = `const ${SHADOWED_GLOBAL_NAMES.map(name => `${name}=void 0`).join(',')};`

/**
 * The useful, data-only part of Object. Reflection methods are intentionally
 * absent: getPrototypeOf/getOwnPropertyDescriptor can recover Function from an
 * otherwise harmless value without ever spelling `.constructor`.
 */
const SAFE_OBJECT = Object.freeze(Object.assign(Object.create(null), {
  keys: Object.keys,
  values: Object.values,
  entries: Object.entries,
  fromEntries: Object.fromEntries,
  assign: Object.assign,
  hasOwn: Object.hasOwn,
  is: Object.is,
}))

const DANGEROUS_PATTERNS = [
  // Code execution
  /\b(eval|Function|setTimeout|setInterval|setImmediate)\b/,
  // Module system access
  /\b(process|require|import|exports|module)\b/,
  // Global object access
  /\b(window|document|global|globalThis)\b/,
  // Prototype manipulation
  /\b(constructor|prototype|__proto__)\b/,
  // Reflection and metaprogramming APIs
  /\b(Reflect|Proxy)\b/,
  // Symbol (can create hidden properties)
  /\bSymbol\b/,
  // Weak references (can hide data, bypass sanitization)
  /\b(WeakMap|WeakSet|WeakRef|FinalizationRegistry)\b/,
  // Generators (potential for infinite loops, state persistence)
  /\b(Generator|AsyncGenerator)\b/,
  // Dunder methods
  /__\w+__/,
  // Bind/call/apply (can change execution context)
  /\.(bind|call|apply)\s*\(/,
  // Object creation (can invoke arbitrary constructors). Template expressions
  // get a narrow exception, see SAFE_CONSTRUCTORS.
  NEW_OPERATOR_PATTERN,
  // Delete operator (can modify object structure)
  /\bdelete\s+/,
  // this keyword (can access execution context)
  /\bthis\b/,
  // Escaped identifiers can hide every token above (`B\u0075n`,
  // `c\u006Fnstructor`) from a text-level policy.
  /\\u(?:\{[\dA-Fa-f]+\}|[\dA-Fa-f]{4})/,
]

const DANGEROUS_IDENTIFIERS = new Set([
  ...BLOCKED_GLOBAL_NAMES,
  'eval',
  'Function',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'process',
  'require',
  'import',
  'exports',
  'module',
  'window',
  'document',
  'global',
  'globalThis',
  'constructor',
  'prototype',
  'Reflect',
  'Proxy',
  'Symbol',
  'WeakMap',
  'WeakSet',
  'WeakRef',
  'FinalizationRegistry',
  'Generator',
  'AsyncGenerator',
  'delete',
  'this',
  // The evaluator's own binding for SAFE_CONSTRUCTORS. An expression naming it
  // could reach around the allowlist, so only the rewrite may write it.
  SAFE_CTOR_PARAM,
])

const DANGEROUS_BRACKET_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
])

const LINE_END = /[\n\r\u2028\u2029]/
const NAME_AT_END = /(\.\s*)?([\p{ID_Continue}$\u200C\u200D]+)\s*$/u

/** What a `/` after this code is. `last` is the code's last character, or `LITERAL_END`. */
function slashAfter(code: string, last: string): 'division' | 'regex' | 'unclear' {
  if (last === '')
    return 'regex'
  if (last === LITERAL_END || last === ']')
    return 'division'
  if (/[\p{ID_Continue}$]/u.test(last)) {
    const [, member, name = ''] = NAME_AT_END.exec(code) ?? []
    return !member && startsRegex(last, name) ? 'regex' : 'division'
  }
  // `)` may end a condition, `}` a block, and `++` may belong to either side.
  return '(,=:[!&|?{;~^%*+-<>'.includes(last) && !/(?:\+\+|--)\s*$/.test(code) ? 'regex' : 'unclear'
}

/**
 * Strip string literals from an expression for safe pattern checking.
 * This prevents false positives when dangerous keywords appear inside strings.
 * e.g., "__proto__" as a string value should be allowed.
 *
 * IMPORTANT: Template literal interpolations (${...}) are preserved because
 * they execute code and must still be checked for dangerous patterns.
 *
 * A regular expression is kept, and its quotes and `/*` open nothing. Where a
 * `/` could be either a division or a regular expression, or a comment has a
 * form only a script allows, everything from there on is kept: a name in a
 * string is then refused, and none can hide in one.
 *
 * `map[i]` is the index in `expr` of the stripped text's character `i`, so a
 * match found in the stripped text can be located in the original.
 */
function stripStringLiteralsWithMap(expr: string): { text: string, map: number[] } {
  let result = ''
  const map: number[] = []
  // Stack of active template-literal interpolation brace depths. When the top
  // frame reaches 0 on `}`, we resume scanning the enclosing template literal
  // string instead of treating subsequent code as literal text.
  const templateBraceStack: number[] = []
  let inString: '\'' | '"' | '`' | null = null
  let i = 0
  const len = expr.length
  /** The last character of code, or `LITERAL_END`. Tells a division from a regular expression. */
  let last = ''
  const keep = (end: number): void => {
    for (; i < end; i++) {
      result += expr[i]
      map.push(i)
    }
  }

  while (i < len) {
    const ch = expr[i]!

    if (inString !== null) {
      if (ch === '\\') {
        i += 2
        continue
      }
      if (inString === '`' && ch === '$' && i + 1 < len && expr[i + 1] === '{') {
        // Enter a real expression context inside `${...}` so strings, comments,
        // and nested template literals inside the interpolation cannot confuse
        // brace depth counting.
        templateBraceStack.push(1)
        inString = null
        last = ''
        result += ' '
        map.push(i)
        i += 2
        continue
      }
      if (ch === inString) {
        inString = null
        last = LITERAL_END
      }
      // Only a template goes on past the end of its line.
      else if (inString !== '`' && (ch === '\n' || ch === '\r')) {
        keep(len)
        break
      }
      i++
      continue
    }

    // Outside string literals: handle JS comments so quotes/braces in comments
    // never desynchronize state. A comment separates the words around it, so
    // it leaves a space: `void/**/import(x)` is not a call of `voidimport`.
    if (ch === '/' && i + 1 < len && (expr[i + 1] === '/' || expr[i + 1] === '*')) {
      result += ' '
      map.push(i)
    }
    if (ch === '/' && i + 1 < len && expr[i + 1] === '/') {
      i += 2
      while (i < len && !LINE_END.test(expr[i]!))
        i++
      continue
    }
    if (ch === '/' && i + 1 < len && expr[i + 1] === '*') {
      i += 2
      while (i + 1 < len && !(expr[i] === '*' && expr[i + 1] === '/'))
        i++
      i = Math.min(len, i + 2)
      continue
    }
    if (ch === '/') {
      const end = regexEnd(expr, i)
      const kind = end === -1 ? 'division' : slashAfter(result, last)
      if (kind === 'regex') {
        keep(end)
        last = LITERAL_END
        continue
      }
      if (kind === 'unclear' && /["'`]|\/[/*]/.test(expr.slice(i, end))) {
        keep(len)
        break
      }
    }
    if (expr.startsWith('<!--', i) || expr.startsWith('-->', i)) {
      keep(len)
      break
    }

    if (ch === '"' || ch === '\'' || ch === '`') {
      inString = ch
      i++
      continue
    }

    if (templateBraceStack.length > 0) {
      if (ch === '{') {
        templateBraceStack[templateBraceStack.length - 1]++
      }
      else if (ch === '}') {
        const nextDepth = templateBraceStack[templateBraceStack.length - 1]! - 1
        if (nextDepth === 0) {
          templateBraceStack.pop()
          last = ''
          inString = '`'
          result += ' '
          map.push(i)
          i++
          continue
        }
        templateBraceStack[templateBraceStack.length - 1] = nextDepth
      }
    }

    if (!/\s/.test(ch))
      last = ch
    keep(i + 1)
  }

  return { text: result, map }
}

function stripStringLiterals(expr: string): string {
  if (!expr.includes('\'') && !expr.includes('"') && !expr.includes('`'))
    return expr
  return stripStringLiteralsWithMap(expr).text
}

// =============================================================================
// Allowlisted Constructors
// =============================================================================

/**
 * The constructors a template expression may call with `new`.
 *
 * `new` is otherwise rejected outright, because `new Function('...')()` is
 * code execution and `new (x.constructor)(...)` reaches it from any value. But
 * a blanket ban also rejected `{{ new Date().getFullYear() }}`, which is how a
 * copyright year gets written, and the rejection rendered as an empty string.
 *
 * Each entry builds a value object, runs no code it is handed, and exposes
 * nothing that reaches `Function`: every route there goes through
 * `constructor`, `__proto__` or `prototype`, which stay banned as properties.
 *
 * The expression never names these directly. The rewrite in
 * {@link rewriteSafeConstructors} turns `new Date(` into
 * `new __stx_safe_ctors.Date(`, so the constructor called is always the one
 * captured here, whatever the template's context binds `Date` or `Intl` to.
 */
const INTL_CONSTRUCTORS = [
  'Collator',
  'DateTimeFormat',
  'DisplayNames',
  'ListFormat',
  'Locale',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Segmenter',
] as const

const SAFE_CONSTRUCTORS: Readonly<Record<string, unknown>> = (() => {
  const ctors: Record<string, unknown> = { Date, URL, URLSearchParams }
  const intl = Intl as unknown as Record<string, unknown>
  for (const name of INTL_CONSTRUCTORS) {
    if (typeof intl[name] === 'function')
      ctors[`Intl_${name}`] = intl[name]
  }
  return Object.freeze(Object.assign(Object.create(null), ctors))
})()

/**
 * `new`, then an allowlisted constructor, then its argument list. The `(` is
 * required: without it, `new Date.now` or `new Intl.DateTimeFormat.x` would
 * change what is being constructed.
 */
const SAFE_NEW_RE = /^new(\s+)(Date|URLSearchParams|URL|Intl\s*\.\s*([A-Z_a-z]\w*))\s*\(/

/** A `new` keyword token, not part of a longer identifier like `renew` or `$new`. */
const NEW_TOKEN_RE = /(?<![\w$])new(?![\w$])/g

/** Human-readable rule for a rejected `new`, used in error messages. */
const SAFE_NEW_RULE = `only new Date(), new URL(), new URLSearchParams() and new Intl.{${INTL_CONSTRUCTORS.join(',')}}() are allowed`

/**
 * Vet every `new` in `expression` against {@link SAFE_CONSTRUCTORS} and return
 * the expression with each one bound to the captured constructor.
 *
 * Rejects (throws) any `new` that is not immediately an allowlisted
 * constructor call. That includes `new Function(...)`, `new (x.constructor)(...)`,
 * `new x.Date(...)`, `new Date` without parentheses, and a `new` whose
 * constructor name is spliced together around a string literal.
 *
 * `obj.new` is a property name, not the operator, and is left alone.
 */
function rewriteSafeConstructors(expression: string): { source: string, usesSafeConstructors: boolean } {
  if (!expression.includes('new'))
    return { source: expression, usesSafeConstructors: false }
  const { text, map } = stripStringLiteralsWithMap(expression)
  const replacements: Array<{ start: number, end: number, key: string }> = []

  NEW_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = NEW_TOKEN_RE.exec(text)) !== null) {
    const at = match.index
    // `a.new` / `a?.new` / `a. new` is member access, never the operator.
    // A spread's `...new Set()` is the operator, hence the single dot.
    if (/(?<!\.)\.\s*$/.test(text.slice(0, at)))
      continue

    const tail = SAFE_NEW_RE.exec(text.slice(at))
    const intlName = tail?.[3]
    const key = !tail ? null : intlName ? `Intl_${intlName}` : tail[2]

    if (!tail || !key || !(key in SAFE_CONSTRUCTORS))
      throw new UnsafeExpressionError(`matched /${NEW_OPERATOR_PATTERN.source}/; ${SAFE_NEW_RULE}`, expression)

    // The vetted span must appear verbatim in the original. Stripping deletes
    // string literals, so `new ''Date(` would read as `new Date(` above; it is
    // a syntax error, but the check must not rely on that.
    const spanEnd = at + tail[0].length
    const originalStart = map[at]
    const originalEnd = map[spanEnd - 1] + 1
    if (expression.slice(originalStart, originalEnd) !== text.slice(at, spanEnd))
      throw new UnsafeExpressionError(`matched /${NEW_OPERATOR_PATTERN.source}/; ${SAFE_NEW_RULE}`, expression)

    const nameStart = originalStart + 3 + tail[1].length
    replacements.push({ start: nameStart, end: nameStart + tail[2].length, key })
  }

  let source = expression
  for (let i = replacements.length - 1; i >= 0; i--) {
    const r = replacements[i]
    source = `${source.slice(0, r.start)}${SAFE_CTOR_PARAM}.${r.key}${source.slice(r.end)}`
  }

  return { source, usesSafeConstructors: replacements.length > 0 }
}

/**
 * Thrown when an expression breaks the evaluator's security policy.
 *
 * `rule` names what rejected it, on its own, so a caller reporting the failure
 * can say why without re-parsing the message.
 */
export class UnsafeExpressionError extends Error {
  readonly rule: string
  readonly expression: string

  constructor(rule: string, expression: string, message?: string) {
    super(message ?? `Potentially unsafe expression (${rule}): ${expression}`)
    this.name = 'UnsafeExpressionError'
    this.rule = rule
    this.expression = expression
  }
}

/**
 * The rule an expression breaks, or `null` when it is safe to evaluate.
 *
 * Unlike {@link getExpressionSafetyReason}, this is the rule alone, without the
 * expression repeated after it.
 */
export function getExpressionSafetyRule(expression: string): string | null {
  try {
    prepareExpression(expression)
    return null
  }
  catch (e) {
    return e instanceof UnsafeExpressionError ? e.rule : (e instanceof Error ? e.message : String(e))
  }
}

function assertNoUnsafeIdentifierTokens(strippedExpression: string, originalExpression: string): void {
  const identifierRe = /[$A-Z_a-z][$\w]*/g
  let match: RegExpExecArray | null

  while ((match = identifierRe.exec(strippedExpression)) !== null) {
    const identifier = match[0]
    const previous = strippedExpression[match.index - 1]

    if (DANGEROUS_IDENTIFIERS.has(identifier)) {
      throw new UnsafeExpressionError(`matched /\\b${identifier}\\b/; identifier ${identifier}`, originalExpression)
    }

    if (previous === '.' && DANGEROUS_BRACKET_KEYS.has(identifier)) {
      throw new UnsafeExpressionError(`matched /.${identifier}/; property ${identifier}`, originalExpression)
    }
  }
}

function decodeJsStringLiteral(raw: string): string {
  if (!raw.includes('\\'))
    return raw
  return raw.replace(/\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2})|([0-7]{1,3})|(.))/g, (_m, uBrace, u4, x2, oct, ch) => {
    if (uBrace) {
      const cp = Number.parseInt(uBrace, 16)
      return Number.isFinite(cp) && cp <= 0x10FFFF ? String.fromCodePoint(cp) : ''
    }
    if (u4) return String.fromCharCode(Number.parseInt(u4, 16))
    if (x2) return String.fromCharCode(Number.parseInt(x2, 16))
    if (oct) return String.fromCharCode(Number.parseInt(oct, 8))
    switch (ch) {
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      case 'b': return '\b'
      case 'f': return '\f'
      case 'v': return '\v'
      default: return ch
    }
  })
}

function assertSafeBracketAccess(expression: string, allowDynamicIdentifiers = true): string[] {
  if (!expression.includes('['))
    return []
  // A property access can start after an identifier, a closing delimiter, or
  // a dot (including optional chaining). Array literals are deliberately not
  // matched. Nested brackets are rejected conservatively as dynamic access.
  const bracketAccessRe = /(?:[$\w)\].]|\?\.)\s*\[([^\]]*)\]/g
  const dynamicKeys = new Set<string>()
  let match: RegExpExecArray | null

  while ((match = bracketAccessRe.exec(expression)) !== null) {
    const bracketOffset = match.index + match[0].indexOf('[')
    const beforeBracket = expression.slice(0, bracketOffset)

    // `let [key, value] = pair` is a binding pattern, not property access.
    // The leading `t` in `let` used to make the broad member-access regexp
    // mistake it for `t[key, value]` and reject valid loop destructuring.
    if (/(?:^|[^$\w])(?:let|const|var)\s*$/.test(beforeBracket))
      continue

    const keySource = match[1].trim()
    const singleQuoted = /^'(?:[^'\\]|\\.)*'$/.test(keySource)
    const doubleQuoted = /^"(?:[^"\\]|\\.)*"$/.test(keySource)
    const numeric = /^\d+$/.test(keySource)

    if (numeric)
      continue

    if (singleQuoted || doubleQuoted) {
      const key = decodeJsStringLiteral(keySource.slice(1, -1))
      if (DANGEROUS_BRACKET_KEYS.has(key))
        throw new UnsafeExpressionError(`bracket key ${key}`, expression)
      if (!currentConfig.allowBracketNotation) {
        throw new UnsafeExpressionError(
          'bracket notation with a string key; enable with configureSafeEvaluator({ allowBracketNotation: true })',
          expression,
          `Bracket notation with strings not allowed: ${expression}. Enable with configureSafeEvaluator({ allowBracketNotation: true })`,
        )
      }
      continue
    }

    // Keep the useful `row[column]` form, but only when the key is a single
    // context binding. createSafeFunction checks that binding's runtime value
    // before executing, so it cannot become constructor/prototype/__proto__.
    // Compound keys stay rejected because their result cannot be checked
    // without evaluating attacker-controlled code first.
    if (allowDynamicIdentifiers && /^[$A-Z_a-z][$\w]*$/.test(keySource)) {
      dynamicKeys.add(keySource)
      continue
    }

    throw new UnsafeExpressionError('dynamic bracket notation is not allowed', expression)
  }

  return [...dynamicKeys]
}

interface PreparedExpression {
  source: string
  usesSafeConstructors: boolean
  dynamicKeys: string[]
}

type PreparedExpressionEntry =
  | { ok: true, value: PreparedExpression }
  | { ok: false, error: UnsafeExpressionError }

const PREPARED_EXPRESSION_LIMIT = 2000
const preparedExpressions = new Map<string, PreparedExpressionEntry>()

function prepareExpressionUncached(expression: string): PreparedExpression {
  const trimmed = expression.trim()

  // Strip string literals before checking patterns to avoid false positives
  // e.g., "__proto__" as a string value should be allowed
  const stripped = stripStringLiterals(trimmed)
  assertNoUnsafeIdentifierTokens(stripped, trimmed)
  const dynamicKeys = assertSafeBracketAccess(trimmed)

  // Check for dangerous patterns on the stripped expression. Including the
  // matched pattern in the error message makes it straightforward for devs
  // to identify WHICH rule rejected their expression instead of guessing —
  // e.g. whether they tripped the `eval` filter or the `__proto__` filter.
  for (const pattern of DANGEROUS_PATTERNS) {
    // `new` is vetted token by token below rather than banned outright.
    if (pattern === NEW_OPERATOR_PATTERN)
      continue
    if (pattern.test(stripped)) {
      throw new UnsafeExpressionError(`matched /${pattern.source}/`, trimmed)
    }
  }

  return { ...rewriteSafeConstructors(trimmed), dynamicKeys }
}

/**
 * Validate an expression and produce the source that will actually run.
 *
 * The source differs from the input only in that each allowlisted `new` is
 * bound to the evaluator's own constructor (see {@link SAFE_CONSTRUCTORS}).
 */
function prepareExpression(expression: string): PreparedExpression {
  const cached = preparedExpressions.get(expression)
  if (cached !== undefined) {
    if (cached.ok)
      return cached.value
    throw cached.error
  }

  try {
    const value = prepareExpressionUncached(expression)
    if (preparedExpressions.size >= PREPARED_EXPRESSION_LIMIT)
      preparedExpressions.clear()
    preparedExpressions.set(expression, { ok: true, value })
    return value
  }
  catch (e) {
    if (e instanceof UnsafeExpressionError) {
      if (preparedExpressions.size >= PREPARED_EXPRESSION_LIMIT)
        preparedExpressions.clear()
      preparedExpressions.set(expression, { ok: false, error: e })
    }
    throw e
  }
}

/**
 * Sanitize an expression by checking for dangerous patterns
 */
export function sanitizeExpression(expression: string): string {
  prepareExpression(expression)
  return expression.trim()
}

/**
 * Create a safer context object that only exposes safe properties
 */
/**
 * Where a loop keeps the sanitized copies of the objects its iterations share.
 *
 * Every condition and expression builds a safe context, and building one deep-
 * copies each object in scope. Inside `@foreach` that scope is the page's: an
 * `@if` per row of a 2,287-file commit copied the commit - all 2,287 files of
 * it - once per row, five million objects for one page and eight seconds of a
 * server that does nothing else meanwhile (ReviewOS, 2026-10-20). The rows
 * share those objects, so a loop keeps one copy of each for its duration.
 *
 * A symbol, so it rides along in `{ ...context }` to nested loops and stays out
 * of `Object.entries`, which is what reaches templates. Scoped to the loop
 * rather than the process, so an object changed between requests is never
 * served from an old copy.
 */
export const SANITIZE_CACHE: unique symbol = Symbol('stx.sanitizeCache')

/**
 * Whether a context key names something templates must not see.
 *
 * Asked of every key in the context on every `@if`, and the answer for a key
 * never changes: the patterns are constants without the `g` flag, so `test`
 * keeps no state. Working it out once per key took the regex scans out of a
 * condition's cost, which they had been the largest part of on component-dense
 * pages (stacksjs/stacks#3035). The key space is template-derived, so the
 * limit is a runaway guard, cleared wholesale like the compile cache.
 */
const DANGEROUS_KEY_LIMIT = 4000
const dangerousKeyVerdicts = new Map<string, boolean>()

function isDangerousContextKey(key: string): boolean {
  let verdict = dangerousKeyVerdicts.get(key)
  if (verdict === undefined) {
    verdict = DANGEROUS_PATTERNS.some(pattern => pattern.test(key))
    if (dangerousKeyVerdicts.size >= DANGEROUS_KEY_LIMIT)
      dangerousKeyVerdicts.clear()
    dangerousKeyVerdicts.set(key, verdict)
  }
  return verdict
}

export function createSafeContext(context: Record<string, unknown>): Record<string, unknown> {
  const safeContext: Record<string, unknown> = {
    Math,
    JSON,
    Date,
    String,
    Number,
    Boolean,
    Array,
    Object: SAFE_OBJECT,
    parseInt: Number.parseInt,
    parseFloat: Number.parseFloat,
    isNaN: Number.isNaN,
    isFinite: Number.isFinite,
    encodeURIComponent,
    decodeURIComponent,
  }
  const cache = (context as Record<symbol, unknown>)[SANITIZE_CACHE] as WeakMap<object, unknown> | undefined

  // Add user context, but sanitize values
  for (const key in context) {
    if (!Object.prototype.hasOwnProperty.call(context, key))
      continue
    // Skip internal stx keys (double underscore) and dangerous keys.
    // Single underscore keys like _id, _name are user variables and should be kept.
    if (key.startsWith('__') || isDangerousContextKey(key)) {
      continue
    }

    const value = context[key]
    // For objects, create a safe copy
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      let sanitized = cache?.get(value)
      if (sanitized === undefined) {
        sanitized = sanitizeObject(value)
        cache?.set(value, sanitized)
      }
      safeContext[key] = sanitized
    }
    else {
      safeContext[key] = value
    }
  }

  return safeContext
}

/**
 * Recursively sanitize an object by removing dangerous properties
 * Uses configurable maxSanitizeDepth from configuration
 */
function sanitizeObject(obj: unknown, depth = 0): unknown {
  // Prevent infinite recursion - use configurable depth
  if (depth >= currentConfig.maxSanitizeDepth) {
    return '[Object too deep]'
  }

  if (obj === null || typeof obj !== 'object') {
    return obj
  }

  if (Array.isArray(obj)) {
    return obj.map(item => sanitizeObject(item, depth + 1))
  }

  // Pass through known safe built-in types that lose methods when shallow-copied
  if (obj instanceof Date || obj instanceof RegExp || obj instanceof Map
    || obj instanceof Set || obj instanceof Error) {
    return obj
  }

  const sanitized: Record<string, unknown> = {}
  const record = obj as Record<string, unknown>
  for (const key in record) {
    if (!Object.prototype.hasOwnProperty.call(record, key))
      continue
    // Skip dangerous keys (double-underscore prefix for internal keys, not single-underscore user vars)
    if (key.startsWith('__')
      || key === 'constructor'
      || key === 'prototype') {
      continue
    }

    const value = record[key]
    if (value && typeof value === 'object') {
      sanitized[key] = sanitizeObject(value, depth + 1)
    }
    else {
      sanitized[key] = value
    }
  }

  return sanitized
}

/**
 * Safely evaluate an expression with the given context
 *
 * @param expression - The JavaScript expression to evaluate
 * @param context - Variables available during evaluation
 * @returns The result of the expression evaluation, or undefined on error
 *
 * @example
 * ```typescript
 * // Basic usage
 * const result = safeEvaluate('name.toUpperCase()', { name: 'hello' })
 *
 * // With type parameter for typed result
 * const count = safeEvaluate<number>('items.length', { items: [1, 2, 3] })
 * ```
 */
export function safeEvaluate<T = unknown>(expression: string, context: Record<string, unknown>): T | undefined {
  try {
    if (candidateSpecs.size > 0) {
      const existingSpec = candidateSpecs.get(expression)
      if (existingSpec !== undefined && existingSpec.lastPlan !== null)
        return evalWithCandidateSpec(expression, existingSpec, context, true) as T
    }

    const trimmed = expression.trim()
    const fast = trySafeContextPath(trimmed, context)
    if (fast === SIMPLE_PATH_THROW)
      return undefined
    if (fast !== SIMPLE_PATH_MISS) {
      if (fast && typeof fast === 'object' && !Array.isArray(fast)) {
        const cache = (context as Record<symbol, unknown>)[SANITIZE_CACHE] as WeakMap<object, unknown> | undefined
        let sanitized = cache?.get(fast)
        if (sanitized === undefined) {
          sanitized = sanitizeObject(fast)
          cache?.set(fast, sanitized)
        }
        return sanitized as T
      }
      return fast as T
    }

    return evalWithCandidateSpec(expression, getCandidateSpec(expression), context, true) as T
  }
  catch {
    // Return undefined for evaluation errors instead of throwing
    return undefined
  }
}

/**
 * Check if an expression is safe to evaluate
 */
export function isExpressionSafe(expression: string): boolean {
  try {
    sanitizeExpression(expression)
    return true
  }
  catch {
    return false
  }
}

/**
 * Return the reason an expression is unsafe, or `null` if it passes all
 * sanitization checks. Useful for tooling and debugging — lets callers
 * report a structured reason without `try/catch`ing sanitize errors.
 *
 * @example
 * getExpressionSafetyReason('eval(x)') // → 'matched pattern /\\beval\\b/'
 * getExpressionSafetyReason('a + b')   // → null
 */
export function getExpressionSafetyReason(expression: string): string | null {
  try {
    sanitizeExpression(expression)
    return null
  }
  catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

// =============================================================================
// Safe Evaluation Functions
// =============================================================================

/**
 * Safely evaluate an expression and return a boolean result
 * Used for conditional expressions in @if, @unless, etc.
 *
 * @param expression - The condition expression to evaluate
 * @param context - Variables available during evaluation
 * @returns Boolean result, defaults to false on error
 */
/** Conditions already reported for reading a withheld name, so each is said once. */
const reportedWithheldConditions = new Set<string>()

/**
 * Say so when a condition reads a `__` name the page did declare.
 *
 * Every `__`-prefixed key is withheld from expressions, and a name a condition
 * cannot see fails closed. Both are deliberate. Together they were silent:
 * `@if (__rows.length)` and `@unless (__rows.length)` each rendered nothing,
 * with no error, while `@foreach (__rows as row)` beside them rendered the
 * rows. An upgrade turned a dashboard's lists, panels and a two-factor card
 * into empty space that way and nothing reported it. The condition still
 * fails closed; it now names the variable and the way out.
 */
function reportWithheldConditionName(expression: string, name: string, context: Record<string, unknown>): void {
  if (!name.startsWith('__') || !(name in context))
    return
  const key = `${name}\u0000${expression}`
  if (reportedWithheldConditions.has(key))
    return
  reportedWithheldConditions.add(key)
  if (reportedWithheldConditions.size > 500)
    reportedWithheldConditions.clear()
  console.warn(`[stx] a condition reads \`${name}\`, which conditions cannot see, so \`${expression.trim()}\` is false and nothing it guards is rendered. Names starting with \`__\` are withheld from @if, @elseif and @unless. Derive a plain value in the server script (for example \`const hasRows = ${name}.length > 0\`) and test that instead.`)
}

export function safeEvaluateCondition(expression: string, context: Record<string, unknown>): boolean {
  try {
    const trimmed = expression.trim()
    if (trimmed) {
      const negated = trimmed.charCodeAt(0) === 33 && trimmed.charCodeAt(1) !== 33
      const pathExpr = negated ? trimmed.slice(1).trimStart() : trimmed
      const fast = trySafeContextPath(pathExpr, context)
      if (fast === SIMPLE_PATH_THROW)
        return false
      if (fast !== SIMPLE_PATH_MISS)
        return negated ? !fast : Boolean(fast)
    }

    let readMissingIdentifier = false
    const onMissing = (name: string): void => {
      readMissingIdentifier = true
      reportWithheldConditionName(expression, name, context)
    }

    const result = evalWithCandidateSpec(expression, getCandidateSpec(expression), context, true, onMissing)

    // A missing positive guard already evaluates false, but a negated one used
    // to retry with the name bound to undefined and turn `!missing` into true.
    // Conditions are authorization/display gates, so any name the engine had
    // to invent must make the whole condition fail closed.
    return !readMissingIdentifier && Boolean(result)
  }
  catch {
    return false
  }
}

/**
 * Safely evaluate an expression that returns an array
 * Used for loop iterations in @foreach, @for, etc.
 *
 * @param expression - The array expression to evaluate
 * @param context - Variables available during evaluation
 * @returns Array result, defaults to empty array on error
 */
export function safeEvaluateArray(expression: string, context: Record<string, unknown>): unknown[] {
  try {
    const result = safeEvaluate<unknown>(expression, context)
    if (Array.isArray(result)) {
      return result
    }
    // Handle array-like objects. Length must be a non-negative, finite
    // integer — `Array.from({ length: Infinity })` throws RangeError and
    // `Array.from({ length: NaN })` silently produces an empty-but-wrong
    // array; reject both so callers get a predictable `[]`.
    if (result && typeof result === 'object' && 'length' in result) {
      const len = (result as any).length
      if (typeof len === 'number' && Number.isFinite(len) && len >= 0 && Number.isInteger(len)) {
        return Array.from(result as ArrayLike<unknown>)
      }
    }
    return []
  }
  catch {
    return []
  }
}

/**
 * Safely evaluate an expression that returns an object
 * Used for props, attributes, configuration objects
 *
 * @param expression - The object expression to evaluate
 * @param context - Variables available during evaluation
 * @returns Object result, defaults to empty object on error
 */
export function safeEvaluateObject(expression: string, context: Record<string, unknown>): Record<string, unknown> {
  try {
    const result = safeEvaluate<unknown>(expression, context)
    if (result && typeof result === 'object' && !Array.isArray(result)) {
      return result as Record<string, unknown>
    }
    return {}
  }
  catch {
    return {}
  }
}

/**
 * Names that JavaScript rejects as function parameters even when they look
 * like valid identifiers. Built from the spec's reserved word set plus the
 * strict-mode-only reserved words (we always emit `'use strict'` in the
 * generated function body) plus the two names — `arguments` and `eval` —
 * that strict mode forbids in parameter position. Used by createSafeFunction
 * to filter incoming context keys so a single bad name (`class`, `for`,
 * `let`, …) doesn't crash the entire @if / {{ }} / safe-evaluation pipeline.
 */
const RESERVED_PARAM_NAMES = new Set([
  // Reserved words (ES2015+)
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false',
  'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new',
  'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try',
  'typeof', 'var', 'void', 'while', 'with', 'yield',
  // Strict-mode-reserved
  'let', 'static', 'implements', 'interface', 'package', 'private',
  'protected', 'public',
  // Always banned in strict-mode parameter position
  'arguments', 'eval',
  // `await` is reserved inside async functions; we wrap the body in async
  // semantics via try/catch in callers, so be conservative.
  'await',
])

/**
 * Create a sandboxed function that can only access the provided context
 * This is a safer alternative to `new Function()` that validates expressions first
 *
 * @param expression - The expression to compile into a function
 * @param contextKeys - Variable names that will be available
 * @returns A function that takes context values and returns the result
 * @throws Error if expression contains dangerous patterns
 *
 * @example
 * ```typescript
 * const fn = createSafeFunction('x + y', ['x', 'y'])
 * const result = fn(1, 2) // returns 3
 * ```
 */
/**
 * Compiled expression bodies, keyed by parameter list and source.
 *
 * `new Function` is a compile: it parses the source and allocates a code object,
 * off-heap and invisible to a heap profiler. One render of a component-dense
 * page did that 5,666 times for 106 distinct sources -- 1.7MB of source
 * recompiled per render, a 53x redundancy, and the largest remaining cost
 * behind stacksjs/stx#1945 once the string copies were gone.
 *
 * Sharing one compiled function across those calls is sound because it closes
 * over nothing: the body is `'use strict'; try { return <expr> } catch ...`,
 * every value it reads arrives as a parameter, and it keeps no state between
 * calls. Two calls with the same parameter NAMES and the same source are
 * therefore interchangeable -- which is why the parameter list is part of the
 * key and not just the expression.
 *
 * Bounded rather than a plain Map. The key space is template-derived, so it is
 * finite per app, but a long-running server rendering many templates should not
 * accumulate every expression it has ever seen.
 */
/**
 * Compile a strict function body, and prove the result is the one asked for.
 *
 * `new Function` is not a function of its source on every runtime. Bun 1.4.2
 * keeps compiled code in a cache it matches too loosely, and hands back the
 * code of a DIFFERENT source of the same length about once in four thousand
 * distinct compiles:
 *
 *   new Function('rows', 'return 1002893 + rows')(0)   // 1002227
 *
 * while `toString()` on the result still shows the source that was asked for.
 * Nothing throws and nothing looks wrong. For a template that is one
 * expression silently evaluating as another -- `{{ 711 + rows }}` rendered row
 * 263's answer -- and it is the same primitive every `{{ }}`, `@if` and `@for`
 * goes through (found through stacksjs/stx#2176; fixed upstream by 1.4.3).
 *
 * Source text cannot be trusted to identify the code, so the code is asked.
 * Every body is prefixed with a guard that answers a private probe with a token
 * unique to this compile; a function that answers with any other token came
 * from somewhere else, and the compile is retried with a new token, which is a
 * new source and therefore a new cache key. The probe runs none of the body.
 *
 * The probe value is a per-process secret rather than "any argument in that
 * position", because callers pass argument lists they did not count: a stray
 * extra value must fall through to the body, never be mistaken for the probe.
 */
const COMPILE_PROBE_SECRET = `stx-compile-probe:${globalThis.crypto.randomUUID()}`
let compileSequence = 0
let compileMismatches = 0

/**
 * How many compiles were asked for, and how many came back as someone else's
 * code and had to be retried. Zero mismatches on a correct runtime; a non-zero
 * count is the runtime bug above happening, and being caught.
 */
export function compileVerificationStats(): { compiles: number, mismatches: number } {
  return { compiles: compileSequence, mismatches: compileMismatches }
}

export function compileVerified(params: readonly string[], body: string): (...args: unknown[]) => unknown {
  // A context may bind any name, including this one; a duplicate parameter is
  // a SyntaxError in a strict function.
  let probeParam = '__stx_compile_probe'
  while (params.includes(probeParam))
    probeParam += '_'
  const probeArgs: unknown[] = Array.from({ length: params.length + 1 })
  probeArgs[params.length] = COMPILE_PROBE_SECRET

  for (let attempt = 0; attempt < 16; attempt++) {
    const token = `c${++compileSequence}`
    // Ahead of the body on its own first line, with its own directive: the
    // body's `'use strict'` is no longer first and would otherwise lapse.
    const guard = `'use strict';if(${probeParam}===${JSON.stringify(COMPILE_PROBE_SECRET)})return ${JSON.stringify(token)};`
    // eslint-disable-next-line no-new-func
    const compiled = new Function(...params, probeParam, guard + body) as (...args: unknown[]) => unknown
    if (compiled(...probeArgs) === token)
      return compiled
    compileMismatches++
  }
  throw new Error('[stx] the JavaScript runtime repeatedly returned code compiled from a different source; refusing to evaluate with it.')
}

const COMPILED_EXPRESSION_LIMIT = 2000
const compiledExpressions = new Map<string, (...args: unknown[]) => unknown>()

function compileFunctionBody(params: string[], body: string): (...args: unknown[]) => unknown {
  const key = `${params.join(',')}\u0000${body}`
  const cached = compiledExpressions.get(key)
  if (cached)
    return cached

  const compiled = compileVerified(params, body)
  // Cleared wholesale rather than evicted one at a time. This is a compile
  // cache for a finite, template-derived key space, so the limit is a runaway
  // guard rather than a working-set bound -- reaching it means something is
  // generating expressions dynamically, and the next render simply re-warms.
  if (compiledExpressions.size >= COMPILED_EXPRESSION_LIMIT)
    compiledExpressions.clear()
  compiledExpressions.set(key, compiled)
  return compiled
}

/**
 * The variables an expression actually reads from its surrounding scope.
 *
 * Deliberately not every identifier in the string. A property name is not a
 * variable, and treating it as one is how `:label="section.label"` came to be
 * misclassified: the section had no `label`, the expression evaluated to
 * `undefined`, and the check for "does this reference something the server
 * does not have?" found `label` — a key, not a binding — reported it as
 * unresolved, and shipped the expression to the client as a reactive prop.
 *
 * On the client it could never resolve either: `section` is a server-side
 * `@foreach` variable that does not exist in the browser. So every page with a
 * component in a loop and one absent optional prop logged stx's own hydration
 * invariant, once per prop, forever.
 *
 * Three things are stripped before identifiers are read: string contents, so a
 * word inside a quote is not a variable; member access after `.` or `?.`, so a
 * property is not a variable; and object-literal keys, for the same reason.
 * A spread is not member access: `{ ...theme() }` reads `theme`.
 * What is left is the free variables, which is the question actually being
 * asked.
 */
export function freeIdentifiers(expression: string): string[] {
  const trimmed = expression.trim()
  if (trimmed && SIMPLE_PATH_RE.test(trimmed)) {
    const firstDot = trimmed.indexOf('.')
    return [firstDot === -1 ? trimmed : trimmed.slice(0, firstDot)]
  }
  let stripped = expression
  if (stripped.includes('\'') || stripped.includes('"') || stripped.includes('`'))
    stripped = stripped.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, ' ')
  if (stripped.includes('.'))
    stripped = stripped.replace(/(?<!\.\.)\??\.\s*[a-zA-Z_$][\w$]*/g, ' ')
  // `{ key: value }` and `{ key, other }` — a key sits after `{` or `,` and is
  // followed by `:`. A ternary's `?:` cannot be confused for one: its colon is
  // never preceded by an identifier that is itself preceded by a brace.
  if (stripped.includes(':'))
    stripped = stripped.replace(/([{,]\s*)[a-zA-Z_$][\w$]*(\s*:)/g, '$1$2')
  return stripped.match(/\b[a-zA-Z_$][\w$]*\b/g) || []
}

const VALID_PARAM_IDENT = /^[A-Za-z_$][\w$]*$/

/**
 * Whether `name` can be a `new Function` parameter name.
 *
 * Rejects the three classes JS refuses: non-identifiers (`data-id`, `1bad`),
 * reserved words (`class`, `true`, `if`) and strict-mode-reserved words
 * (`let`, `static`) -- the bodies here are always strict.
 *
 * Exported because every caller that spreads a template context into
 * `new Function` needs exactly this test, and a near-miss copy is worse than
 * none: an `isIdentifier`-only filter in variable-extractor.ts let `true`
 * through, and one such key threw before the function was built, so the whole
 * server script of six shipped components fell back to static extraction on
 * every render (stacksjs/stx#1945 profiling, found via the fallback's cost).
 */
export function isUsableParamName(name: string): boolean {
  return VALID_PARAM_IDENT.test(name) && !RESERVED_PARAM_NAMES.has(name)
}

export const SIMPLE_PATH_MISS = Symbol('stx.simple-path-miss')
const SIMPLE_PATH_THROW = Symbol('stx.simple-path-throw')

const SIMPLE_PATH_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*$/
const DUNDER_SEGMENT_RE = /__\w+__/

const SAFE_CONTEXT_PATH_CACHE_LIMIT = 512
const safeContextPathCache = new Map<string, readonly string[] | null>()

function parseSafeContextPath(trimmedExpr: string): readonly string[] | null {
  if (!trimmedExpr || !SIMPLE_PATH_RE.test(trimmedExpr))
    return null

  const firstDot = trimmedExpr.indexOf('.')
  const root = firstDot === -1 ? trimmedExpr : trimmedExpr.slice(0, firstDot)
  if (
    root.startsWith('__')
    || root === 'Object'
    || root === 'undefined'
    || root === 'NaN'
    || root === 'Infinity'
    || isDangerousContextKey(root)
    || DANGEROUS_IDENTIFIERS.has(root)
    || DANGEROUS_BRACKET_KEYS.has(root)
    || RESERVED_PARAM_NAMES.has(root)
    || DUNDER_SEGMENT_RE.test(root)
  ) {
    return null
  }

  if (firstDot === -1)
    return [root]

  const segments: string[] = [root]
  let segCount = 0
  let segStart = firstDot + 1
  while (segStart <= trimmedExpr.length) {
    const nextDot = trimmedExpr.indexOf('.', segStart)
    const seg = nextDot === -1 ? trimmedExpr.slice(segStart) : trimmedExpr.slice(segStart, nextDot)
    if (
      seg.startsWith('__')
      || DANGEROUS_IDENTIFIERS.has(seg)
      || DANGEROUS_BRACKET_KEYS.has(seg)
      || DUNDER_SEGMENT_RE.test(seg)
    ) {
      return null
    }
    segCount++
    if (segCount >= currentConfig.maxSanitizeDepth)
      return null
    segments.push(seg)
    if (nextDot === -1)
      break
    segStart = nextDot + 1
  }

  return segments
}

function getParsedSafeContextPath(trimmedExpr: string): readonly string[] | null {
  const cached = safeContextPathCache.get(trimmedExpr)
  if (cached !== undefined)
    return cached

  const parsed = parseSafeContextPath(trimmedExpr)
  if (safeContextPathCache.size >= SAFE_CONTEXT_PATH_CACHE_LIMIT)
    safeContextPathCache.clear()
  safeContextPathCache.set(trimmedExpr, parsed)
  return parsed
}

/**
 * Safe-context-equivalent fast path for plain identifier and dotted property
 * reads (`item.inStock`, `items.length`, `user.name`) used by `safeEvaluate`
 * and `safeEvaluateCondition`. Enforces the same `__`-prefix withholding,
 * dangerous-key blocking, own-property-only traversal, and depth limit as
 * `createSafeContext` / `sanitizeObject` without copying the full context or
 * invoking `createSafeFunction`.
 */
function trySafeContextPath(
  trimmedExpr: string,
  context: Record<string, unknown>,
): unknown {
  if (!trimmedExpr)
    return SIMPLE_PATH_MISS

  const segments = getParsedSafeContextPath(trimmedExpr)
  if (segments === null)
    return SIMPLE_PATH_MISS

  const root = segments[0]
  if (!Object.prototype.hasOwnProperty.call(context, root))
    return SIMPLE_PATH_MISS

  if (segments.length === 1)
    return context[root]

  let cur: unknown = context[root]
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i]
    if (cur === null || cur === undefined)
      return SIMPLE_PATH_THROW
    if (typeof cur === 'object') {
      if (Array.isArray(cur)) {
        if (seg === 'length')
          cur = cur.length
        else
          return SIMPLE_PATH_MISS
      }
      else if (cur instanceof Date || cur instanceof RegExp || cur instanceof Map
        || cur instanceof Set || cur instanceof Error) {
        return SIMPLE_PATH_MISS
      }
      else {
        cur = Object.prototype.hasOwnProperty.call(cur, seg)
          ? (cur as Record<string, unknown>)[seg]
          : undefined
      }
    }
    else if (typeof cur === 'string' && seg === 'length') {
      cur = cur.length
    }
    else {
      return SIMPLE_PATH_MISS
    }
  }
  return cur
}

/**
 * Parse and safety-validate a plain identifier or dotted property path once,
 * returning its segments or `null` if it contains operators, calls, globals,
 * reserved words, or dangerous/dunder segments.
 */
export function parseSafeSimplePath(trimmedExpr: string): readonly string[] | null {
  if (!trimmedExpr || !SIMPLE_PATH_RE.test(trimmedExpr))
    return null

  const firstDot = trimmedExpr.indexOf('.')
  if (firstDot === -1) {
    if (
      trimmedExpr === 'Object'
      || trimmedExpr === 'undefined'
      || trimmedExpr === 'NaN'
      || trimmedExpr === 'Infinity'
      || DANGEROUS_IDENTIFIERS.has(trimmedExpr)
      || DANGEROUS_BRACKET_KEYS.has(trimmedExpr)
      || RESERVED_PARAM_NAMES.has(trimmedExpr)
      || DUNDER_SEGMENT_RE.test(trimmedExpr)
    ) {
      return null
    }
    return [trimmedExpr]
  }

  const root = trimmedExpr.slice(0, firstDot)
  if (
    root === 'Object'
    || root === 'undefined'
    || root === 'NaN'
    || root === 'Infinity'
    || DANGEROUS_IDENTIFIERS.has(root)
    || DANGEROUS_BRACKET_KEYS.has(root)
    || RESERVED_PARAM_NAMES.has(root)
    || DUNDER_SEGMENT_RE.test(root)
  ) {
    return null
  }

  const segments: string[] = [root]
  let segStart = firstDot + 1
  while (segStart <= trimmedExpr.length) {
    const nextDot = trimmedExpr.indexOf('.', segStart)
    const seg = nextDot === -1 ? trimmedExpr.slice(segStart) : trimmedExpr.slice(segStart, nextDot)
    if (
      DANGEROUS_IDENTIFIERS.has(seg)
      || DANGEROUS_BRACKET_KEYS.has(seg)
      || DUNDER_SEGMENT_RE.test(seg)
    ) {
      return null
    }
    segments.push(seg)
    if (nextDot === -1)
      break
    segStart = nextDot + 1
  }
  return segments
}

/**
 * Evaluate a pre-validated simple path returned by {@link parseSafeSimplePath}
 * against an own context binding with zero regex or string-splitting overhead.
 */
export function evaluateParsedSimplePath(
  segments: readonly string[],
  context: Record<string, unknown>,
): unknown {
  const root = segments[0]
  if (!Object.prototype.hasOwnProperty.call(context, root))
    return SIMPLE_PATH_MISS

  let cur: any = context[root]
  const len = segments.length
  if (len === 1)
    return cur

  try {
    for (let i = 1; i < len; i++) {
      if (cur === null || cur === undefined)
        return undefined
      cur = cur[segments[i]]
    }
    return cur
  }
  catch (e) {
    if (e instanceof TypeError)
      return undefined
    return SIMPLE_PATH_MISS
  }
}

/**
 * Zero-allocation fast path for simple identifier and dotted property reads
 * (`title`, `item.name`, `user.profile.title`) against an own context binding.
 *
 * Returns `SIMPLE_PATH_MISS` for any expression containing operators, calls,
 * brackets, globals, missing bindings, or blocked/dunder segments so the caller
 * falls through to `getExpressionSafetyRule` + `createSafeFunction` with
 * identical security rejections and error diagnostics.
 */
export function tryEvaluateSimplePath(
  trimmedExpr: string,
  context: Record<string, unknown>,
): unknown {
  if (!trimmedExpr || !SIMPLE_PATH_RE.test(trimmedExpr))
    return SIMPLE_PATH_MISS

  const firstDot = trimmedExpr.indexOf('.')
  if (firstDot === -1) {
    if (
      trimmedExpr === 'Object'
      || trimmedExpr === 'undefined'
      || trimmedExpr === 'NaN'
      || trimmedExpr === 'Infinity'
      || DANGEROUS_IDENTIFIERS.has(trimmedExpr)
      || DANGEROUS_BRACKET_KEYS.has(trimmedExpr)
      || RESERVED_PARAM_NAMES.has(trimmedExpr)
      || DUNDER_SEGMENT_RE.test(trimmedExpr)
    ) {
      return SIMPLE_PATH_MISS
    }
    if (!Object.prototype.hasOwnProperty.call(context, trimmedExpr))
      return SIMPLE_PATH_MISS
    return context[trimmedExpr]
  }

  const root = trimmedExpr.slice(0, firstDot)
  if (
    root === 'Object'
    || root === 'undefined'
    || root === 'NaN'
    || root === 'Infinity'
    || DANGEROUS_IDENTIFIERS.has(root)
    || DANGEROUS_BRACKET_KEYS.has(root)
    || RESERVED_PARAM_NAMES.has(root)
    || DUNDER_SEGMENT_RE.test(root)
  ) {
    return SIMPLE_PATH_MISS
  }
  if (!Object.prototype.hasOwnProperty.call(context, root))
    return SIMPLE_PATH_MISS

  // Validate every property segment BEFORE dereferencing so an unsafe tail
  // (e.g. `nullObj.constructor`) still reaches `getExpressionSafetyRule`.
  let segStart = firstDot + 1
  while (segStart <= trimmedExpr.length) {
    const nextDot = trimmedExpr.indexOf('.', segStart)
    const seg = nextDot === -1 ? trimmedExpr.slice(segStart) : trimmedExpr.slice(segStart, nextDot)
    if (
      DANGEROUS_IDENTIFIERS.has(seg)
      || DANGEROUS_BRACKET_KEYS.has(seg)
      || DUNDER_SEGMENT_RE.test(seg)
    ) {
      return SIMPLE_PATH_MISS
    }
    if (nextDot === -1)
      break
    segStart = nextDot + 1
  }

  let cur: any = context[root]
  segStart = firstDot + 1
  try {
    while (segStart <= trimmedExpr.length) {
      const nextDot = trimmedExpr.indexOf('.', segStart)
      const seg = nextDot === -1 ? trimmedExpr.slice(segStart) : trimmedExpr.slice(segStart, nextDot)
      if (cur === null || cur === undefined)
        return undefined
      cur = cur[seg]
      if (nextDot === -1)
        break
      segStart = nextDot + 1
    }
    return cur
  }
  catch (e) {
    if (e instanceof TypeError)
      return undefined
    return SIMPLE_PATH_MISS
  }
}

interface ExpressionPlan {
  sourceBytes: number
  contextKeys: string[]
  filteredKeys: string[]
  validIndices: number[]
  alreadyCanonical: boolean
  dynamicKeyIndices: number[]
  usesSafeConstructors: boolean
  compiledBase: (...args: unknown[]) => unknown
  runBaseArray: (values: unknown[]) => unknown
  buildFunc: (extraParams: string[]) => (...args: unknown[]) => unknown
  defaultEvaluator: (...args: unknown[]) => unknown
}

// Cache immutable preparation, never a context's values or retry/callback state.
// The key includes the positional signature: expressions alone cannot describe
// which argument supplies which binding. Configuration changes clear the plans.
// The source/signature budget excludes binding metadata and JSC code overhead.
const expressionPlans = new LRUCache<string, ExpressionPlan>(2000, {
  maxBytes: 2 * 1024 * 1024,
  sizeOf: plan => plan.sourceBytes,
})

/**
 * Over-approximate candidate parameter specification for an expression.
 *
 * In strict mode with `eval`, `with`, and `\u` identifier escapes banned by
 * `prepareExpression`, every context binding an expression can read MUST
 * appear verbatim as an ASCII identifier token `[A-Za-z_$][\w$]*` in the
 * source. Binding only the subset of `candidates` present as own enumerable
 * keys on `context` makes evaluation O(identifiers in expression) instead of
 * O(all context keys), skips sanitizing unrelated objects, and shares one
 * compiled plan across contexts that differ only in unreferenced variables.
 */
interface CandidateSpec {
  candidates: readonly string[]
  safeAllowed: Uint8Array
  isNaNIndex: number
  isFiniteIndex: number
  lastMask: number
  lastPlan: ExpressionPlan | null
}

const CANDIDATE_SPEC_LIMIT = 1024
const CANDIDATE_IDENT_RE = /[A-Za-z_$][\w$]*/g
const candidateSpecs = new Map<string, CandidateSpec>()

function buildCandidateSpec(expression: string): CandidateSpec {
  const seen = new Set<string>()
  const list: string[] = []
  CANDIDATE_IDENT_RE.lastIndex = 0
  let match = CANDIDATE_IDENT_RE.exec(expression)
  while (match !== null) {
    const tok = match[0]
    if (
      !seen.has(tok)
      && isUsableParamName(tok)
      && tok !== 'Object'
      && tok !== SAFE_CTOR_PARAM
      && !DANGEROUS_IDENTIFIERS.has(tok)
    ) {
      seen.add(tok)
      list.push(tok)
    }
    match = CANDIDATE_IDENT_RE.exec(expression)
  }
  list.sort((a, b) => (a < b ? -1 : 1))

  const safeAllowed = new Uint8Array(list.length)
  let isNaNIndex = -1
  let isFiniteIndex = -1
  for (let i = 0; i < list.length; i++) {
    const name = list[i]
    safeAllowed[i] = (!name.startsWith('__') && !isDangerousContextKey(name)) ? 1 : 0
    if (name === 'isNaN')
      isNaNIndex = i
    else if (name === 'isFinite')
      isFiniteIndex = i
  }

  return {
    candidates: list,
    safeAllowed,
    isNaNIndex,
    isFiniteIndex,
    lastMask: -1,
    lastPlan: null,
  }
}

function getCandidateSpec(expression: string): CandidateSpec {
  let spec = candidateSpecs.get(expression)
  if (spec !== undefined)
    return spec
  spec = buildCandidateSpec(expression)
  if (candidateSpecs.size >= CANDIDATE_SPEC_LIMIT)
    candidateSpecs.clear()
  candidateSpecs.set(expression, spec)
  return spec
}

function planCacheKey(expression: string, contextKeys: readonly string[]): string {
  if (expression.includes('\u0000') || expression.includes('\u0001'))
    return JSON.stringify([expression, contextKeys])
  const len = contextKeys.length
  if (len === 0)
    return `${expression}\u0001`
  let key = `${expression}\u0001`
  for (let i = 0; i < len; i++) {
    const k = contextKeys[i]
    if (k.includes('\u0000') || k.includes('\u0001'))
      return JSON.stringify([expression, contextKeys])
    key += i === 0 ? k : `\u0000${k}`
  }
  return key
}

function getOrCreatePlan(expression: string, contextKeys: string[]): ExpressionPlan {
  const key = planCacheKey(expression, contextKeys)
  let plan = expressionPlans.get(key)
  if (!plan) {
    plan = prepareFunctionPlan(expression, [...contextKeys])
    plan.sourceBytes += key.length * 2
    expressionPlans.set(key, plan)
  }
  return plan
}

function callPlanWithArray(
  plan: ExpressionPlan,
  values: unknown[],
  onMissingIdentifier?: (name: string) => void,
): unknown {
  const dynamicKeyIndices = plan.dynamicKeyIndices
  for (let i = 0; i < dynamicKeyIndices.length; i++) {
    const key = values[dynamicKeyIndices[i]]
    if (typeof key === 'string' && DANGEROUS_BRACKET_KEYS.has(key))
      return undefined
  }
  try {
    return plan.runBaseArray(values)
  }
  catch (e) {
    return retryMissingIdentifiersStateless(
      e,
      values,
      plan.alreadyCanonical,
      plan.filteredKeys,
      plan.validIndices,
      plan.buildFunc,
      onMissingIdentifier,
    )
  }
}

function evalWithCandidateSpec(
  expression: string,
  spec: CandidateSpec,
  context: Record<string, unknown>,
  sanitize: boolean,
  onMissingIdentifier?: (name: string) => void,
): unknown {
  const candidates = spec.candidates
  const candLen = candidates.length
  const safeAllowed = spec.safeAllowed
  const cache = sanitize
    ? (context as Record<symbol, unknown>)[SANITIZE_CACHE] as WeakMap<object, unknown> | undefined
    : undefined

  if (candLen <= 30) {
    let mask = 0
    let boundCount = 0
    let a0: unknown
    let a1: unknown
    let a2: unknown
    let a3: unknown
    let overflowValues: unknown[] | null = null

    for (let i = 0; i < candLen; i++) {
      if (sanitize && safeAllowed[i] === 0)
        continue
      const key = candidates[i]
      let val: unknown
      if (Object.hasOwn(context, key) && Object.prototype.propertyIsEnumerable.call(context, key)) {
        val = context[key]
        if (sanitize && val && typeof val === 'object' && !Array.isArray(val)) {
          let sanitized = cache?.get(val)
          if (sanitized === undefined) {
            sanitized = sanitizeObject(val)
            cache?.set(val, sanitized)
          }
          val = sanitized
        }
      }
      else if (sanitize && i === spec.isNaNIndex) {
        val = Number.isNaN
      }
      else if (sanitize && i === spec.isFiniteIndex) {
        val = Number.isFinite
      }
      else {
        continue
      }

      mask |= (1 << i)
      if (overflowValues !== null) {
        overflowValues.push(val)
      }
      else if (boundCount === 0) {
        a0 = val
      }
      else if (boundCount === 1) {
        a1 = val
      }
      else if (boundCount === 2) {
        a2 = val
      }
      else if (boundCount === 3) {
        a3 = val
      }
      else {
        overflowValues = [a0, a1, a2, a3, val]
      }
      boundCount++
    }

    let plan = spec.lastMask === mask ? spec.lastPlan : null
    if (plan === null) {
      const keys = new Array<string>(boundCount)
      let k = 0
      for (let i = 0; i < candLen; i++) {
        if (mask & (1 << i))
          keys[k++] = candidates[i]
      }
      plan = getOrCreatePlan(expression, keys)
      spec.lastMask = mask
      spec.lastPlan = plan
    }

    if (overflowValues === null && !plan.usesSafeConstructors && plan.dynamicKeyIndices.length === 0) {
      try {
        if (boundCount === 0)
          return plan.compiledBase(SAFE_OBJECT)
        if (boundCount === 1)
          return plan.compiledBase(SAFE_OBJECT, a0)
        if (boundCount === 2)
          return plan.compiledBase(SAFE_OBJECT, a0, a1)
        if (boundCount === 3)
          return plan.compiledBase(SAFE_OBJECT, a0, a1, a2)
        return plan.compiledBase(SAFE_OBJECT, a0, a1, a2, a3)
      }
      catch (e) {
        const args = boundCount === 0
          ? []
          : boundCount === 1
            ? [a0]
            : boundCount === 2
              ? [a0, a1]
              : boundCount === 3
                ? [a0, a1, a2]
                : [a0, a1, a2, a3]
        return retryMissingIdentifiersStateless(e, args, true, plan.filteredKeys, plan.validIndices, plan.buildFunc, onMissingIdentifier)
      }
    }

    const values = overflowValues ?? (
      boundCount === 0
        ? []
        : boundCount === 1
          ? [a0]
          : boundCount === 2
            ? [a0, a1]
            : boundCount === 3
              ? [a0, a1, a2]
              : [a0, a1, a2, a3]
    )
    return callPlanWithArray(plan, values, onMissingIdentifier)
  }

  const keys: string[] = []
  const values: unknown[] = []
  for (let i = 0; i < candLen; i++) {
    if (sanitize && safeAllowed[i] === 0)
      continue
    const key = candidates[i]
    if (Object.hasOwn(context, key) && Object.prototype.propertyIsEnumerable.call(context, key)) {
      let val = context[key]
      if (sanitize && val && typeof val === 'object' && !Array.isArray(val)) {
        let sanitized = cache?.get(val)
        if (sanitized === undefined) {
          sanitized = sanitizeObject(val)
          cache?.set(val, sanitized)
        }
        val = sanitized
      }
      keys.push(key)
      values.push(val)
    }
    else if (sanitize && i === spec.isNaNIndex) {
      keys.push(key)
      values.push(Number.isNaN)
    }
    else if (sanitize && i === spec.isFiniteIndex) {
      keys.push(key)
      values.push(Number.isFinite)
    }
  }
  const plan = getOrCreatePlan(expression, keys)
  return callPlanWithArray(plan, values, onMissingIdentifier)
}

/**
 * Evaluate an already safety-validated expression against a raw template
 * context (matching `evaluateExpression`'s own-key `createSafeFunction` path)
 * in O(identifiers in expression) time without enumerating unrelated context keys.
 */
export function evaluateCompiledExpression(
  trimmedExpr: string,
  context: Record<string, unknown>,
): unknown {
  return evalWithCandidateSpec(trimmedExpr, getCandidateSpec(trimmedExpr), context, false)
}

export function createSafeFunction(
  expression: string,
  contextKeys: string[],
  onMissingIdentifier?: (name: string) => void,
): (...args: unknown[]) => unknown {
  const plan = getOrCreatePlan(expression, contextKeys)
  if (onMissingIdentifier === undefined)
    return plan.defaultEvaluator

  // Missing-name retries and their notification belong to this evaluator,
  // even when it shares the same compiled body with another request (#2158).
  return guardDynamicKeysByIndex(
    bindProjection(plan.buildFunc, plan.filteredKeys, plan.alreadyCanonical, plan.validIndices, onMissingIdentifier),
    plan.dynamicKeyIndices,
  )
}

function makeBaseArrayRunner(
  compiledBase: (...args: unknown[]) => unknown,
  usesSafeConstructors: boolean,
  alreadyCanonical: boolean,
  validIndices: number[],
): (values: unknown[]) => unknown {
  const n = validIndices.length
  if (!usesSafeConstructors) {
    if (alreadyCanonical) {
      switch (n) {
        case 0: return () => compiledBase(SAFE_OBJECT)
        case 1: return v => compiledBase(SAFE_OBJECT, v[0])
        case 2: return v => compiledBase(SAFE_OBJECT, v[0], v[1])
        case 3: return v => compiledBase(SAFE_OBJECT, v[0], v[1], v[2])
        case 4: return v => compiledBase(SAFE_OBJECT, v[0], v[1], v[2], v[3])
        case 5: return v => compiledBase(SAFE_OBJECT, v[0], v[1], v[2], v[3], v[4])
        case 6: return v => compiledBase(SAFE_OBJECT, v[0], v[1], v[2], v[3], v[4], v[5])
        default: return v => compiledBase(SAFE_OBJECT, ...v)
      }
    }
    switch (n) {
      case 0: return () => compiledBase(SAFE_OBJECT)
      case 1: {
        const i0 = validIndices[0]
        return v => compiledBase(SAFE_OBJECT, v[i0])
      }
      case 2: {
        const i0 = validIndices[0]
        const i1 = validIndices[1]
        return v => compiledBase(SAFE_OBJECT, v[i0], v[i1])
      }
      case 3: {
        const i0 = validIndices[0]
        const i1 = validIndices[1]
        const i2 = validIndices[2]
        return v => compiledBase(SAFE_OBJECT, v[i0], v[i1], v[i2])
      }
      case 4: {
        const i0 = validIndices[0]
        const i1 = validIndices[1]
        const i2 = validIndices[2]
        const i3 = validIndices[3]
        return v => compiledBase(SAFE_OBJECT, v[i0], v[i1], v[i2], v[i3])
      }
      case 5: {
        const i0 = validIndices[0]
        const i1 = validIndices[1]
        const i2 = validIndices[2]
        const i3 = validIndices[3]
        const i4 = validIndices[4]
        return v => compiledBase(SAFE_OBJECT, v[i0], v[i1], v[i2], v[i3], v[i4])
      }
      case 6: {
        const i0 = validIndices[0]
        const i1 = validIndices[1]
        const i2 = validIndices[2]
        const i3 = validIndices[3]
        const i4 = validIndices[4]
        const i5 = validIndices[5]
        return v => compiledBase(SAFE_OBJECT, v[i0], v[i1], v[i2], v[i3], v[i4], v[i5])
      }
      default:
        return (v) => {
          const projected = new Array(n)
          for (let i = 0; i < n; i++) projected[i] = v[validIndices[i]]
          return compiledBase(SAFE_OBJECT, ...projected)
        }
    }
  }

  if (alreadyCanonical)
    return v => compiledBase(SAFE_CONSTRUCTORS, SAFE_OBJECT, ...v)

  return (v) => {
    const projected = new Array(n)
    for (let i = 0; i < n; i++) projected[i] = v[validIndices[i]]
    return compiledBase(SAFE_CONSTRUCTORS, SAFE_OBJECT, ...projected)
  }
}

function prepareFunctionPlan(expression: string, contextKeys: string[]): ExpressionPlan {
  // Validate the expression first
  const { source: sanitizedExpr, usesSafeConstructors, dynamicKeys } = prepareExpression(expression)

  // Drop context keys that JS rejects as function-parameter names BEFORE
  // handing them to `new Function(...keys, body)`. Three classes of
  // rejected names:
  //
  //  1. Non-identifiers: `passed-class`, `data-id`, `1bad`, `foo.bar`
  //     ("Unexpected token '-'" / "Unexpected number").
  //  2. Reserved words: `class`, `const`, `function`, `if`, `for`, …
  //     ("Cannot use the keyword 'class' as a parameter name").
  //  3. Strict-mode-reserved words: `let`, `static`, `implements`, …
  //     (we always emit `'use strict'` in the function body).
  //
  // Real templates spread HTML-style attribute names into the evaluator
  // constantly — Vue-/Tailwind-style components use `class`, `style`,
  // `for`, `data-*`, `aria-*`, etc. as prop bag keys. A single offender
  // used to crash every `@if` / `{{ }}` evaluation in the template; this
  // filter makes the evaluator survive whatever the caller spreads in.
  // Dropped keys can't be referenced from the expression anyway — JS has
  // no syntax to read `class` or `passed-class` as identifiers in user
  // code — so dropping is both safe and what callers expect.
  const validEntries: Array<{ key: string, index: number }> = []
  for (let i = 0; i < contextKeys.length; i++) {
    if (!isUsableParamName(contextKeys[i])) continue
    // Only the evaluator binds this name; a context key must not shadow it.
    if (contextKeys[i] === SAFE_CTOR_PARAM || contextKeys[i] === 'Object' || DANGEROUS_IDENTIFIERS.has(contextKeys[i])) continue
    validEntries.push({ key: contextKeys[i], index: i })
  }

  // Object insertion order is not part of an expression's semantics, but it
  // used to be part of the compile-cache key. Component contexts containing
  // the same bindings in different orders therefore produced separate JSC
  // code objects. Canonicalise the parameter order and project the caller's
  // positional values back onto it so equivalent scopes share one compile.
  // By code unit rather than localeCompare: the order only has to be
  // canonical, keys are unique, and a locale-aware compare per pair was most
  // of this function's cost on wide component contexts (stacksjs/stacks#3035).
  validEntries.sort((a, b) => (a.key < b.key ? -1 : 1))
  const filteredKeys = validEntries.map(entry => entry.key)
  const validIndices = validEntries.map(entry => entry.index)

  let alreadyCanonical = filteredKeys.length === contextKeys.length
  if (alreadyCanonical) {
    for (let i = 0; i < validIndices.length; i++) {
      if (validIndices[i] !== i) {
        alreadyCanonical = false
        break
      }
    }
  }
  const dynamicKeyIndices = dynamicKeys.length === 0
    ? []
    : dynamicKeys.map(key => contextKeys.indexOf(key)).filter(idx => idx >= 0)

  const body = `
    'use strict';
    ${SHADOWED_GLOBAL_DECL}
    try {
      return ${sanitizedExpr};
    }
catch (e) {
      if (e instanceof TypeError) {
        return undefined;
      }
      throw e;
    }
  `

  const compiledBase = usesSafeConstructors
    ? compileFunctionBody([SAFE_CTOR_PARAM, 'Object', ...filteredKeys], body)
    : compileFunctionBody(['Object', ...filteredKeys], body)

  // An allowlisted `new` reads its constructor from one extra parameter,
  // placed first so the missing-identifier retry can keep appending after the
  // context columns. The caller never supplies it; it is bound here.
  const buildFunc = usesSafeConstructors
    ? (extraParams: string[]): (...args: unknown[]) => unknown => {
        const compiled = extraParams.length === 0
          ? compiledBase
          : compileFunctionBody([SAFE_CTOR_PARAM, 'Object', ...filteredKeys, ...extraParams], body)
        return (...args: unknown[]) => compiled(SAFE_CONSTRUCTORS, SAFE_OBJECT, ...args)
      }
    : (extraParams: string[]): (...args: unknown[]) => unknown => {
        const compiled = extraParams.length === 0
          ? compiledBase
          : compileFunctionBody(['Object', ...filteredKeys, ...extraParams], body)
        return (...args: unknown[]) => compiled(SAFE_OBJECT, ...args)
      }

  const initialFunc = buildFunc([])
  const cachedBuildFunc = (extraParams: string[]): (...args: unknown[]) => unknown =>
    extraParams.length === 0 ? initialFunc : buildFunc(extraParams)
  const runBaseArray = makeBaseArrayRunner(compiledBase, usesSafeConstructors, alreadyCanonical, validIndices)

  const plan: ExpressionPlan = {
    sourceBytes: expression.length * 2 + contextKeys.reduce((bytes, key) => bytes + key.length * 2, 0),
    contextKeys,
    filteredKeys,
    validIndices,
    alreadyCanonical,
    dynamicKeyIndices,
    usesSafeConstructors,
    compiledBase,
    runBaseArray,
    buildFunc: cachedBuildFunc,
    defaultEvaluator: () => undefined,
  }
  plan.defaultEvaluator = (...args: unknown[]): unknown => callPlanWithArray(plan, args)
  return plan
}

function guardDynamicKeysByIndex(
  evaluate: (...args: unknown[]) => unknown,
  keyIndices: number[],
): (...args: unknown[]) => unknown {
  if (keyIndices.length === 0)
    return evaluate

  return (...args: unknown[]): unknown => {
    for (let i = 0; i < keyIndices.length; i++) {
      const key = args[keyIndices[i]]
      if (typeof key === 'string' && DANGEROUS_BRACKET_KEYS.has(key))
        return undefined
    }
    return evaluate(...args)
  }
}

function guardDynamicKeys(
  evaluate: (...args: unknown[]) => unknown,
  contextKeys: string[],
  dynamicKeys: string[],
): (...args: unknown[]) => unknown {
  if (dynamicKeys.length === 0)
    return evaluate

  const keyIndices = dynamicKeys.map(key => contextKeys.indexOf(key)).filter(idx => idx >= 0)
  return guardDynamicKeysByIndex(evaluate, keyIndices)
}

const MISSING_IDENTIFIER_RE = /^(\w+) is not defined$/

/**
 * Wrap a compiled expression so it accepts values aligned with the caller's
 * ORIGINAL context keys, and retries once per missing identifier.
 */
function bindProjection(
  buildFunc: (extraParams: string[]) => (...args: unknown[]) => unknown,
  filteredKeys: string[],
  alreadyCanonical: boolean,
  validIndices: number[],
  onMissingIdentifier?: (name: string) => void,
): (...args: unknown[]) => unknown {
  // Create the function with strict mode
  let func = buildFunc([])

  // Fast path when nothing was filtered: skip the value-projection pass.
  if (alreadyCanonical) {
    return wrapWithMissingIdentifierRetry(func, filteredKeys, buildFunc, undefined, onMissingIdentifier)
  }

  // Project the caller's values down to the columns that survived the
  // identifier filter. Callers pass values positionally aligned with the
  // ORIGINAL contextKeys, so we read each surviving slot and forward it.
  const projectedFunc = ((...args: unknown[]) => {
    const projected = new Array(validIndices.length)
    for (let i = 0; i < validIndices.length; i++) projected[i] = args[validIndices[i]]
    return func(...projected)
  }) as (...args: unknown[]) => unknown

  return wrapWithMissingIdentifierRetry(projectedFunc, filteredKeys, buildFunc, (extra) => {
    func = buildFunc(extra)
  }, onMissingIdentifier)
}

/**
 * Wrap a compiled expression-evaluator function so that a `ReferenceError`
 * for an identifier NOT already covered by `filteredKeys` is retried once
 * with that identifier added as an extra parameter (implicitly `undefined`
 * when the caller doesn't supply a value for it), instead of collapsing the
 * WHOLE expression to `undefined`.
 *
 * Why this matters: `statusPageForHost ? statusPageForHost.title : appName`
 * — when `statusPageForHost` was never added to context — throws a real
 * ReferenceError on the condition check alone. The original code mapped
 * that to `undefined` for the entire expression, silently discarding
 * `appName` even though it was never the problem. That blanks out `{{ }}`
 * interpolations and `@if`/loop conditions with no error anywhere. See
 * stacksjs/stx and stacksjs/status#1.
 *
 * This is done via retry-on-actual-ReferenceError (using the engine's own
 * "X is not defined" message to name the missing identifier) rather than
 * static regex analysis of the expression text, because expressions can
 * contain arrow-function params, regex literals, hex numerals, and object
 * keys that are indistinguishable from free variables without a real
 * parser — the retry approach only ever reacts to a name the JS engine
 * itself just failed to resolve, so it can't misfire on any of those.
 *
 * Bounded to a handful of attempts so a pathological expression can't loop
 * forever; any given expression realistically has very few distinct
 * genuinely-missing top-level names.
 */
function retryMissingIdentifiersStateless(
  firstError: unknown,
  args: unknown[],
  isAlreadyCanonical: boolean,
  filteredKeys: string[],
  validIndices: number[],
  buildFunc: (extraParams: string[]) => (...args: unknown[]) => unknown,
  onMissingIdentifier?: (name: string) => void,
): unknown {
  const MAX_RETRIES = 8
  let currentError: unknown = firstError
  let knownNames: Set<string> | undefined
  let extraParams: string[] | undefined
  let projectedArgs: unknown[] | undefined

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const message = currentError instanceof Error ? currentError.message : ''
    const match = MISSING_IDENTIFIER_RE.exec(message)
    if (!(currentError instanceof ReferenceError) || !match)
      return undefined

    const missingName = match[1]
    knownNames ??= new Set(filteredKeys)
    if (knownNames.has(missingName) || RESERVED_PARAM_NAMES.has(missingName) || DANGEROUS_IDENTIFIERS.has(missingName))
      return undefined

    onMissingIdentifier?.(missingName)
    knownNames.add(missingName)
    extraParams ??= []
    extraParams.push(missingName)

    const retryFunc = buildFunc(extraParams)
    if (!projectedArgs) {
      if (isAlreadyCanonical) {
        projectedArgs = args
      }
      else {
        projectedArgs = new Array(validIndices.length)
        for (let i = 0; i < validIndices.length; i++)
          projectedArgs[i] = args[validIndices[i]]
      }
    }
    try {
      return retryFunc(...projectedArgs)
    }
    catch (e) {
      currentError = e
    }
  }
  return undefined
}

function wrapWithMissingIdentifierRetry(
  initialFunc: (...args: unknown[]) => unknown,
  filteredKeys: string[],
  buildFunc: (extraParams: string[]) => (...args: unknown[]) => unknown,
  onRebuild?: (extraParams: string[]) => void,
  onMissingIdentifier?: (name: string) => void,
): (...args: unknown[]) => unknown {
  const MAX_RETRIES = 8
  let func = initialFunc
  // Most evaluations resolve all bindings on their first call. Allocate the
  // retry state only after the expression actually reads a missing identifier.
  let extraParams: string[] | undefined
  let knownNames: Set<string> | undefined

  return (...args: unknown[]): unknown => {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        return func(...args)
      }
      catch (e) {
        const message = e instanceof Error ? e.message : ''
        const match = MISSING_IDENTIFIER_RE.exec(message)
        if (!(e instanceof ReferenceError) || !match) {
          // Not a "name is not defined" ReferenceError (or the underlying
          // function already swallows those) — nothing more we can do.
          return undefined
        }
        const missingName = match[1]
        knownNames ??= new Set(filteredKeys)
        if (knownNames.has(missingName) || RESERVED_PARAM_NAMES.has(missingName) || DANGEROUS_IDENTIFIERS.has(missingName)) {
          // Already tried adding this name (or it's not a valid param name)
          // and it's STILL missing — avoid looping forever.
          return undefined
        }
        onMissingIdentifier?.(missingName)
        knownNames.add(missingName)
        extraParams ??= []
        extraParams.push(missingName)
        if (onRebuild)
          onRebuild(extraParams)
        else
          func = buildFunc(extraParams)
        // `args` doesn't include a value for the newly-added trailing
        // param, so it's naturally `undefined` on the next call — retry.
      }
    }
    return undefined
  }
}

/**
 * Safely evaluate a return expression (e.g., "return x + y")
 * Used for script block execution
 *
 * @param code - Code that may contain return statements
 * @param context - Variables available during evaluation
 * @returns The result of the code execution
 */
// Maximum characters accepted by `safeEvaluateCode`. At ~64KB of inline
// template code you're almost certainly looking at minified output or
// adversarial input; the pattern-scan step would otherwise pay linear cost
// per regex on pathological input. Apps that legitimately need longer
// inline code can call the lower-level evaluators directly.
const MAX_SAFE_EVAL_CODE_LENGTH = 64 * 1024

export function safeEvaluateCode(code: string, context: Record<string, unknown>): unknown {
  try {
    if (typeof code !== 'string') return undefined
    if (code.length > MAX_SAFE_EVAL_CODE_LENGTH) {
      // Silent failure via the outer try/catch, but make the reason visible
      // in debug logs so developers with huge inline blocks aren't left
      // guessing why their directive went dark.
      throw new Error(`safeEvaluateCode: input exceeds ${MAX_SAFE_EVAL_CODE_LENGTH} chars`)
    }

    const stripped = stripStringLiterals(code)
    assertNoUnsafeIdentifierTokens(stripped, code)
    assertSafeBracketAccess(code, false)

    // Check for dangerous patterns in the full code
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(stripped)) {
        throw new Error(`Potentially unsafe code detected`)
      }
    }

    const safeContext = createSafeContext(context)
    // Filtered for the same reason as createSafeFunction: one key JS rejects as
    // a parameter name throws while BUILDING the function, so the whole block
    // fails rather than the one binding nobody could reference anyway.
    const keys = Object.keys(safeContext).filter(key => key !== 'Object' && isUsableParamName(key) && !DANGEROUS_IDENTIFIERS.has(key))
    const values = keys.map(key => safeContext[key])

    const func = compileVerified(['Object', ...keys], `
      'use strict';
      ${SHADOWED_GLOBAL_DECL}
      ${code}
    `)

    return func(SAFE_OBJECT, ...values)
  }
  catch {
    return undefined
  }
}

/**
 * Validate a for loop expression for safety
 * Checks for dangerous patterns like eval, Function, import, etc.
 *
 * @param expression - The for loop expression (e.g., "let i = 0; i < n; i++")
 * @returns true if safe, false if potentially dangerous
 */
export function isForExpressionSafe(expression: string): boolean {
  const trimmed = expression.trim()

  try {
    const stripped = stripStringLiterals(trimmed)
    // Keep the loop policy case-insensitive. JavaScript identifiers themselves
    // are case-sensitive, but this also catches code assembled or normalised by
    // a later transform before it reaches new Function.
    if (/\b(?:eval|function|import|require|process|globalthis|window|document|fetch|bun|deno|buffer|console|reflect|proxy|prototype|constructor|this)\b/i.test(stripped))
      return false
    assertNoUnsafeIdentifierTokens(stripped, trimmed)
    assertSafeBracketAccess(trimmed)
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(stripped))
        return false
    }
  }
  catch {
    return false
  }

  return true
}

/**
 * Create a safe loop function with iteration limits
 *
 * @param loopType - 'for' or 'while'
 * @param expression - The loop expression or condition
 * @param body - The loop body template
 * @param contextKeys - Variable names available in context
 * @param maxIterations - Maximum iterations allowed (for while loops)
 * @returns A function that executes the loop safely
 */
export function createSafeLoopFunction(
  loopType: 'for' | 'while',
  expression: string,
  body: string,
  contextKeys: string[],
  maxIterations: number = 1000,
): (...args: unknown[]) => string {
  // Validate the expression
  if (!isForExpressionSafe(expression)) {
    throw new Error(`Unsafe expression in @${loopType}: ${expression}`)
  }

  if (!Number.isSafeInteger(maxIterations) || maxIterations <= 0)
    throw new RangeError('maxIterations must be a positive safe integer')

  const dynamicKeys = new Set(assertSafeBracketAccess(expression))

  // Process the body to escape template literals and prevent injection via ${} sequences
  const processedBody = body.replace(/`/g, '\\`').replace(/\$\{/g, '\\${').replace(/\{\{([^}]+)\}\}/g, (_match: string, expr: string) => {
    const { source, dynamicKeys: bodyDynamicKeys } = prepareExpression(expr)
    for (const key of bodyDynamicKeys) dynamicKeys.add(key)
    return `\${${source}}`
  })

  const validEntries: Array<{ key: string, index: number }> = []
  const seen = new Set<string>()
  for (let i = 0; i < contextKeys.length; i++) {
    const key = contextKeys[i]
    if (!isUsableParamName(key)
      || DANGEROUS_IDENTIFIERS.has(key)
      || key === SAFE_CTOR_PARAM
      || key === 'Object'
      || key === '__stx_warn'
      || seen.has(key)) {
      continue
    }
    seen.add(key)
    validEntries.push({ key, index: i })
  }
  const filteredKeys = validEntries.map(entry => entry.key)
  const projectAndBind = (compiled: (...args: unknown[]) => string): ((...args: unknown[]) => string) => {
    const guarded = guardDynamicKeys((...args: unknown[]) => {
      const projected = validEntries.map(entry => args[entry.index])
      const warn = (...message: unknown[]): void => console.warn(...message)
      return compiled(SAFE_CONSTRUCTORS, SAFE_OBJECT, warn, ...projected)
    }, contextKeys, [...dynamicKeys])
    return (...args: unknown[]) => String(guarded(...args) ?? '')
  }

  if (loopType === 'for') {
    const compiled = compileVerified([SAFE_CTOR_PARAM, 'Object', '__stx_warn', ...filteredKeys], `
      'use strict';
      ${SHADOWED_GLOBAL_DECL}
      let result = '';
      for (${expression}) {
        result += \`${processedBody}\`;
      }
      return result;
    // eslint-disable-next-line pickier/no-unused-vars
    `) as (...args: unknown[]) => string
    return projectAndBind(compiled)
  }
  else {
    // while loop with safety limit
    const compiled = compileVerified([SAFE_CTOR_PARAM, 'Object', '__stx_warn', ...filteredKeys], `
      'use strict';
      ${SHADOWED_GLOBAL_DECL}
      let result = '';
      let __safeCounter = 0;
      const __maxIterations = ${maxIterations};
      while (${expression} && __safeCounter < __maxIterations) {
        __safeCounter++;
        result += \`${processedBody}\`;
      }
      // Surface the truncation both inline (for end users) and via
      // console.warn (for developers running \`stx dev\`). A silent cut-off
      // made pages render half a list with no breadcrumb.
      if (__safeCounter >= __maxIterations) {
        result += '<!-- [Loop Error]: Maximum iterations exceeded -->';
        __stx_warn('[stx] @while loop hit max iterations (' + __maxIterations + '); template output was truncated. Raise via createSafeForLoop(..., maxIterations) if intentional.');
      }
      return result;
    // eslint-disable-next-line pickier/no-unused-vars
    `) as (...args: unknown[]) => string
    return projectAndBind(compiled)
  }
}

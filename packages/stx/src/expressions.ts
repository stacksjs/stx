/**
 * Module for processing template expressions and filters
 *
 * Expression Syntax:
 * ==================
 * - `{{ expression }}` - Escaped output (HTML entities escaped)
 * - `{!! expression !!}` - Raw/unescaped output
 * - `{{ expression | filter }}` - Apply filter to expression
 * - `{{ expression | filter:arg1,arg2 }}` - Filter with arguments
 * - `{{ expression | filter1 | filter2 }}` - Filter chain
 *
 * Filter Parsing:
 * ===============
 * The filter parser uses character-by-character parsing to handle:
 * - Pipe `|` as filter separator (but not `||` logical OR)
 * - Colon `:` as argument separator
 * - Quoted strings with proper escape handling
 * - Nested parentheses in expressions
 *
 * Key parsing rules:
 * - `||` (double pipe) is preserved as logical OR, not filter separator
 * - Arguments after `:` are split by `,` respecting quotes and parens
 * - Filter names must be alphanumeric with underscores
 *
 * Available Built-in Filters:
 * ===========================
 * String: uppercase, lowercase, capitalize, truncate, replace, stripTags
 * Number: number, currency, abs, round
 * Array: join, first, last, length, reverse, slice
 * Utility: escape, json, default, urlencode
 * i18n: translate, pluralize, date
 */

import { LIFTED_SCRIPT_VALUES } from './script-emit'
import { yieldDuringRendering } from './performance-utils'
import { findMustacheEnd } from './mustache-span'
export { findMustacheEnd } from './mustache-span'
import fs from 'node:fs'
import { isDevelopment } from './env'
import { isMemberDot } from './member-dot'
import { stripCommentsAndLiterals } from './strip-literals'
import { evaluateCompiledExpression, evaluateParsedSimplePath, getExpressionSafetyRule, parseSafeSimplePath, safeEvaluate, SIMPLE_PATH_MISS, tryEvaluateSimplePath } from './safe-evaluator'
import { componentClientSignalNames, createDetailedErrorMessage, SIGNAL_COMPOSABLE_CALL } from './utils'
import { createPlaceholder } from './placeholder'
import { neutralizeTemplateSyntax } from './template-syntax-escape'
import { classifyHtmlInterpolation, type HtmlInterpolationContext, UnsafeInterpolationContextError } from './interpolation-context'
import { isDangerousUrl, UNSAFE_URL_PREFIX, urlAttributeKind } from './url-safety'
import { maskAtElementPosition, matchScriptElement, matchStyleElement, restoreStashedScripts, scanHtmlScriptElements, stashScriptElements, type TokenMatcher } from './html-masking'
import { importsSignalDeclarations } from './imported-signals'
import { inheritedClientLoopNames, loopBoundNames, readsAnyName } from './loop-binding'
import { collectSlotScopes } from './slot-scopes'

/**
 * Add basic filter support to expressions
 * Filter functions receive the value to transform, optional args, and the context object
 */
// eslint-disable-next-line pickier/no-unused-vars
export type FilterFunction = (value: any, context: Record<string, any>, ...args: any[]) => any

/**
 * Registry of custom filters added by users
 * Use registerFilter() to add custom filters
 */
const customFilters: Record<string, FilterFunction> = {}

// Translation-placeholder regex cache. `translate` is called once per string
// with `:key` substitutions, but the same keys reappear across most keys in a
// page (`:user`, `:count`, etc.). Compiling the regex once per distinct key
// saves ~O(params × calls) allocations on i18n-heavy pages.
const translateRegexCache = new Map<string, RegExp>()
function getTranslateRegex(key: string): RegExp {
  let re = translateRegexCache.get(key)
  if (!re) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // `(?!\w)` prevents `:user` from matching inside `:userName` — a Laravel
    // placeholder ends at the first non-word char.
    re = new RegExp(`:${escaped}(?!\\w)`, 'g')
    translateRegexCache.set(key, re)
  }
  // Reset lastIndex because the cached regex is shared across calls.
  re.lastIndex = 0
  return re
}

// Bounded Intl formatter caches. Constructing Intl.DateTimeFormat and
// Intl.NumberFormat is expensive (~50-200us each), while templates repeatedly
// format dates, currencies, and grouped numbers with the same locale/format.
const INTL_CACHE_LIMIT = 128
const dateFormatterCache = new Map<string, Intl.DateTimeFormat>()
const currencyFormatterCache = new Map<string, Intl.NumberFormat>()
const numberFormatterCache = new Map<string, Intl.NumberFormat>()

const DATE_FORMAT_OPTIONS: Record<string, Intl.DateTimeFormatOptions> = {
  short: { dateStyle: 'short' },
  medium: { dateStyle: 'medium' },
  long: { dateStyle: 'long' },
  full: { dateStyle: 'full' },
  time: { timeStyle: 'short' },
  datetime: { dateStyle: 'short', timeStyle: 'short' },
  iso: {}, // handled separately
}

function getDateFormatter(locale: string, format: string): Intl.DateTimeFormat {
  const normalizedFormat = format in DATE_FORMAT_OPTIONS ? format : 'short'
  const key = `${locale}\u0000${normalizedFormat}`
  let formatter = dateFormatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, DATE_FORMAT_OPTIONS[normalizedFormat])
    if (dateFormatterCache.size >= INTL_CACHE_LIMIT)
      dateFormatterCache.clear()
    dateFormatterCache.set(key, formatter)
  }
  return formatter
}

function getCurrencyFormatter(locale: string, currencyCode: string): Intl.NumberFormat {
  const key = `${locale}\u0000${currencyCode}`
  let formatter = currencyFormatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currencyCode,
    })
    if (currencyFormatterCache.size >= INTL_CACHE_LIMIT)
      currencyFormatterCache.clear()
    currencyFormatterCache.set(key, formatter)
  }
  return formatter
}

function getNumberFormatter(locale: string): Intl.NumberFormat {
  let formatter = numberFormatterCache.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    if (numberFormatterCache.size >= INTL_CACHE_LIMIT)
      numberFormatterCache.clear()
    numberFormatterCache.set(locale, formatter)
  }
  return formatter
}

// =============================================================================
// Built-in Filters
// =============================================================================

export const defaultFilters: Record<string, FilterFunction> = {
  // String transformation filters
  uppercase: (value: any, _context: Record<string, any>) => {
    return value !== undefined && value !== null ? String(value).toUpperCase() : ''
  },
  lowercase: (value: any, _context: Record<string, any>) => {
    return value !== undefined && value !== null ? String(value).toLowerCase() : ''
  },
  capitalize: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    const str = String(value)
    return str.charAt(0).toUpperCase() + str.slice(1)
  },

  // Number filters
  number: (value: any, _context: Record<string, any>, decimals: number = 0) => {
    if (value === undefined || value === null)
      return ''
    try {
      const numValue = Number(value)
      return Number.isNaN(numValue) ? '' : numValue.toFixed(Number.parseInt(String(decimals), 10))
    }
    catch {
      return ''
    }
  },

  // Format number with locale-aware thousands separators (e.g. 1234 -> "1,234")
  fmt: (value: any, _context: Record<string, any>, locale: string = 'en-US') => {
    if (value === undefined || value === null)
      return ''
    try {
      const numValue = Number(value)
      if (Number.isNaN(numValue))
        return String(value)
      return getNumberFormatter(locale).format(numValue)
    }
    catch {
      return String(value)
    }
  },

  // Array filters
  join: (value: any, _context: Record<string, any>, separator: string = ',') => {
    if (!Array.isArray(value))
      return ''
    // Join the array with the separator without escaping
    return value.join(String(separator))
  },

  // Safety filters
  escape: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    // The value form: `| escape` is asked for by somebody who wants the string
    // rendered rather than interpreted, and that has to include the template's
    // own syntax.
    return escapeHtmlValue(String(value))
  },

  // Translation filter - uses context parameter instead of global state
  translate: (value: any, context: Record<string, any>, params: Record<string, any> = {}) => {
    if (!context || !context.__translations) {
      return value
    }

    // Use the translation function
    const translations = context.__translations
    const fallbackToKey = context.__i18nConfig?.fallbackToKey ?? true

    // Split the key by dots to access nested properties
    const parts = String(value).split('.')
    let translation = translations

    // Traverse through the translations object
    for (const part of parts) {
      if (translation === undefined || translation === null) {
        break
      }
      translation = translation[part]
    }

    // If translation not found, fallback to key if enabled
    if (translation === undefined || translation === null) {
      return fallbackToKey ? value : ''
    }

    // Replace parameters in the translation string
    let result = String(translation)

    // Replace :parameter style placeholders. The `(?!\w)` lookahead prevents
    // `:user` from also matching inside `:userName` — previously, passing
    // `{ user: 'Alice' }` with a string containing `:userName` produced
    // `AliceName`. The negative-word-char lookahead honors the Laravel-style
    // placeholder convention where `:key` ends at the first non-word char.
    Object.entries(params).forEach(([paramKey, paramValue]) => {
      result = result.replace(
        getTranslateRegex(paramKey),
        () => String(paramValue),
      )
    })

    return result
  },

  // Short alias for translate
  t: (value: any, context: Record<string, any>, params: Record<string, any> = {}) => {
    return defaultFilters.translate(value, context, params)
  },

  // =========================================================================
  // Additional Utility Filters
  // =========================================================================

  // Truncate string to specified length with ellipsis
  truncate: (value: any, _context: Record<string, any>, length: number = 50, suffix: string = '...') => {
    if (value === undefined || value === null)
      return ''
    const str = String(value)
    if (str.length <= length)
      return str
    if (length <= suffix.length)
      return suffix.substring(0, length)
    return str.substring(0, length - suffix.length) + suffix
  },

  // Format date using Intl.DateTimeFormat
  date: (value: any, _context: Record<string, any>, format: string = 'short', locale: string = 'en-US') => {
    if (value === undefined || value === null)
      return ''
    try {
      const date = value instanceof Date ? value : new Date(value)
      if (Number.isNaN(date.getTime()))
        return String(value)

      if (format === 'iso') {
        return date.toISOString()
      }

      return getDateFormatter(locale, format).format(date)
    }
    catch {
      return String(value)
    }
  },

  // Format number as currency
  currency: (value: any, _context: Record<string, any>, currencyCode: string = 'USD', locale: string = 'en-US') => {
    if (value === undefined || value === null)
      return ''
    try {
      const num = Number(value)
      if (Number.isNaN(num))
        return String(value)
      return getCurrencyFormatter(locale, currencyCode).format(num)
    }
    catch {
      return String(value)
    }
  },

  // Pluralize word based on count
  pluralize: (value: any, _context: Record<string, any>, singular: string, plural?: string) => {
    const count = Number(value)
    if (Number.isNaN(count))
      return singular
    const pluralForm = plural || `${singular}s`
    return count === 1 ? singular : pluralForm
  },

  // Get first item from array or first character from string
  first: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    if (Array.isArray(value))
      // Empty array → '' for template consistency (avoids `undefined`
      // rendering in interpolations and matches the null/undefined case).
      return value.length === 0 ? '' : value[0]
    return String(value).charAt(0)
  },

  // Get last item from array or last character from string
  last: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    if (Array.isArray(value))
      return value.length === 0 ? '' : value[value.length - 1]
    const str = String(value)
    return str.charAt(str.length - 1)
  },

  // Get length of array, string, Map, Set, or plain object.
  // Map/Set expose `.size`; without this branch the `typeof === 'object'`
  // fallback would return `Object.keys(value).length` — which is always 0
  // for a Map or Set, silently hiding the real cardinality.
  length: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return 0
    if (Array.isArray(value) || typeof value === 'string')
      return value.length
    if (value instanceof Map || value instanceof Set)
      return value.size
    if (typeof value === 'object')
      return Object.keys(value).length
    return 0
  },

  // Convert to JSON string
  json: (value: any, _context: Record<string, any>, pretty: boolean = false) => {
    if (value === undefined)
      return 'undefined'
    if (value === null)
      return 'null'
    try {
      return pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)
    }
    catch {
      return String(value)
    }
  },

  // Default value if null/undefined
  default: (value: any, _context: Record<string, any>, defaultValue: any = '') => {
    return (value === undefined || value === null || value === '') ? defaultValue : value
  },

  // Reverse string or array
  reverse: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    if (Array.isArray(value))
      return [...value].reverse()
    return String(value).split('').reverse().join('')
  },

  // Slice array or string
  slice: (value: any, _context: Record<string, any>, start: number = 0, end?: number) => {
    if (value === undefined || value === null)
      return ''
    if (Array.isArray(value) || typeof value === 'string')
      return value.slice(start, end)
    return value
  },

  // Replace text (literal search via replaceAll avoids regex compilation and injection)
  replace: (value: any, _context: Record<string, any>, search: string, replacement: string = '') => {
    if (value === undefined || value === null)
      return ''
    // Use callback to avoid $-interpretation in replacement string
    return String(value).replaceAll(search, () => replacement)
  },

  // Strip HTML tags
  stripTags: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    return String(value).replace(/<[^>]*>/g, '')
  },

  // URL encode
  urlencode: (value: any, _context: Record<string, any>) => {
    if (value === undefined || value === null)
      return ''
    return encodeURIComponent(String(value))
  },

  // Absolute value
  abs: (value: any, _context: Record<string, any>) => {
    const num = Number(value)
    return Number.isNaN(num) ? 0 : Math.abs(num)
  },

  // Round number
  round: (value: any, _context: Record<string, any>, decimals: number = 0) => {
    const num = Number(value)
    if (Number.isNaN(num))
      return 0
    const factor = 10 ** decimals
    return Math.round(num * factor) / factor
  },
}

// =============================================================================
// Custom Filter Registry API
// =============================================================================

/**
 * Register a custom filter
 *
 * @param name - Filter name (used in templates as {{ value | filterName }})
 * @param fn - Filter function
 *
 * @example
 * ```typescript
 * // Register a custom filter
 * registerFilter('reverse', (value) => {
 *   return String(value).split('').reverse().join('')
 * })
 *
 * // Use in template: {{ name | reverse }}
 * ```
 */
export function registerFilter(name: string, fn: FilterFunction): void {
  if (name in defaultFilters) {
    console.warn(`Filter "${name}" already exists as a built-in filter. Custom filter will take precedence.`)
  }
  customFilters[name] = fn
}

/**
 * Register multiple custom filters at once
 *
 * @param filters - Object mapping filter names to functions
 *
 * @example
 * ```typescript
 * registerFilters({
 *   reverse: (value) => String(value).split('').reverse().join(''),
 *   double: (value) => Number(value) * 2,
 * })
 * ```
 */
export function registerFilters(filters: Record<string, FilterFunction>): void {
  for (const [name, fn] of Object.entries(filters)) {
    registerFilter(name, fn)
  }
}

/**
 * Get all available filters (built-in + custom)
 */
export function getAllFilters(): Record<string, FilterFunction> {
  return { ...defaultFilters, ...customFilters }
}

/**
 * Clear all custom filters (useful for testing)
 */
export function clearCustomFilters(): void {
  for (const key of Object.keys(customFilters)) {
    delete customFilters[key]
  }
}

/**
 * Replace every `{{ expr }}` span in `input`, each read whole by
 * findMustacheEnd.
 *
 * `replacer` receives what String.replace passed before: the full matched text,
 * the expression between the braces, and the offset of the match in `input`.
 * An unterminated `{{` is left alone, as the old lazy regex also left it.
 */
/**
 * A pass that can be driven to completion synchronously, or a chunk at a time.
 *
 * The scan below is one uninterrupted sweep, and on a page whose interpolations
 * are not inside a loop that is the whole render: 20,000 of them cost about
 * 1.3 seconds with 80-85% of it in a single stretch, during which the server
 * answers nothing (stacksjs/stx#2176). A `@foreach` page is already divided
 * into thousands of per-iteration pieces, which is why only the loop-free shape
 * shows it.
 *
 * Dividing the SCAN rather than the document is what keeps this safe. Every
 * offset the replacer receives is still an offset into the whole string, and
 * the loop and slot scopes it consults are still computed over the whole
 * string, so nothing about which expressions are evaluated or preserved
 * changes -- only where the sweep is allowed to pause.
 */
type ChunkedPass<T> = Generator<void, T, void>

/** Drive a pass with no pauses at all: the synchronous callers' behaviour. */
function runToCompletion<T>(pass: ChunkedPass<T>): T {
  let step = pass.next()
  while (!step.done)
    step = pass.next()
  return step.value
}

function* replaceInterpolationsPass(
  input: string,
  replacer: (match: string, expr: string, offset: number) => string,
  braces: number,
  yieldAfterMs: number,
): ChunkedPass<string> {
  const opener = '{'.repeat(braces)
  if (!input.includes(opener))
    return input

  let chunks: string[] | null = null
  let emitCursor = 0
  let cursor = 0
  // Paused on elapsed work, not on a match count. A pause costs an event-loop
  // turn whose latency is whatever else is queued, so the number of them has to
  // be bounded by how long the sweep actually runs rather than by how many
  // interpolations it happens to contain. The clock is read every 64 matches so
  // a page with a handful never reads it at all.
  let sinceCheck = 0
  let lastPause = yieldAfterMs === Number.POSITIVE_INFINITY ? 0 : performance.now()

  for (;;) {
    const open = input.indexOf(opener, cursor)
    if (open === -1)
      break

    const close = findMustacheEnd(input, open, braces)
    if (close === -1)
      break

    const matchEnd = close + braces
    const match = input.slice(open, matchEnd)
    const replacement = replacer(match, input.slice(open + braces, close), open)
    if (replacement !== match) {
      if (chunks === null)
        chunks = []
      if (open > emitCursor)
        chunks.push(input.slice(emitCursor, open))
      if (replacement)
        chunks.push(replacement)
      emitCursor = matchEnd
    }
    cursor = matchEnd
    if (++sinceCheck >= 64) {
      sinceCheck = 0
      const now = performance.now()
      if (now - lastPause >= yieldAfterMs) {
        lastPause = now
        yield
      }
    }
  }

  if (chunks === null)
    return input
  if (emitCursor < input.length)
    chunks.push(input.slice(emitCursor))
  return chunks.join('')
}

function replaceInterpolationsSync(
  input: string,
  replacer: (match: string, expr: string, offset: number) => string,
  braces: number,
): string {
  const opener = braces === 2 ? '{{' : braces === 3 ? '{{{' : '{'.repeat(braces)
  if (!input.includes(opener))
    return input

  let chunks: string[] | null = null
  let emitCursor = 0
  let cursor = 0

  for (;;) {
    const open = input.indexOf(opener, cursor)
    if (open === -1)
      break

    const close = findMustacheEnd(input, open, braces)
    if (close === -1)
      break

    const matchEnd = close + braces
    const match = input.slice(open, matchEnd)
    const replacement = replacer(match, input.slice(open + braces, close), open)
    if (replacement !== match) {
      if (chunks === null)
        chunks = []
      if (open > emitCursor)
        chunks.push(input.slice(emitCursor, open))
      if (replacement)
        chunks.push(replacement)
      emitCursor = matchEnd
    }
    cursor = matchEnd
  }

  if (chunks === null)
    return input
  if (emitCursor < input.length)
    chunks.push(input.slice(emitCursor))
  return chunks.join('')
}

export function replaceInterpolations(
  input: string,
  replacer: (match: string, expr: string, offset: number) => string,
  braces: number = 2,
): string {
  return replaceInterpolationsSync(input, replacer, braces)
}

/**
 * A `{{` that is the TEXT of a JavaScript string inside a binding attribute,
 * not the start of a mustache: `:text="'{{' + name + '}}'"`.
 *
 * The span scanner reads strings, and the string here is `' + name + '`, so it
 * found a complete mustache, evaluated it and left `:text="' + name + '"`: the
 * braces the author wrote were gone and the binding no longer said what it said.
 * It happens only when the first character after the braces is the quote of an
 * enclosing string (an odd number of that quote precedes it in the value), which
 * no real mustache starts with, so `onDelete('{{ item.id }}')` still evaluates.
 */
function isBraceLiteralInBinding(source: string, offset: number, expr: string): boolean {
  const quote = expr[0]
  if (quote !== '\'' && quote !== '"' && quote !== '`')
    return false
  const context = classifyHtmlInterpolation(source, offset)
  if (!context || context.kind !== 'attribute' || context.quote === quote)
    return false
  if (!/^(?::|@|x-|v-)/.test(context.name))
    return false
  let count = 0
  for (let i = 0; i < context.valuePrefix.length; i++) {
    if (context.valuePrefix[i] === '\\')
      i++
    else if (context.valuePrefix[i] === quote)
      count++
  }
  return count % 2 === 1
}

const bunEscapeHtml: ((str: string) => string) | null
  = typeof Bun !== 'undefined' && typeof Bun.escapeHTML === 'function' ? Bun.escapeHTML : null

/**
 * HTML escape function to prevent XSS.
 * Uses native SIMD `Bun.escapeHTML` when available (falling back to the
 * single-pass char-code loop only when `'` is present so STX emits `&#39;`
 * rather than `&#x27;`), preserving byte-identical output with zero
 * allocations on clean strings.
 */
export function escapeHtml(unsafe: string): string {
  if (bunEscapeHtml !== null) {
    const escaped = bunEscapeHtml(unsafe)
    if (escaped === unsafe || !unsafe.includes('\''))
      return escaped
  }

  let out = ''
  let last = 0
  const len = unsafe.length

  for (let i = 0; i < len; i++) {
    let entity: string
    switch (unsafe.charCodeAt(i)) {
      case 38: // &
        entity = '&amp;'
        break
      case 60: // <
        entity = '&lt;'
        break
      case 62: // >
        entity = '&gt;'
        break
      case 34: // "
        entity = '&quot;'
        break
      case 39: // '
        entity = '&#39;'
        break
      default:
        continue
    }
    if (last !== i)
      out += unsafe.slice(last, i)
    out += entity
    last = i + 1
  }

  if (last === 0)
    return unsafe
  return last < len ? out + unsafe.slice(last) : out
}

/**
 * Escape a *value* for HTML output: the markup characters, and the template's
 * own syntax with them.
 *
 * **A value is data, never a template.** The pipeline runs more than one
 * expression pass over composed output - a loop body is processed per
 * iteration and the finished page again, a section is spliced into its layout,
 * an include into its parent - so whatever one pass emits, the next one reads.
 * Without neutralising the opening braces here, a value of `{{ secret }}` is
 * evaluated against the page's own scope on the second pass, and every field a
 * person can type into becomes server-side template injection: a repository
 * description, an issue title, a branch name.
 *
 * Reproduced in a real application before this existed: a description of
 * `probe {{ 6*7 }} here` rendered as `probe 42 here`, and one of
 * `{{ ownerHandle }}` printed the view's own local variable.
 *
 * **Only a brace that opens template syntax is encoded** - a run of `{`, or a
 * `{` before `!`. A lone brace is left exactly as it was, so a JSON value, a
 * CSS snippet, or prose about `{` renders byte for byte as it always did; this
 * is a security fix and it should not rewrite everybody's output as the price.
 *
 * Character references rather than sentinel tokens, so there is nothing to
 * restore afterwards and no code path that can leak a placeholder into a page.
 * The DOM is unaffected: a reader sees `{{ secret }}`, an attribute parses back
 * to `{`, and `JSON.parse` of a data attribute still works, because the browser
 * decodes references before anything reads them.
 */
export function escapeHtmlValue(unsafe: string): string {
  return neutralizeTemplateSyntax(escapeHtml(unsafe))
}

const UNQUOTED_ATTR_ESCAPE_RE = /[ \t\n\r\f=`]/g
const UNQUOTED_ATTR_ESCAPE_MAP: Record<string, string> = {
  ' ': '&#32;',
  '\t': '&#9;',
  '\n': '&#10;',
  '\r': '&#13;',
  '\f': '&#12;',
  '=': '&#61;',
  '`': '&#96;',
}

function escapeUnquotedAttributeValue(escaped: string): string {
  if (!UNQUOTED_ATTR_ESCAPE_RE.test(escaped))
    return escaped
  UNQUOTED_ATTR_ESCAPE_RE.lastIndex = 0
  return escaped.replace(UNQUOTED_ATTR_ESCAPE_RE, ch => UNQUOTED_ATTR_ESCAPE_MAP[ch])
}

function normalizedCss(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([\dA-Fa-f]{1,6})\s?/g, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/\\([^\r\n])/g, '$1')
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase()
}

function assertSafeCssInterpolation(value: string, attribute: string): void {
  const css = normalizedCss(value)
  if (/@import|expression\(|behavior:|-moz-binding|(?:image-set|cross-fade)\(/.test(css)) {
    throw new UnsafeInterpolationContextError(
      attribute,
      'network-capable or executable CSS is not allowed in an escaped interpolation',
    )
  }

  const urlRe = /url\(([^)]*)\)/g
  let match: RegExpExecArray | null
  while ((match = urlRe.exec(css)) !== null) {
    const url = match[1].replace(/^["']|["']$/g, '')
    const isLocal = (url.startsWith('/') && !url.startsWith('//'))
      || url.startsWith('./')
      || url.startsWith('../')
      || url.startsWith('#')
    const isRasterData = /^data:image\/(?:avif|bmp|gif|jpeg|jpg|png|webp);base64,[a-z\d+/=]+$/i.test(url)
    if (!isLocal && !isRasterData) {
      throw new UnsafeInterpolationContextError(
        attribute,
        'CSS URLs must be local paths or base64 raster images',
      )
    }
  }
}

/** Escape a value according to the HTML context it will occupy. */
export function escapeInterpolatedHtmlValue(
  source: string,
  offset: number,
  raw: string,
  attributeFragment: boolean = false,
  interpolationLength: number = 0,
): string {
  try {
    return escapeInContext(source, offset, raw, attributeFragment, interpolationLength)
  }
  catch (error) {
    if (error instanceof UnsafeInterpolationContextError)
      error.locate(source, offset)
    throw error
  }
}

export function escapeWithClassifiedContext(
  source: string,
  offset: number,
  raw: string,
  context: HtmlInterpolationContext,
  interpolationLength: number,
): string {
  let escaped = escapeHtmlValue(raw)

  if (!context)
    return escaped

  if (context.kind === 'tag-name') {
    if (!/^[A-Za-z][A-Za-z0-9:-]*$/.test(raw)) {
      throw new UnsafeInterpolationContextError(
        'tag name',
        'dynamic tag names may contain only letters, digits, colons, and hyphens',
      )
    }
    return raw
  }

  if (context.kind === 'tag') {
    const suffix = source.slice(offset + interpolationLength).trimStart()
    const booleanAttributes = raw.trim()
    if (!suffix.startsWith('=')
      && (booleanAttributes === '' || booleanAttributes.split(/\s+/).every(name => /^(?!on)[A-Za-z_:][\w:.-]*$/.test(name)))) {
      return booleanAttributes
    }
    throw new UnsafeInterpolationContextError(
      'tag structure',
      'only standalone boolean attributes may be interpolated into tag structure',
    )
  }

  const attribute = context.name.toLowerCase()
  if (/^on[a-z]/.test(attribute)) {
    throw new UnsafeInterpolationContextError(
      context.name,
      'native event-handler attributes execute JavaScript; use an @event binding instead',
    )
  }

  if (attribute === 'srcdoc') {
    // The outer document decodes entities before parsing the iframe document.
    // Encode twice so the inner parser still receives inert text.
    escaped = escapeHtmlValue(escaped)
  }

  if (attribute === 'style') {
    assertSafeCssInterpolation(raw, context.name)
  }

  if (context.quote === null)
    escaped = escapeUnquotedAttributeValue(escaped)

  const urlKind = context.embeds ? 'embedded' : urlAttributeKind(attribute)
  if (urlKind && context.valuePrefix.trim() === '' && isDangerousUrl(raw, urlKind))
    return UNSAFE_URL_PREFIX + escaped

  return escaped
}

function escapeInContext(
  source: string,
  offset: number,
  raw: string,
  attributeFragment: boolean,
  interpolationLength: number,
): string {
  if (!attributeFragment && !source.includes('<'))
    return escapeHtmlValue(raw)

  const context = classifyHtmlInterpolation(source, offset, attributeFragment)
  return escapeWithClassifiedContext(source, offset, raw, context, interpolationLength)
}

/** Serialize a resolved DOM value using the same policy as {{ value }}. */
export function escapeAttributeValue(name: string, value: string): string {
  const source = ` ${name}="`
  return escapeInterpolatedHtmlValue(source, source.length, value, true)
}

/**
 * A zero-width, non-breaking character, written as a reference.
 *
 * The character references alone stop the *server* reading a value as a
 * template, and they are not enough: the browser decodes them, so the DOM text
 * says `{{ 6*7 }}` again and the client runtime - which binds by scanning text
 * for mustaches - evaluates it in the visitor's browser. Server-side injection
 * becomes cross-site scripting, from the same stored value.
 *
 * A word joiner between the braces breaks the pattern for both sides while
 * changing nothing a reader sees: it has no width, no line-breaking behaviour,
 * and copies as an invisible character. The alternative is teaching the runtime
 * to bind only what the compiler recorded, which is the better shape and a much
 * larger change than a security fix should carry.
 */
/**
 * Check if a template uses signals (state, derived, effect) in its script blocks
 * or has reactive attributes (@if, @for) with function call expressions
 *
 * `filePath` lets a script that factors its signals into an imported module be
 * recognised too. Without it the scan is text-only, which is what every caller
 * did before and is still correct for a script that declares its own signals.
 */
export function usesSignalsInScript(template: string, filePath?: string): boolean {
  if (!template.includes('<') && !template.includes('='))
    return false
  // Check genuine script elements only without building a masked full-document
  // copy (#1945). Tag-like text inside comments, attributes, or style bodies is
  // not executable script.
  if (/<script\b/i.test(template)) {
    for (const script of scanHtmlScriptElements(template)) {
      if (/\bserver\b|\bsrc\s*=/.test(script.attrs) || script.bodyEnd <= script.bodyStart)
        continue
      const content = template.slice(script.bodyStart, script.bodyEnd)
      if (/\b(state|derived|effect|ref|reactive|computed|watch|watchEffect|useModel)\s*(?:<[^>]*>)?\s*\(/.test(content) || SIGNAL_COMPOSABLE_CALL.test(content)) {
        return true
      }
      // `const { signal } = makeProbe()` names no signal API, so the scan above
      // sees a static page and every binding on it silently goes inert. Follow
      // the import instead of guessing. stacksjs/stacks#2394.
      if (importsSignalDeclarations(content, filePath)) {
        return true
      }
    }
  }

  // Also check for reactive attributes with function calls like @if="loading()" or @for="item in items()"
  // These indicate the template is using signals even if script blocks were removed
  if (template.includes('@')) {
    if (/@(if|for|show)\s*=\s*["'][^"']*\(\s*\)/.test(template)) {
      return true
    }

    // Check for @for with function call in the collection expression: @for="item in items()"
    if (/@for\s*=\s*["'][^"']*\s+(?:in|of)\s+[^"']*\(\s*\)/.test(template)) {
      return true
    }
  }

  // The `:` and `x-` prefixed structural/binding directives are ALWAYS
  // client-side (there is no server-side `:for`/`x-for`), so their presence
  // means the template is reactive and any `{{ }}` over their scope/loop vars
  // must be preserved for the runtime. This matters when the detecting script
  // has already been stripped — e.g. inside a component body, where
  // renderComponentWithSlot removes `<script client>` before the body's
  // expressions are processed, leaving only a bare `x-for="it in items"`
  // (no `()` call, since `:for`/`x-for` take bare signal refs). Without this,
  // `{{ it.name }}` inside a component loop is evaluated server-side (loop var
  // undefined → empty) instead of preserved. See stacksjs/stx#1748.
  if ((template.includes(':') || template.includes('x-')) && /(?:^|[\s"'])(?::|x-)(?:for|if|else-if|else|show|text|html|model|bind)\b/.test(template)) {
    return true
  }

  return false
}

/**
 * Where each client-side loop in `html` is, and the names it binds.
 *
 * A `:for`/`x-for`/`@for="item in items"` loop runs in the browser, so inside
 * it `item` is the loop's variable, whatever the server context holds under
 * that name. The server context is not empty: bun-plugin-stx puts the request
 * into it as `host`, `query`, `cookies`, `ip`, `params` and `request`. A loop
 * over hosts written `:for="host in hosts()"` had `{{ host.key }}` evaluated on
 * the server as the request's Host header - a string, so `.key` was undefined
 * and the row rendered empty - and the client never saw the mustache.
 */
function hasClientLoopAttr(html: string): boolean {
  let idx = html.indexOf('for')
  while (idx !== -1) {
    if (idx > 0) {
      const c1 = html.charCodeAt(idx - 1)
      if (c1 === 58 || c1 === 64 || (c1 === 45 && idx > 1 && html.charCodeAt(idx - 2) === 120))
        return true
    }
    idx = html.indexOf('for', idx + 3)
  }
  return false
}

export function clientLoopScopes(html: string): Array<{ start: number, end: number, names: Set<string> }> {
  const scopes: Array<{ start: number, end: number, names: Set<string> }> = []
  if (!hasClientLoopAttr(html))
    return scopes
  const opener = /<([a-zA-Z][\w-]*)\b[^>]*?\s(?::for|x-for|@for)\s*=\s*(["'])([\s\S]*?)\2[^>]*>/g

  for (let match = opener.exec(html); match; match = opener.exec(html)) {
    const tag = match[1]!.toLowerCase()
    const names = new Set(loopBoundNames(match[3]!))
    if (names.size === 0)
      continue

    const openEnd = match.index + match[0].length
    if (match[0].endsWith('/>')) {
      scopes.push({ start: match.index, end: openEnd, names })
      continue
    }

    // The matching close tag, counting nested elements of the same name.
    const tags = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, 'gi')
    tags.lastIndex = openEnd
    let depth = 1
    let end = html.length
    for (let next = tags.exec(html); next; next = tags.exec(html)) {
      if (next[2] === '/')
        continue
      depth += next[1] === '/' ? -1 : 1
      if (depth === 0) {
        end = next.index + next[0].length
        break
      }
    }
    scopes.push({ start: match.index, end, names })
  }

  return scopes
}

// A dot before a name makes it a property, but the three of a spread (`{ ...theme() }`) do not.
const FREE_SCOPE_IDENT_RE = /(?<![#\w$]|(?<!\.\.)\.)([a-zA-Z_$][\w$]*)(?![\w$])/g

// Operator keywords are listed too. They read like identifiers to the scan
// below, and `new` in `{{ new Date().getFullYear() }}` was taken for a
// client-only variable, which shipped the raw mustache to the browser.
const CONTEXT_CHECK_JS_BUILTINS = new Set([
  'parseInt', 'parseFloat', 'String', 'Number', 'Boolean', 'Array', 'Object', 'JSON',
  'Math', 'Date', 'URL', 'URLSearchParams', 'Intl', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'true', 'false', 'null', 'undefined',
  'NaN', 'Infinity', 'isNaN', 'isFinite', 'window', 'document', 'console', 'new',
  'typeof', 'instanceof', 'in', 'void',
])

/** Whether `expr`, at `offset`, reads a variable of a client loop that encloses it. */
function readsEnclosingLoopVariable(
  scopes: Array<{ start: number, end: number, names: Set<string> }>,
  offset: number,
  expr: string,
): boolean {
  let searchable: string | null = null
  for (let i = 0; i < scopes.length; i++) {
    const scope = scopes[i]
    if (offset < scope.start || offset >= scope.end)
      continue
    if (searchable === null)
      searchable = stripCommentsAndLiterals(expr)
    FREE_SCOPE_IDENT_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = FREE_SCOPE_IDENT_RE.exec(searchable)) !== null) {
      if (scope.names.has(match[1]))
        return true
    }
  }
  return false
}

/**
 * Check if an expression references only identifiers that exist in the context
 * Returns true if ALL identifiers in the expression are in context or are JS built-ins
 */
export function expressionUsesOnlyContextVars(expr: string, context: Record<string, any>): boolean {
  // Extract all identifiers from the expression (words that aren't numbers or inside strings)
  // This is a simplified check - remove strings first, then find identifiers
  // Remove strings/template literals, handling nested ${} in backticks
  let exprWithoutStrings = expr
  if (exprWithoutStrings.includes('\''))
    exprWithoutStrings = exprWithoutStrings.replace(/'[^']*'/g, '') // Remove single-quoted strings
  if (exprWithoutStrings.includes('"'))
    exprWithoutStrings = exprWithoutStrings.replace(/"[^"]*"/g, '') // Remove double-quoted strings
  // Remove template literals with balanced ${} handling
  if (exprWithoutStrings.includes('`')) {
    let tplResult = ''
    let inTpl = false
    let tplDepth = 0
    for (let ti = 0; ti < exprWithoutStrings.length; ti++) {
      const ch = exprWithoutStrings[ti]
      if (!inTpl && ch === '`') { inTpl = true; tplDepth = 0; continue }
      if (inTpl) {
        if (ch === '`' && tplDepth === 0) { inTpl = false; continue }
        // Separator so adjacent interpolations `${a}${b}` (or ones split only by
        // literal text, which we drop) don't fuse into one bogus identifier `ab`.
        if (ch === '$' && exprWithoutStrings[ti + 1] === '{') { tplDepth++; ti++; tplResult += ' '; continue }
        if (ch === '}' && tplDepth > 0) { tplDepth--; continue }
        // Inside a `${ ... }` interpolation we're looking at an EXPRESSION, not string
        // text — keep it so its identifiers (e.g. a client-only signal `rating` in
        // `` `${rating}/5` ``) are still detected. Only the literal text between
        // interpolations (tplDepth === 0) is dropped.
        if (tplDepth > 0) { tplResult += ch; continue }
        continue
      }
      tplResult += ch
    }
    exprWithoutStrings = tplResult
  }

  // Find all identifiers (variable names at the start of property access chains)
  // A leading `$` is part of the identifier for framework context values such
  // as `$slots`. Word-boundary matching started at the `s` in `$slots`, then
  // looked for `slots` in context and misclassified the server-known value as
  // client state.
  const identifierRegex = /(?<![a-zA-Z0-9_$])([a-zA-Z_$][a-zA-Z0-9_$]*)/g
  let identifierMatch: RegExpExecArray | null

  while ((identifierMatch = identifierRegex.exec(exprWithoutStrings)) !== null) {
    const identifier = identifierMatch[1]
    // Check if this identifier is a property access (preceded by a dot)
    let prevIdx = identifierMatch.index - 1
    while (prevIdx >= 0 && exprWithoutStrings.charCodeAt(prevIdx) <= 32) prevIdx--
    // A spread reads the name after it: `...theme()` in a `:style` was taken for `.theme`, and the style
    // was worked out at build time, without the client value it spreads.
    const isPropAccess = prevIdx >= 0 && isMemberDot(exprWithoutStrings, prevIdx)

    // An object literal key reads nothing: in `t('k', { name: item.name })`
    // the reads are `t` and `item`. A key follows `{` or `,` and precedes a
    // single `:`, which a ternary branch (`a ? b : c`, after `?`) never does.
    // Counted as a read, `name` kept the whole mustache for the browser, and
    // in a static attribute it shipped as literal `{{ ... }}` text.
    // `readsAnyName` in loop-binding.ts skips keys by the same rule.
    const before = prevIdx >= 0 ? exprWithoutStrings.charCodeAt(prevIdx) : -1
    let nextIdx = identifierMatch.index + identifier.length
    while (nextIdx < exprWithoutStrings.length && exprWithoutStrings.charCodeAt(nextIdx) <= 32) nextIdx++
    const isObjectKey = (before === 123 /* { */ || before === 44 /* , */)
      && exprWithoutStrings.charCodeAt(nextIdx) === 58 /* : */
      && exprWithoutStrings.charCodeAt(nextIdx + 1) !== 58

    // Only check top-level identifiers (not property accesses like .foo)
    if (!isPropAccess && !isObjectKey) {
      // If this identifier is not a JS built-in and not in context, it's a runtime variable
      if (!CONTEXT_CHECK_JS_BUILTINS.has(identifier) && !(identifier in context)) {
        return false
      }
    }
  }

  return true
}

/**
 * Interpolate server-side `{{ expr }}` / `{!! expr !!}` expressions inside a
 * `<script>` body, using the same evaluator as the main template.
 *
 * This makes server data available to client scripts without manual data-island
 * plumbing — write `const PRICE = {{ car.price }}` and get `const PRICE = 42`.
 *
 * JavaScript-aware rules (different from HTML `{{ }}`):
 *   - `{{ expr }}` → `JSON.stringify(value)`. Strings become valid JS string
 *     literals, numbers/booleans pass through, objects/arrays become JSON
 *     literals. Safe to drop into any JS expression position.
 *   - `{!! expr !!}` → raw `String(value)`. Use when you want the value spliced
 *     verbatim (e.g. you've already serialized it yourself).
 *   - Expressions that fail to evaluate (reference a client-only signal, a
 *     loop variable, or anything not in context) are left **untouched** so the
 *     client runtime can process them later. This mirrors the "preserve for
 *     client" semantics of the main expression processor when signals are in use.
 *
 * Only the content strictly between `<script>` and `</script>` is touched —
 * attributes and surrounding HTML are left alone.
 */
/**
 * Whether `expr` reads a binding the page's `<script server>` block declares.
 *
 * The compiler passes the declared names in on the context. Absent — every
 * caller except the production build — this is false and nothing changes.
 *
 * Comments and string literals are blanked first, so a name mentioned inside
 * `{{ 'the range of it' }}` is not a reference to `range`.
 */
/**
 * Whether `expr` calls a function the render context holds.
 *
 * A native screen is compiled once, for every phone, with no request behind
 * it: a server helper such as a layout's request-language `t` answers for the
 * machine running the build, and its English would be frozen into the screen.
 * The device's runtime has its own helpers, so natively such a call is left
 * for it, as the web leaves a client signal for the browser.
 */
function callsContextFunction(expr: string, context: Record<string, any>): boolean {
  const searchable = stripCommentsAndLiterals(expr)
  for (const match of searchable.matchAll(/(?<![\w$]|(?<!\.\.)\.)([A-Z_$][\w$]*)\s*\(/gi)) {
    if (typeof context[match[1]] === 'function')
      return true
  }
  return false
}

function expressionReadsServerBinding(expr: string, context: Record<string, any>): boolean {
  const declared = context.__stx_serverDeclared as Set<string> | undefined
  if (!declared || declared.size === 0)
    return false

  const searchable = stripCommentsAndLiterals(expr)
  // A free identifier, not a property access: `car.range` does not read the
  // server's `range`.
  FREE_SCOPE_IDENT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FREE_SCOPE_IDENT_RE.exec(searchable)) !== null) {
    if (declared.has(match[1]))
      return true
  }

  return false
}

/**
 * Expressions already reported, so a component in a loop says so once.
 */
const reportedUnresolvedScriptExpressions = new Set<string>()

/**
 * Whether an unresolved expression in a SCRIPT body was meant as a server
 * value, and so must not be left as a mustache.
 *
 * Leaving `{{ }}` in place is right for HTML - the client runtime may bind it
 * later - and is the only possible wrong answer inside JavaScript, where
 * nothing ever re-reads a mustache. `const stepNumber = {{ stepNumber }};` is
 * a SyntaxError that takes the whole scoped IIFE down with it, so every
 * handler it declared is never registered and the component is dead on the
 * page, silently (stacksjs/stx#1989).
 *
 * But a script body can legitimately CONTAIN something mustache-shaped: a
 * regex that matches stx's own markers, `/\{\{\s*|\s*\}\}/g`, is in this
 * codebase. Rewriting that would break a working script to fix a broken one.
 *
 * So the test is what the author wrote, not what it evaluated to: an
 * identifier or a property path is a server value that came back missing;
 * anything else is left exactly as it was.
 */
function looksLikeServerValue(expression: string): boolean {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(expression.trim())
}

/**
 * A `{{` that is the text of a string literal in script code, not a mustache:
 * `const chip = name => '{{' + name + '}}'`.
 *
 * The scan read the string `' + name + '` as the expression, evaluated it and
 * wrote its JSON, so the script shipped `'" + name + "'` and the braces the
 * author wrote were gone. Same test as in a binding attribute: the first
 * character after the braces is the quote of an enclosing string, with an odd
 * number of that quote earlier on the line.
 */
function isBraceLiteralInCode(source: string, offset: number, expr: string): boolean {
  const quote = expr[0]
  if (quote !== '\'' && quote !== '"' && quote !== '`')
    return false
  let count = 0
  for (let i = source.lastIndexOf('\n', offset - 1) + 1; i < offset; i++) {
    if (source[i] === '\\')
      i++
    else if (source[i] === quote)
      count++
  }
  return count % 2 === 1
}

/**
 * The string literal a script's `{{` at `offset` is written inside: `'`, `"`
 * or a backtick, or `null` when it is in code.
 *
 * `getElementById('{{ id }}')` wants the id's text inside the quotes the
 * author wrote; `const id = {{ id }}` wants a JavaScript literal. Filling both
 * with the literal put a quoted value inside quotes: `getElementById('"x"')`
 * looked up an element that does not exist, and once the script had been
 * transpiled (which may rewrite `'` as `"`) it was `getElementById(""x"")`, a
 * SyntaxError that took the whole script down.
 *
 * Reads the body from its start: comments, the three kinds of string, `${}`
 * inside a template literal (code again, to its matching brace), and other
 * mustaches, which are skipped whole so the quotes inside one are not read as
 * the script's. A `/` after an operator or an opening bracket starts a regular
 * expression literal, whose quotes are not strings either.
 */
export function scriptStringContextAt(source: string, offset: number): ScriptQuote | null {
  return scriptStringContexts(source)(offset)
}

type ScriptQuote = '\'' | '"' | '`'

/**
 * {@link scriptStringContextAt} for many offsets of one source, in increasing
 * order (the mustaches of a script, as the interpolator meets them): the scan
 * resumes where the last one stopped, so a script is read once however many
 * mustaches it holds. An offset before the last starts over.
 */
export function scriptStringContexts(source: string): (offset: number) => ScriptQuote | null {
  type State = 'code' | 'line' | 'block' | 'regex' | ScriptQuote
  let state: State = 'code'
  // One entry per open `${` in a template literal: the depth of plain braces inside it.
  let templates: number[] = []
  let lastSignificant = ''
  let i = 0

  const reset = (): void => {
    state = 'code'
    templates = []
    lastSignificant = ''
    i = 0
  }

  /** Past a mustache at `i`, wherever it stands; false when it does not close before `offset`. */
  const skipMustache = (offset: number): boolean => {
    const end = source.indexOf('}}', i + 2)
    if (end === -1 || end + 2 > offset)
      return false
    i = end + 2
    return true
  }

  return (offset: number) => {
    if (offset < i)
      reset()
    while (i < offset) {
      const c = source[i]!
      const next = source[i + 1]
      if (c === '{' && next === '{' && state !== 'line' && state !== 'block' && state !== 'regex') {
        if (!skipMustache(offset))
          break
        if (state === 'code')
          lastSignificant = 'x'
        continue
      }
      switch (state) {
        case 'line':
          if (c === '\n')
            state = 'code'
          break
        case 'block':
          if (c === '*' && next === '/') {
            state = 'code'
            i++
          }
          break
        case 'regex':
          if (c === '\\') {
            i++
          }
          else if (c === '[') {
            // A class may hold an unescaped `/`.
            while (i + 1 < offset && source[i + 1] !== ']') {
              i++
              if (source[i] === '\\')
                i++
            }
          }
          else if (c === '/' || c === '\n') {
            state = 'code'
            lastSignificant = 'x'
          }
          break
        case '\'':
        case '"':
          if (c === '\\') {
            i++
          }
          else if (c === state || c === '\n') {
            state = 'code'
            lastSignificant = 'x'
          }
          break
        case '`':
          if (c === '\\') {
            i++
          }
          else if (c === '`') {
            state = 'code'
            lastSignificant = 'x'
          }
          else if (c === '$' && next === '{') {
            templates.push(0)
            state = 'code'
            lastSignificant = '{'
            i++
          }
          break
        case 'code':
          if (c === '/' && next === '/') {
            state = 'line'
            i++
          }
          else if (c === '/' && next === '*') {
            state = 'block'
            i++
          }
          else if (c === '/') {
            if (lastSignificant === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSignificant))
              state = 'regex'
            else
              lastSignificant = c
          }
          else if (c === '\'' || c === '"' || c === '`') {
            state = c
          }
          else if (templates.length > 0 && c === '}' && templates[templates.length - 1] === 0) {
            templates.pop()
            state = '`'
          }
          else {
            if (templates.length > 0 && c === '{')
              templates[templates.length - 1]!++
            else if (templates.length > 0 && c === '}')
              templates[templates.length - 1]!--
            if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r')
              lastSignificant = c
          }
          break
      }
      i++
    }
    return state === '\'' || state === '"' || state === '`' ? state : null
  }
}

/** A value as text: a string itself, null nothing, an object or array its JSON (as the literal form gave it), anything else its `String()`. */
function scriptStringText(value: unknown): string {
  if (typeof value === 'string')
    return value
  if (value === null)
    return ''
  if (typeof value === 'object')
    return JSON.stringify(value) ?? String(value)
  return String(value)
}

/**
 * A value as the TEXT of a JavaScript string delimited by `quote`, safe
 * inside a `<script>` element: what `{{ }}` writes between quotes the author
 * wrote (scriptStringText).
 */
export function scriptStringContent(value: unknown, quote: ScriptQuote): string {
  const text = scriptStringText(value)
  let out = ''
  let last = 0
  const len = text.length
  const quoteCode = quote.charCodeAt(0)
  const isTemplate = quote === '`'

  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i)
    let replacement: string | null = null
    if (code === 92) // \
      replacement = '\\\\'
    else if (code === quoteCode)
      replacement = `\\${quote}`
    else if (code === 10) // \n
      replacement = '\\n'
    else if (code === 13) // \r
      replacement = '\\r'
    else if (code === 0x2028)
      replacement = '\\u2028'
    else if (code === 0x2029)
      replacement = '\\u2029'
    else if (isTemplate && code === 36 && text.charCodeAt(i + 1) === 123) // ${
      replacement = '\\$'
    else if (code === 60) // <
      replacement = '\\u003c'
    else if (code === 64) // @
      replacement = '\\u0040'
    else if (code === 123 && (text.charCodeAt(i + 1) === 123 || text.charCodeAt(i + 1) === 33 || text.charCodeAt(i - 1) === 123))
      replacement = '\\u007b'
    else if (code < 32)
      replacement = `\\u${code.toString(16).padStart(4, '0')}`

    if (replacement !== null) {
      if (last !== i)
        out += text.slice(last, i)
      out += replacement
      last = i + 1
    }
  }
  if (last === 0)
    return text
  return last < len ? out + text.slice(last) : out
}

/**
 * Emit `undefined` for a server value that was not there, and say so.
 *
 * `undefined` rather than `null` or `''` because it is what actually happened:
 * the server had no value. It parses, so the rest of the script still runs,
 * and a reader debugging `const n = undefined;` is looking at the right line.
 */
function unresolvedServerValue(expression: string, filePath: string | undefined): string {
  const key = `${filePath ?? '<unknown>'}\u0000${expression}`
  if (process.env.STX_DEBUG || !reportedUnresolvedScriptExpressions.has(key)) {
    reportedUnresolvedScriptExpressions.add(key)
    console.warn(
      `[stx] {{ ${expression} }} in a <script> in ${filePath ?? '<unknown>'} has no server value, `
      + `so it was emitted as undefined. A mustache left in JavaScript is a SyntaxError `
      + `that takes the whole script down, so give the value a default in <script server>.`,
    )
  }
  return 'undefined'
}

/**
 * A value as a JavaScript literal that is safe inside a `<script>` element.
 *
 * `<` is escaped so a value holding markup cannot close the surrounding script
 * or contain a tag a downstream scanner would take for a boundary
 * (generateServerDataBridge does the same, #1792). JSON holds `@` only inside
 * strings, and escaping it and template-open braces keeps later directive
 * passes off the value. `undefined` when the value has no JSON form.
 */
export function scriptValueLiteral(value: unknown): string | undefined {
  const json = JSON.stringify(value)
  if (json === undefined)
    return undefined
  let result = json
  if (result.includes('<'))
    result = result.replace(/</g, '\\u003c')
  if (result.includes('@'))
    result = result.replace(/@/g, '\\u0040')
  if (result.includes('{')) {
    if (result.includes('{{'))
      result = result.replace(/\{{2,}/g, braces => '\\u007b'.repeat(braces.length))
    if (result.includes('{!'))
      result = result.replace(/\{(?=!)/g, '\\u007b')
  }
  return result
}

/**
 * Interpolate `{{ }}` and `{!! !!}` in a script body against server context.
 *
 * With `lifted`, a `{{ expr }}` that has a value is not written into the
 * code: the value goes into `lifted` and the code reads `__stxValues[i]`.
 * A component's script is then the same text for every instance, so its
 * instances share one factory however their props differ, and each call
 * passes its own values (#2219). `{!! !!}` is code, not a value, and stays
 * written in.
 */
export function interpolateScriptExpressions(
  scriptBody: string,
  context: Record<string, any>,
  filePath?: string,
  lifted?: unknown[],
  /** Called when a value became part of the code itself, so the result is no longer only what was authored. */
  onWritten?: () => void,
): string {
  let output = scriptBody

  // {!! raw !!} — unescaped raw value (stringified)
  output = output.replace(/\{!!([\s\S]*?)!!\}/g, (match, expr) => {
    try {
      const value = evaluateExpression(expr, context)
      if (value === undefined)
        return looksLikeServerValue(expr) ? unresolvedServerValue(expr.trim(), filePath) : match
      onWritten?.()
      return value === null ? '' : String(value)
    }
    catch {
      return match
    }
  })

  // {{ expr }} — safe JSON-stringified value (JS-aware, unlike HTML escaping)
  const stringContextAt = scriptStringContexts(output)
  output = replaceInterpolations(output, (match, expr, offset) => {
    const trimmed = expr.trim()
    // Braces the author wrote inside a string literal: `'{{' + name + '}}'`.
    if (isBraceLiteralInCode(output, offset, expr)) return match
    // Preserve build-time placeholders (e.g. __TITLE__) — they're resolved later
    if (/^__[A-Z_]+__$/.test(trimmed)) return match
    try {
      const value = evaluateExpression(expr, context)
      if (value === undefined)
        return looksLikeServerValue(trimmed) ? unresolvedServerValue(trimmed, filePath) : match
      // Between quotes the author wrote, the value is the string's text, not
      // a literal (scriptStringContextAt). In a template literal a lifted
      // value is read through `${}`, so instances still share the script; in
      // a quoted string it is written in, which no other form allows everywhere
      // a string may stand (an import specifier, an object key).
      const quote = stringContextAt(offset)
      if (quote) {
        if (lifted && quote === '`') {
          lifted.push(scriptStringText(value))
          return `\${${LIFTED_SCRIPT_VALUES}[${lifted.length - 1}]}`
        }
        onWritten?.()
        return scriptStringContent(value, quote)
      }
      // Escaped for a <script> (scriptValueLiteral). A value with no JSON
      // form keeps its mustache, as it always has.
      const literal = scriptValueLiteral(value)
      if (literal === undefined)
        return match
      if (lifted) {
        lifted.push(value)
        return `${LIFTED_SCRIPT_VALUES}[${lifted.length - 1}]`
      }
      onWritten?.()
      return literal
    }
    catch {
      return match
    }
  })

  return output
}

/**
 * Interpolate expressions in a `<script>` tag's ATTRIBUTES.
 *
 * Attributes are HTML, not JavaScript, so they get HTML rules rather than the
 * JSON-stringifying rules {@link interpolateScriptExpressions} applies to a
 * body: `data-id="{{ id }}"` must become `data-id="7"`, never `data-id=""7""`.
 *
 * This is the only channel a module island has for server data. A module
 * script is emitted verbatim — no IIFE, no server-data bridge — so
 * `<script type="module" data-session="{{ id }}">` was the documented way to
 * pass a value in, and it shipped the literal text `{{ id }}` to the browser.
 * The failure is silent: the markup looks right, and only the code reading
 * `dataset.session` sees a mustache.
 *
 * Unresolvable expressions are left untouched, matching the "preserve for the
 * client" semantics used everywhere else.
 */
export function interpolateScriptAttributes(
  attrs: string,
  context: Record<string, any>,
): string {
  if (!attrs.includes('{'))
    return attrs

  let output = attrs

  // {!! raw !!} — spliced verbatim, for a value already escaped by the caller.
  output = output.replace(/\{!!([\s\S]*?)!!\}/g, (match, expr) => {
    try {
      const value = evaluateExpression(expr, context)
      if (value === undefined) return match
      return value === null ? '' : String(value)
    }
    catch {
      return match
    }
  })

  // {{ expr }} — HTML-escaped, including both quote characters, because the
  // value lands inside an attribute whose delimiter we do not control.
  output = replaceInterpolations(output, (match, expr, offset) => {
    const trimmed = expr.trim()
    // Build-time placeholders (__TITLE__) are resolved by a later pass.
    if (/^__[A-Z_]+__$/.test(trimmed)) return match
    try {
      const value = evaluateExpression(expr, context)
      if (value === undefined) return match
      if (value === null) return ''
      const raw = String(value)
      return escapeInterpolatedHtmlValue(output, offset, raw, true, match.length)
    }
    catch (error) {
      if (error instanceof UnsafeInterpolationContextError)
        throw error
      return match
    }
  })

  return output
}

/**
 * Options for {@link interpolateScriptsInTemplate}.
 */
export interface InterpolateScriptsOptions {
  /**
   * Skip `<script server>` tags. Useful when the template still contains
   * unstripped server scripts (e.g. inside `processDirectives`) whose bodies
   * are executed rather than embedded — running `{{ }}` substitution on
   * them would produce invalid JS. Default: `false`.
   */
  skipServer?: boolean
}

/**
 * Interpolate server expressions inside every `<script>` tag in a template,
 * skipping any script that opts out via `data-raw`, `type="application/json"`,
 * or a `src=` attribute (external scripts don't have inline content to template).
 *
 * Each matched script has its body passed through {@link interpolateScriptExpressions}
 * and its attributes through {@link interpolateScriptAttributes}. Tag structure
 * is otherwise untouched.
 */
export function interpolateScriptsInTemplate(
  template: string,
  context: Record<string, any>,
  options: InterpolateScriptsOptions = {},
): string {
  if (!template.includes('{{') && !template.includes('{!!'))
    return template

  const scripts = scanHtmlScriptElements(template)
  if (scripts.length === 0)
    return template

  let chunks: string[] | null = null
  let cursor = 0
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i]!
    // Scripts with neither `{{...}}` nor `{!!...!!}` cannot change in either
    // attributes or body; skip slicing and stashing the surrounding document (#1945).
    if (!hasTemplateExpressionInRange(template, script.start, script.end))
      continue

    const attrs = script.attrs
    // `data-raw` opts the whole tag out; a server script's body is executed
    // rather than emitted, so templating either would be wrong.
    if (/\bdata-raw\b/.test(attrs)) continue
    if (options.skipServer && /\bserver\b/.test(attrs)) continue

    // Attributes are interpolated even when the body is not. `src="{{ url }}"`
    // and `data-session="{{ id }}"` are the point of the attribute channel, and
    // an external or JSON script has attributes worth templating even though
    // its body is not code we own.
    const nextAttrs = interpolateScriptAttributes(attrs, context)
    const body = template.slice(script.bodyStart, script.bodyEnd)
    const skipBody = /\bsrc\s*=/.test(attrs) || /\btype\s*=\s*["']application\/json["']/.test(attrs)
    const nextBody = skipBody ? body : interpolateScriptExpressions(body, context)
    if (nextAttrs === attrs && nextBody === body && template.slice(script.start, script.start + 7) === '<script')
      continue

    if (chunks === null) chunks = []
    chunks.push(template.slice(cursor, script.start), `<script${nextAttrs}>`, nextBody, template.slice(script.bodyEnd, script.end))
    cursor = script.end
  }

  if (chunks === null)
    return template
  chunks.push(template.slice(cursor))
  return chunks.join('')
}

/**
 * Process template expressions including variables, filters, and operations
 */
function hasTemplateExpressionInRange(html: string, start: number, end: number): boolean {
  const mustache = html.indexOf('{{', start)
  if (mustache !== -1 && mustache < end) {
    const close = html.indexOf('}}', mustache + 2)
    if (close !== -1 && close < end)
      return true
  }
  const raw = html.indexOf('{!!', start)
  if (raw !== -1 && raw < end) {
    const close = html.indexOf('!!}', raw + 3)
    if (close !== -1 && close < end)
      return true
  }
  return false
}

/**
 * Monotonic forward cursor for testing whether a literal token appears within
 * sorted `[start, end)` ranges of `html` in O(html.length) total time rather
 * than O(ranges * html.length) when a token is absent (#1945).
 */
class MonotonicTokenCursor {
  // -2 = uninitialized; defers the first indexOf scan until inRange() is called
  // so cursors unused by style-only blocks or short-circuited scripts do zero work (#1945).
  private next = -2

  constructor(private readonly html: string, private readonly needle: string) {}

  inRange(start: number, end: number): boolean {
    if (this.next === -1)
      return false
    if (this.next === -2 || this.next < start) {
      this.next = this.html.indexOf(this.needle, start)
      if (this.next === -1)
        return false
    }
    return this.next + this.needle.length <= end
  }
}

/**
 * Single-pass monotonic forward cursor matching `:for`, `@for`, or `x-for`
 * within sorted `[start, end)` ranges via one `indexOf('for')` sweep instead
 * of three full-document scans (#1945).
 */
class MonotonicClientForCursor {
  private next = -2

  constructor(private readonly html: string) {}

  inRange(start: number, end: number): boolean {
    if (this.next === -1)
      return false
    if (this.next === -2 || this.next < start) {
      let idx = this.html.indexOf('for', start + 1)
      while (idx !== -1) {
        const c1 = this.html.charCodeAt(idx - 1)
        if (c1 === 58 || c1 === 64) {
          this.next = idx - 1
          break
        }
        if (c1 === 45 && idx - 2 >= start && this.html.charCodeAt(idx - 2) === 120) {
          this.next = idx - 2
          break
        }
        idx = this.html.indexOf('for', idx + 3)
      }
      if (idx === -1) {
        this.next = -1
        return false
      }
    }
    const tokenLen = this.html.charCodeAt(this.next) === 120 ? 5 : 4
    return this.next + tokenLen <= end
  }
}

function findScriptTagOpenClose(html: string, start: number, end: number): number {
  let quote = 0
  for (let i = start + 7; i < end; i++) {
    const ch = html.charCodeAt(i)
    if (quote !== 0) {
      if (ch === quote)
        quote = 0
      continue
    }
    if (ch === 34 || ch === 39)
      quote = ch
    else if (ch === 62)
      return i
  }
  return -1
}

const EXPRESSION_JS_BUILTINS = new Set([
  'parseInt', 'parseFloat', 'String', 'Number', 'Boolean', 'Array', 'Object',
  'JSON', 'Math', 'Date', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'true', 'false', 'null', 'undefined',
])
const DIRECT_FUNCTION_CALL_RE = /^([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/
const PLACEHOLDER_EXPR_RE = /^__[A-Z_]+__$/

/**
 * The expression pass, as a chunked pass. `yieldAfterMs` is how long the hot
 * sweep may run uninterrupted before it is allowed to pause; the synchronous
 * entry point passes Infinity, so it never does.
 */
function* processExpressionsPass(template: string, context: Record<string, any>, filePath: string, yieldAfterMs: number): ChunkedPass<string> {
  // Fast exit: no `{{`, `{{{`, or `{!!` tokens means nothing in this pass can
  // match or mutate the output (#1945).
  if (!template.includes('{{') && !template.includes('{!!'))
    return template

  let output = template

  // Protect `<script>` and expression-free `<style>` blocks that actually
  // contain expression/loop-sensitive tokens, while collecting client script
  // bodies in the same single pass (#1945). Blocks without `{{`, `}}`, `{!!`,
  // `!!}`, or `:for`/`x-for`/`@for` cannot participate in expression matching
  // and `interpolation-context` skips them natively, so leaving them unmasked
  // avoids slicing hundreds of kilobytes of component CSS/JS and restoring them.
  const protectedBlocks: string[] = []
  const clientBodies: string[] = []
  const maskProtected = (src: string): string => {
    if ((!src.includes('<s') && !src.includes('<S')) || !/<(?:script|style)\b/i.test(src))
      return src
    const base = protectedBlocks.length
    const openMustache = new MonotonicTokenCursor(src, '{{')
    const closeMustache = new MonotonicTokenCursor(src, '}}')
    const openRaw = new MonotonicTokenCursor(src, '{!!')
    const closeRaw = new MonotonicTokenCursor(src, '!!}')
    const clientFor = new MonotonicClientForCursor(src)
    const constKw = new MonotonicTokenCursor(src, 'const')
    const letKw = new MonotonicTokenCursor(src, 'let')
    const varKw = new MonotonicTokenCursor(src, 'var')

    const hasSensitiveToken = (start: number, end: number): boolean =>
      openMustache.inRange(start, end)
      || closeMustache.inRange(start, end)
      || openRaw.inRange(start, end)
      || closeRaw.inRange(start, end)
      || clientFor.inRange(start, end)

    const selectiveMatcher: TokenMatcher = (html, i) => {
      if ((html.charCodeAt(i + 1) | 0x20) !== 0x73)
        return -1
      const second = html.charCodeAt(i + 2) | 0x20
      if (second === 0x63) {
        const end = matchScriptElement(html, i)
        if (end === -1)
          return -1
        const openClose = findScriptTagOpenClose(html, i, end)
        if (openClose !== -1) {
          const attrs = html.slice(i + 7, openClose)
          if (!/\bserver\b|\bsrc\s*=/.test(attrs)) {
            const closeStart = html.lastIndexOf('</', end)
            const bodyStart = openClose + 1
            if (closeStart > bodyStart && (
              constKw.inRange(bodyStart, closeStart)
              || letKw.inRange(bodyStart, closeStart)
              || varKw.inRange(bodyStart, closeStart)
            )) {
              clientBodies.push(html.slice(bodyStart, closeStart))
            }
          }
        }
        return hasSensitiveToken(i, end) ? end : -1
      }
      if (second === 0x74) {
        const end = matchStyleElement(html, i)
        if (end === -1)
          return -1
        const hasOpenM = openMustache.inRange(i, end)
        const hasCloseM = hasOpenM ? closeMustache.inRange(i, end) : false
        if (hasOpenM && hasCloseM) {
          if (hasTemplateExpressionInRange(html, i, end))
            return -1
          return end
        }
        const hasOpenR = openRaw.inRange(i, end)
        const hasCloseR = hasOpenR ? closeRaw.inRange(i, end) : false
        if (hasOpenR && hasCloseR) {
          if (hasTemplateExpressionInRange(html, i, end))
            return -1
          return end
        }
        if (hasOpenM || hasOpenR || closeMustache.inRange(i, end) || closeRaw.inRange(i, end) || clientFor.inRange(i, end))
          return end
        return -1
      }
      return -1
    }
    const { output: out, tokens } = maskAtElementPosition(src, selectiveMatcher, (_t, idx) => `<!--__STX_EXPR_BLK_${base + idx}__-->`)
    for (let i = 0; i < tokens.length; i++)
      protectedBlocks.push(tokens[i])
    return out
  }

  output = maskProtected(output)
  const maskedBeforeEval = output

  // Check if this template uses signals - if so, we need to preserve expressions
  // that reference runtime variables (like loop variables or signal calls).
  // `__stx_signals_gate` is THE gate (#1800): computed once per render unit on
  // that unit's ORIGINAL source — before any script stripping or slot
  // substitution — and stamped on the context, so it reaches every nested
  // expression pass through the normal `{ ...context }` spread.
  //
  // Transport was the actual defect. Three per-caller overrides used to sit
  // here, split across two mechanisms: a per-call option, which does NOT survive
  // into the per-iteration contexts loops.ts builds, and context keys, which do.
  // All three are now retired — each case they carried has a regression test
  // naming it (the #1758 partial, caller-authored slot content, and the
  // bundler's name list).
  //
  // NOTE: retiring the client-signal-names GATE TERM is not the same as
  // emptying `clientSignalNames` below. That Set drives `firstVarIsClientSignal`
  // and its early returns, which is what keeps `{{ title() }}` alive when a
  // static prop shadows the signal. The Set stays.
  const hasSignals = context?.__stx_signals_gate === true
    || usesSignalsInScript(template)
  const ctxSignalNames = Array.isArray(context?.__stx_client_signal_names) ? context.__stx_client_signal_names : null
  const bodySignalNames = clientBodies.length > 0 ? componentClientSignalNames(clientBodies) : null
  const clientSignalNames = (ctxSignalNames?.length || bodySignalNames?.length)
    ? new Set<string>([...(ctxSignalNames ?? []), ...(bodySignalNames ?? [])])
    : null
  const preservedList = Array.isArray(context?.__stx_preserved_client_expressions)
    ? context.__stx_preserved_client_expressions
    : null
  const preservedClientExpressions = preservedList?.length ? new Set<string>(preservedList) : null

  // If all template expressions lived inside masked <script> blocks, nothing
  // remains to evaluate — return the original template without a restore pass.
  const hasTriple = output.includes('{{{')
  const hasRaw = output.includes('{!!')
  const hasDouble = output.includes('{{')
  if (!hasTriple && !hasRaw && !hasDouble)
    return template

  // Replace triple curly braces with unescaped expressions {{{ expr }}} - similar to {!! expr !!}
  if (hasTriple) {
    output = replaceInterpolations(output, (match, expr, offset) => {
      if (clientSignalNames && readsAnyName(expr, clientSignalNames))
        return match
      try {
        const value = evaluateExpression(expr, context, false, r => warnRejectedExpression(r, match, filePath, template))
        // Return raw content without escaping
        return value !== undefined && value !== null ? String(value) : ''
      }
      catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error)
        return createDetailedErrorMessage(
          'Expression',
          `Error evaluating: {{{ ${expr.trim()}}}}: ${msg}`,
          filePath,
          template,
          offset,
          match,
        )
      }
    }, 3)
  }

  // Replace {!! expr !!} with unescaped expressions
  if (hasRaw) {
    output = output.replace(/\{!!([\s\S]*?)!!\}/g, (match, expr, offset) => {
      if (clientSignalNames && readsAnyName(expr, clientSignalNames))
        return match
      try {
        // Compile mode turns an undefined value into a request-time placeholder,
        // but the rejection is a property of the text, so the request will
        // reject it too. Warn either way.
        const value = evaluateExpression(expr, context, false, r => warnRejectedExpression(r, match, filePath, template))
        // In compile mode: undefined raw expressions become placeholders
        if (value === undefined && context.__stx_buildMode === 'compile') {
          return createPlaceholder('raw', expr.trim())
        }
        // Return raw content without escaping
        return value !== undefined && value !== null ? String(value) : ''
      }
      catch (error: unknown) {
        // In compile mode: failed expressions become placeholders
        if (context.__stx_buildMode === 'compile') {
          return createPlaceholder('raw', expr.trim())
        }
        const msg = error instanceof Error ? error.message : String(error)
        return createDetailedErrorMessage(
          'Expression',
          `Error evaluating: {!! ${expr.trim()} !!}: ${msg}`,
          filePath,
          template,
          offset,
          match,
        )
      }
    })
  }

  // After {{{ }}} / {!! !!} replacement, newly injected content may contain
  // <script> or <style> blocks (e.g. {!! content !!} injects the signals
  // runtime, whose regex patterns like /^{{\s*|\s*}}$/g look like template
  // expressions). Only re-scan when raw substitution actually changed output.
  if (output !== maskedBeforeEval) {
    output = maskProtected(output)
  }

  // Replace {{ expr }} with escaped expressions
  if (output.includes('{{')) {
    const hasTags = output.includes('<')
    const loopScopes = hasSignals && hasTags ? clientLoopScopes(output) : []
    const rawSlotScopes = hasTags ? collectSlotScopes(output) : []
    const slotScopes = rawSlotScopes.length > 0
      ? rawSlotScopes.map(scope => ({
          ...scope,
          names: new Set(loopBoundNames(`${scope.binding} in __slot`)),
        }))
      : []
    // The variables of a client loop this markup was cut out of (a component's
    // slot, rendered away from the `:for` on its tag). They shadow the server's
    // names exactly as a loop found in `output` does.
    const inheritedNames = inheritedClientLoopNames(context)
    const enclosingLoopNames = inheritedNames.length > 0 ? new Set(inheritedNames) : null
    const replaceDouble = (match: string, expr: string, offset: number): string => {
      const trimmedExpr = expr.trim()

      // Braces written inside a binding's string literal are the author's text.
      if (hasTags && isBraceLiteralInBinding(output, offset, expr))
        return match

      // Slot locals belong to the receiving component, even when the caller
      // has no client script or has a server variable with the same name.
      if (slotScopes.length > 0 && readsEnclosingLoopVariable(slotScopes, offset, trimmedExpr))
        return match

      if (enclosingLoopNames && readsAnyName(trimmedExpr, enclosingLoopNames))
        return match

      // Inside a client loop, its variable shadows any server binding of the
      // same name; the browser evaluates this one.
      if (loopScopes.length > 0 && readsEnclosingLoopVariable(loopScopes, offset, trimmedExpr))
        return match

      // A nested component has already classified these expressions as
      // client-owned. Parent processing runs another expression pass after
      // component expansion, so preserve the exact expressions instead of
      // evaluating them against the unrelated parent scope.
      if (preservedClientExpressions?.has(trimmedExpr))
        return match

      // Skip build-time placeholder expressions like __TITLE__ - these should be handled elsewhere
      if (PLACEHOLDER_EXPR_RE.test(trimmedExpr)) {
        // This is a placeholder - don't try to evaluate it as a signal, leave it as is
        // (it will be replaced by another part of the build process or should be removed)
        return ''
      }

      // An authored client signal owns its binding before evaluation. A server
      // prop or auto-import can have the same name (e.g. the POST helper `post`);
      // calling that helper first can submit a request even when its result is
      // discarded. Component scripts have already been lifted out, so inherit
      // their recorded names alongside declarations in this page's own scripts.
      // Ownership applies to every read, not just the leading identifier:
      // `"Status: " + report()` must not call a server-global reporter (#2119).
      if (clientSignalNames && readsAnyName(trimmedExpr, clientSignalNames))
        return match

      if (context.__stx_native_screen === true && callsContextFunction(trimmedExpr, context))
        return match

      // Try evaluation first - this allows user-defined helper functions to work
      // Only preserve for client-side if evaluation fails AND it looks like a signal
      let rejection: ExpressionRejection | undefined
      try {
        const value = evaluateExpression(expr, context, false, (r) => {
          rejection = r
        })

        // For signal-based templates: if the expression references variables NOT in the
        // server-side context (i.e. client-only signals), preserve it for client-side
        // processing REGARDLESS of the server-evaluated value. Gating on `value === undefined`
        // only preserved BARE `{{ signal }}` (which server-evaluates to undefined); a COMPOUND
        // expression like `{{ liked ? … : likes + ' people' }}` server-evaluates to a *defined*
        // string ("undefined people…") and so was wrongly baked into static HTML instead of
        // handed to the client — freezing it at the undefined-substituted text. Mirror the
        // catch-block logic below, which already preserves on the same condition.
        if (hasSignals && !expressionUsesOnlyContextVars(trimmedExpr, context)) {
          return match // Preserve {{ expr }} for runtime evaluation
        }

        // Not preserved for the client, so a rejected expression is about to
        // render as nothing, here or at request time via its placeholder.
        if (rejection)
          warnRejectedExpression(rejection, match, filePath, template)

        if (context.__stx_buildMode === 'compile' && !hasSignals
          && (value === undefined || expressionReadsServerBinding(trimmedExpr, context))) {
          return createPlaceholder('expr', trimmedExpr)
        }

        /*
         * Escaped as a *value*, which neutralises `{{` as well as `<`: a later
         * expression pass over this same output would otherwise evaluate what
         * was just substituted. See `escapeHtmlValue`.
         */
        if (value === undefined || value === null)
          return ''
        const raw = String(value)
        return hasTags ? escapeInterpolatedHtmlValue(output, offset, raw, false, match.length) : escapeHtmlValue(raw)
      }
      catch (error: unknown) {
        if (error instanceof UnsafeInterpolationContextError)
          throw error
        // For signal-based templates, preserve expressions that reference runtime variables
        // This includes loop variables (page, event, etc.) and component-defined functions (fmt, etc.)
        if (hasSignals && !expressionUsesOnlyContextVars(trimmedExpr, context)) {
          return match // Preserve for runtime evaluation
        }

        // If evaluation fails and it looks like a client-side signal,
        // preserve the expression for client-side processing
        const directFuncMatch = DIRECT_FUNCTION_CALL_RE.exec(trimmedExpr)
        if (directFuncMatch && !EXPRESSION_JS_BUILTINS.has(directFuncMatch[1]) && !(directFuncMatch[1] in context)) {
          return match
        }

        const msg = error instanceof Error ? error.message : String(error)
        return createDetailedErrorMessage(
          'Expression',
          `Error evaluating: {{ ${trimmedExpr} }}: ${msg}`,
          filePath,
          template,
          offset,
          match,
        )
      }
    }
    output = yieldAfterMs === Number.POSITIVE_INFINITY
      ? replaceInterpolationsSync(output, replaceDouble, 2)
      : yield* replaceInterpolationsPass(output, replaceDouble, 2, yieldAfterMs)
  }

  // If no expression modified the masked document, restoring every masked
  // block would reproduce `template` byte-for-byte — skip the rebuild (#1945).
  if (output === maskedBeforeEval)
    return template

  // Restore all protected <script> and <style> blocks in a single pass.
  //
  // The FUNCTION form of the replacement is not optional -- a string
  // replacement would reinterpret $& / $` / $' inside a script body, the bug
  // fixed in 8ebb172b2a. `?? match` keeps an out-of-range index as the literal
  // placeholder, which is what the old loop left behind; returning '' instead
  // would silently delete content.
  if (protectedBlocks.length > 0)
    output = output.replace(/<!--__STX_EXPR_BLK_(\d+)__-->/g, (match, i) => protectedBlocks[Number(i)] ?? match)

  return output
}

const COMPILED_DOUBLE_CACHE_LIMIT = 256
const COMPILED_DOUBLE_MAX_LENGTH = 16384

interface CompiledDoubleSlot {
  staticBefore: string
  match: string
  offset: number
  rawExpr: string
  trimmedExpr: string
  kind: 'eval' | 'placeholder' | 'literal'
  simplePath: readonly string[] | null
  htmlCtx: HtmlInterpolationContext
  safePrimitiveFastPath: boolean
}

export interface CompiledDoubleTemplate {
  source: string
  hasTags: boolean
  allSimplePaths: boolean
  slots: CompiledDoubleSlot[]
  tail: string
}

const compiledDoubleCache = new Map<string, CompiledDoubleTemplate | null>()

export function isSafePrimitiveHtmlContext(htmlCtx: HtmlInterpolationContext): boolean {
  if (!htmlCtx)
    return true
  if (htmlCtx.kind !== 'attribute' || htmlCtx.quote === null)
    return false
  const attr = htmlCtx.name.toLowerCase()
  if (/^on[a-z]/.test(attr) || attr === 'style' || attr === 'srcdoc')
    return false
  return !urlAttributeKind(attr) || htmlCtx.valuePrefix.trim() !== ''
}

function compileDoubleTemplate(template: string): CompiledDoubleTemplate | null {
  if (template.length > COMPILED_DOUBLE_MAX_LENGTH)
    return null
  if (!template.includes('{{') || template.includes('{{{') || template.includes('{!!'))
    return null
  if ((template.includes('<s') || template.includes('<S')) && /<(?:script|style)\b/i.test(template))
    return null
  if (usesSignalsInScript(template))
    return null

  const hasTags = template.includes('<')
  if (hasTags && collectSlotScopes(template).length > 0)
    return null

  const slots: CompiledDoubleSlot[] = []
  let allSimplePaths = true
  let cursor = 0

  for (;;) {
    const open = template.indexOf('{{', cursor)
    if (open === -1)
      break
    const close = findMustacheEnd(template, open, 2)
    if (close === -1)
      break

    const matchEnd = close + 2
    const match = template.slice(open, matchEnd)
    const rawExpr = template.slice(open + 2, close)
    const trimmedExpr = rawExpr.trim()
    const staticBefore = template.slice(cursor, open)

    if (hasTags && isBraceLiteralInBinding(template, open, rawExpr)) {
      slots.push({
        staticBefore,
        match,
        offset: open,
        rawExpr,
        trimmedExpr,
        kind: 'literal',
        simplePath: null,
        htmlCtx: null,
        safePrimitiveFastPath: false,
      })
    }
    else if (PLACEHOLDER_EXPR_RE.test(trimmedExpr)) {
      slots.push({
        staticBefore,
        match,
        offset: open,
        rawExpr,
        trimmedExpr,
        kind: 'placeholder',
        simplePath: null,
        htmlCtx: null,
        safePrimitiveFastPath: false,
      })
    }
    else {
      const simplePath = trimmedExpr.includes('|') ? null : parseSafeSimplePath(trimmedExpr)
      if (simplePath === null)
        allSimplePaths = false
      const htmlCtx = hasTags ? classifyHtmlInterpolation(template, open, false) : null
      slots.push({
        staticBefore,
        match,
        offset: open,
        rawExpr,
        trimmedExpr,
        kind: 'eval',
        simplePath,
        htmlCtx,
        safePrimitiveFastPath: isSafePrimitiveHtmlContext(htmlCtx),
      })
    }

    cursor = matchEnd
  }

  return {
    source: template,
    hasTags,
    allSimplePaths,
    slots,
    tail: template.slice(cursor),
  }
}

export function canUseCompiledDoubleFastPath(template: string, context: Record<string, any> | undefined): boolean {
  if (!context || typeof context !== 'object')
    return false
  if (template.length > COMPILED_DOUBLE_MAX_LENGTH)
    return false
  if (context.__stx_signals_gate === true)
    return false
  if (context.__stx_buildMode === 'compile')
    return false
  if (context.__stx_native_screen === true)
    return false
  if (Array.isArray(context.__stx_client_signal_names) && context.__stx_client_signal_names.length > 0)
    return false
  if (Array.isArray(context.__stx_preserved_client_expressions) && context.__stx_preserved_client_expressions.length > 0)
    return false
  if (inheritedClientLoopNames(context).length > 0)
    return false
  return true
}

export function getCompiledDoubleTemplate(template: string): CompiledDoubleTemplate | null {
  if (template.length > COMPILED_DOUBLE_MAX_LENGTH)
    return null
  const cached = compiledDoubleCache.get(template)
  if (cached !== undefined)
    return cached

  const compiled = compileDoubleTemplate(template)
  if (compiledDoubleCache.size >= COMPILED_DOUBLE_CACHE_LIMIT)
    compiledDoubleCache.clear()
  compiledDoubleCache.set(template, compiled)
  return compiled
}

export function renderCompiledDoubleTemplate(
  plan: CompiledDoubleTemplate,
  context: Record<string, any>,
  filePath: string,
): string {
  const slots = plan.slots
  const len = slots.length
  if (len === 0)
    return plan.source

  let out = ''
  for (let i = 0; i < len; i++) {
    const slot = slots[i]
    if (slot.staticBefore)
      out += slot.staticBefore

    if (slot.kind === 'literal') {
      out += slot.match
      continue
    }
    if (slot.kind === 'placeholder') {
      continue
    }

    let rejection: ExpressionRejection | undefined
    try {
      let value: any
      if (slot.simplePath !== null) {
        value = evaluateParsedSimplePath(slot.simplePath, context)
        if (value === SIMPLE_PATH_MISS) {
          value = evaluateExpression(slot.rawExpr, context, false, (r) => {
            rejection = r
          })
        }
      }
      else {
        value = evaluateExpression(slot.rawExpr, context, false, (r) => {
          rejection = r
        })
      }

      if (rejection)
        warnRejectedExpression(rejection, slot.match, filePath, plan.source)

      if (value === undefined || value === null)
        continue

      if (slot.safePrimitiveFastPath && (typeof value === 'number' || typeof value === 'boolean')) {
        out += String(value)
        continue
      }

      const raw = String(value)
      if (!plan.hasTags) {
        out += escapeHtmlValue(raw)
      }
      else {
        try {
          out += escapeWithClassifiedContext(plan.source, slot.offset, raw, slot.htmlCtx, slot.match.length)
        }
        catch (escapeError) {
          if (escapeError instanceof UnsafeInterpolationContextError)
            escapeError.locate(plan.source, slot.offset)
          throw escapeError
        }
      }
    }
    catch (error: unknown) {
      if (error instanceof UnsafeInterpolationContextError)
        throw error

      const directFuncMatch = DIRECT_FUNCTION_CALL_RE.exec(slot.trimmedExpr)
      if (directFuncMatch && !EXPRESSION_JS_BUILTINS.has(directFuncMatch[1]) && !(directFuncMatch[1] in context)) {
        out += slot.match
        continue
      }

      const msg = error instanceof Error ? error.message : String(error)
      out += createDetailedErrorMessage(
        'Expression',
        `Error evaluating: {{ ${slot.trimmedExpr} }}: ${msg}`,
        filePath,
        plan.source,
        slot.offset,
        slot.match,
      )
    }
  }

  if (plan.tail)
    out += plan.tail
  return out
}

/**
 * The expression pass as every nested caller uses it: one uninterrupted sweep.
 *
 * `@for` renders through a loop generated by `new Function`, which calls back
 * synchronously and reads the callback's return value to decide whether to
 * break, so this entry point cannot become async without rewriting that.
 */
export function processExpressions(template: string, context: Record<string, any>, filePath: string): string {
  if (!template.includes('{{') && !template.includes('{!!'))
    return template
  if (canUseCompiledDoubleFastPath(template, context)) {
    const compiled = getCompiledDoubleTemplate(template)
    if (compiled !== null)
      return renderCompiledDoubleTemplate(compiled, context, filePath)
  }
  return runToCompletion(processExpressionsPass(template, context, filePath, Number.POSITIVE_INFINITY))
}

/**
 * How long the document pass may sweep before returning to the event loop.
 *
 * The guarantee this serves is the admission test's: a request arriving while a
 * large page renders is answered inside 250ms. Pausing more often than that
 * does not improve it and is not free -- each pause waits on a macrotask whose
 * latency is whatever else is queued, which on a busy process is considerable.
 * At 100ms a pathological page pauses around fifteen times and an ordinary one
 * never.
 */
const DOCUMENT_YIELD_AFTER_MS = 100

/**
 * The same pass, for the one caller that renders a whole document and can
 * afford to return to the event loop while doing it (stacksjs/stx#2176).
 *
 * The output is the sweep's own, unchanged: dividing a scan is not the same as
 * dividing a document, and every offset and scope the replacer reads still
 * describes the whole string.
 */
export async function processExpressionsChunked(template: string, context: Record<string, any>, filePath: string, yieldAfterMs: number = DOCUMENT_YIELD_AFTER_MS): Promise<string> {
  const pass = processExpressionsPass(template, context, filePath, yieldAfterMs)
  let step = pass.next()
  while (!step.done) {
    // The renderer's own yield: a macrotask rather than a microtask, since a
    // queued promise does not let the server answer a pending request, and
    // throttled to 16ms so a page with many interpolations does not pay for a
    // timer every hundred of them.
    await yieldDuringRendering()
    step = pass.next()
  }
  return step.value
}

const BARE_FILTER_NAME_RE = /^\w+$/

/**
 * Apply filters to a value
 */
export function applyFilters(value: any, filterExpression: string, context: Record<string, any>): any {
  const trimmedExpr = filterExpression.trim()
  // No filters to apply
  if (!trimmedExpr) {
    return value
  }

  // Fast path: single bare filter without arguments or chaining (e.g. `currency`, `upper`, `trim`)
  if (BARE_FILTER_NAME_RE.test(trimmedExpr)) {
    const filterFn = customFilters[trimmedExpr] || defaultFilters[trimmedExpr]
    if (!filterFn) {
      throw new Error(`Filter not found: ${trimmedExpr}. Available filters: ${Object.keys(getAllFilters()).join(', ')}`)
    }
    try {
      return filterFn(value, context)
    }
    catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(`Error applying filter '${trimmedExpr}': ${msg}`)
    }
  }

  // Process each filter in sequence
  let result = value
  let remainingExpression = trimmedExpr

  // Process filters one by one to handle complex parameters like objects
  while (remainingExpression.length > 0) {
    // Find the next filter name
    const filterMatch = remainingExpression.match(/^(\w+)/)
    if (!filterMatch) {
      // No valid filter name, skip this part
      break
    }

    const filterName = filterMatch[1]
    // Remove the filter name from the remaining expression
    remainingExpression = remainingExpression.substring(filterName.length).trim()

    // Find the filter function - check custom filters first, then default
    const filterFn = customFilters[filterName] || defaultFilters[filterName]
    if (!filterFn) {
      throw new Error(`Filter not found: ${filterName}. Available filters: ${Object.keys(getAllFilters()).join(', ')}`)
    }

    // Check if there are parameters (starting with parenthesis)
    let params: any[] = []

    // Special case for filter:param syntax (like number:2)
    if (remainingExpression.startsWith(':')) {
      const colonParamMatch = remainingExpression.match(/^:([^|\s]+)/)
      if (colonParamMatch) {
        const paramValue = colonParamMatch[1].trim()
        try {
          // Try to convert to number if possible
          const numValue = Number(paramValue)
          params = [Number.isNaN(numValue) ? paramValue : numValue]
        }
        catch {
          params = [paramValue] // Fallback to string
        }

        // Update the remaining expression
        remainingExpression = remainingExpression.substring(colonParamMatch[0].length).trim()
      }
    }
    // Standard parenthesis parameters
    else if (remainingExpression.startsWith('(')) {
      // Find the matching closing parenthesis
      let openParens = 1
      let closeIndex = 1
      while (openParens > 0 && closeIndex < remainingExpression.length) {
        if (remainingExpression[closeIndex] === '(')
          openParens++
        if (remainingExpression[closeIndex] === ')')
          openParens--
        closeIndex++
      }

      if (openParens === 0) {
        // We found a matching closing parenthesis
        const paramsString = remainingExpression.substring(1, closeIndex - 1).trim()

        // Parse the parameters
        if (paramsString) {
          try {
            // Check if it's a simple JSON-like object
            if (paramsString.startsWith('{') && paramsString.endsWith('}')) {
              // Evaluate as an object
              const paramObj = evaluateExpression(`(${paramsString})`, context, true)
              params = [paramObj]
            }
            else {
              // Split by commas respecting strings and nested parens/brackets
              const paramParts: string[] = []
              let current = ''
              let inStr: string | null = null
              let pDepth = 0
              let bDepth = 0
              let brDepth = 0
              let esc = false
              for (let ci = 0; ci < paramsString.length; ci++) {
                const ch = paramsString[ci]
                if (esc) { current += ch; esc = false; continue }
                if (ch === '\\') { current += ch; esc = true; continue }
                if (inStr) {
                  current += ch
                  if (ch === inStr) inStr = null
                  continue
                }
                if (ch === '"' || ch === '\'' || ch === '`') { inStr = ch; current += ch; continue }
                if (ch === '(') pDepth++
                else if (ch === ')') pDepth--
                else if (ch === '[') bDepth++
                else if (ch === ']') bDepth--
                else if (ch === '{') brDepth++
                else if (ch === '}') brDepth--
                if (ch === ',' && pDepth === 0 && bDepth === 0 && brDepth === 0) {
                  paramParts.push(current)
                  current = ''
                  continue
                }
                current += ch
              }
              if (current) paramParts.push(current)
              params = paramParts.map((p) => {
                const trimmed = p.trim()
                return evaluateExpression(trimmed, context, true)
              })
            }
          }
          catch {
            // If parsing fails, use the raw parameters
            params = [paramsString]
          }
        }

        // Remove the processed parameters from the remaining expression
        remainingExpression = remainingExpression.substring(closeIndex).trim()
      }
    }

    // Apply the filter with parameters, passing context for filters that need it
    try {
      result = filterFn(result, context, ...params)
    }
    catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error(`Error applying filter '${filterName}': ${msg}`)
    }

    // If there's more to process, the next character should be a pipe
    if (remainingExpression.startsWith('|')) {
      remainingExpression = remainingExpression.substring(1).trim()
    }
    else {
      // No more filters
      break
    }
  }

  return result
}

/**
 * Find the index of a filter pipe character in an expression,
 * properly distinguishing from || (logical OR), |= (bitwise OR assignment),
 * and pipes inside strings or parentheses.
 *
 * @param expr - The expression to search
 * @returns The index of the filter pipe, or -1 if not found
 *
 * @example
 * ```typescript
 * findFilterPipeIndex('name | uppercase')     // 5 (filter pipe)
 * findFilterPipeIndex('a || b')               // -1 (logical OR, not a filter)
 * findFilterPipeIndex('x |= 5')               // -1 (bitwise OR assignment)
 * findFilterPipeIndex('"a|b" | trim')         // 6 (pipe inside string ignored)
 * findFilterPipeIndex('(a | b) | upper')      // 8 (first is in parens, second is filter)
 * ```
 */
function findFilterPipeIndex(expr: string): number {
  let inString = false
  let stringChar = ''
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0

  let escaped = false

  for (let i = 0; i < expr.length; i++) {
    const char = expr[i]
    const nextChar = expr[i + 1]

    // Handle escape sequences in strings — track toggle state for consecutive backslashes
    if (inString && escaped) {
      escaped = false
      continue
    }
    if (inString && char === '\\') {
      escaped = true
      continue
    }
    escaped = false

    // Handle string start/end
    if ((char === '"' || char === '\'' || char === '`') && !escaped) {
      if (!inString) {
        inString = true
        stringChar = char
      }
      else if (char === stringChar) {
        inString = false
        stringChar = ''
      }
      continue
    }

    // Handle ${} inside template literals — skip the interpolated expression
    if (inString && stringChar === '`' && char === '$' && nextChar === '{') {
      let tplDepth = 1
      i += 2 // skip ${
      while (i < expr.length && tplDepth > 0) {
        if (expr[i] === '{') tplDepth++
        else if (expr[i] === '}') tplDepth--
        if (tplDepth > 0) i++
      }
      continue
    }

    // Skip characters inside strings
    if (inString) {
      continue
    }

    // Track nesting levels
    if (char === '(')
      parenDepth++
    else if (char === ')')
      parenDepth--
    else if (char === '[')
      bracketDepth++
    else if (char === ']')
      bracketDepth--
    else if (char === '{')
      braceDepth++
    else if (char === '}')
      braceDepth--

    // Look for pipe character at top level (not nested)
    if (char === '|' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      // Check if this is part of || (logical OR)
      if (nextChar === '|') {
        i++ // Skip the second |
        continue
      }

      // Check if this is part of |= (bitwise OR assignment)
      if (nextChar === '=') {
        i++ // Skip the =
        continue
      }

      // This is a filter pipe
      return i
    }
  }

  return -1
}

/**
 * An expression the safe evaluator refused to run, and the rule that refused it.
 */
export interface ExpressionRejection {
  expression: string
  rule: string
}

/**
 * `file\0expression` pairs already reported, so a rejected expression in a
 * layout or a loop warns once rather than once per render or iteration.
 */
const reportedRejections = new Set<string>()
const REPORTED_REJECTION_LIMIT = 1000

/** Forget which rejections were reported. For tests. */
export function resetRejectedExpressionWarnings(): void {
  reportedRejections.clear()
}

/**
 * Warn that a template expression rendered empty because the safe evaluator
 * rejected it.
 *
 * The rejection itself is policy and stays: the output is an empty string,
 * exactly as before. What changes is that it is no longer silent. A footer's
 * `{{ new Date().getFullYear() }}` used to vanish with nothing in the output
 * to say why (stacksjs/stx, found building marioadrion). Development only,
 * since a production server would repeat it for every process it starts.
 */
function warnRejectedExpression(
  rejection: ExpressionRejection,
  written: string,
  filePath: string,
  template: string,
): void {
  if (!isDevelopment())
    return

  const key = `${filePath}\u0000${rejection.expression}`
  if (reportedRejections.has(key))
    return
  if (reportedRejections.size >= REPORTED_REJECTION_LIMIT)
    reportedRejections.clear()
  reportedRejections.add(key)

  // The line in the file as written, when it can be read. The template this
  // pass sees has already had includes and components expanded, so its line
  // numbers only approximate the author's.
  let location = filePath
  let source = template
  try {
    if (filePath && fs.existsSync(filePath))
      source = fs.readFileSync(filePath, 'utf8')
  }
  catch {}
  const at = source.indexOf(written)
  if (at >= 0)
    location = `${filePath}:${source.slice(0, at).split('\n').length}`

  console.warn(
    `${location}: stx warning: ${written} rendered as an empty string. `
    + `The safe evaluator rejected \`${rejection.expression}\` (${rejection.rule}). `
    + 'Compute the value in <script server> and interpolate the variable instead.',
  )
}

/**
 * Evaluate an expression within the given context
 * @param {string} expression - The expression to evaluate
 * @param {Record<string, any>} context - The context object containing variables
 * @param {boolean} silent - Whether to silently handle errors (return undefined) or throw
 * @returns The evaluated result
 */
export function evaluateExpression(
  expression: string,
  context: Record<string, any>,
  silent: boolean = false,
  onReject?: (rejection: ExpressionRejection) => void,
): any {
  try {
    const trimmedExpr = expression.trim()

    // Find filter pipe index, properly distinguishing from || and |= operators
    const filterPipeIndex = trimmedExpr.includes('|') ? findFilterPipeIndex(trimmedExpr) : -1

    if (filterPipeIndex > 0) {
      // Split into expression and filters
      const baseExpr = trimmedExpr.substring(0, filterPipeIndex).trim()
      const filterExpr = trimmedExpr.substring(filterPipeIndex + 1).trim()

      // Evaluate the base expression
      const baseValue = evaluateExpression(baseExpr, context, true, onReject)

      // Apply filters to the result
      return applyFilters(baseValue, filterExpr, context)
    }

    // Zero-allocation fast path for plain own identifiers and dotted property paths
    const simpleValue = tryEvaluateSimplePath(trimmedExpr, context)
    if (simpleValue !== SIMPLE_PATH_MISS)
      return simpleValue

    // An expression the security policy rejects evaluates to undefined. It
    // used to be handed to `safeEvaluate` instead, which applies the same
    // policy and so could only ever return undefined too; the warning that
    // came with it named neither the file nor the rule. The caller that knows
    // where the expression came from reports it, via `onReject`.
    const rule = getExpressionSafetyRule(trimmedExpr)
    if (rule !== null) {
      onReject?.({ expression: trimmedExpr, rule })
      return undefined
    }

    // For safe expressions, evaluate using cached candidate-identifier plans
    // for O(identifiers in expression) lookup without enumerating unrelated keys
    try {
      return evaluateCompiledExpression(trimmedExpr, context)
    }
    catch {
      // If evaluation fails, fall back to safe evaluator
      return safeEvaluate(trimmedExpr, context)
    }
  }
  catch (error: unknown) {
    // ReferenceError: <name> is not defined — almost always a typo. Try
    // to suggest the closest defined name in the current scope so the
    // template author doesn't have to scan the whole file. Only mutate
    // the message; preserve the original stack and prototype.
    if (error instanceof ReferenceError) {
      const m = /(\b\w+)\s+is not defined/.exec(error.message)
      if (m) {
        const missing = m[1]
        const suggestion = closestKey(missing, Object.keys(context))
        if (suggestion && suggestion !== missing) {
          error.message = `${error.message} — did you mean '${suggestion}'?`
        }
      }
    }

    if (!silent) {
      console.error(`Error evaluating expression: ${expression}`, error)
    }

    // Instead of returning undefined, throw the error to make sure it's displayed in the template
    // This will be caught by the calling function and included in the error message
    throw error
  }
}

/**
 * Return the candidate from `keys` with the smallest Levenshtein
 * distance to `name`, or null if no candidate is close enough.
 *
 * "Close enough" = distance ≤ 2 OR ≤ 35% of the longer string.
 * Tighter than ratio-only because for very short names (3-4 chars) the
 * ratio threshold lets in nonsense suggestions; for long names the
 * absolute cap of 2 is too strict.
 */
function closestKey(name: string, keys: string[]): string | null {
  let best: { key: string, dist: number } | null = null
  for (const k of keys) {
    if (k === name) continue
    const d = levenshtein(name, k)
    if (best === null || d < best.dist) best = { key: k, dist: d }
  }
  if (!best) return null
  const longer = Math.max(name.length, best.key.length)
  if (best.dist <= 2 || best.dist / longer <= 0.35) return best.key
  return null
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  // Two-row dynamic programming — O(min(a,b)) memory.
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a]
  const prev = new Array<number>(shorter.length + 1)
  const curr = new Array<number>(shorter.length + 1)
  for (let i = 0; i <= shorter.length; i++) prev[i] = i
  for (let j = 1; j <= longer.length; j++) {
    curr[0] = j
    for (let i = 1; i <= shorter.length; i++) {
      const cost = shorter[i - 1] === longer[j - 1] ? 0 : 1
      curr[i] = Math.min(
        curr[i - 1] + 1, // insertion
        prev[i] + 1, // deletion
        prev[i - 1] + cost, // substitution
      )
    }
    for (let i = 0; i <= shorter.length; i++) prev[i] = curr[i]
  }
  return prev[shorter.length]
}

const UNESCAPE_HTML_RE = /&(?:lt|gt|quot|#0?39|amp);/g
const UNESCAPE_HTML_MAP: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#039;': '\'',
  '&#39;': '\'',
  '&amp;': '&',
}

/**
 * HTML unescape function to reverse escapeHtml
 */
export function unescapeHtml(html: string): string {
  if (!html)
    return ''
  if (!html.includes('&'))
    return html

  return html.replace(UNESCAPE_HTML_RE, entity => UNESCAPE_HTML_MAP[entity])
}

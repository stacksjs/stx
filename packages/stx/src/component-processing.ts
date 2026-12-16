/* eslint-disable prefer-const, style/max-statements-per-line, no-super-linear-backtracking, regexp/no-unused-capturing-group */
/**
 * Component processing functions extracted from process.ts.
 *
 * Handles component tag parsing, attribute parsing, built-in STX components,
 * @import directives, @component directives, and custom element resolution
 * (kebab-case and PascalCase).
 */

import type { StxOptions } from './types'
import path from 'node:path'
import { createSafeFunction, isExpressionSafe, safeEvaluateObject } from './safe-evaluator'
import { renderComponentWithSlot, userComponentFileExists } from './utils'

import { pascalToKebab } from './component-resolution'
export { pascalToKebab } from './component-resolution'

// Element-position-aware script stashing lives in the leaf html-masking module
// (no stx imports) so process.ts / expressions.ts can share it without a cycle.
// Imported for local use here and re-exported for existing import sites.
import { restoreStashedScripts, stashScriptElements } from './html-masking'

export { restoreStashedScripts, stashScriptElements }

/**
 * Parse HTML/JSX-like attributes from a string.
 *
 * Properly handles:
 * - Simple attributes: `name="value"`
 * - Boolean attributes: `disabled`
 * - Dynamic values: `prop="{{ expr }}"` (evaluated at SSR)
 * - Attributes with `=` in values: `url="https://example.com?a=1&b=2"`
 * - Single and double quoted values
 * - Escaped quotes within values
 *
 * ## Dynamic Data Syntax
 *
 * Use `{{ }}` for all dynamic data interpolation:
 * ```html
 * <Component title="{{ pageTitle }}" count="{{ items.length }}" />
 * <div class="{{ isActive ? 'active' : '' }}">{{ content }}</div>
 * ```
 *
 * ## Event Syntax (Alpine-style)
 *
 * ```html
 * <button @click="handleClick()">Click me</button>
 * <form @submit.prevent="handleSubmit()">...</form>
 * <input @keydown.enter="send()" @keydown.escape="cancel()">
 * ```
 *
 * @param attributesStr - The attributes portion of a tag (between tag name and closing)
 * @returns Array of parsed attributes with name and value
 */
export interface ParsedAttribute {
  name: string
  value: string | true // true for boolean attributes
}

/**
 * Component tag match result
 */
export interface ComponentTagMatch {
  fullMatch: string
  tagName: string
  attributes: string
  content: string
  startIndex: number
  endIndex: number
  isSelfClosing: boolean
}

/**
 * Component tag-name matchers, one per pattern source.
 *
 * `findComponentTags` tests every `<` in the document, and it used to do that
 * by slicing the whole remaining document and matching `^...` against the copy.
 * On a component-dense 237KB page that was 4,250 slices totalling 95MB in a
 * single render -- 89% of everything the render allocated, and the largest
 * single item behind stacksjs/stx#1945. Searching the original string with
 * the opening bracket in the pattern skips unrelated tags in one match.
 *
 * Compiling once per pattern instead of once per `<` takes a regex compile out
 * of the same loop. The three call sites pass module-level literals, so this
 * map holds three entries; a caller that builds patterns dynamically would need
 * to bound it.
 *
 * Flags are deliberately NOT carried over from `tagPattern`. The old matcher
 * was built from `.source` alone, so it was always case-sensitive whatever the
 * caller's pattern said -- and the PascalCase / kebab / lowercase dispatch
 * depends on that.
 *
 * The lookahead is the #1845 fix and has to stay: a tag name ends at the first
 * character that cannot appear in one. Without it the pattern matches a PREFIX
 * of a longer tag -- `<ion-button />` matched `ion`, lost the hyphen that marks
 * it a custom element, and resolved `ion.stx` from disk, splicing an ENOENT
 * error into the page. The paired form `<ion-button></ion-button>` was already
 * ignored, so only self-closing custom elements were affected.
 */
const tagNameMatchers = new Map<string, RegExp>()

function tagNameMatcherFor(tagPattern: RegExp): RegExp {
  let matcher = tagNameMatchers.get(tagPattern.source)
  if (!matcher) {
    matcher = new RegExp(`<(${tagPattern.source})(?![\\w.:-])`, 'g')
    tagNameMatchers.set(tagPattern.source, matcher)
  }
  return matcher
}

/**
 * Lowercased mirrors of a caller's HTML tag set, built once per set.
 *
 * The sets below list the SVG elements under their camelCase spellings
 * (`clipPath`, `linearGradient`, `feGaussianBlur`), so a raw `has()` on a
 * lowercased tag name misses them. Only the new all-caps check reads this
 * mirror; the lowercase pass keeps its existing exact-membership behaviour.
 */
const loweredHtmlTags = new WeakMap<Set<string>, Set<string>>()

/**
 * Skip predicate for the PascalCase pass: an HTML element SHOUTED in caps.
 *
 * HTML tag names are case-insensitive, so `<STYLE>`, `<DIV>` and `<H1>` are
 * ordinary elements — but they also match the PascalCase component pattern
 * (an initial capital followed by letters and digits), and that pass was the
 * only one given no skip set. It therefore resolved `<STYLE>` to `style.stx`,
 * found nothing, and spliced an ENOENT error (with absolute server paths) into
 * the page — a user-visible failure on valid HTML input.
 *
 * Handing the pass the full `htmlTags` set is NOT the fix: it is a purely
 * case-insensitive membership test, so it would also swallow `<Table>`,
 * `<Button>`, `<Image>`, `<Video>`, `<Select>`, `<Progress>`, `<Form>` and
 * `<Dialog>` — every one of which `@stacksjs/components` actually ships.
 *
 * The discriminator is SPELLING, and it is decided without touching the disk:
 *
 *   - stx components are PascalCase (`MyComponent`), never SCREAMING_CASE. So
 *     `Table` (component) and `TABLE` (element) never collide, and this stays
 *     a pure syntax rule — a name does not change meaning because a file
 *     appeared or vanished next to it, and a genuinely missing `<Table>` still
 *     reports itself instead of silently rendering an empty HTML table.
 *   - The all-caps namespace only overlaps PascalCase for single-letter names
 *     (`<A>`, `<B>`, `<I>`, `<P>`, `<Q>`, `<S>`, `<U>`). Those are HTML tags;
 *     a one-letter component is not a convention anyone uses, and the
 *     lowercase pass already treats `<a>`/`<b>` as HTML.
 *   - Membership in `htmlTags` is still required, so all-caps names that are
 *     NOT elements — `<FAQ />`, `<CTA />`, `<SEO />` — keep resolving as
 *     components.
 *
 * Mixed-case spellings of an element (`<Div>`, `<Br>`) deliberately remain
 * component references: they are indistinguishable from a PascalCase component
 * name, so guessing either way would break someone.
 */
export function uppercaseHtmlTagSkip(htmlTags: Set<string>): (tagName: string) => boolean {
  let cached = loweredHtmlTags.get(htmlTags)
  if (!cached) {
    cached = new Set([...htmlTags].map(tag => tag.toLowerCase()))
    loweredHtmlTags.set(htmlTags, cached)
  }
  const known = cached
  return (tagName: string) => !/[a-z]/.test(tagName) && known.has(tagName.toLowerCase())
}

function isAttrSpaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
}

/** The index of the `>` that ends the opening tag scanned from `cursor`, past quoted values. */
function openingTagEnd(html: string, cursor: number): number {
  const len = html.length
  let quote = 0
  for (let i = cursor; i < len; i++) {
    const code = html.charCodeAt(i)
    if (quote !== 0) {
      if (code === 92) i++
      else if (code === quote) quote = 0
    }
    else if (code === 34 || code === 39) {
      quote = code
    }
    else if (code === 62) {
      return i
    }
  }
  return len
}

/**
 * Find component tags in HTML, properly handling quoted strings
 * This solves the issue where `>` inside attribute values would incorrectly end the tag
 *
 * @param html - The HTML string to search
 * @param tagPattern - Regex pattern for tag name (for PascalCase components)
 * @param skipTags - Optional set of tag names to skip (matched case-insensitively),
 *   or a predicate receiving the tag name exactly as it was written. The
 *   PascalCase pass needs the predicate form: it must skip `<STYLE>` while
 *   still claiming `<Style>` (see `uppercaseHtmlTagSkip`).
 * @returns Array of found component tags
 */
function skipRangeEndAt(ranges: readonly { start: number, end: number }[], offset: number): number {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const range = ranges[mid]
    if (offset < range.start)
      hi = mid - 1
    else if (offset >= range.end)
      lo = mid + 1
    else
      return range.end
  }
  return -1
}

export function findComponentTags(
  html: string,
  tagPattern: RegExp,
  skipTags?: Set<string> | ((tagName: string) => boolean),
  skipRanges?: readonly { start: number, end: number }[],
): ComponentTagMatch[] {
  const matches: ComponentTagMatch[] = []
  const matcher = tagNameMatcherFor(tagPattern)
  let pos = 0

  const shouldSkip = typeof skipTags === 'function'
    ? skipTags
    : skipTags
      ? (tagName: string) => skipTags.has(tagName.toLowerCase())
      : undefined
  const hasSkipRanges = skipRanges !== undefined && skipRanges.length > 0

  while (pos < html.length) {
    // Preserve our own cursor when the skip predicate calls this scanner.
    matcher.lastIndex = pos
    const tagNameMatch = matcher.exec(html)
    if (!tagNameMatch) break
    const tagStart = tagNameMatch.index
    if (hasSkipRanges) {
      const skippedEnd = skipRangeEndAt(skipRanges!, tagStart)
      if (skippedEnd !== -1) {
        pos = skippedEnd
        continue
      }
    }
    const tagName = tagNameMatch[1]

    // Skip HTML tags - only advance past the opening tag, not the content
    if (shouldSkip && shouldSkip(tagName)) {
      const end = html.indexOf('>', tagStart + 1 + tagName.length)
      if (end === -1) break
      pos = end + 1
      continue
    }

    let currentPos = tagStart + 1 + tagName.length

    // Now find the end of this tag, respecting quoted strings
    const htmlLen = html.length
    let inQuote = 0
    const attributesStart = currentPos
    let tagEnd = -1
    let isSelfClosing = false

    while (currentPos < htmlLen) {
      const code = html.charCodeAt(currentPos)

      // Handle quote state
      if (inQuote !== 0) {
        if (code === 92 && currentPos + 1 < htmlLen) {
          // Skip escaped character
          currentPos += 2
          continue
        }
        if (code === inQuote) {
          inQuote = 0
        }
        currentPos++
        continue
      }

      // Not in quote - check for quote start
      if (code === 34 || code === 39) {
        inQuote = code
        currentPos++
        continue
      }

      // Check for self-closing tag end
      if (code === 47 && currentPos + 1 < htmlLen && html.charCodeAt(currentPos + 1) === 62) {
        tagEnd = currentPos + 2
        isSelfClosing = true
        break
      }

      // Check for tag end
      if (code === 62) {
        tagEnd = currentPos + 1
        break
      }

      currentPos++
    }

    if (tagEnd === -1) {
      pos = tagStart + 1
      continue
    }

    const attributes = html.slice(attributesStart, isSelfClosing ? tagEnd - 2 : tagEnd - 1).trim()

    if (isSelfClosing) {
      matches.push({
        fullMatch: html.slice(tagStart, tagEnd),
        tagName,
        attributes,
        content: '',
        startIndex: tagStart,
        endIndex: tagEnd,
        isSelfClosing: true,
      })
      pos = tagEnd
    }
    else {
      // Find the matching closing tag using balanced depth tracking
      const openingTag = `<${tagName}`
      const closingTag = `</${tagName}>`
      let depth = 1
      let searchPos = tagEnd
      let contentEnd = -1

      while (depth > 0 && searchPos < html.length) {
        const nextOpen = html.indexOf(openingTag, searchPos)
        const nextClose = html.indexOf(closingTag, searchPos)

        if (nextClose === -1) break

        if (nextOpen !== -1 && nextOpen < nextClose) {
          if (hasSkipRanges) {
            const openSkip = skipRangeEndAt(skipRanges!, nextOpen)
            if (openSkip !== -1) {
              searchPos = openSkip
              continue
            }
          }
          // Check it's a real tag (followed by space, >, or /)
          const charAfter = html[nextOpen + openingTag.length]
          if (charAfter === ' ' || charAfter === '>' || charAfter === '/' || charAfter === '\n' || charAfter === '\t') {
            // A nested tag of the same name that closes itself (`<View />`)
            // opens nothing. Counting it left the depth one too deep, so the
            // outer tag claimed its parent's closing tag and swallowed the
            // siblings after it: a row's last child rendered outside its card.
            const nestedEnd = openingTagEnd(html, nextOpen + openingTag.length)
            if (html[nestedEnd - 1] !== '/')
              depth++
            searchPos = nestedEnd + 1
          }
          else {
            searchPos = nextOpen + openingTag.length
          }
        }
        else {
          if (hasSkipRanges) {
            const closeSkip = skipRangeEndAt(skipRanges!, nextClose)
            if (closeSkip !== -1) {
              searchPos = closeSkip
              continue
            }
          }
          depth--
          if (depth === 0) {
            contentEnd = nextClose
            break
          }
          searchPos = nextClose + closingTag.length
        }
      }

      if (contentEnd === -1) {
        // No matching closing tag found, skip
        pos = tagEnd
        continue
      }

      const content = html.slice(tagEnd, contentEnd)
      const fullEndIndex = contentEnd + closingTag.length

      matches.push({
        fullMatch: html.slice(tagStart, fullEndIndex),
        tagName,
        attributes,
        content,
        startIndex: tagStart,
        endIndex: fullEndIndex,
        isSelfClosing: false,
      })
      pos = fullEndIndex
    }
  }

  return matches
}

/**
 * Decode a pre-evaluated `__stx_` prop value produced by loop processing.
 *
 * Loop iterations serialise component prop values so they survive until the
 * component directive is processed. The current wire format is base64-encoded
 * JSON — chosen because base64 contains no quotes, backslashes or angle
 * brackets, so it passes through `parseMultilineAttributes` (which strips
 * backslash escapes) and HTML attribute quoting completely intact.
 *
 * A legacy HTML-entity-escaped JSON format is still accepted as a fallback so
 * that any externally-produced markup keeps working.
 */
/**
 * Decode the entities in a static attribute value.
 *
 * An attribute in a template is HTML source, so `title="Tom &amp; Jerry"` names
 * the string `Tom & Jerry`, and a component that receives it as a prop should
 * see that string rather than the encoding of it.
 *
 * The narrowness is the point. This runs on attribute values, at parse time, and
 * on nothing else: a value that reached a component any other way - from the
 * component's own script, from the parent's context, from a `:bound="expression"`
 * - was never encoded, so decoding it can only destroy escaping somebody meant.
 * That is exactly what a blanket "this looks like HTML, unescape it" pass over
 * the component context used to do, and it turned escaped user text back into
 * live markup.
 */
export function decodeAttributeEntities(value: string): string {
  if (!value.includes('&'))
    return value
  let out = value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
  if (out.includes('&#')) {
    out = out
      .replace(/&#0?39;/g, '\'')
      .replace(/&#x27;/gi, '\'')
  }
  // Last, so that `&amp;lt;` decodes to `&lt;` rather than to `<`.
  return out.replaceAll('&amp;', '&')
}

export function decodeStxProp(attrValue: string, options?: { debug?: boolean }): unknown {
  // Preferred format: base64-encoded JSON.
  try {
    const json = Buffer.from(attrValue, 'base64').toString('utf8')
    return JSON.parse(json)
  }
  catch {
    // Fall through to the legacy format below.
  }

  // Legacy format: HTML-entity-escaped JSON.
  try {
    const unescaped = attrValue
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
    return JSON.parse(unescaped)
  }
  catch (error) {
    if (options?.debug)
      console.error('Error decoding __stx_ prop:', error)
    return attrValue
  }
}

/**
 * Parse multiline attributes from a component tag
 * Handles HTML content inside attribute values correctly
 *
 * @param attributesStr - The attributes string (may be multiline)
 * @returns Object mapping attribute names to values
 */
/**
 * Read a `{...}` attribute value whole, from `start`, matching nested braces and
 * ignoring braces inside quotes. Returns the text including both outer braces;
 * an unterminated value returns the rest of the string rather than throwing,
 * so a malformed tag degrades to one bad prop instead of a shattered tag.
 */
export function readBracedValue(source: string, start: number): string {
  const len = source.length
  let depth = 0
  let quote = 0
  let pos = start
  while (pos < len) {
    const code = source.charCodeAt(pos)
    if (quote !== 0) {
      if (code === 92) pos++
      else if (code === quote) quote = 0
    }
    else if (code === 34 || code === 39 || code === 96) {
      quote = code
    }
    else if (code === 123) {
      depth++
    }
    else if (code === 125) {
      depth--
      if (depth === 0)
        return source.slice(start, pos + 1)
    }
    pos++
  }
  return source.slice(start)
}

/**
 * The expression inside a `prop={expr}` value, or null when `value` is not a
 * braced expression. `{handler}` unwraps to `handler`; the JSX double-brace
 * `{{ a: 1 }}` unwraps to the object literal `{ a: 1 }` (stacksjs/stx#1956).
 */
export function unwrapBracedExpression(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}'))
    return null
  // Only when the braces are actually balanced across the whole value, so a
  // malformed `{a} text {b}` is left alone rather than silently re-read.
  if (readBracedValue(trimmed, 0).length !== trimmed.length)
    return null
  return trimmed.slice(1, -1).trim()
}

function readQuotedAttrValue(str: string, start: number, quoteCode: number, allowEscapes: boolean): { value: string, nextPos: number } {
  const len = str.length
  const quoteChar = quoteCode === 34 ? '"' : '\''
  if (!allowEscapes) {
    const close = str.indexOf(quoteChar, start)
    if (close === -1)
      return { value: str.slice(start), nextPos: len }
    return { value: str.slice(start, close), nextPos: close + 1 }
  }
  const close = str.indexOf(quoteChar, start)
  const slash = str.indexOf('\\', start)
  // Fast path: no backslash before the closing quote (99% of attributes)
  if (slash === -1 || (close !== -1 && close < slash)) {
    if (close === -1)
      return { value: str.slice(start), nextPos: len }
    return { value: str.slice(start, close), nextPos: close + 1 }
  }
  let value = ''
  let chunkStart = start
  let pos = start
  while (pos < len) {
    const code = str.charCodeAt(pos)
    if (code === 92 && pos + 1 < len) {
      if (pos > chunkStart)
        value += str.slice(chunkStart, pos)
      pos++
      chunkStart = pos
      pos++
      continue
    }
    if (code === quoteCode) {
      if (pos > chunkStart)
        value += str.slice(chunkStart, pos)
      return { value, nextPos: pos + 1 }
    }
    pos++
  }
  if (pos > chunkStart)
    value += str.slice(chunkStart, pos)
  return { value, nextPos: len }
}

export function parseMultilineAttributes(attributesStr: string): Record<string, string> {
  const props: Record<string, string> = {}
  let pos = 0
  const len = attributesStr.length

  while (pos < len) {
    // Skip whitespace (including newlines)
    while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
      pos++

    if (pos >= len)
      break

    // Read attribute name
    const nameStart = pos
    while (pos < len) {
      const c = attributesStr.charCodeAt(pos)
      if (c === 61 || isAttrSpaceCode(c)) break
      pos++
    }

    if (pos === nameStart)
      break
    const name = attributesStr.slice(nameStart, pos)

    // Skip @ event attributes and : directive attributes (handled by event/directive processing)
    const firstCode = name.charCodeAt(0)
    if (firstCode === 64 || firstCode === 58) {
      // Skip to next attribute
      while (pos < len) {
        const c = attributesStr.charCodeAt(pos)
        if (c === 34 || c === 39) break
        pos++
      }
      if (pos < len) {
        const quote = attributesStr.charCodeAt(pos)
        pos++
        while (pos < len && attributesStr.charCodeAt(pos) !== quote) {
          if (attributesStr.charCodeAt(pos) === 92) pos++
          pos++
        }
        pos++
      }
      continue
    }

    // Skip whitespace
    while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
      pos++

    // Check for = sign
    if (pos < len && attributesStr.charCodeAt(pos) === 61) {
      pos++ // Skip =

      // Skip whitespace after =
      while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
        pos++

      // Read value
      let value = ''
      const valCode = pos < len ? attributesStr.charCodeAt(pos) : 0
      if (valCode === 34 || valCode === 39) {
        const quoted = readQuotedAttrValue(attributesStr, pos + 1, valCode, true)
        value = quoted.value
        pos = quoted.nextPos
      }
      else if (valCode === 123) {
        // A JSX-style `prop={expr}` value. Not stx syntax (`:prop="expr"` is),
        // but it has to be consumed as ONE token regardless (stacksjs/stx#1956).
        // Reading to the next whitespace ended the value at `{{` and turned the
        // rest of the object literal into attribute NAMES -- `name:`, `'John`,
        // `Doe'`, `notifications:`, `true`, `}}` -- which became context keys.
        // `true` is identifier-shaped but reserved, so it reached new Function
        // as a parameter name and took down the component's whole
        // <script server> (that half fixed in ffeaec7058).
        value = readBracedValue(attributesStr, pos)
        pos += value.length
      }
      else {
        // Unquoted value (read until whitespace)
        const valStart = pos
        while (pos < len && !isAttrSpaceCode(attributesStr.charCodeAt(pos)))
          pos++
        value = attributesStr.slice(valStart, pos)
      }

      props[name] = value
    }
    else {
      // Boolean attribute
      props[name] = 'true'
    }
  }

  return props
}

/** Pass html for rendered markup, where backslashes do not escape attribute delimiters. */
export function parseAttributes(attributesStr: string, options?: { html?: boolean }): ParsedAttribute[] {
  const attributes: ParsedAttribute[] = []
  let pos = 0
  const len = attributesStr.length
  const allowEscapes = !options?.html

  while (pos < len) {
    // Skip whitespace
    while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
      pos++

    if (pos >= len)
      break

    // Read attribute name (until = or whitespace or end)
    const nameStart = pos
    while (pos < len) {
      const c = attributesStr.charCodeAt(pos)
      if (c === 61 || isAttrSpaceCode(c)) break
      pos++
    }

    if (pos === nameStart)
      break
    const name = attributesStr.slice(nameStart, pos)

    // Skip whitespace
    while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
      pos++

    // Check for = sign
    if (pos < len && attributesStr.charCodeAt(pos) === 61) {
      pos++ // Skip =

      // Skip whitespace after =
      while (pos < len && isAttrSpaceCode(attributesStr.charCodeAt(pos)))
        pos++

      // Read value
      let value = ''
      const valCode = pos < len ? attributesStr.charCodeAt(pos) : 0
      if (valCode === 34 || valCode === 39) {
        const quoted = readQuotedAttrValue(attributesStr, pos + 1, valCode, allowEscapes)
        value = quoted.value
        pos = quoted.nextPos
      }
      else if (valCode === 123) {
        // A JSX-style `prop={expr}` value. Not stx syntax (`:prop="expr"` is),
        // but it has to be consumed as ONE token regardless (stacksjs/stx#1956).
        // Reading to the next whitespace ended the value at `{{` and turned the
        // rest of the object literal into attribute NAMES -- `name:`, `'John`,
        // `Doe'`, `notifications:`, `true`, `}}` -- which became context keys.
        // `true` is identifier-shaped but reserved, so it reached new Function
        // as a parameter name and took down the component's whole
        // <script server> (that half fixed in ffeaec7058).
        value = readBracedValue(attributesStr, pos)
        pos += value.length
      }
      else {
        // Unquoted value (read until whitespace)
        const valStart = pos
        while (pos < len && !isAttrSpaceCode(attributesStr.charCodeAt(pos)))
          pos++
        value = attributesStr.slice(valStart, pos)
      }

      attributes.push({ name, value })
    }
    else {
      // Boolean attribute (no value)
      attributes.push({ name, value: true })
    }
  }

  return attributes
}

/**
 * Process built-in STX components like <stx-loading-indicator>
 */
export async function processBuiltInComponents(
  template: string,
  _context: Record<string, any>,
  _filePath: string,
  _options: StxOptions,
): Promise<string> {
  let output = template

  // Process <stx-loading-indicator> component
  output = output.replace(
    /<stx-loading-indicator([^>]*?)(?:\s*\/>|><\/stx-loading-indicator>)/gi,
    (_match, attrs) => {
      // Parse attributes
      const colorMatch = attrs.match(/color=["']([^"']+)["']/i)
      const initialColorMatch = attrs.match(/initial-color=["']([^"']+)["']/i)
      const heightMatch = attrs.match(/height=["']([^"']+)["']/i)
      const durationMatch = attrs.match(/duration=["']([^"']+)["']/i)
      const throttleMatch = attrs.match(/throttle=["']([^"']+)["']/i)
      const zIndexMatch = attrs.match(/z-index=["']([^"']+)["']/i)

      // Sanitize CSS values to prevent injection (strip semicolons, braces, url())
      const sanitizeCss = (v: string): string => v.replace(/[;{}()]/g, '').replace(/url/gi, '')
      const options = {
        color: sanitizeCss(colorMatch?.[1] || '#6366f1'),
        initialColor: sanitizeCss(initialColorMatch?.[1] || ''),
        height: sanitizeCss(heightMatch?.[1] || '3px'),
        duration: durationMatch ? Number.parseInt(durationMatch[1]) : 2000,
        throttle: throttleMatch ? Number.parseInt(throttleMatch[1]) : 200,
        zIndex: zIndexMatch ? Number.parseInt(zIndexMatch[1]) : 999999,
      }

      const gradient = options.initialColor
        ? `linear-gradient(to right, ${options.initialColor}, ${options.color})`
        : options.color

      return `
<div id="stx-loading-indicator" style="position:fixed;top:0;left:0;right:0;height:${options.height};background:${gradient};z-index:${options.zIndex};transform:scaleX(0);transform-origin:left;transition:transform 0.1s ease-out,opacity 0.3s ease;opacity:0;pointer-events:none">
  <div style="position:absolute;top:0;left:0;right:0;bottom:0;background:linear-gradient(90deg,transparent 0%,rgba(255,255,255,0.4) 50%,transparent 100%);animation:stx-shimmer 1.5s infinite"></div>
</div>
<style>@keyframes stx-shimmer{0%{transform:translateX(-100%)}100%{transform:translateX(100%)}}</style>
<script>
(function(){var el=document.getElementById('stx-loading-indicator'),p=0,l=!1,i=null;function u(v){p=Math.min(Math.max(v,0),100);if(el){el.style.opacity=p>0?'1':'0';el.style.transform='scaleX('+(p/100)+')'}}window.stxLoading={start:function(){l=!0;p=0;u(10);if(i)clearInterval(i);i=setInterval(function(){if(!l)return;var r=90-p,inc=Math.max(0.5,r*0.1);if(p<90)u(p+inc)},${options.throttle})},finish:function(){l=!1;if(i){clearInterval(i);i=null}u(100);setTimeout(function(){if(el)el.style.opacity='0';setTimeout(function(){p=0;if(el)el.style.transform='scaleX(0)'},300)},200)},set:function(v){u(v)},clear:function(){l=!1;p=0;if(i){clearInterval(i);i=null}if(el){el.style.opacity='0';el.style.transform='scaleX(0)'}}};document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a');if(!a)return;var h=a.getAttribute('href');if(!h||h.startsWith('http')||h.startsWith('#')||h.startsWith('mailto:')||h.startsWith('tel:')||a.target==='_blank')return;window.stxLoading.start()});window.addEventListener('popstate',function(){window.stxLoading.start()});window.addEventListener('load',function(){window.stxLoading.finish()})})();
</script>`
    },
  )

  return output
}

/**
 * Process @import directives for explicit component imports.
 *
 * Syntax:
 *   @import('components/Card')
 *   @import('ui/Button', 'ui/Modal')
 *   @import('Card', 'Button', 'Modal')
 *
 * This allows explicit importing of components from any path,
 * overriding the auto-import from the components directory.
 */
export async function processImportDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  let output = template

  // Initialize imported components registry in context
  if (!context.__importedComponents) {
    context.__importedComponents = new Map<string, string>()
  }
  const importedComponents = context.__importedComponents as Map<string, string>

  // Match @import('path') or @import('path1', 'path2', ...)
  const importRegex = /@import\s*\(\s*([^)]+)\s*\)/g
  let match

  while ((match = importRegex.exec(output)) !== null) {
    const [fullMatch, pathsString] = match

    // Parse the paths (handle quoted strings separated by commas)
    const paths = pathsString
      .split(',')
      .map(p => p.trim().replace(/^['"]|['"]$/g, ''))
      .filter(p => p.length > 0)

    for (const componentPath of paths) {
      // Get the component name from the path (last segment)
      const segments = componentPath.split('/')
      const fileName = segments[segments.length - 1]
      // Remove .stx extension if present, convert to PascalCase for matching
      const baseName = fileName.replace(/\.stx$/, '')
      const componentName = baseName.includes('-')
        ? baseName.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('')
        : baseName.charAt(0).toUpperCase() + baseName.slice(1)

      // Resolve the full path
      let resolvedPath: string | null = null

      // Try different resolution strategies
      const possiblePaths = [
        // Relative to current file
        path.resolve(path.dirname(filePath), `${componentPath}.stx`),
        path.resolve(path.dirname(filePath), componentPath),
        // Relative to components dir
        path.resolve(options.componentsDir || 'components', `${componentPath}.stx`),
        path.resolve(options.componentsDir || 'components', componentPath),
        // Absolute path
        componentPath.endsWith('.stx') ? componentPath : `${componentPath}.stx`,
      ]

      for (const tryPath of possiblePaths) {
        try {
          const stat = await Bun.file(tryPath).exists()
          if (stat) {
            resolvedPath = tryPath
            break
          }
        }
        catch {
          // Continue trying
        }
      }

      if (resolvedPath) {
        // Register the component for both PascalCase and kebab-case usage
        importedComponents.set(componentName, resolvedPath)
        importedComponents.set(baseName, resolvedPath)
        importedComponents.set(baseName.toLowerCase(), resolvedPath)
        // Also register kebab-case version
        const kebabCase = componentName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
        importedComponents.set(kebabCase, resolvedPath)

        // Track as dependency
        dependencies.add(resolvedPath)

        if (options.debug) {
          console.log(`Imported component: ${componentName} -> ${resolvedPath}`)
        }
      }
      else if (options.debug) {
        console.warn(`Could not resolve imported component: ${componentPath}`)
      }
    }

    // Remove the @import directive from output
    output = output.replace(fullMatch, '')
    importRegex.lastIndex = 0
  }

  return output
}

/**
 * Process @component directives
 */
export async function processComponentDirectives(
  template: string,
  context: Record<string, any>,
  filePath: string,
  componentsDir: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  let output = template

  // Use shared processedComponents set from context to prevent infinite recursion
  // across nested processDirectives calls
  if (!context.__processedComponents) {
    context.__processedComponents = new Set<string>()
  }
  const processedComponents = context.__processedComponents as Set<string>

  // Find all component directives with balanced paren matching for nested objects
  const componentPat = /@component\s*\(/g
  let match: RegExpExecArray | null

  while ((match = componentPat.exec(output)) !== null) {
    const cStart = match.index
    const openP = cStart + match[0].length - 1
    let d = 1, p = openP + 1
    while (p < output.length && d > 0) { if (output[p] === '(') d++; else if (output[p] === ')') { d--; if (d === 0) break } p++ }
    if (d !== 0) break
    const innerArgs = output.substring(openP + 1, p)
    const directiveEnd = p + 1 // position after closing paren

    // Parse: 'componentPath', optional { props }
    const pathMatch = innerArgs.match(/^\s*['"]([^'"]+)['"]/)
    if (!pathMatch) {
      // Preserve malformed calls while advancing past them, including when a
      // later valid component causes another scan of the rendered document.
      componentPat.lastIndex = directiveEnd
      continue
    }
    const componentPath = pathMatch[1]
    let propsString: string | undefined
    const afterPath = innerArgs.slice(pathMatch[0].length)
    const propsMatch = afterPath.match(/^\s*,\s*/)
    if (propsMatch) {
      propsString = afterPath.slice(propsMatch[0].length).trim()
    }
    let props = {}

    // Parse props if provided — use safe evaluation to prevent code injection
    if (propsString) {
      try {
        props = safeEvaluateObject(propsString, context)
      }
      catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error)
        output = output.replace(output.substring(cStart, directiveEnd), `[Error parsing component props: ${msg}]`)
        continue
      }
    }

    // Check for @endcomponent to extract slot content
    let slotContent = ''
    let fullMatchEnd = directiveEnd
    const afterDirective = output.substring(directiveEnd)
    const endComponentMatch = afterDirective.match(/^([\s\S]*?)@endcomponent/)
    if (endComponentMatch) {
      slotContent = endComponentMatch[1].trim()
      fullMatchEnd = directiveEnd + endComponentMatch[0].length
    }

    // eslint-disable-next-line pickier/no-unused-vars
    const fullMatch = output.substring(cStart, fullMatchEnd)

    // Process the component
    const processedContent = await renderComponentWithSlot(
      componentPath,
      props,
      slotContent,
      componentsDir,
      context,
      filePath,
      options,
      processedComponents,
      dependencies,
    )

    // Replace in the output
    output = output.substring(0, cStart) + processedContent + output.substring(fullMatchEnd)

    // Reset regex index to start from the beginning
    componentPat.lastIndex = 0
  }

  return output
}

/**
 * Process custom element components (both kebab-case and PascalCase)
 * Uses a proper parser that handles HTML content inside attribute values
 */
export async function processCustomElements(
  template: string,
  context: Record<string, any>,
  filePath: string,
  componentsDir: string,
  options: StxOptions,
  dependencies: Set<string>,
): Promise<string> {
  let output = template

  // Use shared processedComponents set from context to prevent infinite recursion
  // across nested processDirectives calls
  if (!context.__processedComponents) {
    context.__processedComponents = new Set<string>()
  }
  const processedComponents = context.__processedComponents as Set<string>

  // Standard HTML tags to exclude from component processing
  const htmlTags = new Set([
    'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio',
    'b', 'base', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button',
    'canvas', 'caption', 'cite', 'code', 'col', 'colgroup',
    'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt',
    'em', 'embed',
    'fieldset', 'figcaption', 'figure', 'footer', 'form',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr', 'html',
    'i', 'iframe', 'img', 'input', 'ins',
    'kbd',
    'label', 'legend', 'li', 'link',
    'main', 'map', 'mark', 'menu', 'meta', 'meter',
    'nav', 'noscript',
    'object', 'ol', 'optgroup', 'option', 'output',
    'p', 'param', 'picture', 'pre', 'progress',
    'q',
    'rp', 'rt', 'ruby',
    's', 'samp', 'script', 'section', 'select', 'slot', 'small', 'source', 'span', 'strong', 'style', 'sub', 'summary', 'sup', 'svg',
    'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track',
    'u', 'ul',
    'var', 'video',
    'wbr',
    // SVG elements
    'path', 'circle', 'rect', 'line', 'polygon', 'polyline', 'ellipse',
    'text', 'tspan', 'textPath',
    'g', 'defs', 'use', 'symbol', 'image',
    'clipPath', 'mask', 'pattern', 'marker',
    'linearGradient', 'radialGradient', 'stop',
    'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
    'feDiffuseLighting', 'feDisplacementMap', 'feDropShadow', 'feFlood', 'feGaussianBlur',
    'feImage', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'feSpecularLighting',
    'feTile', 'feTurbulence', 'foreignObject',
    'animate', 'animateMotion', 'animateTransform', 'set', 'mpath',
    'desc', 'metadata', 'switch', 'view',
  ])

  // Stash <script> bodies before the three-pass scan so JS string
  // literals containing tag-like substrings aren't mis-resolved as
  // component references. See stacksjs/stx#1730 — the live path in
  // component-renderer.ts has the same fix; this branch isn't on the
  // current call graph but matches the fix defensively in case it
  // gets reintroduced.
  const stashed = stashScriptElements(output)
  output = stashed.output

  // Process kebab-case components (e.g., <my-component />)
  const kebabPattern = /[a-z][a-z0-9]*-[a-z0-9-]*/
  output = await processComponentsWithParser(output, kebabPattern, false)

  // Process PascalCase components (e.g., <MyComponent />) - skip HTML tags
  // SHOUTED in caps (<STYLE>, <DIV>), which are elements, not components.
  const pascalPattern = /[A-Z][a-zA-Z0-9]*/
  output = await processComponentsWithParser(output, pascalPattern, true, uppercaseHtmlTagSkip(htmlTags))

  // Process single-word lowercase components (e.g., <card />) - skip HTML tags
  const lowercasePattern = /[a-z][a-z0-9]*/
  output = await processComponentsWithParser(output, lowercasePattern, false, htmlTags)

  // Restore the stashed <script> blocks. A pass that resolved no component
  // tags gets the original document back without rebuilding it.
  output = stashed.restore(output)

  return output

  /**
   * Process components using the proper parser that handles quoted strings
   */
  async function processComponentsWithParser(html: string, tagPattern: RegExp, isPascalCase: boolean, skipTags?: Set<string> | ((tagName: string) => boolean)): Promise<string> {
    let result = html

    // Find all matching component tags (pass skipTags to avoid consuming HTML tag content)
    const tags = findComponentTags(result, tagPattern, skipTags)

    // Process from end to start to preserve indices
    for (let i = tags.length - 1; i >= 0; i--) {
      const tag = tags[i]

      const componentPath = isPascalCase ? pascalToKebab(tag.tagName) : tag.tagName

      // A hyphenated tag with no matching STX component is a native Custom
      // Element. Preserve it for the browser instead of replacing it with a
      // missing-component error. File components still take precedence.
      if (!isPascalCase && tag.tagName.includes('-') && !await userComponentFileExists(componentPath, componentsDir, context, filePath, options)) {
        continue
      }

      // Parse attributes using the robust parser that handles HTML in values
      const rawProps = parseMultilineAttributes(tag.attributes)

      // Process props: evaluate {{ }} expressions and :prop="var" bindings
      const props: Record<string, unknown> = {}
      for (const [attrName, attrValue] of Object.entries(rawProps)) {
        // Skip @ event attributes - they're processed by processEventDirectives
        if (attrName.startsWith('@')) {
          continue
        }

        // Handle pre-evaluated props from loop processing (__stx_propName="serialized_json")
        // These were evaluated at loop iteration time and serialized as JSON
        if (attrName.startsWith('__stx_')) {
          const propName = attrName.slice(6) // Remove __stx_ prefix
          props[propName] = decodeStxProp(attrValue as string, options)
          continue
        }

        // Handle :prop="expression" or :prop (shorthand) dynamic binding
        // Shorthand syntax: :propName is equivalent to :propName="propName"
        if (attrName.startsWith(':')) {
          const propName = attrName.slice(1) // Remove the : prefix
          // If value is 'true' (boolean attribute), use shorthand syntax
          // :trail becomes :trail="trail"
          const expression = attrValue === 'true' ? propName : attrValue

          try {
            // Use safe evaluation to prevent code injection
            if (!isExpressionSafe(expression)) {
              if (options.debug) {
                console.error(`Unsafe expression in :${propName} binding: ${expression}`)
              }
              props[propName] = attrValue
            }
            else {
              const valueFn = createSafeFunction(expression, Object.keys(context))
              props[propName] = valueFn(...Object.values(context))
            }
          }
          catch (error) {
            if (options.debug) {
              console.error(`Error evaluating :${propName} binding:`, error)
            }
            props[propName] = attrValue // Fall back to string value
          }
          continue
        }

        // Check if value contains {{ }} expressions
        if (typeof attrValue === 'string' && attrValue.includes('{{') && attrValue.includes('}}')) {
          // Check if the entire value is a single expression: {{ expr }}
          const singleExprMatch = attrValue.match(/^\{\{\s*([\s\S]+?)\s*\}\}$/)
          if (singleExprMatch) {
            // Single expression - evaluate and use the result directly
            try {
              const expression = singleExprMatch[1]
              if (!isExpressionSafe(expression)) {
                if (options.debug) {
                  console.error(`Unsafe expression in ${attrName}: ${expression}`)
                }
                props[attrName] = attrValue
              }
              else {
                const valueFn = createSafeFunction(expression, Object.keys(context))
                props[attrName] = valueFn(...Object.values(context))
              }
            }
            catch (error) {
              if (options.debug) {
                console.error(`Error evaluating expression for ${attrName}:`, error)
              }
              props[attrName] = attrValue // Fall back to string value
            }
          }
          else {
            // Mixed content - interpolate expressions within the string
            let result = attrValue
            const exprPattern = /\{\{\s*([\s\S]+?)\s*\}\}/g
            let match
            while ((match = exprPattern.exec(attrValue)) !== null) {
              try {
                const expression = match[1]
                if (!isExpressionSafe(expression)) {
                  if (options.debug) {
                    console.error(`Unsafe expression in ${attrName}: ${expression}`)
                  }
                  continue
                }
                const valueFn = createSafeFunction(expression, Object.keys(context))
                const evaluated = valueFn(...Object.values(context))
                result = result.replace(match[0], String(evaluated ?? ''))
              }
              catch (error) {
                if (options.debug) {
                  console.error(`Error evaluating expression in ${attrName}:`, error)
                }
              }
            }
            props[attrName] = result
          }
        }
        else {
          // Static attribute. Its value is HTML source, so the entities in it
          // are the author's way of writing characters the attribute syntax
          // would otherwise eat: `title="Tom &amp; Jerry"` means `Tom & Jerry`.
          //
          // This is the only place a prop needs decoding, and it is deliberately
          // done here rather than later over the whole component context, which
          // is what used to happen and which unescaped values an application had
          // escaped on purpose.
          props[attrName] = decodeAttributeEntities(attrValue as string)
        }
      }

      // Process the component
      const processedContent = await renderComponentWithSlot(
        componentPath,
        props,
        tag.content,
        componentsDir,
        context,
        filePath,
        options,
        processedComponents,
        dependencies,
        undefined,
        undefined,
        tag.tagName,
      )

      // Replace the tag with processed content
      result = result.substring(0, tag.startIndex) + processedContent + result.substring(tag.endIndex)
    }

    return result
  }

}

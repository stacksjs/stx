/**
 * Element-position-aware masking.
 *
 * Several pipeline stages temporarily replace `<script>…</script>` bodies or
 * `<!-- … -->` comments with sentinel placeholders so later passes don't process
 * their contents, then restore them at the end. A naive global regex
 * (`/<script…>…<\/script>/g`, `/<!--…-->/g`) also matches such a token when it
 * appears INSIDE a quoted attribute value — e.g. `aria-label="<script>x</script>"`
 * or `title="<!-- "><img onerror=alert(1)> -->"`. The renderer's HTML-escaping
 * then runs against the harmless placeholder, and the raw token is restored into
 * the attribute afterward, breaking out of it — an XSS.
 *
 * `maskAtElementPosition` walks the string tracking tag/attribute/quote state and
 * only masks tokens that begin at *element position* (not within an open tag, not
 * inside a quoted attribute value). A token embedded in an attribute is left in
 * place to be escaped normally.
 *
 * @module html-masking
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { LRUCache } from './performance-utils'
import { renderMemo } from './render-memo'

/**
 * Locate a maskable token starting at `html[i]`.
 * @returns the end index (exclusive) of the token, or -1 if none starts here.
 */
export type TokenMatcher = (html: string, i: number) => number

export interface ElementPositionToken {
  start: number
  end: number
  token: string
}

export interface HtmlTagToken {
  start: number
  end: number
  name: string
  attributes: string
  closing: boolean
  selfClosing: boolean
}

const LEADING_WHITESPACE = /\s*/y
const MASKED_HTML_COMMENT = /\x00STX_HTML_COMMENT_\d+\x00/y

/** Stop at the first content after whitespace and complete, optionally masked comments. */
export function skipLeadingHtmlTrivia(html: string): number {
  let cursor = 0
  while (cursor < html.length) {
    LEADING_WHITESPACE.lastIndex = cursor
    LEADING_WHITESPACE.exec(html)
    cursor = LEADING_WHITESPACE.lastIndex
    if (html.startsWith('<!--', cursor)) {
      const end = html.indexOf('-->', cursor + 4)
      if (end === -1) return cursor
      cursor = end + 3
      continue
    }
    MASKED_HTML_COMMENT.lastIndex = cursor
    if (MASKED_HTML_COMMENT.test(html)) {
      cursor = MASKED_HTML_COMMENT.lastIndex
      continue
    }
    return cursor
  }
  return cursor
}

// RCDATA and legacy raw-text bodies can contain tag-looking text. Treat them
// as opaque just like scripts/styles when callers scan actual DOM elements.
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes'])

/**
 * Locate the first closing tag `</<lowerTag>\s*>` at or after `from` using SIMD
 * `indexOf('</', ...)` instead of the case-insensitive regex engine (#1945).
 */
function findRawTextClose(html: string, from: number, lowerTag: string, returnEnd: boolean): number {
  const len = html.length
  const tagLen = lowerTag.length
  let pos = from
  while (pos < len) {
    const idx = html.indexOf('</', pos)
    if (idx === -1) return -1
    const afterName = idx + 2 + tagLen
    if (afterName < len && eqAsciiLower(html, idx + 2, lowerTag)) {
      let k = afterName
      while (k < len) {
        const c = html.charCodeAt(k)
        if (c === 32 || (c >= 9 && c <= 13)) k++
        else break
      }
      if (k < len && html.charCodeAt(k) === 62)
        return returnEnd ? k + 1 : idx
    }
    pos = idx + 2
  }
  return -1
}

/**
 * Monotonic forward quote cursor for finding `>` outside HTML attribute quotes
 * via SIMD `indexOf` jumps in strict O(n) total time across a forward tag scan (#1945).
 */
class MonotonicTagEndCursor {
  private nextDq = -2
  private nextSq = -2

  constructor(private readonly html: string) {}

  find(start: number): number {
    const html = this.html
    let pos = start
    let gt = html.indexOf('>', pos)
    if (gt === -1) return -1
    if (this.nextDq === -2 || (this.nextDq !== -1 && this.nextDq < pos))
      this.nextDq = html.indexOf('"', pos)
    if (this.nextSq === -2 || (this.nextSq !== -1 && this.nextSq < pos))
      this.nextSq = html.indexOf('\'', pos)
    while (true) {
      const hasDq = this.nextDq !== -1 && this.nextDq < gt
      const hasSq = this.nextSq !== -1 && this.nextSq < gt
      if (!hasDq && !hasSq)
        return gt
      if (hasDq && (!hasSq || this.nextDq < this.nextSq)) {
        const close = html.indexOf('"', this.nextDq + 1)
        if (close === -1) return -1
        pos = close + 1
        if (pos > gt) {
          gt = html.indexOf('>', pos)
          if (gt === -1) return -1
        }
        this.nextDq = html.indexOf('"', pos)
        if (this.nextSq !== -1 && this.nextSq < pos)
          this.nextSq = html.indexOf('\'', pos)
      }
      else {
        const close = html.indexOf('\'', this.nextSq + 1)
        if (close === -1) return -1
        pos = close + 1
        if (pos > gt) {
          gt = html.indexOf('>', pos)
          if (gt === -1) return -1
        }
        this.nextSq = html.indexOf('\'', pos)
        if (this.nextDq !== -1 && this.nextDq < pos)
          this.nextDq = html.indexOf('"', pos)
      }
    }
  }
}

/**
 * Tell which tags hold a match of `pattern` (global) somewhere, for a scan that
 * would otherwise take every tag of the page apart to find the few that do.
 * Ask with the offsets of the tags' `<`, in order.
 */
export function tagsHolding(html: string, pattern: RegExp): (start: number) => boolean {
  const ends = new MonotonicTagEndCursor(html)
  let next = -2
  return (start) => {
    // A `<` in text starts no tag, and quotes after it would mislead `ends`.
    const letter = html.charCodeAt(start + 1) | 0x20
    if (letter < 97 || letter > 122) return false
    if (next !== -1 && next < start) {
      pattern.lastIndex = start
      next = pattern.exec(html)?.index ?? -1
    }
    if (next === -1) return false
    const end = ends.find(start + 1)
    return end === -1 || next < end
  }
}

/** Find an opening or closing tag's delimiter, skipping each quoted value. */
function htmlTagEnd(html: string, start: number): number {
  const len = html.length
  for (let i = start; i < len; i++) {
    const code = html.charCodeAt(i)
    if (code === 0x3e) return i // >
    if (code === 0x22 || code === 0x27) {
      // HTML attribute quotes have no backslash escape.
      const close = html.indexOf(code === 0x22 ? '"' : '\'', i + 1)
      if (close === -1) return -1
      i = close
    }
  }
  return -1
}

/**
 * Match `/<\/?[a-zA-Z][a-zA-Z0-9-]*\b/y` at `start` (where `html[start] === '<'`)
 * without invoking the regex engine on every `<` in multi-hundred-KB documents (#1945).
 * Returns the index immediately after the tag name, or -1 if it does not match.
 */
function matchHtmlTagNameEnd(html: string, start: number, closing: boolean): number {
  const len = html.length
  const nameStart = start + (closing ? 2 : 1)
  if (nameStart >= len)
    return -1
  const first = html.charCodeAt(nameStart)
  if (!((first >= 65 && first <= 90) || (first >= 97 && first <= 122)))
    return -1
  let end = nameStart + 1
  while (end < len) {
    const c = html.charCodeAt(end)
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45)
      end++
    else
      break
  }
  const nextIsUnderscore = end < len && html.charCodeAt(end) === 95
  if (html.charCodeAt(end - 1) === 45) {
    // Trailing `-` is non-word, so `\b` matches there iff followed by a word char (`_`).
    if (!nextIsUnderscore) {
      while (end > nameStart && html.charCodeAt(end - 1) === 45)
        end--
    }
    return end
  }
  return nextIsUnderscore ? -1 : end
}

const RAW_TEXT_FIRST_LETTER_MASK = (1 << ('p'.charCodeAt(0) - 97))
  | (1 << ('s'.charCodeAt(0) - 97))
  | (1 << ('t'.charCodeAt(0) - 97))
  | (1 << ('x'.charCodeAt(0) - 97))
  | (1 << ('i'.charCodeAt(0) - 97))
  | (1 << ('n'.charCodeAt(0) - 97))

const RAW_TEXT_TAG_NAMES = ['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'] as const

interface TagNameFilter {
  letterMask: number
  byFirstAndLen: Map<number, string[]>
}

const tagFilterCache = new WeakMap<ReadonlySet<string>, TagNameFilter>()

function tagFilterFor(names: ReadonlySet<string>): TagNameFilter {
  let filter = tagFilterCache.get(names)
  if (filter !== undefined)
    return filter
  let letterMask = RAW_TEXT_FIRST_LETTER_MASK
  const byFirstAndLen = new Map<number, string[]>()
  const add = (rawName: string): void => {
    const lower = rawName.toLowerCase()
    if (!lower.length) return
    const first = lower.charCodeAt(0)
    if (first >= 97 && first <= 122)
      letterMask |= 1 << (first - 97)
    const key = (first << 8) | lower.length
    const list = byFirstAndLen.get(key)
    if (list === undefined)
      byFirstAndLen.set(key, [lower])
    else if (!list.includes(lower))
      list.push(lower)
  }
  for (const name of RAW_TEXT_TAG_NAMES)
    add(name)
  for (const name of names)
    add(name)
  filter = { letterMask, byFirstAndLen }
  tagFilterCache.set(names, filter)
  return filter
}

function eqAsciiLower(html: string, start: number, lowerCandidate: string): boolean {
  for (let i = 0; i < lowerCandidate.length; i++) {
    const c = html.charCodeAt(start + i)
    const lower = c >= 65 && c <= 90 ? c + 32 : c
    if (lower !== lowerCandidate.charCodeAt(i))
      return false
  }
  return true
}

/**
 * Scan tag boundaries once. A lowercase name filter limits the allocated tokens,
 * while every tag still participates in comment, attribute and raw-text handling.
 * An optional `includeAttributes` predicate lets callers skip slicing attribute
 * text for tags they will not inspect (#1945).
 */
export function scanHtmlTags(
  html: string,
  names?: ReadonlySet<string>,
  includeAttributes?: (html: string, start: number, end: number, lowerName: string) => boolean,
  startOffset = 0,
  stopWhen?: (tag: HtmlTagToken) => boolean,
): HtmlTagToken[] {
  const tags: HtmlTagToken[] = []
  const filter = names ? tagFilterFor(names) : null
  const tagEndCursor = new MonotonicTagEndCursor(html)
  let cursor = startOffset
  const len = html.length
  while (cursor < len) {
    const start = html.indexOf('<', cursor)
    if (start === -1) break
    const afterLt = html.charCodeAt(start + 1)
    if (afterLt === 33 && html.charCodeAt(start + 2) === 45 && html.charCodeAt(start + 3) === 45) {
      const end = html.indexOf('-->', start + 4)
      if (end === -1) break
      cursor = end + 3
      continue
    }
    const closing = afterLt === 47
    const attributeStart = matchHtmlTagNameEnd(html, start, closing)
    if (attributeStart === -1) {
      cursor = start + 1
      continue
    }
    const end = html.charCodeAt(attributeStart) === 0x3e
      ? attributeStart
      : tagEndCursor.find(attributeStart)
    // An unfinished tag consumes the suffix. Retrying its inner '<' would
    // read quoted content as markup and can rescan the suffix repeatedly.
    if (end === -1) break
    const nameStart = start + (closing ? 2 : 1)
    let lower: string
    if (filter !== null) {
      const firstRaw = html.charCodeAt(nameStart)
      const firstLower = firstRaw >= 65 && firstRaw <= 90 ? firstRaw + 32 : firstRaw
      const firstBit = firstLower - 97
      if (firstBit >= 0 && firstBit < 26 && (filter.letterMask & (1 << firstBit)) === 0) {
        cursor = end + 1
        continue
      }
      const candidates = filter.byFirstAndLen.get((firstLower << 8) | (attributeStart - nameStart))
      if (candidates === undefined) {
        cursor = end + 1
        continue
      }
      let matched: string | undefined
      for (let i = 0; i < candidates.length; i++) {
        if (eqAsciiLower(html, nameStart, candidates[i])) {
          matched = candidates[i]
          break
        }
      }
      if (matched === undefined) {
        cursor = end + 1
        continue
      }
      lower = matched
      if (names!.has(lower)) {
        const selfClosing = html.charCodeAt(end - 1) === 47
        const attrEnd = selfClosing ? end - 1 : end
        const sliceAttrs = !closing && attrEnd > attributeStart && (!includeAttributes || includeAttributes(html, attributeStart, attrEnd, lower))
        const token: HtmlTagToken = {
          start,
          end: end + 1,
          name: html.startsWith(lower, nameStart) ? lower : html.slice(nameStart, attributeStart),
          attributes: sliceAttrs ? html.slice(attributeStart, attrEnd) : '',
          closing,
          selfClosing,
        }
        tags.push(token)
        if (stopWhen?.(token))
          break
      }
    }
    else {
      const name = html.slice(nameStart, attributeStart)
      lower = name.toLowerCase()
      const selfClosing = html.charCodeAt(end - 1) === 47
      const attrEnd = selfClosing ? end - 1 : end
      const sliceAttrs = !closing && attrEnd > attributeStart && (!includeAttributes || includeAttributes(html, attributeStart, attrEnd, lower))
      const token: HtmlTagToken = {
        start,
        end: end + 1,
        name,
        attributes: sliceAttrs ? html.slice(attributeStart, attrEnd) : '',
        closing,
        selfClosing,
      }
      tags.push(token)
      if (stopWhen?.(token))
        break
    }
    cursor = end + 1
    if (!closing && lower === 'plaintext')
      break
    if (!closing && RAW_TEXT_TAGS.has(lower)) {
      const closeStart = findRawTextClose(html, cursor, lower, false)
      if (closeStart === -1) break
      cursor = closeStart
    }
  }
  return tags
}

function rawTextBodyStart(html: string, i: number, lowerTag: string): number {
  const afterName = i + 1 + lowerTag.length
  if (afterName >= html.length || !eqAsciiLower(html, i + 1, lowerTag)) return -1
  const delim = html.charCodeAt(afterName)
  if (delim !== 62 && delim !== 32 && delim !== 47 && !(delim >= 9 && delim <= 13)) return -1
  const end = delim === 62 ? afterName : htmlTagEnd(html, afterName)
  return end === -1 ? -1 : end + 1
}

function matchElement(html: string, i: number, second: number, lowerTag: string): number {
  // Reject ordinary markup before checking the full tag name.
  if ((html.charCodeAt(i + 1) | 0x20) !== 0x73 || (html.charCodeAt(i + 2) | 0x20) !== second) return -1
  const bodyStart = rawTextBodyStart(html, i, lowerTag)
  if (bodyStart === -1) return -1
  return findRawTextClose(html, bodyStart, lowerTag, true)
}

/** Matches a real `<script…>…</script>` element (through the first `</script>`). */
export function matchScriptElement(html: string, i: number): number {
  return matchElement(html, i, 0x63, 'script')
}

/** Matches a real `<style…>…</style>` element (through the first `</style>`). */
export function matchStyleElement(html: string, i: number): number {
  return matchElement(html, i, 0x74, 'style')
}

/** Matches an HTML comment `<!-- … -->` (through the first `-->`). */
export function matchHtmlComment(html: string, i: number): number {
  if (!html.startsWith('<!--', i))
    return -1
  const closeRel = html.indexOf('-->', i + 4)
  if (closeRel === -1)
    return -1
  return closeRel + '-->'.length
}

/**
 * Strip STX `{{-- ... --}}` template comments outside `<script>`, `<style>`,
 * and HTML comments so tag names or directives written inside a comment
 * (for example `{{-- Markup and the <style> travel together. --}}`) cannot
 * disrupt script/style extraction or raw-text masking (#2400).
 */
export function stripTemplateComments(source: string): string {
  if (!source.includes('{{--'))
    return source
  let out = ''
  let cursor = 0
  let i = 0
  const n = source.length
  while (i < n) {
    const commentAt = source.indexOf('{{--', i)
    if (commentAt === -1)
      break
    const ltAt = source.indexOf('<', i)
    if (ltAt !== -1 && ltAt < commentAt) {
      const opaqueEnd = matchOpaqueRegion(source, ltAt)
      if (opaqueEnd > ltAt) {
        i = opaqueEnd
        continue
      }
      i = ltAt + 1
      continue
    }
    const closeAt = source.indexOf('--}}', commentAt + 4)
    if (closeAt === -1) {
      out += source.slice(cursor, commentAt)
      return out
    }
    out += source.slice(cursor, commentAt)
    cursor = closeAt + 4
    i = cursor
  }
  return cursor === 0 ? source : out + source.slice(cursor)
}

/**
 * Return the end of an opaque HTML region at `i`.
 *
 * Comments and raw-text elements are opaque to the browser tokenizer. A
 * `<script>` substring inside an HTML comment, a style body, or another script
 * body is text, not an element. Unclosed opaque regions consume the remainder
 * of the document, matching browser parsing closely enough for template scans.
 */
function matchOpaqueRegion(html: string, i: number): number {
  const first = html.charCodeAt(i + 1)
  if (first === 0x21 && html.startsWith('<!--', i)) {
    const end = matchHtmlComment(html, i)
    return end === -1 ? html.length : end
  }

  // Most tags are ordinary elements. Reject them before inspecting the full name.
  if ((first | 0x20) !== 0x73) return -1
  const second = html.charCodeAt(i + 2) | 0x20
  if (second !== 0x63 && second !== 0x74) return -1
  const lowerTag = second === 0x63 ? 'script' : 'style'
  const bodyStart = rawTextBodyStart(html, i, lowerTag)
  if (bodyStart === -1) return -1
  const closeEnd = findRawTextClose(html, bodyStart, lowerTag, true)
  return closeEnd === -1 ? html.length : closeEnd
}

/**
 * A known matcher needs its opening token somewhere in the document. A match
 * may still be inside an attribute or raw text, so positives use the full scan.
 */
function mayContainToken(html: string, match: TokenMatcher): boolean {
  if (match === matchHtmlComment) return html.includes('<!--')
  if (match === matchScriptElement) return (html.includes('<s') || html.includes('<S')) && /<script\b/i.test(html)
  if (match === matchStyleElement) return (html.includes('<s') || html.includes('<S')) && /<style\b/i.test(html)
  return true
}

/**
 * Find tokens that begin where an HTML element can actually start.
 *
 * The walk also treats comments and script/style raw-text bodies as opaque, so
 * callers never see tag-like text nested inside those regions. A caller that
 * only needs the first match can stop the scan there.
 */
export function scanAtElementPosition(html: string, match: TokenMatcher, { firstOnly = false } = {}): ElementPositionToken[] {
  return mayContainToken(html, match) ? scanMatchingTokens(html, match, firstOnly) : []
}

function scanMatchingTokens(html: string, match: TokenMatcher, firstOnly = false): ElementPositionToken[] {
  const tokens: ElementPositionToken[] = []
  visitMatchingTokens(html, match, (start, end) => {
    tokens.push({ start, end, token: html.slice(start, end) })
  }, firstOnly)
  return tokens
}

/** Remove authored script blocks and, when requested, style blocks in one pass. */
export function stripRawTextElements(html: string, stripStyles: boolean): string {
  if (!mayContainToken(html, matchScriptElement) && !(stripStyles && mayContainToken(html, matchStyleElement)))
    return html

  const match = stripStyles ? matchScriptOrStyleElement : matchScriptElement
  let output = ''
  let cursor = 0
  visitMatchingTokens(html, match, (start, end) => {
    output += html.slice(cursor, start)
    cursor = end
  })
  return cursor === 0 ? html : output + html.slice(cursor)
}

function matchScriptOrStyleElement(html: string, offset: number): number {
  return (html.charCodeAt(offset + 2) | 0x20) === 0x63
    ? matchScriptElement(html, offset)
    : matchStyleElement(html, offset)
}

function visitMatchingTokens(
  html: string,
  match: TokenMatcher,
  visit: (start: number, end: number) => void,
  firstOnly = false,
): void {
  const tagEndCursor = new MonotonicTagEndCursor(html)
  let i = 0
  const n = html.length
  while (i < n) {
    if (html.charCodeAt(i) !== 60) {
      // Most pages are text (or a large inlined runtime). Seek the next tag
      // in native code instead of indexing one JS character at a time.
      const next = html.indexOf('<', i + 1)
      if (next === -1)
        break
      i = next
      continue
    }

    const end = match(html, i)
    if (end > i) {
      visit(i, end)
      if (firstOnly)
        break
      i = end
      continue
    }

    const opaqueEnd = matchOpaqueRegion(html, i)
    if (opaqueEnd > i) {
      i = opaqueEnd
      continue
    }

    // Preserve the old two-character anchored test: it did not enter tag
    // state for a closing `</...>` because the slash occupied that span.
    const letter = html.charCodeAt(i + 1)
    if ((letter >= 65 && letter <= 90) || (letter >= 97 && letter <= 122)) {
      const tagEnd = tagEndCursor.find(i + 1)
      if (tagEnd === -1) break
      i = tagEnd + 1
    }
    else {
      i++
    }
  }
}

/**
 * Cheap, conservative preflight for the unresolved-expression cloak pass.
 *
 * A mustache in an element's own text needs at least two opening and two
 * closing braces outside tags, comments, and script/style raw text. They may
 * be separated by child elements, so looking only for contiguous `{{` is NOT
 * sufficient. False positives merely run the normal cloak scan; false
 * negatives would leave an unresolved expression visible.
 */
export function mightContainOwnTextMustache(html: string): boolean {
  if (!html.includes('{') || !html.includes('}'))
    return false
  let opening = 0
  let closing = 0
  let i = 0
  const len = html.length
  while (i < len) {
    const lt = html.indexOf('<', i)
    const textEnd = lt === -1 ? len : lt
    if (i < textEnd) {
      if (opening < 2) {
        let p = html.indexOf('{', i)
        while (p !== -1 && p < textEnd && opening < 2) {
          opening++
          p = html.indexOf('{', p + 1)
        }
      }
      if (closing < 2) {
        let p = html.indexOf('}', i)
        while (p !== -1 && p < textEnd && closing < 2) {
          closing++
          p = html.indexOf('}', p + 1)
        }
      }
      if (opening >= 2 && closing >= 2)
        return true
      i = textEnd
    }
    if (lt === -1)
      break

    const opaqueEnd = matchOpaqueRegion(html, lt)
    if (opaqueEnd > lt) {
      i = opaqueEnd
      continue
    }

    const first = html.charCodeAt(lt + 1)
    const letter = first === 47 ? html.charCodeAt(lt + 2) : first
    if ((letter >= 65 && letter <= 90) || (letter >= 97 && letter <= 122)) {
      const tagEnd = htmlTagEnd(html, lt + 1)
      if (tagEnd === -1) break
      i = tagEnd + 1
    }
    else {
      i = lt + 1
    }
  }

  return false
}

/**
 * Drop the oldest entries until there is room for one more.
 *
 * Wholesale `clear()` was the first version and it made the caches useless: a
 * render cycles through more distinct documents than the cap, so hitting the cap
 * wiped the entry that was about to be reused. Measured on the #1945 fixture, one
 * key-and-content pair missed 24 times in a row — computed every time, hit never.
 * A Map iterates in insertion order, so the first key is the oldest.
 */
export function evictOldest(cache: Map<string, unknown>, maxEntries: number): void {
  while (cache.size >= maxEntries) {
    const oldest = cache.keys().next()
    if (oldest.done)
      return
    cache.delete(oldest.value)
  }
}

/**
 * Opt-in memo for callers that mask the same document repeatedly.
 *
 * `maskAtElementPosition` cannot decide this for itself: the result depends on
 * the `placeholder` callback, which is a closure the cache cannot inspect. So
 * the caller supplies a key that fully determines that callback's behaviour —
 * for the comment mask in component-renderer.ts that is the placeholder prefix
 * plus the index offset — and takes responsibility for its uniqueness. No key,
 * no caching.
 *
 * Worth it because the component pipeline re-enters over unchanged content: the
 * comment mask alone rebuilds 3.1MB of document across 34 calls in one render of
 * the #1945 fixture, twelve of them byte-identical at the same offset.
 *
 * Bounded by the characters it holds, like the stash cache below it and for
 * the same reason: this holds documents alive. A budget rather than twelve
 * large entries, because a real page masks dozens of distinct templates per
 * render, every one the same on the next request (see the stash cache).
 */
const MIN_MEMO_CHARS = 1024
// Partials and components usually repeat across requests. Larger documents
// are commonly partially rendered pages that contain request-specific HTML.
// Keep each shared cross-request cache bounded to 4 MB (instead of 32 MB each)
// so dynamic 1-64 KB fragments cannot accumulate tens of megabytes in long-lived
// servers while static component templates still hit (#1945).
const SHARED_INPUT_LIMIT = 64 * 1024
const SHARED_BUDGET_BYTES = 4 * 1024 * 1024
// One render only revisits a few consecutive representations of a page.
const RENDER_BUDGET_BYTES = 4 * 1024 * 1024
type CachedMask = { output: string, tokens: string[], bytes: number }
type MaskMemo = LRUCache<string, CachedMask>

function createMaskMemo(maxBytes: number, shared = false): MaskMemo {
  // A token is a slice of the input. The retained key already accounts for
  // that string, including its backing content when the slice is cheap.
  const options = { maxBytes, sizeOf: (entry: CachedMask) => entry.bytes }
  return shared ? renderMemo<CachedMask>(Infinity, options) : new LRUCache<string, CachedMask>(Infinity, options)
}

const maskCache = createMaskMemo(SHARED_BUDGET_BYTES, true)
const stashCache = createMaskMemo(SHARED_BUDGET_BYTES, true)
interface ScriptElement {
  start: number
  end: number
  bodyStart: number
  bodyEnd: number
  attrs: string
}

interface HtmlRenderMemos {
  mask: MaskMemo
  stash: MaskMemo
  lastScriptScan?: { html: string, elements: ScriptElement[] }
  scriptTags?: Map<string, readonly unknown[]>
  blankHtml?: Map<string, string>
  active: boolean
}

const renderMemos = new AsyncLocalStorage<HtmlRenderMemos>()

/** Per-render script-tag scan cache freed automatically when the render exits (#1945). */
export function getRenderScriptTagCache(): Map<string, readonly unknown[]> | undefined {
  const scoped = renderMemos.getStore()
  if (!scoped?.active)
    return undefined
  return scoped.scriptTags ??= new Map()
}

/** Per-render blanked-HTML cache freed automatically when the render exits (#1945). */
export function getRenderBlankCache(): Map<string, string> | undefined {
  const scoped = renderMemos.getStore()
  if (!scoped?.active)
    return undefined
  return scoped.blankHtml ??= new Map()
}

/** Let nested and concurrent render passes reuse masks within one request. */
export async function withHtmlMaskMemos<T>(render: () => Promise<T>): Promise<T> {
  if (renderMemos.getStore()?.active) return render()
  const memo: HtmlRenderMemos = { mask: createMaskMemo(RENDER_BUDGET_BYTES), stash: createMaskMemo(RENDER_BUDGET_BYTES), active: true }
  return renderMemos.run(memo, async () => {
    try { return await render() }
    finally {
      // Async resources started by a render can outlive its Promise.
      memo.active = false
      memo.mask.clear()
      memo.stash.clear()
      memo.lastScriptScan = undefined
      memo.scriptTags?.clear()
      memo.scriptTags = undefined
      memo.blankHtml?.clear()
      memo.blankHtml = undefined
    }
  })
}

function memoFor(input: string, kind: 'mask' | 'stash'): MaskMemo | undefined {
  if (input.length < MIN_MEMO_CHARS) return undefined
  if (input.length <= SHARED_INPUT_LIMIT) return kind === 'mask' ? maskCache : stashCache
  const scoped = renderMemos.getStore()
  return scoped?.active ? scoped[kind] : undefined
}

function memoize(memo: MaskMemo, key: string, output: string, tokens: string[]): void {
  memo.set(key, { output, tokens, bytes: (key.length + output.length) * 2 })
}

/**
 * Drop cached mask results.
 *
 * Nothing in the framework calls this, and nothing needs to. Entries are keyed
 * on the input document itself plus the caller's placeholder key, so an edited
 * template is a different key and can never be answered with a stale result --
 * there is no invalidation to perform. It exists for callers that want a cold
 * cache, such as tests.
 */
export function clearMaskCache(): void {
  maskCache.clear()
  renderMemos.getStore()?.mask.clear()
}

/**
 * Mask every token (per `match`) that begins at element position, replacing it
 * with `placeholder(token, index)`. Returns the rewritten string plus the ordered
 * list of removed tokens. Restore by replacing each placeholder with `tokens[i]`.
 *
 * Note: HTML attributes do not use backslash escaping, so a `"`/`'` always
 * toggles the surrounding quote — matching how browsers parse attribute values.
 */
export function maskAtElementPosition(
  html: string,
  match: TokenMatcher,
  placeholder: (token: string, index: number) => string,
  /**
   * Opt in to memoisation. Must fully determine what `placeholder` returns for
   * a given index — two calls sharing a key MUST be interchangeable.
   */
  cacheKey?: string,
): { output: string, tokens: string[] } {
  if (!mayContainToken(html, match)) return { output: html, tokens: [] }
  const memo = cacheKey === undefined ? undefined : memoFor(html, 'mask')
  const key = memo ? `${cacheKey}\u0000${html}` : ''
  if (memo) {
    const hit = memo.get(key)
    // Tokens copied out: callers spread this array into their own, and a shared
    // one would let a later mutation reach an earlier caller's restore.
    if (hit)
      return { output: hit.output, tokens: hit.tokens.slice() }
  }

  const tokens: string[] = []
  let output = ''
  let cursor = 0
  visitMatchingTokens(html, match, (start, end) => {
    const token = html.slice(start, end)
    const index = tokens.length
    tokens.push(token)
    output += html.slice(cursor, start)
    output += placeholder(token, index)
    cursor = end
  })
  if (tokens.length === 0)
    return { output: html, tokens }
  output += html.slice(cursor)

  if (memo) {
    memoize(memo, key, output, tokens)
    return { output, tokens: tokens.slice() }
  }

  return { output, tokens }
}

/**
 * Stash genuine `<script>…</script>` ELEMENTS behind NUL-byte sentinels so a
 * component scanner doesn't mis-resolve tag-like JS string literals (e.g.
 * `div.innerHTML = '<v:shape>'`) as component references (stacksjs/stx#1730), and
 * so an attribute-embedded `<script>` is never pulled out and restored unescaped.
 */
/**
 * Stash results for the few large documents a render masks over and over.
 *
 * One render of the #1945 fixture calls `stashScriptElements` 60 times on
 * documents over 100KB — and those 60 calls carry exactly TWO distinct inputs,
 * one 113,034 bytes seen 48 times and one 161,610 bytes seen 12 times. The
 * component pipeline re-enters over content that has not changed, so 58 of the
 * 60 rebuild a document that was already built.
 *
 * Keyed on the input string itself rather than a hash: a hash collision here
 * would restore the wrong script bodies into a page, and the input has to be
 * retained to compare against anyway.
 *
 * Small templates are reused across renders. Large intermediate documents
 * stay in the current render so a changing page cannot keep a series of old
 * outputs and their script slices in the shared cache.
 */
export interface StashedScripts {
  /** The document with each `<script>` element replaced by a NUL sentinel. */
  output: string
  /** The removed script elements, in placeholder order. */
  scripts: string[]
  /**
   * Put the scripts back.
   *
   * Returns the pre-stash document unchanged when `html` is still the masked
   * output. Stashing replaces each script with a sentinel and restoring puts
   * exactly those scripts back at exactly those sentinels, so when nothing
   * edited the masked document in between, the replace pass can only rebuild,
   * character by character, a string the caller already handed us.
   *
   * That is the common case, not a corner: one render of the #1945 fixture
   * reaches this having changed nothing in FOUR of five passes, rebuilding
   * 445,208 bytes to arrive back where it started. The component loop stashes
   * on every pass but only the first pass resolves anything.
   */
  restore: (html: string) => string
}

function stashResult(input: string, output: string, scripts: string[]): StashedScripts {
  return {
    output,
    scripts,
    restore: html => (html === output ? input : restoreStashedScripts(html, scripts)),
  }
}

export function stashScriptElements(html: string): StashedScripts {
  const memo = memoFor(html, 'stash')
  if (memo) {
    const hit = memo.get(html)
    // The array is copied out. Callers receive it as `stashed.scripts` and a
    // shared array would let one caller's mutation reach another's restore;
    // the strings inside are shared, so this is a handful of pointers.
    if (hit)
      return stashResult(html, hit.output, hit.tokens.slice())
  }

  const { output, tokens } = maskAtElementPosition(
    html,
    matchScriptElement,
    (_token, index) => `\x00STX_SCRIPT_${index}\x00`,
  )

  if (memo) {
    memoize(memo, html, output, tokens)
    return stashResult(html, output, tokens.slice())
  }

  return stashResult(html, output, tokens)
}

/**
 * Drop cached stash results.
 *
 * Nothing in the framework calls this, and nothing needs to. Entries are keyed
 * on the input document itself, so an edited template is a different key and
 * can never be answered with a stale result -- there is no invalidation to
 * perform. It exists for callers that want a cold cache, such as tests.
 */
export function clearStashCache(): void {
  stashCache.clear()
  renderMemos.getStore()?.stash.clear()
}

/** Restore scripts stashed by {@link stashScriptElements}. */
export function restoreStashedScripts(html: string, scripts: string[]): string {
  if (scripts.length === 0)
    return html
  return html.replace(/\x00STX_SCRIPT_(\d+)\x00/g, (_, idx) => scripts[+idx] ?? '')
}

const SCRIPT_TAGS = new Set(['script'])

/** Shared script boundaries for the compiler, author checker and composable discovery. */
export function scanHtmlScriptElements(html: string): ScriptElement[] {
  // Consecutive compiler passes often inspect identical markup. Remember one
  // reasonably sized document for this render to avoid hashing every version
  // or retaining request data between renders.
  const memo = html.length >= MIN_MEMO_CHARS && html.length <= RENDER_BUDGET_BYTES / 2
    ? renderMemos.getStore()
    : undefined
  if (memo?.active && memo.lastScriptScan?.html === html)
    return memo.lastScriptScan.elements.map(element => ({ ...element }))

  if (!mayContainToken(html, matchScriptElement)) return []
  const tags = scanHtmlTags(html, SCRIPT_TAGS)
  const result: ScriptElement[] = []
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index]!, close = tags[index + 1]
    if (tag.name.toLowerCase() !== 'script' || tag.closing || close?.name.toLowerCase() !== 'script' || !close.closing) continue
    result.push({ start: tag.start, end: close.end, bodyStart: tag.end, bodyEnd: close.start, attrs: tag.attributes })
  }
  // Callers may sort the result or edit a record. Store independent records.
  // Component-dense pages easily carry 65–200 small per-instance factory
  // scripts; keeping the per-render cap at 512 lets consecutive passes share
  // one scan instead of rescanning the whole document every time (#1945).
  if (memo?.active && result.length <= 512)
    memo.lastScriptScan = { html, elements: result.map(element => ({ ...element })) }
  return result
}

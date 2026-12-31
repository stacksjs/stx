import { matchScriptElement, matchStyleElement } from './html-masking'
import { findMustacheEnd } from './mustache-span'

export interface AttributeInterpolationContext {
  kind: 'attribute'
  name: string
  quote: '"' | "'" | null
  valuePrefix: string
  /** The element runs what this attribute loads, as `<iframe src>` does and `<img src>` does not. */
  embeds?: true
}

export interface TagInterpolationContext {
  kind: 'tag'
}

export interface TagNameInterpolationContext {
  kind: 'tag-name'
}

export type HtmlInterpolationContext = AttributeInterpolationContext | TagInterpolationContext | TagNameInterpolationContext | null

/**
 * Classify the HTML position occupied by an interpolation.
 *
 * This intentionally answers one narrow question rather than parsing HTML:
 * script/style elements have already been masked by the expression pipeline,
 * and only the current open tag can make an escaped value unsafe. Attribute
 * fragments (the input used by interpolateScriptAttributes) work too because
 * they simply have no leading `<tag` portion.
 */
const EMPTY_TAIL_SPAN: TailSpan = Object.freeze({ text: '', start: 0, end: 0, openTag: -1 })

export function classifyHtmlInterpolation(
  source: string,
  offset: number,
  attributeFragment: boolean = false,
): HtmlInterpolationContext {
  const span = attributeFragment
    ? scanFragment(source, offset)
    : documentScanner(source).at(offset)
  if (span.openTag < 0 && !attributeFragment)
    return null
  return classifyTail(span.text, span.start, span.end, span.openTag, attributeFragment)
}

interface TailSpan {
  text: string
  start: number
  end: number
  openTag: number
}

/**
 * What precedes `offset` in an attribute fragment: the whole prefix, with
 * earlier authored expressions as holes. When no `{{` precedes `offset`, scan
 * `source` in place without slicing intermediate strings (#1945).
 */
function scanFragment(source: string, offset: number): TailSpan {
  const firstBrace = source.indexOf('{{')
  let text = source
  let scanEnd = offset
  if (firstBrace !== -1 && firstBrace < offset) {
    // Earlier authored expressions are holes in HTML, including their quotes
    // and delimiters. They must not change the surrounding attribute state.
    const chunks: string[] = []
    let start = 0
    for (let index = firstBrace; index < offset; index++) {
      if (!source.startsWith('{{', index))
        continue
      const end = findMustacheEnd(source, index)
      if (end < 0 || end + 2 > offset)
        break
      chunks.push(source.slice(start, index), 'x')
      index = end + 1
      start = end + 2
    }
    if (chunks.length > 0) {
      chunks.push(source.slice(start, offset))
      text = chunks.join('')
      scanEnd = text.length
    }
  }

  let openTag = -1
  let quote = 0
  for (let index = 0; index < scanEnd; index++) {
    const code = text.charCodeAt(index)
    if (quote !== 0) {
      if (code === quote)
        quote = 0
      continue
    }
    if (code === 34 || code === 39) {
      quote = code
      continue
    }
    if (code === 62) {
      openTag = -1
      continue
    }
    if (code === 60)
      openTag = index
  }
  return { text, start: openTag >= 0 ? openTag + 1 : 0, end: scanEnd, openTag }
}

/**
 * The state of a document's HTML up to an offset, kept between calls.
 *
 * A render asks about every interpolation of one template in order, and
 * rescanning from the start for each made a page with a few hundred
 * expressions quadratic: a quarter of HQ's home-page render went here. The
 * scanner keeps its position and tag/quote state for the last document and
 * only advances; a different document, or an earlier offset, starts over.
 *
 * Closed expressions before the offset are holes (they change no state). An
 * expression that does not close before the offset ends the holes for that
 * question: from there the text is read as it stands, as the single-pass
 * version did. Such a span is never committed, because a later offset past
 * its end makes it a hole again.
 */
interface DocumentScanner {
  at: (offset: number) => TailSpan
}

let lastScanner: { source: string, scanner: DocumentScanner } | null = null

function documentScanner(source: string): DocumentScanner {
  if (lastScanner && lastScanner.source === source)
    return lastScanner.scanner
  const scanner = createDocumentScanner(source)
  lastScanner = { source, scanner }
  return scanner
}

function createDocumentScanner(source: string): DocumentScanner {
  const len = source.length
  let pos = 0
  let openTag = -1
  let quote = 0
  // Where an expression that never closes begins: everything after it is text.
  let neverClosed = -1
  // The first `{{` at or after `braceFrom`, kept: searching for it again from
  // every tag in a long stretch without one was quadratic.
  let braceFrom = -1
  let braceAt = -1
  const nextBraceFrom = (from: number): number => {
    if (braceFrom < 0 || from < braceFrom || (braceAt >= 0 && from > braceAt)) {
      braceFrom = from
      braceAt = source.indexOf('{{', from)
    }
    return braceAt
  }

  const findOpeningTagClose = (start: number, limit: number): number => {
    let tagQuote = 0
    for (let i = start + 1; i < limit; i++) {
      const ch = source.charCodeAt(i)
      if (tagQuote !== 0) {
        if (ch === tagQuote)
          tagQuote = 0
        continue
      }
      if (ch === 34 || ch === 39)
        tagQuote = ch
      else if (ch === 62)
        return i
    }
    return -1
  }

  /**
   * Skip raw `<script>` and `<style>` elements that were left unmasked by
   * `processExpressionsPass` (#1945). Only skips once outside an open tag;
   * interpolations inside the opening tag's own attributes (e.g. `<style nonce="{{ n }}">`)
   * are not skipped so attribute classification still sees them.
   */
  const rawElementRange = (index: number): { openClose: number, end: number } | null => {
    if ((source.charCodeAt(index + 1) | 0x20) !== 0x73)
      return null
    const third = source.charCodeAt(index + 2) | 0x20
    const end = third === 0x63
      ? matchScriptElement(source, index)
      : third === 0x74
        ? matchStyleElement(source, index)
        : -1
    if (end <= index)
      return null
    const openClose = findOpeningTagClose(index, end)
    if (openClose === -1)
      return null
    return { openClose, end }
  }

  return {
    at(offset: number) {
      if (offset < pos) {
        pos = 0
        openTag = -1
        quote = 0
        neverClosed = -1
      }
      let curOpenTag = openTag
      let curQuote = quote
      let inOpaque = false
      while (pos < offset) {
        if (curOpenTag < 0 && offset - pos > 64) {
          const nextLt = source.indexOf('<', pos)
          const nextBrace = neverClosed < 0 ? nextBraceFrom(pos) : -1
          let next = offset
          if (nextLt !== -1 && nextLt < next) next = nextLt
          if (nextBrace !== -1 && nextBrace < next) next = nextBrace
          if (next > pos) {
            pos = next
            continue
          }
        }
        const code = source.charCodeAt(pos)
        if (code === 123 && neverClosed < 0 && pos + 1 < len && source.charCodeAt(pos + 1) === 123) {
          const end = findMustacheEnd(source, pos)
          if (end < 0) {
            neverClosed = pos
          }
          else if (end + 2 <= offset) {
            pos = end + 2
            continue
          }
          else {
            break
          }
        }
        if (curQuote !== 0) {
          if (code === curQuote) {
            curQuote = 0
            pos++
            continue
          }
          // Straight to the closing quote, or to an expression before it.
          let next = source.indexOf(curQuote === 34 ? '"' : '\'', pos + 1)
          if (next === -1 || next > offset) next = offset
          const nextBrace = neverClosed < 0 ? nextBraceFrom(pos + 1) : -1
          if (nextBrace !== -1 && nextBrace < next) next = nextBrace
          pos = next
          continue
        }
        if (curOpenTag >= 0) {
          if (code === 34 || code === 39)
            curQuote = code
          else if (code === 62)
            curOpenTag = -1
          else if (code === 60)
            curOpenTag = pos
          pos++
          continue
        }
        if (code === 60) {
          if (pos + 3 < len && source.charCodeAt(pos + 1) === 33 && source.charCodeAt(pos + 2) === 45 && source.charCodeAt(pos + 3) === 45) {
            const close = source.indexOf('-->', pos + 4)
            const comment = close < 0 ? len : close + 3
            if (comment > offset) {
              inOpaque = true
              break
            }
            pos = comment
            continue
          }
          const rawEl = rawElementRange(pos)
          if (rawEl !== null) {
            if (rawEl.end <= offset) {
              pos = rawEl.end
              continue
            }
            if (offset > rawEl.openClose) {
              inOpaque = true
              break
            }
          }
          curOpenTag = pos
        }
        pos++
      }
      openTag = curOpenTag
      quote = curQuote
      // Inside a comment or raw script/style body: text, whatever it says.
      if (inOpaque)
        return EMPTY_TAIL_SPAN

      // The rest, up to the offset, read as text for this question only.
      const textFrom = neverClosed >= 0 ? neverClosed : pos
      let tailOpenTag = openTag
      let tailQuote = quote
      if (pos < offset) {
        for (let index = pos; index < offset; index++) {
          const code = source.charCodeAt(index)
          if (tailQuote !== 0) {
            if (code === tailQuote)
              tailQuote = 0
            continue
          }
          if (tailOpenTag >= 0) {
            if (code === 34 || code === 39)
              tailQuote = code
            else if (code === 62)
              tailOpenTag = -1
            else if (code === 60)
              tailOpenTag = index
            continue
          }
          if (code === 60) {
            if (index + 3 < len && source.charCodeAt(index + 1) === 33 && source.charCodeAt(index + 2) === 45 && source.charCodeAt(index + 3) === 45) {
              const close = source.indexOf('-->', index + 4)
              const comment = close < 0 ? len : close + 3
              if (comment > offset)
                return EMPTY_TAIL_SPAN
              index = comment - 1
              continue
            }
            const rawEl = rawElementRange(index)
            if (rawEl !== null) {
              if (rawEl.end <= offset) {
                index = rawEl.end - 1
                continue
              }
              if (offset > rawEl.openClose)
                return EMPTY_TAIL_SPAN
            }
            tailOpenTag = index
          }
        }
      }

      if (tailOpenTag < 0)
        return EMPTY_TAIL_SPAN
      // The open tag's own text, with its closed expressions as holes.
      const holeLimit = Math.min(offset, textFrom)
      const tailStart = tailOpenTag + 1
      const firstHole = source.indexOf('{{', tailStart)
      if (firstHole === -1 || firstHole >= holeLimit)
        return { text: source, start: tailStart, end: offset, openTag: tailOpenTag }
      let tail = ''
      let start = tailStart
      let index = firstHole
      while (index !== -1 && index < holeLimit) {
        const end = findMustacheEnd(source, index)
        tail += source.slice(start, index) + 'x'
        start = end + 2
        index = source.indexOf('{{', start)
      }
      tail += source.slice(start, offset)
      return { text: tail, start: 0, end: tail.length, openTag: tailOpenTag }
    },
  }
}

function isSpaceCode(code: number, source: string, index: number): boolean {
  if (code <= 32)
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11
  return code >= 128 && /\s/.test(source[index])
}

/** Elements whose `src` becomes a document or a script of its own. */
const EMBEDS_SRC = /^(?:iframe|frame|embed|script)$/i

function attributeContext(
  element: string,
  name: string,
  quote: '"' | "'" | null,
  valuePrefix: string,
): AttributeInterpolationContext {
  const context: AttributeInterpolationContext = { kind: 'attribute', name, quote, valuePrefix }
  if (EMBEDS_SRC.test(element) && name.toLowerCase() === 'src')
    context.embeds = true
  return context
}

function classifyTail(
  source: string,
  tailStart: number,
  tailEnd: number,
  openTag: number,
  attributeFragment: boolean,
): HtmlInterpolationContext {
  if (openTag < 0 && !attributeFragment)
    return null

  if (openTag >= 0) {
    let p = tailStart
    while (p < tailEnd && isSpaceCode(source.charCodeAt(p), source, p))
      p++
    if (p === tailEnd)
      return { kind: 'tag-name' }
    const first = source.charCodeAt(p)
    if (first === 33 || first === 47 || first === 63) {
      if (first === 47) {
        p++
        while (p < tailEnd && isSpaceCode(source.charCodeAt(p), source, p))
          p++
        if (p === tailEnd)
          return { kind: 'tag-name' }
      }
      return null
    }
  }

  // Walk actual attributes in order. A suffix that looks like `title="`
  // can itself be text inside onclick='...' or srcdoc='...'.
  let cursor = tailStart
  if (openTag >= 0) {
    while (cursor < tailEnd && !isSpaceCode(source.charCodeAt(cursor), source, cursor))
      cursor++
  }
  const element = source.slice(tailStart, openTag >= 0 ? cursor : tailStart)
  while (cursor < tailEnd) {
    while (cursor < tailEnd && isSpaceCode(source.charCodeAt(cursor), source, cursor))
      cursor++
    const nameStart = cursor
    while (cursor < tailEnd) {
      const code = source.charCodeAt(cursor)
      if (code === 61 || code === 47 || code === 62 || isSpaceCode(code, source, cursor))
        break
      cursor++
    }
    const nameEnd = cursor
    if (nameEnd === nameStart)
      break
    while (cursor < tailEnd && isSpaceCode(source.charCodeAt(cursor), source, cursor))
      cursor++
    if (cursor >= tailEnd || source.charCodeAt(cursor) !== 61)
      continue
    cursor++
    while (cursor < tailEnd && isSpaceCode(source.charCodeAt(cursor), source, cursor))
      cursor++
    if (cursor >= tailEnd)
      return attributeContext(element, source.slice(nameStart, nameEnd), null, '')
    const delimiter = source.charCodeAt(cursor)
    if (delimiter === 34 || delimiter === 39) {
      const quote = delimiter === 34 ? '"' : "'"
      const valueStart = ++cursor
      const end = source.indexOf(quote, cursor)
      if (end === -1 || end >= tailEnd) {
        return attributeContext(element, source.slice(nameStart, nameEnd), quote, source.slice(valueStart, tailEnd))
      }
      cursor = end + 1
    }
    else {
      const valueStart = cursor
      while (cursor < tailEnd && !isSpaceCode(source.charCodeAt(cursor), source, cursor))
        cursor++
      if (cursor === tailEnd) {
        return attributeContext(element, source.slice(nameStart, nameEnd), null, source.slice(valueStart, tailEnd))
      }
    }
  }

  return { kind: 'tag' }
}

export class UnsafeInterpolationContextError extends Error {
  readonly attribute: string
  /** The markup just before the interpolation, once known. */
  near?: string

  constructor(attribute: string, reason: string) {
    super(`Unsafe interpolation in ${attribute}: ${reason}`)
    this.name = 'UnsafeInterpolationContextError'
    this.attribute = attribute
  }

  /**
   * Say where. A composed document (layout, page and components together) has
   * no line numbers that lead back to a file, so the error quotes the markup
   * that precedes the interpolation: for a malformed tag that is the tag
   * itself, which is what someone fixing it has to find.
   */
  locate(source: string, offset: number): this {
    if (this.near === undefined) {
      this.near = source.slice(Math.max(0, offset - 160), offset).replace(/\s+/g, ' ').trim()
      this.message += ` (after: ${JSON.stringify(this.near)})`
    }
    return this
  }
}

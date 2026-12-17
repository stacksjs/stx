import { scanHtmlTags } from './html-masking'

/**
 * Where a document's own `</head>` and `</body>` are.
 *
 * Not the first one in the text and not the last: either can be inside a
 * script. A component that writes a document of its own (a preview frame, a
 * print view) has both tags in a string, and so do the router and x-element
 * runtimes. Where such a script lands relative to the real tag depends on the
 * page, so `indexOf` breaks one page and `lastIndexOf` breaks another. Markup
 * spliced in at the wrong one either ends that script early, leaving its
 * source on the page as text, or sits inside a string where the browser never
 * sees it (a stylesheet link that loads nothing).
 *
 * So the scan skips what the HTML parser treats as raw text: comments and the
 * contents of `script`, `style`, `textarea` and `title`. A `</script>` cannot
 * appear inside a script in valid HTML, which is what makes the skip exact.
 */

const TAG_WRAPPER_RE = /^<\w+\b|>$/g
const TAG_ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
const CLOSE_SCRIPT_RE = /<\/script\s*>/gi
const CLOSE_STYLE_RE = /<\/style\s*>/gi
const CLOSE_TEXTAREA_RE = /<\/textarea\s*>/gi
const CLOSE_TITLE_RE = /<\/title\s*>/gi
const CLOSE_HEAD_TAG_RE = /<\/head\s*>/iy
const CLOSE_BODY_TAG_RE = /<\/body\s*>/iy

function isDocWordChar(code: number): boolean {
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 48 && code <= 57)
    || code === 95
}

function eqLowerAt(html: string, offset: number, lower: string): boolean {
  for (let i = 0; i < lower.length; i++) {
    const c = html.charCodeAt(offset + i)
    if ((c >= 65 && c <= 90 ? c + 32 : c) !== lower.charCodeAt(i))
      return false
  }
  return true
}

/** Read an opening tag's attributes with lowercased names and first duplicate wins. */
export function tagAttributes(token: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null)
  if (!token)
    return attrs
  const attributes = (token.charCodeAt(0) === 60 || token.charCodeAt(token.length - 1) === 62)
    ? token.replace(TAG_WRAPPER_RE, '')
    : token
  TAG_ATTR_RE.lastIndex = 0
  let match = TAG_ATTR_RE.exec(attributes)
  while (match !== null) {
    const name = match[1].toLowerCase()
    if (!(name in attrs)) attrs[name] = match[2] ?? match[3] ?? match[4] ?? ''
    match = TAG_ATTR_RE.exec(attributes)
  }
  return attrs
}

const ROUTER_META_TAGS = new Set(['head', 'meta', 'template', 'body'])

/** Read the client router opt-out from the live document head. */
export function routerDisabledForDocument(html: string): boolean {
  if (!/stx-router/i.test(html)) return false
  let head = false
  let templates = 0
  for (const tag of scanHtmlTags(html, ROUTER_META_TAGS)) {
    const name = tag.name.toLowerCase()
    if (name === 'template') templates = Math.max(0, templates + (tag.closing ? -1 : 1))
    if (templates) continue
    if (name === 'body' || (name === 'head' && tag.closing)) break
    if (name === 'head') head = true
    if (head && name === 'meta' && !tag.closing) {
      const attrs = tagAttributes(tag.attributes)
      if (attrs.name?.toLowerCase() === 'stx-router' && attrs.content?.toLowerCase() === 'off') return true
    }
  }
  return false
}

function closeTagIndex(html: string, tag: 'head' | 'body', which: 'first' | 'last'): number {
  // Cheap way out for the common case of a fragment.
  if (!html.includes(`</${tag}`) && !html.includes(`</${tag.toUpperCase()}`))
    return -1
  const closeTargetRe = tag === 'head' ? CLOSE_HEAD_TAG_RE : CLOSE_BODY_TAG_RE
  const targetFirst = tag === 'head' ? 104 : 98 // 'h' or 'b'
  const len = html.length
  let found = -1
  let cursor = 0
  while (cursor < len) {
    const start = html.indexOf('<', cursor)
    if (start === -1)
      break
    const c1 = html.charCodeAt(start + 1)
    if (c1 === 33 && html.charCodeAt(start + 2) === 45 && html.charCodeAt(start + 3) === 45) {
      const commentEnd = html.indexOf('-->', start + 4)
      if (commentEnd !== -1) {
        cursor = commentEnd + 3
        continue
      }
      cursor = start + 1
      continue
    }
    if (c1 === 47) { // '</'
      const c2 = html.charCodeAt(start + 2)
      const lowerC2 = c2 >= 65 && c2 <= 90 ? c2 + 32 : c2
      if (lowerC2 === targetFirst) {
        closeTargetRe.lastIndex = start
        if (closeTargetRe.test(html)) {
          found = start
          if (which === 'first')
            break
          cursor = closeTargetRe.lastIndex
          continue
        }
      }
      cursor = start + 2
      continue
    }
    const lowerC1 = c1 >= 65 && c1 <= 90 ? c1 + 32 : c1
    if (lowerC1 === 115 || lowerC1 === 116) { // 's' (script/style) or 't' (textarea/title)
      let closeRe: RegExp | null = null
      let nameEnd = -1
      if (lowerC1 === 115) {
        if (start + 7 <= len && eqLowerAt(html, start + 1, 'script') && (start + 7 === len || !isDocWordChar(html.charCodeAt(start + 7)))) {
          closeRe = CLOSE_SCRIPT_RE
          nameEnd = start + 7
        }
        else if (start + 6 <= len && eqLowerAt(html, start + 1, 'style') && (start + 6 === len || !isDocWordChar(html.charCodeAt(start + 6)))) {
          closeRe = CLOSE_STYLE_RE
          nameEnd = start + 6
        }
      }
      else if (start + 9 <= len && eqLowerAt(html, start + 1, 'textarea') && (start + 9 === len || !isDocWordChar(html.charCodeAt(start + 9)))) {
        closeRe = CLOSE_TEXTAREA_RE
        nameEnd = start + 9
      }
      else if (start + 6 <= len && eqLowerAt(html, start + 1, 'title') && (start + 6 === len || !isDocWordChar(html.charCodeAt(start + 6)))) {
        closeRe = CLOSE_TITLE_RE
        nameEnd = start + 6
      }
      if (closeRe !== null) {
        const openEnd = html.indexOf('>', nameEnd)
        if (openEnd !== -1) {
          closeRe.lastIndex = openEnd + 1
          const closeMatch = closeRe.exec(html)
          if (closeMatch !== null) {
            cursor = closeMatch.index + closeMatch[0].length
            continue
          }
        }
      }
    }
    cursor = start + 1
  }
  return found
}

/** The index of the document's `</head>`, or -1. */
export function headCloseIndex(html: string): number {
  return closeTagIndex(html, 'head', 'first')
}

/** The index of the document's `</body>`, or -1. */
export function bodyCloseIndex(html: string): number {
  return closeTagIndex(html, 'body', 'last')
}

/** Put markup just before the document's `</head>`. Unchanged when there is none. */
export function insertBeforeHeadClose(html: string, markup: string, separator: string = '\n'): string {
  const at = headCloseIndex(html)
  if (at === -1)
    return html
  return `${html.slice(0, at)}${markup}${separator}${html.slice(at)}`
}

/** Put markup just before the document's `</body>`, or on the end when there is none. */
export function insertBeforeBodyClose(html: string, markup: string, separator: string = '\n'): string {
  const at = bodyCloseIndex(html)
  if (at === -1)
    return `${html}\n${markup}`
  return `${html.slice(0, at)}${markup}${separator}${html.slice(at)}`
}

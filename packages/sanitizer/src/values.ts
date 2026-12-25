/**
 * Checks on attribute values: URLs and inline CSS.
 *
 * A browser decodes character references before it looks at a value, so every
 * check here runs on the decoded text.
 */

/** The named references that decode to ASCII. No other name can spell a scheme or CSS syntax. */
const ASCII_ENTITIES: Record<string, string> = {
  Tab: '\t',
  NewLine: '\n',
  excl: '!',
  quot: '"',
  QUOT: '"',
  num: '#',
  dollar: '$',
  percnt: '%',
  amp: '&',
  AMP: '&',
  apos: '\'',
  lpar: '(',
  rpar: ')',
  ast: '*',
  midast: '*',
  plus: '+',
  comma: ',',
  period: '.',
  sol: '/',
  colon: ':',
  semi: ';',
  lt: '<',
  LT: '<',
  equals: '=',
  gt: '>',
  GT: '>',
  quest: '?',
  commat: '@',
  lsqb: '[',
  lbrack: '[',
  bsol: '\\',
  rsqb: ']',
  rbrack: ']',
  Hat: '^',
  lowbar: '_',
  UnderBar: '_',
  grave: '`',
  DiacriticalGrave: '`',
  lcub: '{',
  lbrace: '{',
  verbar: '|',
  vert: '|',
  VerticalLine: '|',
  rcub: '}',
  rbrace: '}',
  fjlig: 'fj',
}

/** References a browser also decodes without the semicolon */
const LEGACY_ENTITIES = new Set(['quot', 'QUOT', 'amp', 'AMP', 'lt', 'LT', 'gt', 'GT'])

const ENTITY_REGEX = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+))(;?)/gi
// eslint-disable-next-line no-control-regex
const CONTROL_AND_WS_REGEX = /[\s\x00-\x1F]/g
const URL_LINE_BREAKS_REGEX = /[\t\n\r]/g
const URL_SCHEME_REGEX = /^([a-z][a-z0-9+.-]*):/
const DATA_MARKUP_REGEX = /^data:[^;,]*(?:html|xml|svg|script|multipart)/
const DATA_SVG_REGEX = /^data:image\/svg\+xml[;,]/

const DANGEROUS_PROTOCOLS = ['javascript:', 'vbscript:', 'file:'] as const
const DANGEROUS_CSS = ['javascript:', 'vbscript:', 'data:text/html', 'expression(', '-moz-binding'] as const

const CSS_COMMENT_REGEX = /\/\*[\s\S]*?(?:\*\/|$)/g
const CSS_ESCAPE_REGEX = /\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi

export interface UrlRules {
  allowedSchemes: Set<string> | null
  urlValidator?: (url: string) => boolean
}

function fromCodePoint(code: number): string {
  return code > 0 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF)
    ? String.fromCodePoint(code)
    : '\uFFFD'
}

/** Decode, in one pass, the character references that matter to the checks below */
export function decodeEntities(text: string): string {
  if (!text.includes('&'))
    return text
  return text.replace(ENTITY_REGEX, (match, hex, dec, name, semicolon) => {
    if (hex)
      return fromCodePoint(Number.parseInt(hex, 16))
    if (dec)
      return fromCodePoint(Number.parseInt(dec, 10))
    if (!Object.prototype.hasOwnProperty.call(ASCII_ENTITIES, name))
      return match
    return semicolon || LEGACY_ENTITIES.has(name) ? ASCII_ENTITIES[name] : match
  })
}

/** The URL as a browser requests it: no tabs or line breaks, no spaces or control characters around it */
function normalizeUrl(url: string): string {
  const joined = url.replace(URL_LINE_BREAKS_REGEX, '')
  let start = 0
  let end = joined.length
  while (start < end && joined.charCodeAt(start) <= 32)
    start++
  while (end > start && joined.charCodeAt(end - 1) <= 32)
    end--
  return joined.slice(start, end)
}

// Loops rather than /,+$/ and the like, which take quadratic time on a long run
// that is not at the end.
function trimCommas(text: string): string {
  let start = 0
  let end = text.length
  while (start < end && text[start] === ',')
    start++
  while (end > start && text[end - 1] === ',')
    end--
  return text.slice(start, end)
}

/** Where an SVG document is drawn as an image, which never runs its scripts */
function drawsImage(tag: string, attr: string): boolean {
  return attr === 'srcset' || attr === 'poster' || attr === 'background' || tag === 'image'
    || (attr === 'src' && (tag === 'img' || tag === 'source' || tag === 'input'))
}

function isDecodedUrlSafe(url: string, tag: string, attr: string, rules: UrlRules): boolean {
  if (url.includes(':')) {
    const cleaned = url.toLowerCase().replace(CONTROL_AND_WS_REGEX, '')

    for (let i = 0; i < DANGEROUS_PROTOCOLS.length; i++) {
      if (cleaned.startsWith(DANGEROUS_PROTOCOLS[i]))
        return false
    }

    // A data: document can hold script of its own
    if (DATA_MARKUP_REGEX.test(cleaned) && !(DATA_SVG_REGEX.test(cleaned) && drawsImage(tag, attr)))
      return false

    // Only a scheme token at the very start counts; relative URLs may hold a
    // colon further on (/search?time=12:30).
    if (!rules.urlValidator && rules.allowedSchemes !== null) {
      const scheme = URL_SCHEME_REGEX.exec(cleaned)
      if (scheme && !rules.allowedSchemes.has(scheme[1]))
        return false
    }
  }

  // The validator sees the URL the browser will request, not its spelling
  return !rules.urlValidator || rules.urlValidator(normalizeUrl(url))
}

/** The URLs of a `srcset`. A URL runs to the next space, so it may contain commas. */
function srcsetUrls(srcset: string): string[] {
  const urls: string[] = []
  let expectUrl = true
  for (const part of srcset.split(/\s+/)) {
    // A descriptor (2x, 640w) ends at its comma. What follows is the next URL.
    const comma = expectUrl ? -1 : part.indexOf(',')
    if (!expectUrl && comma === -1)
      continue
    const text = part.slice(comma + 1)
    const url = trimCommas(text)
    if (url)
      urls.push(url)
    expectUrl = !url || text.endsWith(',')
  }
  return urls
}

/** Validate the value of a URL attribute, as written in the markup */
export function isUrlSafe(value: string, tag: string, attr: string, rules: UrlRules): boolean {
  const decoded = decodeEntities(value)
  if (attr === 'srcset' || attr === 'imagesrcset')
    return srcsetUrls(decoded).every(url => isDecodedUrlSafe(url, tag, 'srcset', rules))
  if (attr === 'ping')
    return decoded.split(/\s+/).every(url => !url || isDecodedUrlSafe(url, tag, attr, rules))
  return isDecodedUrlSafe(decoded, tag, attr, rules)
}

/** Quotes closed, brackets paired, no block: the declaration ends where it seems to */
function isSelfContained(value: string): boolean {
  let depth = 0
  let quote = ''
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '\\') {
      if (++i === value.length)
        return false
    }
    else if (quote) {
      if (char === quote)
        quote = ''
    }
    else if (char === '"' || char === '\'') {
      quote = char
    }
    else if (char === '(') {
      depth++
    }
    else if (char === ')') {
      if (--depth < 0)
        return false
    }
    else if (char === '{' || char === '}') {
      return false
    }
  }
  return depth === 0 && quote === ''
}

function isCssValueSafe(value: string): boolean {
  if (!isSelfContained(value))
    return false
  // Compare what the value means: comments and escapes can split a keyword
  const plain = value
    .replace(CSS_COMMENT_REGEX, '')
    .replace(CSS_ESCAPE_REGEX, (_, hex, char) => hex ? fromCodePoint(Number.parseInt(hex, 16)) : char)
    .replace(CONTROL_AND_WS_REGEX, '')
    .toLowerCase()
  return !DANGEROUS_CSS.some(token => plain.includes(token))
}

/** Keep the allowed declarations of a style attribute. Takes and returns attribute text. */
export function sanitizeStyle(style: string, allowedStyles: Set<string> | null): string {
  if (!allowedStyles || allowedStyles.size === 0)
    return ''

  const kept: string[] = []
  for (const declaration of decodeEntities(style).split(';')) {
    const colon = declaration.indexOf(':')
    if (colon === -1)
      continue
    const name = declaration.slice(0, colon).trim().toLowerCase()
    const value = declaration.slice(colon + 1).trim()
    if (name && allowedStyles.has(name) && isCssValueSafe(value))
      kept.push(`${name}: ${value}`)
  }
  return kept.join('; ').replace(/&/g, '&amp;')
}

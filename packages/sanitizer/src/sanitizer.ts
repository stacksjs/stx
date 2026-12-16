/* eslint-disable style/max-statements-per-line */
import type { SanitizeResult, SanitizerOptions, SanitizerPreset } from './types'
import { getPreset } from './presets'

/**
 * Fast, native HTML sanitizer optimized for Bun
 * Provides DOMPurify-like features with performance focus
 */

const DEFAULT_OPTIONS: SanitizerOptions = {
  allowedTags: [],
  allowedAttributes: {},
  allowedSchemes: ['http', 'https', 'mailto'],
  allowDataAttributes: false,
  allowAriaAttributes: true,
  stripTags: true,
  allowComments: false,
}

// Dangerous tags that should never be allowed
const DANGEROUS_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'link',
  'meta',
  'style',
])

// URL attributes that need validation
const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'data',
  'poster',
  'cite',
  'background',
  'longdesc',
])

// Dangerous URL protocols
const DANGEROUS_PROTOCOLS = ['javascript:', 'data:text/html', 'vbscript:', 'file:'] as const

// Event handler attributes (always removed)
const EVENT_ATTRIBUTES_REGEX = /^on\w+/i
const HEX_ENTITY_REGEX = /&#x([0-9a-f]+);?/gi
const DEC_ENTITY_REGEX = /&#(\d+);?/g
// eslint-disable-next-line no-control-regex
const CONTROL_AND_WS_REGEX = /[\s\x00-\x1F]/g
const URL_SCHEME_REGEX = /^([a-z][a-z0-9+.-]*):/

interface CompiledSanitizerOptions {
  allowedTags: Set<string> | null
  allowedAttrsArray: Set<string> | null
  allowedAttrsGlobal: Set<string> | null
  allowedAttrsByTag: Map<string, Set<string>> | null
  allowedSchemes: Set<string> | null
  allowedStyles: Set<string> | null
}

const compiledOptionsCache = new WeakMap<SanitizerOptions, CompiledSanitizerOptions>()

function compileOptions(opts: SanitizerOptions): CompiledSanitizerOptions {
  let compiled = compiledOptionsCache.get(opts)
  if (compiled)
    return compiled

  const allowedTags = opts.allowedTags && opts.allowedTags.length > 0
    ? new Set(opts.allowedTags)
    : null

  let allowedAttrsArray: Set<string> | null = null
  let allowedAttrsGlobal: Set<string> | null = null
  let allowedAttrsByTag: Map<string, Set<string>> | null = null

  const allowedAttrs = opts.allowedAttributes
  if (Array.isArray(allowedAttrs)) {
    allowedAttrsArray = new Set(allowedAttrs)
  }
  else if (allowedAttrs) {
    if (allowedAttrs['*']?.length)
      allowedAttrsGlobal = new Set(allowedAttrs['*'])
    allowedAttrsByTag = new Map<string, Set<string>>()
    for (const tag in allowedAttrs) {
      if (tag === '*' || !Object.prototype.hasOwnProperty.call(allowedAttrs, tag))
        continue
      const list = allowedAttrs[tag]
      if (list?.length)
        allowedAttrsByTag.set(tag, new Set(list))
    }
  }

  const allowedSchemes = opts.allowedSchemes && opts.allowedSchemes.length > 0
    ? new Set(opts.allowedSchemes)
    : null

  const allowedStyles = opts.allowedStyles && opts.allowedStyles.length > 0
    ? new Set(opts.allowedStyles)
    : null

  compiled = {
    allowedTags,
    allowedAttrsArray,
    allowedAttrsGlobal,
    allowedAttrsByTag,
    allowedSchemes,
    allowedStyles,
  }
  compiledOptionsCache.set(opts, compiled)
  return compiled
}

function shallowEqualAttrs(a: Record<string, string>, b: Record<string, string>): boolean {
  let aCount = 0
  for (const key in a) {
    if (!Object.prototype.hasOwnProperty.call(a, key))
      continue
    aCount++
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key])
      return false
  }
  let bCount = 0
  for (const key in b) {
    if (Object.prototype.hasOwnProperty.call(b, key))
      bCount++
  }
  return aCount === bCount
}

/**
 * Sanitize HTML content
 */
export function sanitize(
  html: string,
  options?: SanitizerOptions | SanitizerPreset,
): string {
  const result = sanitizeWithInfo(html, options)
  return result.html
}

/**
 * Sanitize HTML content with detailed information
 */
export function sanitizeWithInfo(
  html: string,
  options?: SanitizerOptions | SanitizerPreset,
): SanitizeResult {
  // Fast path for plain text containing no HTML markup
  if (!html.includes('<')) {
    return {
      html,
      modified: false,
      removedTags: undefined,
      removedAttributes: undefined,
    }
  }

  // Load preset if string provided, or reuse DEFAULT_OPTIONS directly when omitted
  const opts: SanitizerOptions = typeof options === 'string'
    ? getPreset(options)
    : options === undefined
      ? DEFAULT_OPTIONS
      : { ...DEFAULT_OPTIONS, ...options }
  const compiled = compileOptions(opts)

  let removedTagsSet: Set<string> | null = null
  let removedAttrsSet: Set<string> | null = null
  const recordRemovedTag = (tag: string): void => {
    removedTagsSet ??= new Set<string>()
    removedTagsSet.add(tag)
  }
  const recordRemovedAttr = (attr: string): void => {
    removedAttrsSet ??= new Set<string>()
    removedAttrsSet.add(attr)
  }

  // Use a simple regex-based parser for performance
  let result = html
  let modified = false

  // Remove comments if not allowed
  if (!opts.allowComments && result.includes('<!--')) {
    const withoutComments = result.replace(/<!--[\s\S]*?-->/g, '')
    if (withoutComments !== result) {
      result = withoutComments
      modified = true
    }
  }

  // Parse and sanitize tags (consuming quoted attribute values as units so '>' inside quotes does not truncate the tag)
  // eslint-disable-next-line regexp/use-ignore-case
  const tagRegex = /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g
  result = result.replace(tagRegex, (match, closing, tagName, attributesStr) => {
    const lowerTag = tagName.toLowerCase()

    // Always remove dangerous tags
    if (DANGEROUS_TAGS.has(lowerTag)) {
      recordRemovedTag(lowerTag)
      modified = true
      return opts.stripTags ? '' : escapeHtml(match)
    }

    // Check if tag is allowed
    if (compiled.allowedTags !== null && !compiled.allowedTags.has(lowerTag)) {
      recordRemovedTag(lowerTag)
      modified = true
      return opts.stripTags ? '' : escapeHtml(match)
    }

    // For closing tags, just return as-is (already validated by opening tag)
    if (closing) {
      return match
    }

    // Sanitize attributes
    const sanitizedAttrs = attributesStr.length === 0
      ? ''
      : sanitizeAttributes(
          attributesStr,
          lowerTag,
          opts,
          compiled,
          recordRemovedAttr,
        )

    if (sanitizedAttrs !== attributesStr) {
      modified = true
    }

    // Transform tag if transformer provided
    if (opts.transformTag) {
      const attributes = parseAttributes(sanitizedAttrs)
      const transformed = opts.transformTag(lowerTag, attributes)

      if (transformed === null) {
        recordRemovedTag(lowerTag)
        modified = true
        return ''
      }

      if (transformed.tagName !== lowerTag || !shallowEqualAttrs(transformed.attributes, attributes)) {
        modified = true
        return buildTag(transformed.tagName, transformed.attributes)
      }
    }

    if (sanitizedAttrs === attributesStr) {
      return match
    }
    return `<${tagName}${sanitizedAttrs}>`
  })

  return {
    html: result,
    modified,
    removedTags: removedTagsSet ? Array.from(removedTagsSet) : undefined,
    removedAttributes: removedAttrsSet ? Array.from(removedAttrsSet) : undefined,
  }
}

/**
 * Sanitize attributes
 */
function sanitizeAttributes(
  attributesStr: string,
  tagName: string,
  options: SanitizerOptions,
  compiled: CompiledSanitizerOptions,
  recordRemovedAttr: (attr: string) => void,
): string {
  if (!attributesStr.trim()) {
    return attributesStr
  }

  const attributes = parseAttributes(attributesStr)
  const parts: string[] = []

  for (const name in attributes) {
    if (!Object.prototype.hasOwnProperty.call(attributes, name))
      continue
    const value = attributes[name]
    const lowerName = name.toLowerCase()

    // Remove event handlers
    if (EVENT_ATTRIBUTES_REGEX.test(lowerName)) {
      recordRemovedAttr(lowerName)
      continue
    }

    // Check if attribute is allowed
    if (!isAttributeAllowed(lowerName, tagName, options, compiled)) {
      recordRemovedAttr(lowerName)
      continue
    }

    // Validate URL attributes
    if (URL_ATTRIBUTES.has(lowerName)) {
      if (!isUrlSafe(value, options, compiled)) {
        recordRemovedAttr(lowerName)
        continue
      }
    }

    // Sanitize style attribute
    if (lowerName === 'style' && options.allowedStyles) {
      const sanitizedStyle = sanitizeStyle(value, compiled.allowedStyles)
      if (sanitizedStyle) {
        const escaped = sanitizedStyle.includes('"') ? sanitizedStyle.replace(/"/g, '&quot;') : sanitizedStyle
        parts.push(`${name}="${escaped}"`)
      }
      else {
        recordRemovedAttr(lowerName)
      }
    }
    else if (value === '') {
      parts.push(name)
    }
    else {
      const escaped = value.includes('"') ? value.replace(/"/g, '&quot;') : value
      parts.push(`${name}="${escaped}"`)
    }
  }

  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

/**
 * Check if attribute is allowed
 */
function isAttributeAllowed(
  attrName: string,
  tagName: string,
  options: SanitizerOptions,
  compiled: CompiledSanitizerOptions,
): boolean {
  if (!options.allowedAttributes) {
    return false
  }

  // Check data attributes
  if (attrName.startsWith('data-')) {
    return options.allowDataAttributes || false
  }

  // Check aria attributes
  if (attrName.startsWith('aria-')) {
    return options.allowAriaAttributes || false
  }

  // Array format (global allowed attributes)
  if (compiled.allowedAttrsArray !== null) {
    return compiled.allowedAttrsArray.has(attrName)
  }

  // Object format (per-tag or global)
  if (compiled.allowedAttrsByTag?.get(tagName)?.has(attrName)) {
    return true
  }

  // Check global attributes (*)
  if (compiled.allowedAttrsGlobal?.has(attrName)) {
    return true
  }

  return false
}

/**
 * Validate URL safety
 */
function isUrlSafe(url: string, options: SanitizerOptions, compiled: CompiledSanitizerOptions): boolean {
  // Use custom validator if provided
  if (options.urlValidator) {
    return options.urlValidator(url)
  }

  // Decode numeric character references only when present so entity-encoded
  // schemes (e.g. &#106;avascript:) are caught even when allowedSchemes is empty.
  const decoded = url.includes('&#')
    ? url
        .replace(HEX_ENTITY_REGEX, (m, hex) => {
          const code = Number.parseInt(hex, 16)
          return code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m
        })
        .replace(DEC_ENTITY_REGEX, (m, dec) => {
          const code = Number.parseInt(dec, 10)
          return code >= 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : m
        })
    : url

  // A relative URL with no colon cannot contain a dangerous or disallowed scheme.
  if (!decoded.includes(':')) {
    return true
  }

  // Check for javascript: protocol and other dangerous schemes
  const cleaned = decoded.trim().toLowerCase().replace(CONTROL_AND_WS_REGEX, '')

  for (let i = 0; i < DANGEROUS_PROTOCOLS.length; i++) {
    if (cleaned.startsWith(DANGEROUS_PROTOCOLS[i])) {
      return false
    }
  }

  // Check allowed schemes
  if (compiled.allowedSchemes !== null) {
    // Only treat as a scheme if a valid scheme token precedes ':' at the start;
    // relative URLs with colons in path/query/hash (e.g. /search?time=12:30) are allowed.
    const schemeMatch = URL_SCHEME_REGEX.exec(cleaned)
    if (!schemeMatch) {
      return true
    }

    if (!compiled.allowedSchemes.has(schemeMatch[1])) {
      return false
    }
  }

  return true
}

/**
 * Sanitize inline styles
 */
function sanitizeStyle(style: string, allowedStyles: Set<string> | null): string {
  if (!allowedStyles || allowedStyles.size === 0)
    return ''

  const properties = style.split(';')
  const sanitized: string[] = []

  for (let i = 0; i < properties.length; i++) {
    const prop = properties[i]
    const colonIndex = prop.indexOf(':')
    if (colonIndex === -1)
      continue

    const name = prop.substring(0, colonIndex).trim().toLowerCase()
    if (!name || !allowedStyles.has(name))
      continue

    const value = prop.substring(colonIndex + 1).trim()
    // Additional validation for dangerous values
    const lowerVal = value.toLowerCase()
    if (
      !lowerVal.includes('javascript:')
        && !lowerVal.includes('vbscript:')
        && !lowerVal.includes('data:text/html')
        && !lowerVal.includes('expression(')
    ) {
      sanitized.push(`${name}: ${value}`)
    }
  }

  return sanitized.join('; ')
}

const ATTR_REGEX = /([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g

/**
 * Parse HTML attributes from string
 */
function parseAttributes(attributesStr: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  ATTR_REGEX.lastIndex = 0

  let match: RegExpExecArray | null
  // biome-ignore lint/suspicious/noAssignInExpressions: needed for regex matching
  // eslint-disable-next-line no-cond-assign
  while ((match = ATTR_REGEX.exec(attributesStr))) {
    const name = match[1]
    const value = match[2] || match[3] || match[4] || ''
    attributes[name] = value
  }

  return attributes
}

/**
 * Build attributes string from object
 */
function buildAttributes(attributes: Record<string, string>): string {
  const parts: string[] = []

  for (const name in attributes) {
    if (!Object.prototype.hasOwnProperty.call(attributes, name))
      continue
    const value = attributes[name]
    if (value === '') {
      parts.push(name)
    }
    else {
      // Escape quotes in value
      const escaped = value.includes('"') ? value.replace(/"/g, '&quot;') : value
      parts.push(`${name}="${escaped}"`)
    }
  }

  return parts.length > 0 ? ` ${parts.join(' ')}` : ''
}

/**
 * Build tag string from name and attributes
 */
function buildTag(tagName: string, attributes: Record<string, string>): string {
  return `<${tagName}${buildAttributes(attributes)}>`
}

/**
 * Escape HTML special characters
 */
function escapeHtml(text: string): string {
  let out = ''
  let last = 0
  const len = text.length

  for (let i = 0; i < len; i++) {
    let entity: string
    switch (text.charCodeAt(i)) {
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
      out += text.slice(last, i)
    out += entity
    last = i + 1
  }

  if (last === 0)
    return text
  return last < len ? out + text.slice(last) : out
}

/**
 * Check if HTML content is safe (quick check)
 */
export function isSafe(html: string, options?: SanitizerOptions | SanitizerPreset): boolean {
  const result = sanitizeWithInfo(html, options)
  return !result.modified
}

/**
 * Strip all HTML tags
 */
export function stripTags(html: string): string {
  if (!html.includes('<'))
    return html
  return html.replace(/<[^>]*>/g, '')
}

/**
 * Escape HTML for safe display
 */
export function escape(text: string): string {
  return escapeHtml(text)
}

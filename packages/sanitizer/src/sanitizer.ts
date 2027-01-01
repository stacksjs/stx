import type { AttributeToken } from './tokenizer'
import type { SanitizeResult, SanitizerOptions, SanitizerPreset } from './types'
import { basic, getPreset } from './presets'
import { escapeTagOpeners, isHarmlessLessThan, isLetter, opensBogusComment, readComment, readTag } from './tokenizer'
import { decodeEntities, isUrlSafe, sanitizeStyle } from './values'

/**
 * Fast, native HTML sanitizer optimized for Bun
 * Provides DOMPurify-like features with performance focus
 *
 * The rule the whole file rests on: every `<` in the output that could open
 * markup was written by this file, as part of a tag it read, checked and
 * rebuilt. Input it cannot read as a tag is escaped, never copied through. A
 * browser therefore cannot find a tag in the output that was not checked,
 * whatever state it is in when it gets there.
 */

const DEFAULT_OPTIONS: SanitizerOptions = {
  allowedTags: [...(basic.allowedTags ?? []), 'b', 'i'],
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
  'frame',
  'frameset',
  'portal',
  'fencedframe',
  // Obsolete elements that turn the markup after them into text
  'plaintext',
  'xmp',
  'noembed',
  'noframes',
])

// Elements whose content a browser reads differently from one context to the
// next. Kept only when allowedTags names them.
const OPT_IN_TAGS = new Set(['noscript', 'template'])

// URL attributes that need validation
const URL_ATTRIBUTES = new Set([
  'href',
  'src',
  'srcset',
  'imagesrcset',
  'action',
  'formaction',
  'data',
  'poster',
  'cite',
  'background',
  'longdesc',
  'xlink:href',
  'ping',
  'manifest',
  'codebase',
  'classid',
  'archive',
  'profile',
  'lowsrc',
  'dynsrc',
])

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const TAG_NAME_REGEX = /^[a-z][\w:.-]*$/i
const ATTRIBUTE_NAME_REGEX = /^[^\s"'<>/=]+$/
const PREFIXED_ATTRIBUTE_REGEX = /^(?:data|aria)-[\w:.-]+$/
const SVG_ANIMATION_REGEX = /^(?:set|animate\w*)$/
// eslint-disable-next-line no-control-regex
const ANIMATION_TARGET_STRIP_REGEX = /[\s\x00-\x1F\x7F]+/g

// How many unterminated tags are looked at one by one. Each costs a scan to the
// end of the input; past this many, the rest is escaped as text in one go.
const MAX_UNTERMINATED_TAGS = 64

interface CompiledSanitizerOptions {
  allowedTags: Set<string> | null
  allowedAttrsArray: Set<string> | null
  allowedAttrsGlobal: Set<string> | null
  allowedAttrsByTag: Map<string, Set<string>> | null
  allowedSchemes: Set<string> | null
  allowedStyles: Set<string> | null
  urlValidator?: (url: string) => boolean
}

const compiledOptionsCache = new WeakMap<SanitizerOptions, CompiledSanitizerOptions>()

// Names are compared in lower case, so that `viewBox` or `DIV` in the options
// means what it says.
function lowerCaseSet(list: string[] | undefined): Set<string> | null {
  return list && list.length > 0 ? new Set(list.map(item => item.toLowerCase())) : null
}

function compileOptions(opts: SanitizerOptions): CompiledSanitizerOptions {
  let compiled = compiledOptionsCache.get(opts)
  if (compiled)
    return compiled

  let allowedAttrsArray: Set<string> | null = null
  let allowedAttrsGlobal: Set<string> | null = null
  let allowedAttrsByTag: Map<string, Set<string>> | null = null

  const allowedAttrs = opts.allowedAttributes
  if (Array.isArray(allowedAttrs)) {
    allowedAttrsArray = lowerCaseSet(allowedAttrs) ?? new Set()
  }
  else if (allowedAttrs) {
    allowedAttrsGlobal = lowerCaseSet(allowedAttrs['*'])
    allowedAttrsByTag = new Map<string, Set<string>>()
    for (const tag of Object.keys(allowedAttrs)) {
      const names = tag === '*' ? null : lowerCaseSet(allowedAttrs[tag])
      if (names)
        allowedAttrsByTag.set(tag.toLowerCase(), names)
    }
  }

  compiled = {
    allowedTags: opts.allowedTags !== undefined ? new Set(opts.allowedTags.map(item => item.toLowerCase())) : null,
    allowedAttrsArray,
    allowedAttrsGlobal,
    allowedAttrsByTag,
    allowedSchemes: lowerCaseSet(opts.allowedSchemes?.map(scheme => scheme.replace(/:$/, ''))),
    allowedStyles: lowerCaseSet(opts.allowedStyles),
    urlValidator: opts.urlValidator,
  }
  compiledOptionsCache.set(opts, compiled)
  return compiled
}

function shallowEqualAttrs(a: Record<string, string>, b: Record<string, string>): boolean {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length
    && names.every(name => Object.prototype.hasOwnProperty.call(b, name) && a[name] === b[name])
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
  let start = html.indexOf('<')

  // Fast path for plain text containing no HTML markup
  if (start === -1) {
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

  const removedTags = new Set<string>()
  const removedAttrs = new Set<string>()

  // What to close each open element with, by the name it was opened as. Null
  // when transformTag dropped the opening tag.
  const openElements = new Map<string, (string | null)[]>()

  let output = ''
  // Everything before this index is in the output
  let copied = 0
  let unterminatedTags = 0
  let commentsEnd = true
  const lastGt = html.lastIndexOf('>')

  const replace = (from: number, to: number, replacement: string): void => {
    output += html.slice(copied, from) + replacement
    copied = to
  }

  while (start !== -1) {
    let next = start + 1
    const code = html.charCodeAt(next)
    const closing = code === 47 // /

    if (isLetter(code) || (closing && isLetter(html.charCodeAt(start + 2)))) {
      const tag = start < lastGt ? readTag(html, start, closing) : null
      if (tag) {
        next = tag.end
        const clean = closing
          ? sanitizeClosingTag(tag.name)
          : sanitizeOpeningTag(tag.name, tag.attributes)
        const markup = clean ?? (opts.stripTags ? '' : escapeHtml(html.slice(start, next)))
        if (markup.length !== next - start || !html.startsWith(markup, start))
          replace(start, next, markup)
      }
      else if (start > lastGt || ++unterminatedTags > MAX_UNTERMINATED_TAGS) {
        // No tag can end from here on
        replace(start, html.length, escapeTagOpeners(html.slice(start)))
        break
      }
      else {
        replace(start, next, '&lt;')
      }
    }
    else if (html.startsWith('<!--', start)) {
      const comment = commentsEnd ? readComment(html, start) : null
      if (comment) {
        next = comment.end
        const markup = opts.allowComments ? `<!--${escapeTagOpeners(comment.content)}-->` : ''
        if (markup.length !== next - start || !html.startsWith(markup, start))
          replace(start, next, markup)
      }
      else {
        commentsEnd = false
        replace(start, next, '&lt;')
      }
    }
    else if (start < lastGt && opensBogusComment(html, start)) {
      next = html.indexOf('>', start) + 1
      replace(start, next, '')
    }
    else if (!isHarmlessLessThan(html, start)) {
      replace(start, next, '&lt;')
    }

    start = html.indexOf('<', next)
  }

  return {
    html: copied === 0 ? html : output + html.slice(copied),
    modified: copied !== 0,
    removedTags: removedTags.size > 0 ? Array.from(removedTags) : undefined,
    removedAttributes: removedAttrs.size > 0 ? Array.from(removedAttrs) : undefined,
  }

  function isTagAllowed(tag: string): boolean {
    if (DANGEROUS_TAGS.has(tag))
      return false
    return compiled.allowedTags !== null
      ? compiled.allowedTags.has(tag)
      : TAG_NAME_REGEX.test(tag) && !OPT_IN_TAGS.has(tag)
  }

  // Both return the tag to write, or null when it is not allowed

  function sanitizeClosingTag(name: string): string | null {
    const lowerTag = name.toLowerCase()
    if (!isTagAllowed(lowerTag)) {
      removedTags.add(lowerTag)
      return null
    }
    // One that closes nothing here would close an element of the page around it
    const closeWith = openElements.get(lowerTag)?.pop()
    if (!closeWith)
      return ''
    return `</${closeWith === lowerTag ? name : closeWith}>`
  }

  function sanitizeOpeningTag(name: string, attributes: AttributeToken[]): string | null {
    const lowerTag = name.toLowerCase()
    if (!isTagAllowed(lowerTag)) {
      removedTags.add(lowerTag)
      return null
    }

    const kept = attributes.length === 0
      ? attributes
      : sanitizeAttributes(attributes, lowerTag, opts, compiled, removedAttrs)
    let markup = `<${name}${buildAttributes(kept)}>`
    let closeWith: string | null = lowerTag

    if (opts.transformTag) {
      const before = toRecord(kept)
      const transformed = opts.transformTag(lowerTag, { ...before })
      const newTag = transformed?.tagName.toLowerCase()

      if (!transformed || !newTag || DANGEROUS_TAGS.has(newTag) || !TAG_NAME_REGEX.test(newTag)) {
        removedTags.add(newTag || lowerTag)
        markup = ''
        closeWith = null
      }
      else if (newTag !== lowerTag || !shallowEqualAttrs(transformed.attributes, before)) {
        markup = `<${transformed.tagName}${buildAttributes(checkTransformed(transformed.attributes, newTag))}>`
        closeWith = transformed.tagName
      }
    }

    if (!VOID_TAGS.has(lowerTag)) {
      const open = openElements.get(lowerTag)
      if (open)
        open.push(closeWith)
      else
        openElements.set(lowerTag, [closeWith])
    }
    return markup
  }

  // A transformer may add attributes the options do not list, but what it built
  // from the input's own values can still not run script.
  function checkTransformed(
    attributes: Record<string, string>,
    tag: string,
  ): AttributeToken[] {
    const kept: AttributeToken[] = []
    for (const name of Object.keys(attributes)) {
      const value = attributes[name]
      if (value === undefined || value === null)
        continue
      const text = String(value)
      const lowerName = name.toLowerCase()
      if (!ATTRIBUTE_NAME_REGEX.test(name) || !isAttributeSafe(lowerName, text, tag, compiled)) {
        removedAttrs.add(lowerName)
        continue
      }
      kept.push({ name, value: text === '' ? null : text })
    }
    return kept
  }
}

function toRecord(attributes: AttributeToken[]): Record<string, string> {
  const record: Record<string, string> = {}
  for (const { name, value } of attributes)
    record[name.toLowerCase()] = value ?? ''
  return record
}

/**
 * Whether an SVG SMIL `attributeName` target is free of scriptable or URL-bearing
 * attributes. Rejects malformed multi-colon QNames (e.g. `xlink:href:x`,
 * CVE-2026-145156 / GHSA-8g6g-w2rq-xcmc), empty segments, embedded control
 * characters, event handlers, `srcdoc`, and URL attributes in any segment.
 */
function isSafeAnimationTarget(value: string): boolean {
  const decoded = decodeEntities(value).replace(ANIMATION_TARGET_STRIP_REGEX, '').toLowerCase()
  if (!decoded)
    return true
  if (URL_ATTRIBUTES.has(decoded))
    return false
  const parts = decoded.split(':')
  if (parts.length > 2)
    return false
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (!part || part.startsWith('on') || part === 'srcdoc' || URL_ATTRIBUTES.has(part))
      return false
  }
  return true
}

/**
 * Whether an attribute is free of script, whoever asked for it
 */
function isAttributeSafe(lowerName: string, value: string, tag: string, compiled: CompiledSanitizerOptions): boolean {
  const colon = lowerName.lastIndexOf(':')
  const localAttr = colon === -1 ? lowerName : lowerName.slice(colon + 1)
  if (lowerName.startsWith('on') || localAttr.startsWith('on') || lowerName === 'srcdoc' || localAttr === 'srcdoc')
    return false
  if (
    URL_ATTRIBUTES.has(lowerName)
      || URL_ATTRIBUTES.has(localAttr)
      || (colon !== -1 && lowerName.split(':').some(part => URL_ATTRIBUTES.has(part)))
  ) {
    return isUrlSafe(value, tag, lowerName, compiled)
  }
  // <set attributeName="href" to="javascript:..."> writes the URL afterwards
  const tagColon = tag.lastIndexOf(':')
  const localTag = tagColon === -1 ? tag : tag.slice(tagColon + 1)
  if (localAttr === 'attributename' && SVG_ANIMATION_REGEX.test(localTag))
    return isSafeAnimationTarget(value)
  return true
}

/**
 * Keep the attributes that are allowed and safe
 */
function sanitizeAttributes(
  attributes: AttributeToken[],
  tag: string,
  options: SanitizerOptions,
  compiled: CompiledSanitizerOptions,
  removedAttrs: Set<string>,
): AttributeToken[] {
  const kept: AttributeToken[] = []
  const seen = new Set<string>()

  for (const attribute of attributes) {
    const lowerName = attribute.name.toLowerCase()

    // A browser uses the first of two attributes with the same name
    if (seen.has(lowerName))
      continue
    seen.add(lowerName)

    const value = attribute.value ?? ''
    if (!isAttributeAllowed(lowerName, tag, options, compiled) || !isAttributeSafe(lowerName, value, tag, compiled)) {
      removedAttrs.add(lowerName)
      continue
    }

    if (lowerName === 'style' && options.allowedStyles) {
      const style = sanitizeStyle(value, compiled.allowedStyles)
      if (style)
        kept.push({ name: attribute.name, value: style })
      else
        removedAttrs.add(lowerName)
      continue
    }

    kept.push(attribute)
  }

  return kept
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

  // data- and aria- attributes have options of their own
  if (attrName.startsWith('data-')) {
    return !!options.allowDataAttributes && PREFIXED_ATTRIBUTE_REGEX.test(attrName)
  }
  if (attrName.startsWith('aria-')) {
    return !!options.allowAriaAttributes && PREFIXED_ATTRIBUTE_REGEX.test(attrName)
  }

  // Array format (global allowed attributes)
  if (compiled.allowedAttrsArray !== null) {
    return compiled.allowedAttrsArray.has(attrName)
  }

  // Object format (per-tag or global)
  return !!compiled.allowedAttrsByTag?.get(tagName)?.has(attrName)
    || !!compiled.allowedAttrsGlobal?.has(attrName)
}

/**
 * Write attributes, always double-quoted
 */
function buildAttributes(attributes: AttributeToken[]): string {
  let out = ''
  for (const { name, value } of attributes) {
    if (value === null) {
      out += ` ${name}`
      continue
    }
    const quoted = value.includes('"') ? value.replace(/"/g, '&quot;') : value
    out += ` ${name}="${escapeTagOpeners(quoted)}"`
  }
  return out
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
 * Strip all HTML tags and comments
 *
 * The result never holds a `<` that could open a tag: one that is left over,
 * such as an unclosed `<div`, gets a space after it.
 */
export function stripTags(html: string): string {
  let start = html.indexOf('<')
  if (start === -1)
    return html

  const lastGt = html.lastIndexOf('>')
  let output = ''
  let copied = 0
  let unterminatedTags = 0
  let commentsEnd = true

  while (start !== -1) {
    const code = html.charCodeAt(start + 1)
    const closing = code === 47 // /
    let end = -1

    if (start < lastGt) {
      if (isLetter(code) || (closing && isLetter(html.charCodeAt(start + 2)))) {
        if (unterminatedTags <= MAX_UNTERMINATED_TAGS) {
          end = readTag(html, start, closing)?.end ?? -1
          if (end === -1)
            unterminatedTags++
        }
      }
      else if (html.startsWith('<!--', start)) {
        end = commentsEnd ? readComment(html, start)?.end ?? -1 : -1
        commentsEnd = end !== -1
      }
      else if (opensBogusComment(html, start)) {
        end = html.indexOf('>', start) + 1
      }
    }

    if (end !== -1) {
      output += html.slice(copied, start)
      copied = end
    }
    else if (!isHarmlessLessThan(html, start)) {
      output += `${html.slice(copied, start)}< `
      copied = start + 1
    }
    start = html.indexOf('<', copied > start ? copied : start + 1)
  }

  return output + html.slice(copied)
}

/**
 * Escape HTML for safe display
 */
export function escape(text: string): string {
  return escapeHtml(text)
}

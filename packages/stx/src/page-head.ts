import { escapeAttr } from './builtins/escape'
import { headCloseIndex, tagAttributes } from './document-tags'
import { scanAtElementPosition } from './html-masking'
import { decodeTitleEntities } from './spa-nav'

const HEAD_OPEN_RE = /<head\b[^>]*>/i
const HEAD_TAG_RE = /<(meta|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>|<title\b[^>]*>[\s\S]*?<\/title\s*>/giy
const TITLE_TAG_RE = /^<title\b/i
const TITLE_WRAPPER_RE = /^<title\b[^>]*>|<\/title\s*>$/gi
const META_TAG_RE = /^<meta\b/i
const LINK_TAG_RE = /^<link\b/i
const OG_TWITTER_RE = /^(?:og|twitter):[\w:]+$/

// Preserve authored entities verbatim: the browser, not a partial entity
// table, decodes them once. Only syntax-significant raw characters change.
function quoteValue(value: string): string {
  const len = value.length
  let out = ''
  let last = 0
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i)
    let esc: string | null = null
    if (code === 34) esc = '&quot;'
    else if (code === 60) esc = '&lt;'
    else if (code === 62) esc = '&gt;'
    if (esc !== null) {
      if (last !== i) out += value.slice(last, i)
      out += esc
      last = i + 1
    }
  }
  if (last === 0) return value
  return last < len ? out + value.slice(last) : out
}

// Tags where an element can start, so one written inside a script, style or
// comment is never read as the page's own.
export function headTags(html: string): string[] {
  const end = headCloseIndex(html)
  if (end === -1)
    return []
  const opening = HEAD_OPEN_RE.exec(html)
  if (!opening || end < opening.index + opening[0].length)
    return []
  const head = html.slice(opening.index + opening[0].length, end)
  if (!head)
    return []
  return scanAtElementPosition(head, (source, index) => {
    HEAD_TAG_RE.lastIndex = index
    return HEAD_TAG_RE.exec(source) ? HEAD_TAG_RE.lastIndex : -1
  }).map(({ token }) => token)
}

/** Only page metadata travels across a fragment swap; never executable head state. */
export function pageHeadFragment(html: string): string {
  const metadata: string[] = []
  for (const token of headTags(html)) {
    if (TITLE_TAG_RE.test(token)) {
      metadata.push(`<title>${quoteValue(token.replace(TITLE_WRAPPER_RE, ''))}</title>`)
      continue
    }
    const attrs = tagAttributes(token)
    if (META_TAG_RE.test(token)) {
      const kind = attrs.property ? 'property' : 'name'
      const name = decodeTitleEntities(attrs[kind] ?? '').toLowerCase()
      if (name === 'description' || name === 'stx-prefetch-data' || OG_TWITTER_RE.test(name))
        metadata.push(`<meta ${kind}="${escapeAttr(name)}" content="${quoteValue(attrs.content ?? '')}">`)
    }
    else {
      const rel = decodeTitleEntities(attrs.rel ?? '').toLowerCase()
      if (rel === 'canonical' || (rel === 'alternate' && attrs.hreflang)) {
        metadata.push(`<link rel="${rel}" href="${quoteValue(attrs.href ?? '')}"${rel === 'alternate' ? ` hreflang="${quoteValue(attrs.hreflang)}"` : ''}>`)
      }
    }
  }
  // Inert in older clients; an explicitly empty template clears old managed
  // metadata. No template means an older server, whose head we leave alone.
  return `<template data-stx-page-head="1">${metadata.join('')}</template>\n`
}

// What decides how a stylesheet is fetched and when it applies. Nothing else
// on the tag crosses a fragment swap.
const PAGE_CSS_ATTRIBUTES = ['media', 'crossorigin', 'integrity']

/**
 * The stylesheets the page's head links, for a fragment swap to add to the
 * live document.
 *
 * A fragment is the container's inner content, so a page reached by a link
 * click never brought the `<link rel="stylesheet">` its own head declares and
 * rendered with the previous page's CSS. They are assets, not metadata, so
 * they travel beside the metadata template rather than inside it (#2121), and
 * the router only ever adds the ones the document lacks.
 *
 * Generated utility sheets (`data-css`) are left out: they reach the router
 * their own way, and it orders them itself. Empty when the page links none,
 * which a router reads the same as an older server that sends nothing.
 */
export function pageCssFragment(html: string): string {
  const links: string[] = []
  for (const token of headTags(html)) {
    if (!LINK_TAG_RE.test(token)) continue
    const attrs = tagAttributes(token)
    if (decodeTitleEntities(attrs.rel ?? '').trim().toLowerCase() !== 'stylesheet') continue
    if (!attrs.href || 'data-css' in attrs || 'disabled' in attrs) continue
    let kept = ''
    for (let i = 0; i < PAGE_CSS_ATTRIBUTES.length; i++) {
      const name = PAGE_CSS_ATTRIBUTES[i]!
      if (name in attrs)
        kept += ` ${name}="${quoteValue(attrs[name]!)}"`
    }
    links.push(`<link rel="stylesheet" href="${quoteValue(attrs.href)}"${kept}>`)
  }
  return links.length ? `<template data-stx-page-css="1">${links.join('')}</template>\n` : ''
}

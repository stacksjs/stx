/**
 * Safe HTML inter-tag whitespace collapsing (stacksjs/stx#2385).
 *
 * Blindly applying `.replace(/>\s+</g, '><')` strips significant spaces between
 * adjacent inline/phrasing elements (`<span>$</span> <span>curl</span>`) and
 * between siblings styled with `display: inline` (`<h2>Title.</h2>\n<p>Lead</p>`).
 *
 * Only strip inter-tag whitespace where HTML/CSS guarantees it cannot render as
 * a visible word space:
 * 1. Adjacent to non-visual / document / table-structure tags (`<!doctype>`,
 *    `<html>`, `<head>`, `<meta>`, `<link>`, `<title>`, `<base>`, `<style>`,
 *    `<script>`, `<noscript>`, `<template>`, `<body>`, `<table>`, `<thead>`,
 *    `<tbody>`, `<tfoot>`, `<tr>`, `<colgroup>`, `<col>`).
 * 2. Immediately after an opening block container tag (`<div>\n  <p>`).
 * 3. Immediately before a closing block container tag (`</p>\n</div>`).
 *
 * Every other inter-tag whitespace run (including all sibling `</a >\s+<b >`
 * boundaries and inline container edges) collapses to a single ASCII space so
 * visible inline spacing is always preserved.
 *
 * @module html-minify
 */

const NON_VISUAL_OR_STRUCTURAL_TAGS = new Set([
  '!doctype',
  'html',
  'head',
  'meta',
  'link',
  'title',
  'base',
  'style',
  'script',
  'noscript',
  'template',
  'body',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'colgroup',
  'col',
])

const BLOCK_CONTAINER_TAGS = new Set([
  'html',
  'head',
  'body',
  'header',
  'footer',
  'main',
  'section',
  'article',
  'aside',
  'nav',
  'div',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'form',
  'fieldset',
  'figure',
  'figcaption',
  'details',
  'dialog',
  'blockquote',
  'address',
  'hgroup',
  'search',
])

interface ParsedTagToken {
  start: number
  end: number
  name: string
  isClosing: boolean
  isSelfClosing: boolean
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12
}

function isTagNameChar(code: number): boolean {
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 48 && code <= 57)
    || code === 45 // '-'
    || code === 95 // '_'
    || code === 58 // ':'
    || code === 33 // '!'
}

function scanTagAt(html: string, start: number): ParsedTagToken | null {
  const len = html.length
  if (start >= len || html.charCodeAt(start) !== 60)
    return null

  let pos = start + 1
  if (pos >= len)
    return null

  // Skip HTML comments (`<!-- ... -->`) and processing instructions (`<? ... ?>`)
  const first = html.charCodeAt(pos)
  if (first === 33 && html.startsWith('<!--', start)) {
    const end = html.indexOf('-->', start + 4)
    return {
      start,
      end: end === -1 ? len : end + 3,
      name: '!--',
      isClosing: false,
      isSelfClosing: true,
    }
  }
  if (first === 63) {
    const end = html.indexOf('?>', start + 2)
    return {
      start,
      end: end === -1 ? len : end + 2,
      name: '?',
      isClosing: false,
      isSelfClosing: true,
    }
  }

  let isClosing = false
  if (first === 47) {
    isClosing = true
    pos++
  }

  const nameStart = pos
  while (pos < len && isTagNameChar(html.charCodeAt(pos)))
    pos++
  if (pos === nameStart)
    return null

  const name = html.slice(nameStart, pos).toLowerCase()

  // Scan to closing `>`, respecting quoted attribute values
  let quote = 0
  while (pos < len) {
    const code = html.charCodeAt(pos)
    if (quote !== 0) {
      if (code === quote)
        quote = 0
    }
    else if (code === 34 || code === 39) {
      quote = code
    }
    else if (code === 62) {
      let check = pos - 1
      while (check > nameStart && isAsciiSpace(html.charCodeAt(check)))
        check--
      const isSelfClosing = !isClosing && html.charCodeAt(check) === 47
      return { start, end: pos + 1, name, isClosing, isSelfClosing }
    }
    pos++
  }
  return null
}

function canDropInterTagSpace(prev: ParsedTagToken, next: ParsedTagToken): boolean {
  if (prev.name === '!--' || next.name === '!--')
    return false
  if (NON_VISUAL_OR_STRUCTURAL_TAGS.has(prev.name) || NON_VISUAL_OR_STRUCTURAL_TAGS.has(next.name))
    return true
  if (!prev.isClosing && !prev.isSelfClosing && BLOCK_CONTAINER_TAGS.has(prev.name))
    return true
  if (next.isClosing && BLOCK_CONTAINER_TAGS.has(next.name))
    return true
  return false
}

/**
 * Collapse whitespace between adjacent HTML tags safely without deleting
 * significant inline spacing between phrasing or `display: inline` siblings.
 */
export function collapseInterTagWhitespace(html: string): string {
  if (!html || !html.includes('>'))
    return html

  const len = html.length
  const out: string[] = []
  let copyFrom = 0
  let i = 0

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1)
      break

    const prevTag = scanTagAt(html, lt)
    if (!prevTag) {
      i = lt + 1
      continue
    }

    let wsEnd = prevTag.end
    while (wsEnd < len && isAsciiSpace(html.charCodeAt(wsEnd)))
      wsEnd++

    if (wsEnd > prevTag.end && wsEnd < len && html.charCodeAt(wsEnd) === 60) {
      const nextTag = scanTagAt(html, wsEnd)
      if (nextTag) {
        out.push(html.slice(copyFrom, prevTag.end))
        if (!canDropInterTagSpace(prevTag, nextTag))
          out.push(' ')
        copyFrom = wsEnd
        i = wsEnd
        continue
      }
    }

    i = prevTag.end
  }

  if (copyFrom === 0)
    return html
  out.push(html.slice(copyFrom))
  return out.join('')
}

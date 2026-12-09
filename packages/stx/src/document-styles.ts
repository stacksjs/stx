import { tagAttributes } from './document-tags'
import { scanHtmlTags } from './html-masking'
import { staticFragmentRanges } from './static-fragments'

const protectedTags = new Set(['svg', 'noscript', 'math', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'])
const styleBoundaryTags = new Set(['head', 'style', 'template', ...protectedTags])
const IMPLICIT_SCOPE_RE = /@scope(?:\s|\/\*[\s\S]*?\*\/)*\{/gi

function hasImplicitScopeRule(html: string, start: number, end: number): boolean {
  let pos = html.indexOf('@', start)
  while (pos !== -1 && pos < end) {
    if ((html.charCodeAt(pos + 1) | 0x20) === 0x73) {
      IMPLICIT_SCOPE_RE.lastIndex = pos
      const match = IMPLICIT_SCOPE_RE.exec(html)
      if (match !== null && match.index === pos && pos + match[0].length <= end)
        return true
    }
    pos = html.indexOf('@', pos + 1)
  }
  return false
}

function isStructuralTemplate(attributes: string): boolean {
  const attrs = tagAttributes(attributes)
  if ('shadowrootmode' in attrs || 'shadowroot' in attrs)
    return false
  return Object.keys(attrs).some(name => /^(?::|@|x-)(?:if|else-if|else|for)$/.test(name))
}

/**
 * Put authored page and component CSS before the first body paint.
 * Components are rendered in place, often after a large log or table. Leaving
 * their styles there lets the browser paint the shell before those bytes arrive.
 * Keep template/shadow, SVG and noscript styles in their own rendering context.
 *
 * Each distinct stylesheet is hoisted once. A component's `<style>` is the same
 * for every instance, and only one carrying `data-stx-scoped` was deduplicated:
 * a settings window of six panes shipped its rows' plain stylesheets 92 times,
 * 727 KB for 72 KB of CSS (#2219). Once they all sit in the head, a later
 * identical copy changes nothing but the size of the page.
 * Shared, unscoped stylesheet dependencies also move out of deferred fragments,
 * so a document carries one copy even when several panes refer to it. The
 * same document dependencies may be used in STX branches and loops. A plain
 * template or a declarative shadow root still owns its local styles.
 */
export function hoistDocumentStyles(html: string, deferFragments: boolean | 'named' = false): string {
  const tags = scanHtmlTags(html, styleBoundaryTags)
  const headClose = tags.find(tag => tag.closing && tag.name.toLowerCase() === 'head')
  if (!headClose)
    return html

  const fragments = deferFragments
    ? staticFragmentRanges(html).filter(fragment => deferFragments === true || fragment.key !== undefined)
    : []
  let fragmentIndex = 0
  let protectedDepth = 0
  const localTemplates: boolean[] = []
  const ranges: { start: number, end: number }[] = []
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index]
    if (tag.start < headClose.end)
      continue
    while (fragments[fragmentIndex]?.closeStart < tag.start)
      fragmentIndex++
    const name = tag.name.toLowerCase()
    if (name === 'template') {
      if (tag.closing) {
        if (localTemplates.pop()) protectedDepth--
      }
      else if (!tag.selfClosing) {
        const local = !isStructuralTemplate(tag.attributes)
        localTemplates.push(local)
        if (local) protectedDepth++
      }
      continue
    }
    if (protectedTags.has(name)) {
      protectedDepth = Math.max(0, protectedDepth + (tag.closing ? -1 : tag.selfClosing ? 0 : 1))
      continue
    }
    if (name !== 'style' || tag.closing || protectedDepth > 0)
      continue
    const deferred = localTemplates.length > 0 || fragments[fragmentIndex]?.openEnd <= tag.start
    if (deferred && !Object.hasOwn(tagAttributes(tag.attributes), 'data-stx-shared-style'))
      continue
    const close = tags[index + 1]
    if (close?.name.toLowerCase() === 'style' && close.closing) {
      // An implicit @scope root is the style element's parent. Relocating it
      // changes that meaning, so it must remain in its original context.
      if (hasImplicitScopeRule(html, tag.end, close.start))
        continue
      ranges.push({ start: tag.start, end: close.end })
      index++
    }
  }
  if (!ranges.length)
    return html

  const seen = new Set<string>()
  const uniqueStyles: string[] = []
  for (let i = 0; i < ranges.length; i++) {
    const style = html.slice(ranges[i].start, ranges[i].end)
    if (!seen.has(style)) {
      seen.add(style)
      uniqueStyles.push(style)
    }
  }
  const styles = uniqueStyles.join('\n')
  const chunks = [html.slice(0, headClose.start), styles, '\n']
  let cursor = headClose.start
  for (const range of ranges) {
    chunks.push(html.slice(cursor, range.start))
    cursor = range.end
  }
  chunks.push(html.slice(cursor))
  return chunks.join('')
}

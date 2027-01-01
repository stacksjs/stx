import { tagAttributes } from './document-tags'
import { scanHtmlTags } from './html-masking'
import { staticFragmentRanges } from './static-fragments'
import type { SourceRange } from './style-scoping'
import { dedupeScopedStyles, findDuplicateScopedStyleRanges } from './style-scoping'

export interface HoistedStylesPlan {
  headCloseStart: number
  ranges: SourceRange[]
  styles: string
}

const protectedTags = new Set(['svg', 'noscript', 'math', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext'])
const styleBoundaryTags = new Set(['head', 'style', 'template', ...protectedTags])
const IMPLICIT_SCOPE_RE = /@scope(?:\s|\/\*[\s\S]*?\*\/)*\{/gi
const STYLE_TEMPLATE_DIRECTIVE_RE = /@(?:if|else|endif|foreach|endforeach|for|endfor|unless|endunless|isset|endisset|empty|endempty|env|endenv|once|endonce|json|t|translate|markdown|endmarkdown|csp|cspNonce|push|endpush)\b/iy
const STYLE_SERVER_BINDING_ATTR_RE = /(?:^|\s):[a-z]/i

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

function styleContainsUnresolvedTemplate(html: string, start: number, end: number): boolean {
  const mustache = html.indexOf('{{', start)
  if (mustache !== -1 && mustache < end)
    return true
  const raw = html.indexOf('{!!', start)
  if (raw !== -1 && raw < end)
    return true
  let pos = html.indexOf('@', start)
  while (pos !== -1 && pos < end) {
    STYLE_TEMPLATE_DIRECTIVE_RE.lastIndex = pos
    const match = STYLE_TEMPLATE_DIRECTIVE_RE.exec(html)
    if (match !== null && pos + match[0].length <= end)
      return true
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
/**
 * Plan body-style hoisting without rebuilding `html`, so callers that also
 * inject generated CSS or strip duplicate scoped styles can apply every edit
 * in one forward pass (#1945).
 *
 * `excludedRanges` lists sorted, non-overlapping ranges already scheduled for
 * deletion (for example duplicate `<style data-stx-scoped>` blocks). Any body
 * `<style>` contained inside an excluded range is skipped so its removal stays
 * with the caller and it is never hoisted into `<head>`.
 */
function collectHoistableBodyStyleRanges(
  html: string,
  deferFragments: boolean | 'named' = false,
  excludedRanges?: SourceRange[],
  skipScopedAndGenerated = false,
): { headCloseStart: number, ranges: SourceRange[] } | null {
  const firstHeadClose = html.indexOf('</head>')
  if (firstHeadClose === -1 && !/<\/head\s*>/i.test(html))
    return null
  if (!html.includes('<style') && !/<style\b/i.test(html))
    return null

  // If no `<style` tag exists anywhere after the first `</head>`, no body
  // stylesheet can possibly sit after the real `</head>` either. Avoids a
  // full-document `scanHtmlTags` pass when the only `<style>` is in `<head>`
  // (such as `<style data-stx-cloak>` or `<style data-css="generated">`).
  if (firstHeadClose !== -1) {
    const afterHead = firstHeadClose + 7
    if (html.indexOf('<style', afterHead) === -1) {
      if (html.indexOf('<S', afterHead) === -1)
        return null
      const styleAfterHead = /<style\b/gi
      styleAfterHead.lastIndex = afterHead
      if (!styleAfterHead.test(html))
        return null
    }
  }

  // Only <template> and <style> attributes are ever inspected below; skip
  // slicing attributes on <svg>, <head>, <noscript>, etc. (#1945).
  const tags = scanHtmlTags(html, styleBoundaryTags, (_h, _s, _e, name) => name === 'template' || name === 'style')
  const headClose = tags.find(tag => tag.closing && tag.name.toLowerCase() === 'head')
  if (!headClose)
    return null

  const fragments = deferFragments
    ? staticFragmentRanges(html).filter(fragment => deferFragments === true || fragment.key !== undefined)
    : []
  let fragmentIndex = 0
  let excludedIndex = 0
  let protectedDepth = 0
  const localTemplates: boolean[] = []
  const ranges: SourceRange[] = []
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
      if (skipScopedAndGenerated && tag.attributes) {
        if (STYLE_SERVER_BINDING_ATTR_RE.test(tag.attributes)) {
          index++
          continue
        }
        if (tag.attributes.includes('data-')) {
          const attrs = tagAttributes(tag.attributes)
          if (Object.hasOwn(attrs, 'data-stx-scoped') || attrs['data-css'] === 'generated') {
            index++
            continue
          }
        }
      }
      if (excludedRanges && excludedRanges.length > 0) {
        while (excludedIndex < excludedRanges.length && excludedRanges[excludedIndex].end <= tag.start)
          excludedIndex++
        if (excludedIndex < excludedRanges.length
          && excludedRanges[excludedIndex].start <= tag.start
          && close.end <= excludedRanges[excludedIndex].end) {
          index++
          continue
        }
      }
      // An implicit @scope root is the style element's parent. Relocating it
      // changes that meaning, so it must remain in its original context.
      if (hasImplicitScopeRule(html, tag.end, close.start))
        continue
      ranges.push({ start: tag.start, end: close.end })
      index++
    }
  }
  if (!ranges.length)
    return null

  return { headCloseStart: headClose.start, ranges }
}

/**
 * Locate 2nd..Nth identical hoistable body `<style>` blocks so the compiler can
 * drop repeated component stylesheets right after server conditionals (folded
 * into `injectComponentClientFactories`) instead of carrying hundreds of KB of
 * duplicate CSS through expression evaluation and signal processing (#1945).
 *
 * The first copy of each stylesheet stays in place so the final head-hoisting
 * pass preserves exact cascade order. Scoped styles (`data-stx-scoped`),
 * generated CSS (`data-css="generated"`), styles with unresolved template
 * syntax, `@scope` blocks, protected regions, and fragments without `</head>`
 * are left untouched.
 */
export function findDuplicateBodyStyleRanges(
  html: string,
  deferFragments: boolean | 'named' = false,
): SourceRange[] {
  const collected = collectHoistableBodyStyleRanges(html, deferFragments, undefined, true)
  if (collected === null || collected.ranges.length <= 1)
    return []

  const uniqueByLen = new Map<number, string[]>()
  const duplicates: SourceRange[] = []
  for (let i = 0; i < collected.ranges.length; i++) {
    const range = collected.ranges[i]!
    const len = range.end - range.start
    let bucket = uniqueByLen.get(len)
    let duplicate = false
    if (bucket !== undefined) {
      for (let j = 0; j < bucket.length; j++) {
        if (html.startsWith(bucket[j]!, range.start)) {
          duplicate = true
          break
        }
      }
    }
    if (duplicate) {
      duplicates.push(range)
    }
    else if (!styleContainsUnresolvedTemplate(html, range.start, range.end)) {
      const style = html.slice(range.start, range.end)
      if (bucket === undefined) {
        bucket = [style]
        uniqueByLen.set(len, bucket)
      }
      else {
        bucket.push(style)
      }
    }
  }

  return duplicates
}

export function planHoistDocumentStyles(
  html: string,
  deferFragments: boolean | 'named' = false,
  excludedRanges?: SourceRange[],
): HoistedStylesPlan | null {
  const collected = collectHoistableBodyStyleRanges(html, deferFragments, excludedRanges, false)
  if (collected === null)
    return null
  const { headCloseStart, ranges } = collected

  // Deduplicate by exact length + zero-allocation prefix match against already
  // accepted styles, avoiding slicing dozens of identical component `<style>`
  // copies on component-dense pages (#1945).
  const uniqueByLen = new Map<number, string[]>()
  const uniqueStyles: string[] = []
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i]
    const len = range.end - range.start
    let bucket = uniqueByLen.get(len)
    let duplicate = false
    if (bucket !== undefined) {
      for (let j = 0; j < bucket.length; j++) {
        if (html.startsWith(bucket[j], range.start)) {
          duplicate = true
          break
        }
      }
    }
    if (!duplicate) {
      const style = html.slice(range.start, range.end)
      if (bucket === undefined) {
        bucket = [style]
        uniqueByLen.set(len, bucket)
      }
      else {
        bucket.push(style)
      }
      uniqueStyles.push(style)
    }
  }

  return {
    headCloseStart,
    ranges,
    styles: uniqueStyles.join('\n'),
  }
}

export function hoistDocumentStyles(html: string, deferFragments: boolean | 'named' = false): string {
  const plan = planHoistDocumentStyles(html, deferFragments)
  if (plan === null)
    return html

  const chunks = [html.slice(0, plan.headCloseStart), plan.styles, '\n']
  let cursor = plan.headCloseStart
  for (const range of plan.ranges) {
    chunks.push(html.slice(cursor, range.start))
    cursor = range.end
  }
  chunks.push(html.slice(cursor))
  return chunks.join('')
}

/**
 * Remove duplicate scoped styles (when requested) and hoist body styles in a
 * single forward rebuild.
 */
export function dedupeAndHoistDocumentStyles(
  html: string,
  dedupeScoped: boolean,
  deferFragments: boolean | 'named' = false,
): string {
  const duplicateScoped = dedupeScoped ? findDuplicateScopedStyleRanges(html) : []
  if (duplicateScoped.length === 0)
    return hoistDocumentStyles(html, deferFragments)

  const plan = planHoistDocumentStyles(html, deferFragments, duplicateScoped)
  if (plan === null)
    return dedupeScopedStyles(html)

  const edits: { start: number, end: number, replacement: string }[] = duplicateScoped.map(range => ({
    start: range.start,
    end: range.end,
    replacement: '',
  }))
  edits.push({ start: plan.headCloseStart, end: plan.headCloseStart, replacement: `${plan.styles}\n` })
  for (const range of plan.ranges)
    edits.push({ start: range.start, end: range.end, replacement: '' })

  edits.sort((a, b) => a.start - b.start || a.end - b.end)
  for (let i = 1; i < edits.length; i++) {
    if (edits[i].start < edits[i - 1].end)
      return hoistDocumentStyles(dedupeScopedStyles(html), deferFragments)
  }

  const chunks = new Array<string>(edits.length * 2 + 1)
  let cursor = 0
  let chunk = 0
  for (const edit of edits) {
    chunks[chunk++] = html.slice(cursor, edit.start)
    chunks[chunk++] = edit.replacement
    cursor = edit.end
  }
  chunks[chunk] = html.slice(cursor)
  return chunks.join('')
}

const headVendorTags = new Set(['head', 'style', 'link'])

/**
 * Move any `<style data-stx-vendor>` tags already inside `<head>` to right
 * before `</head>` (after app stylesheets and generated CSS) so an app's own
 * `@layer` order statement and `@layer tc-base` reset always precede vendor
 * styles (#2404). Deduplicates identical vendor tags along the way.
 */
export function placeHeadVendorStylesLast(html: string): string {
  if (!html.includes('data-stx-vendor='))
    return html
  const firstHeadClose = html.indexOf('</head>')
  const headCloseAt = firstHeadClose !== -1 ? firstHeadClose : html.search(/<\/head\s*>/i)
  if (headCloseAt === -1)
    return html
  const headOpenAt = html.search(/<head\b[^>]*>/i)
  if (headOpenAt === -1 || headOpenAt >= headCloseAt)
    return html
  const headVendorAt = html.indexOf('data-stx-vendor=', headOpenAt)
  if (headVendorAt === -1 || headVendorAt >= headCloseAt)
    return html

  const headSlice = html.slice(0, headCloseAt)
  const tags = scanHtmlTags(headSlice, headVendorTags, (_h, _s, _e, name) => name === 'style' || name === 'link')
  const vendorRanges: SourceRange[] = []
  let lastNonVendorStyleEnd = -1
  for (let index = 0; index < tags.length; index++) {
    const tag = tags[index]!
    if (tag.start < headOpenAt)
      continue
    const name = tag.name.toLowerCase()
    if (name === 'link' && !tag.closing) {
      const attrs = tagAttributes(tag.attributes)
      const rel = (attrs.rel || '').toLowerCase().split(/\s+/)
      if (rel.includes('stylesheet'))
        lastNonVendorStyleEnd = Math.max(lastNonVendorStyleEnd, tag.end)
      continue
    }
    if (name !== 'style' || tag.closing)
      continue
    const close = tags[index + 1]
    if (!close || close.name.toLowerCase() !== 'style' || !close.closing)
      continue
    index++
    if (tag.attributes.includes('data-stx-vendor')) {
      vendorRanges.push({ start: tag.start, end: close.end })
    }
    else {
      lastNonVendorStyleEnd = Math.max(lastNonVendorStyleEnd, close.end)
    }
  }
  if (vendorRanges.length === 0)
    return html
  // Already after every app stylesheet and generated <style> in <head> with no duplicates.
  const needsMove = lastNonVendorStyleEnd > vendorRanges[0]!.start
  const seen = new Set<string>()
  const uniqueVendors: string[] = []
  let hasDuplicate = false
  for (const range of vendorRanges) {
    const block = html.slice(range.start, range.end)
    if (seen.has(block)) {
      hasDuplicate = true
      continue
    }
    seen.add(block)
    uniqueVendors.push(block)
  }
  if (!needsMove && !hasDuplicate)
    return html

  const chunks: string[] = []
  let cursor = 0
  for (const range of vendorRanges) {
    chunks.push(html.slice(cursor, range.start))
    cursor = range.end
  }
  chunks.push(html.slice(cursor, headCloseAt))
  if (headCloseAt > 0 && html.charCodeAt(headCloseAt - 1) !== 10)
    chunks.push('\n')
  chunks.push(uniqueVendors.join('\n'), '\n', html.slice(headCloseAt))
  return chunks.join('')
}

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { decodeHTMLAttribute, escapeAttribute } from 'entities'
import { parseAttributes } from './component-processing'
import { scanHtmlTags } from './html-masking'
import { dedupeScopedStyles } from './style-scoping'

const marker = 'data-stx-defer-fragment'

// Desktop agents may serve framework assets before authenticating the window.
// These fragments carry page content and belong outside that asset namespace.
const staticFragmentDirectory = '_stx-fragments'

interface FragmentRange {
  openEnd: number
  closeStart: number
  index?: { selector: string, fields: string[], boundary?: string }
}

interface StaticFragmentAsset {
  hash: string
  html: string
}

/** Find the contents of each marked host. Nested hosts travel with the outer fragment. */
export function staticFragmentRanges(html: string): FragmentRange[] {
  if (!html.includes(marker))
    return []

  const ranges: FragmentRange[] = []
  let boundary: { name: string, end: number, depth: number, index?: FragmentRange['index'] } | undefined
  let templateDepth = 0
  for (const tag of scanHtmlTags(html)) {
    const name = tag.name.toLowerCase()
    if (boundary) {
      if (name !== boundary.name)
        continue
      if (tag.closing) {
        boundary.depth--
        if (boundary.depth === 0) {
          ranges.push({ openEnd: boundary.end, closeStart: tag.start, index: boundary.index })
          boundary = undefined
        }
      }
      else if (!tag.selfClosing) {
        boundary.depth++
      }
      continue
    }
    if (name === 'template') {
      templateDepth = Math.max(0, templateDepth + (tag.closing ? -1 : tag.selfClosing ? 0 : 1))
      continue
    }
    if (!templateDepth && !tag.closing && !tag.selfClosing && tag.attributes.includes(marker)) {
      const attrs = Object.fromEntries(parseAttributes(tag.attributes, { html: true }).map(attribute => [attribute.name, attribute.value]))
      if (marker in attrs && !('data-stx-fragment' in attrs)) {
        const [selector, ...fields] = String(attrs['data-stx-fragment-index'] || '').trim().split(/\s+/)
        const stop = attrs['data-stx-fragment-index-boundary']
        const index = selector && fields.length ? { selector, fields, boundary: typeof stop === 'string' ? stop : undefined } : undefined
        boundary = { name, end: tag.end, depth: 1, index }
      }
    }
  }
  return ranges
}

function indexFragment(html: string, { selector, fields, boundary }: NonNullable<FragmentRange['index']>): string[][] {
  const entries: string[][] = []
  let excluded: { name: string, depth: number } | undefined
  for (const tag of scanHtmlTags(html)) {
    const name = tag.name.toLowerCase()
    if (excluded) {
      if (name === excluded.name) {
        excluded.depth += tag.closing ? -1 : tag.selfClosing ? 0 : 1
        if (!excluded.depth) excluded = undefined
      }
      continue
    }
    if (tag.closing || (!tag.attributes.includes(selector) && !(boundary && tag.attributes.includes(boundary)) && name !== 'template'))
      continue
    const attrs = Object.fromEntries(parseAttributes(tag.attributes, { html: true }).map(attribute => [attribute.name, attribute.value]))
    if (name === 'template' || (boundary && boundary in attrs)) {
      if (!tag.selfClosing) excluded = { name, depth: 1 }
    }
    else if (selector in attrs) {
      entries.push(fields.map(field => typeof attrs[field] === 'string' ? decodeHTMLAttribute(attrs[field]) : ''))
    }
  }
  return entries
}

/** Extract already-rendered markup, keeping the host, its identity and its attributes in the page. */
export function extractStaticFragments(html: string): { html: string, assets: StaticFragmentAsset[] } {
  const ranges = staticFragmentRanges(html)
  if (!ranges.length)
    return { html, assets: [] }

  const assets = new Map<string, StaticFragmentAsset>()
  const pieces: string[] = []
  let cursor = 0
  for (const { openEnd, closeStart, index } of ranges) {
    const body = dedupeScopedStyles(html.slice(openEnd, closeStart))
    const hash = createHash('sha256').update(body).digest('hex')
    assets.set(hash, { hash, html: body })
    const metadata = index ? ` data-stx-fragment-metadata="${escapeAttribute(JSON.stringify(indexFragment(body, index)))}"` : ''
    pieces.push(html.slice(cursor, openEnd - 1), ` data-stx-fragment="/${staticFragmentDirectory}/${hash}.json"${metadata}>`)
    cursor = closeStart
  }
  pieces.push(html.slice(cursor))
  return { html: pieces.join(''), assets: Array.from(assets.values()) }
}

export function staticFragmentPaths(html: string): string[] {
  if (!html.includes('data-stx-fragment='))
    return []
  return scanHtmlTags(html).flatMap((tag) => {
    if (tag.closing || !tag.attributes.includes('data-stx-fragment='))
      return []
    const value = parseAttributes(tag.attributes, { html: true }).find(attribute => attribute.name === 'data-stx-fragment')?.value
    return typeof value === 'string' && /^\/_stx-fragments\/[a-f0-9]{64}\.json$/.test(value) ? [value] : []
  })
}

/** Emit the assets under the same root as the owning document. */
export async function emitStaticFragments(html: string, outputDir: string): Promise<string> {
  const extracted = extractStaticFragments(html)
  await Promise.all(extracted.assets.map(asset => Bun.write(
    join(outputDir, staticFragmentDirectory, `${asset.hash}.json`),
    JSON.stringify({ html: asset.html }),
  )))
  return extracted.html
}

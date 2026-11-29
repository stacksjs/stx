import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { RequestFragmentStore } from './request-fragment-store'
import { decodeHTMLAttribute, escapeAttribute } from 'entities'
import { parseAttributes } from './component-processing'
import { deferredFragmentHeader, deferredFragmentKey } from './fragment-protocol'
import { scanHtmlTags } from './html-masking'
import { dedupeScopedStyles } from './style-scoping'

const marker = 'data-stx-defer-fragment'

// Desktop agents may serve framework assets before authenticating the window.
// These fragments carry page content and belong outside that asset namespace.
export const staticFragmentDirectory = '_stx-fragments'

interface FragmentRange {
  openStart: number
  openEnd: number
  closeStart: number
  key?: string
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
  let boundary: { name: string, start: number, end: number, depth: number, index?: FragmentRange['index'], key?: string } | undefined
  let templateDepth = 0
  for (const tag of scanHtmlTags(html)) {
    const name = tag.name.toLowerCase()
    if (boundary) {
      if (name !== boundary.name)
        continue
      if (tag.closing) {
        boundary.depth--
        if (boundary.depth === 0) {
          ranges.push({ openStart: boundary.start, openEnd: boundary.end, closeStart: tag.start, index: boundary.index, key: boundary.key })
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
        const key = attrs[marker]
        boundary = { name, start: tag.start, end: tag.end, depth: 1, index, key: typeof key === 'string' && deferredFragmentKey.test(key) ? key : undefined }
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

/** Called after the owning route has rendered under its normal request policy. */
export async function prepareRequestFragments(request: Request, url: URL, response: Response, store?: RequestFragmentStore): Promise<Response> {
  const requested = request.headers.get(deferredFragmentHeader)
  if (request.method !== 'GET' || response.status !== 200 || !response.body || response.bodyUsed
    || !response.headers.get('content-type')?.startsWith('text/html') || response.headers.has('content-encoding'))
    return response

  const html = await response.text()
  const headers = new Headers(response.headers)
  const ranges = staticFragmentRanges(html).filter((range): range is FragmentRange & { key: string } => range.key !== undefined)
  if (requested !== null) {
    headers.set('cache-control', 'private, no-store')
    headers.delete('content-length')
    headers.set('content-type', 'application/json; charset=utf-8')
    const matches = ranges.filter(range => range.key === requested)
    if (matches.length !== 1)
      return Response.json({ error: 'Deferred fragment not found' }, { headers, status: 404 })
    const { openEnd, closeStart } = matches[0]!
    return Response.json({ html: dedupeScopedStyles(html.slice(openEnd, closeStart)) }, { headers })
  }

  const counts = new Map<string, number>()
  for (const { key } of ranges) counts.set(key, (counts.get(key) ?? 0) + 1)
  const fragments = new Map<string, string>()
  for (const { openEnd, closeStart, key } of ranges) {
    if (counts.get(key) === 1) fragments.set(key, dedupeScopedStyles(html.slice(openEnd, closeStart)))
  }
  const document = store?.remember(request, url, fragments)
  const source = escapeAttribute(url.pathname + url.search)
  const parts: string[] = []
  let cursor = 0
  for (const { openEnd, closeStart, index, key } of ranges) {
    if (counts.get(key) !== 1) continue
    const metadata = index ? ` data-stx-fragment-metadata="${escapeAttribute(JSON.stringify(indexFragment(html.slice(openEnd, closeStart), index)))}"` : ''
    const owner = document ? ` data-stx-fragment-document="${document}"` : ''
    parts.push(html.slice(cursor, openEnd - 1), ` data-stx-fragment="request:${key}" data-stx-fragment-source="${source}"${owner}${metadata}>`)
    cursor = closeStart
  }
  if (!parts.length)
    return new Response(html, { headers, statusText: response.statusText })

  parts.push(html.slice(cursor))
  headers.delete('content-length')
  headers.append('vary', deferredFragmentHeader)
  if (document) headers.set('cache-control', 'private, no-store')
  return new Response(parts.join(''), { headers, statusText: response.statusText })
}

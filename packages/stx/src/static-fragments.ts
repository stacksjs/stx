import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { RequestFragmentStore } from './request-fragment-store'
import { decodeHTMLAttribute, escapeAttribute } from './html-entities'
import { parseAttributes } from './component-processing'
import { addNonceToInlineContent } from './csp'
import { documentCspNonce, finalizeCspDocument, unifyDocumentNonces } from './csp-hashes'
import { deferredFragmentHeader, deferredFragmentKey } from './fragment-protocol'
import { scanHtmlTags } from './html-masking'
import type { SplitServeRuntimeOptions } from './serve-page-assets'
import { dedupeScopedStyles } from './style-scoping'
import type { CspConfig } from './types'

const marker = 'data-stx-defer-fragment'
/**
 * Defers a marked host on its own even inside another deferred fragment
 * (stacksjs/stx#2275). Without it a nested host travels with its parent, as
 * it always has.
 */
const nestedMarker = 'data-stx-defer-nested'

// Desktop agents may serve framework assets before authenticating the window.
// These fragments carry page content and belong outside that asset namespace.
export const staticFragmentDirectory = '_stx-fragments'

interface FragmentRange {
  openStart: number
  openEnd: number
  closeStart: number
  key?: string
  index?: { selector: string, fields: string[], boundary?: string }
  /** The hosts inside it marked `data-stx-defer-nested`, which defer on their own. */
  children: FragmentRange[]
}

interface StaticFragmentAsset {
  hash: string
  html: string
}

/**
 * Find the contents of each marked host. A nested host travels with the outer
 * fragment unless it is marked `data-stx-defer-nested`, when it is one of the
 * outer range's `children` and defers on its own.
 */
export function staticFragmentRanges(html: string): FragmentRange[] {
  if (!html.includes(marker))
    return []

  const ranges: FragmentRange[] = []
  // The hosts open at this point, outermost first. Each counts the elements of
  // its own name opened inside it, its nested hosts' included.
  const open: Array<FragmentRange & { name: string, depth: number }> = []
  let templateDepth = 0
  for (const tag of scanHtmlTags(html)) {
    const name = tag.name.toLowerCase()
    if (name === 'template') {
      templateDepth = Math.max(0, templateDepth + (tag.closing ? -1 : tag.selfClosing ? 0 : 1))
      continue
    }
    if (open.length) {
      if (tag.closing) {
        for (const host of open) {
          if (host.name === name) host.depth--
        }
        while (open.length && open[open.length - 1]!.depth <= 0) {
          const host = open.pop()!
          const range: FragmentRange = { openStart: host.openStart, openEnd: host.openEnd, closeStart: tag.start, key: host.key, index: host.index, children: host.children }
          if (open.length) open[open.length - 1]!.children.push(range)
          else ranges.push(range)
        }
        continue
      }
      if (!tag.selfClosing) {
        for (const host of open) {
          if (host.name === name) host.depth++
        }
      }
      if (!tag.attributes.includes(nestedMarker))
        continue
    }
    if (!templateDepth && !tag.closing && !tag.selfClosing && tag.attributes.includes(marker)) {
      const attrs = Object.fromEntries(parseAttributes(tag.attributes, { html: true }).map(attribute => [attribute.name, attribute.value]))
      if (marker in attrs && !('data-stx-fragment' in attrs) && (!open.length || nestedMarker in attrs)) {
        const [selector, ...fields] = String(attrs['data-stx-fragment-index'] || '').trim().split(/\s+/)
        const stop = attrs['data-stx-fragment-index-boundary']
        const index = selector && fields.length ? { selector, fields, boundary: typeof stop === 'string' ? stop : undefined } : undefined
        const key = attrs[marker]
        // An element of the parent's name counted itself into the parent above.
        open.push({ name, depth: 1, openStart: tag.start, openEnd: tag.end, closeStart: -1, index, key: typeof key === 'string' && deferredFragmentKey.test(key) ? key : undefined, children: [] })
      }
    }
  }
  return ranges
}

/** Every range in `html`, a nested one after its parent. */
export function everyStaticFragmentRange(html: string): FragmentRange[] {
  return everyRange(staticFragmentRanges(html))
}

/** Every range, the nested ones after their parent. */
function everyRange(ranges: FragmentRange[]): FragmentRange[] {
  return ranges.flatMap(range => [range, ...everyRange(range.children)])
}

/** The ranges a pass defers at this level: a range it does not defer gives way to its own children. */
function deferredLevel(ranges: FragmentRange[], defers: (range: FragmentRange) => boolean): FragmentRange[] {
  return ranges.flatMap(range => defers(range) ? [range] : deferredLevel(range.children, defers))
}

/**
 * `html` from `start` to `end`, each of `ranges` (in order, inside that span)
 * emptied and its opening tag given `attributes(range)`.
 */
function withDeferred(html: string, start: number, end: number, ranges: FragmentRange[], attributes: (range: FragmentRange) => string): string {
  const pieces: string[] = []
  let cursor = start
  for (const range of ranges) {
    pieces.push(html.slice(cursor, range.openEnd - 1), attributes(range), '>')
    cursor = range.closeStart
  }
  pieces.push(html.slice(cursor, end))
  return pieces.join('')
}

/**
 * Strip the inner bodies of `data-stx-defer-fragment` hosts while keeping each
 * host element's own outer tag and attributes. Used by SSG CSS scoping so
 * deferred fragment icons and utilities do not leak back into eager page CSS
 * (#2393).
 */
export function stripDeferredFragmentBodies(html: string): string {
  if (!html.includes(marker))
    return html
  const ranges = staticFragmentRanges(html)
  if (!ranges.length)
    return html
  return withDeferred(html, 0, html.length, ranges, () => '')
}

/**
 * True when a component template renders `<slot>` inside a
 * `data-stx-defer-fragment` host (for example `<WorkspaceDeferredContent>`),
 * meaning caller children passed to that component are deferred.
 */
export function hasDeferredFragmentSlot(source: string): boolean {
  if (!source.includes(marker) || !source.includes('<slot'))
    return false
  for (const range of everyStaticFragmentRange(source)) {
    if (/<slot\b/i.test(source.slice(range.openEnd, range.closeStart)))
      return true
  }
  return false
}

/**
 * Strip the inner bodies of any non-self-closing elements whose tag name
 * matches `tagNames` (case-insensitive), keeping their opening and closing tags.
 */
export function stripTagBodies(html: string, tagNames: ReadonlySet<string>): string {
  if (tagNames.size === 0 || !html.includes('<'))
    return html
  const normalized = new Set<string>()
  for (const name of tagNames)
    normalized.add(name.toLowerCase())

  const ranges: Array<{ openEnd: number, closeStart: number }> = []
  let active: { name: string, depth: number, openEnd: number } | null = null
  for (const tag of scanHtmlTags(html)) {
    const lower = tag.name.toLowerCase()
    if (active) {
      if (lower === active.name) {
        if (tag.closing) {
          active.depth--
          if (active.depth === 0) {
            ranges.push({ openEnd: active.openEnd, closeStart: tag.start })
            active = null
          }
        }
        else if (!tag.selfClosing) {
          active.depth++
        }
      }
      continue
    }
    if (!tag.closing && !tag.selfClosing && normalized.has(lower))
      active = { name: lower, depth: 1, openEnd: tag.end }
  }
  if (!ranges.length)
    return html

  const pieces: string[] = []
  let cursor = 0
  for (const range of ranges) {
    pieces.push(html.slice(cursor, range.openEnd))
    cursor = range.closeStart
  }
  pieces.push(html.slice(cursor))
  return pieces.join('')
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
  // Innermost first: a nested fragment's address is part of its parent's markup.
  const extract = (range: FragmentRange): string => {
    const body = dedupeScopedStyles(withDeferred(html, range.openEnd, range.closeStart, range.children, extract))
    const hash = createHash('sha256').update(body).digest('hex')
    assets.set(hash, { hash, html: body })
    // Indexed from everything the host renders, a nested fragment's rows too.
    const metadata = range.index ? ` data-stx-fragment-metadata="${escapeAttribute(JSON.stringify(indexFragment(html.slice(range.openEnd, range.closeStart), range.index)))}"` : ''
    return ` data-stx-fragment="/${staticFragmentDirectory}/${hash}.json"${metadata}`
  }
  return { html: withDeferred(html, 0, html.length, ranges, extract), assets: Array.from(assets.values()) }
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

export interface PrepareRequestFragmentsOptions {
  /** Split optional `data`/`overlays` runtime extensions across the shell and deferred fragments (#2316). */
  splitRuntimeExtensions?: boolean
  /** Extra options forwarded to `splitServeRuntimeExtensions()`. */
  splitOptions?: Omit<SplitServeRuntimeOptions, 'fragments'>
  /** When enabled, authorize serve scripts and finalize CSP hashes/nonces across shell and fragments. */
  csp?: Partial<CspConfig>
}

/** Called after the owning route has rendered under its normal request policy. */
export async function prepareRequestFragments(
  request: Request,
  url: URL,
  response: Response,
  store?: RequestFragmentStore,
  options?: PrepareRequestFragmentsOptions,
): Promise<Response> {
  const requested = request.headers.get(deferredFragmentHeader)
  if (request.method !== 'GET' || response.status !== 200 || !response.body || response.bodyUsed
    || !response.headers.get('content-type')?.startsWith('text/html') || response.headers.has('content-encoding'))
    return response

  const html = await response.text()
  const headers = new Headers(response.headers)
  const ranges = staticFragmentRanges(html)
  // A key names one region: one that appears twice, at any depth, stays in place.
  const counts = new Map<string, number>()
  for (const { key } of everyRange(ranges)) {
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const defers = (range: FragmentRange): boolean => range.key !== undefined && counts.get(range.key) === 1
  const source = escapeAttribute(url.pathname + url.search)
  const host = (document: string | undefined) => (range: FragmentRange): string => {
    const metadata = range.index ? ` data-stx-fragment-metadata="${escapeAttribute(JSON.stringify(indexFragment(html.slice(range.openEnd, range.closeStart), range.index)))}"` : ''
    const owner = document ? ` data-stx-fragment-document="${document}"` : ''
    return ` data-stx-fragment="request:${range.key}" data-stx-fragment-source="${source}"${owner}${metadata}`
  }
  // A region's markup, with the regions deferred inside it left as hosts of their own.
  const body = (range: FragmentRange, document: string | undefined): string =>
    dedupeScopedStyles(withDeferred(html, range.openEnd, range.closeStart, deferredLevel(range.children, defers), host(document)))

  const shouldSplit = options?.splitRuntimeExtensions === true
  const csp = options?.csp?.enabled ? options.csp : undefined
  const serveAssets = shouldSplit || (csp?.useHashes === true)
    ? await import('./serve-page-assets')
    : undefined

  if (requested !== null) {
    headers.set('cache-control', 'private, no-store')
    headers.delete('content-length')
    headers.set('content-type', 'application/json; charset=utf-8')
    const match = everyRange(ranges).find(range => range.key === requested && defers(range))
    if (!match)
      return Response.json({ error: 'Deferred fragment not found' }, { headers, status: 404 })
    let fragHtml = body(match, undefined)
    const docNonce = options?.splitOptions?.nonce ?? (csp?.useNonce ? documentCspNonce(html) : undefined)
    if (shouldSplit && serveAssets) {
      const split = serveAssets.splitServeRuntimeExtensions(html, {
        ...options?.splitOptions,
        isFragment: options?.splitOptions?.isFragment ?? !html.includes('data-stx-runtime'),
        nonce: docNonce,
        fragments: [{ key: requested, html: fragHtml }],
      })
      fragHtml = split.fragments[0]?.html ?? fragHtml
    }
    if (csp) {
      if (csp.useHashes && serveAssets)
        fragHtml = serveAssets.authorizeServeScripts(fragHtml)
      if (csp.useNonce && docNonce)
        fragHtml = addNonceToInlineContent(unifyDocumentNonces(fragHtml, docNonce), docNonce)
    }
    return Response.json({ html: fragHtml }, { headers })
  }

  const top = deferredLevel(ranges, defers)
  if (!top.length) {
    let out = html
    if (shouldSplit && serveAssets)
      out = serveAssets.splitServeRuntimeExtensions(out, options?.splitOptions).html
    if (csp) {
      if (csp.useHashes && serveAssets)
        out = serveAssets.authorizeServeScripts(out)
      out = finalizeCspDocument(out, csp)
    }
    if (out !== html) headers.delete('content-length')
    return new Response(out, { headers, statusText: response.statusText })
  }

  // Every region is kept, a nested one too, so each can be answered from the
  // document that rendered it; the nested hosts in them name that document.
  const id = store ? randomUUID() : undefined
  let fragmentList: Array<{ key: string, html: string }> = []
  for (const range of everyRange(ranges)) {
    if (defers(range)) fragmentList.push({ key: range.key!, html: body(range, id) })
  }
  let shellHtml = withDeferred(html, 0, html.length, top, host(id))
  if (shouldSplit && serveAssets) {
    const split = serveAssets.splitServeRuntimeExtensions(shellHtml, {
      ...options?.splitOptions,
      fragments: fragmentList,
    })
    shellHtml = split.html
    fragmentList = split.fragments
  }
  if (csp) {
    if (csp.useHashes && serveAssets) {
      shellHtml = serveAssets.authorizeServeScripts(shellHtml)
      fragmentList = fragmentList.map(entry => ({ ...entry, html: serveAssets.authorizeServeScripts(entry.html) }))
    }
    if (csp.useNonce) {
      const nonce = options?.splitOptions?.nonce ?? documentCspNonce(shellHtml)
      if (nonce) {
        fragmentList = fragmentList.map(entry => ({
          ...entry,
          html: addNonceToInlineContent(unifyDocumentNonces(entry.html, nonce), nonce),
        }))
      }
    }
    shellHtml = finalizeCspDocument(shellHtml, csp, fragmentList.map(entry => entry.html))
  }
  const fragments = new Map(fragmentList.map(entry => [entry.key, entry.html]))
  const document = id ? store!.remember(request, url, fragments, id) : undefined
  if (id && !document)
    shellHtml = shellHtml.replaceAll(` data-stx-fragment-document="${id}"`, '')
  headers.delete('content-length')
  headers.append('vary', deferredFragmentHeader)
  if (document) headers.set('cache-control', 'private, no-store')
  return new Response(shellHtml, { headers, statusText: response.statusText })
}

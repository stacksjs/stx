import { createHash } from 'node:crypto'
import { analyzeBuiltSiteFeatures } from './build-features'
import { getServeModuleBundle, registerServeClientAsset, registerServeModuleBundle, servedClientAssetContent, type ServeClientAsset } from './caching'
import { deferScripts } from './build-defer-scripts'
import { registerCssServeAsset } from './dev-server/serve-css-assets'
import { tagAttributes } from './document-tags'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { extractIslandChunks, injectIslandChunkPrefetch } from './island-chunking'
import { lazyIslandRuntime } from './lazy-island-runtime'
import { canRelocateCss } from './relocate-css'
import {
  generateSignalsRuntime,
  generateSignalsRuntimeExtension,
  hasRuntimeExtensionFeatures,
  withoutOptionalRuntimeExtensions,
  type SignalsRuntimeExtensionKind,
  type SignalsRuntimeFeatures,
} from './signals'
import type { CspConfig } from './types'

const publicStyle = 'data-stx-public-style'
const styleTags = new Set(['style', 'template', 'noscript'])
const publicStyleAttributes = new Set([publicStyle, 'data-native-exclude', 'data-stx-shared-style'])

/** Keep each authored sheet in the cascade position it had in the document. */
function linkPublicStyles(html: string): string {
  if (!html.includes(publicStyle)) return html

  const tags = scanHtmlTags(html, styleTags)
  const parts: string[] = []
  let cursor = 0
  let inertDepth = 0
  for (let index = 0; index < tags.length; index++) {
    const open = tags[index]!
    const name = open.name.toLowerCase()
    if (name === 'template' || name === 'noscript') {
      inertDepth = Math.max(0, inertDepth + (open.closing ? -1 : 1))
      continue
    }
    if (inertDepth || open.closing || !open.attributes.includes(publicStyle)) continue
    const close = tags[index + 1]
    if (close?.name.toLowerCase() !== 'style' || !close.closing) continue
    const attrs = tagAttributes(open.attributes)
    if (!(publicStyle in attrs) || Object.keys(attrs).some(name => !publicStyleAttributes.has(name))) continue
    const css = html.slice(open.end, close.start)
    if (!css.trim() || css.includes('\\') || !canRelocateCss(css)) continue
    const hash = registerCssServeAsset(css)
    if (!hash) continue
    parts.push(html.slice(cursor, open.start), `<link rel="stylesheet" href="/_stx/css.${hash}.css">`)
    cursor = close.end
    index++
  }
  if (!parts.length) return html
  parts.push(html.slice(cursor))
  return parts.join('')
}

export function allowsLocalStylesheets(csp?: Partial<CspConfig>): boolean {
  const directives = csp?.enabled ? csp.directives : undefined
  const styleSources = directives?.['style-src-elem'] ?? directives?.['style-src'] ?? directives?.['default-src']
  return !styleSources || (Array.isArray(styleSources) && (styleSources.includes("'self'") || styleSources.includes('*')))
}

const servedScript = /^\/_stx\/(runtime|router|modules)\.([0-9a-f]{16})\.js$/

/**
 * Give the runtime, router and module files a served page links the integrity
 * of what their endpoints answer, so a hash-only script policy can name them.
 * A hash authorizes a file only through its integrity: without it the browser
 * refused all three, and a page whose policy came ahead of them never bound.
 * Run before the policy is written; a file this process no longer knows is
 * left as it is.
 */
export function authorizeServeScripts(html: string): string {
  if (!html.includes('/_stx/')) return html
  const pieces: string[] = []
  let cursor = 0
  for (const script of scanHtmlScriptElements(html)) {
    if (!script.attrs.includes('/_stx/') || script.bodyEnd > script.bodyStart) continue
    const attrs = tagAttributes(script.attrs)
    const match = typeof attrs.src === 'string' ? servedScript.exec(attrs.src) : null
    if (!match || 'integrity' in attrs) continue
    const content = match[1] === 'modules' ? getServeModuleBundle(match[2]!) : servedClientAssetContent(match[1] as 'runtime' | 'router', match[2]!)
    if (content === undefined) continue
    const integrity = createHash('sha256').update(content).digest('base64')
    const open = html.slice(script.start, script.bodyStart)
    const marked = 'data-stx-externalized' in attrs ? '' : ' data-stx-externalized'
    pieces.push(html.slice(cursor, script.start), open.replace(/>$/, `${marked} integrity="sha256-${integrity}">`))
    cursor = script.bodyStart
  }
  if (!pieces.length) return html
  pieces.push(html.slice(cursor))
  return pieces.join('')
}

/** Use the immutable asset registry for SSR setup and explicitly public CSS. */
export function prepareServePageAssets(html: string, csp?: Partial<CspConfig>): string {
  const islands = extractIslandChunks(allowsLocalStylesheets(csp) ? linkPublicStyles(html) : html, { minify: true })
  let output = islands.html
  for (const chunk of islands.chunks)
    output = output.replaceAll(`/_stx/islands/${chunk.hash}.js`, registerServeModuleBundle(chunk.code))
  const deferred = deferScripts(output)
  output = deferred.html
  for (const asset of deferred.assets)
    output = output.replaceAll(`/_stx/${asset.filename}`, registerServeModuleBundle(asset.contents))
  return injectIslandChunkPrefetch(output)
}

/**
 * Let an island-only document wait for its first island before it loads the
 * runtime (see {@link lazyIslandRuntime}). Inline bundles the loader has to
 * fetch by URL join the same immutable asset registry. A document that needs
 * the runtime at once comes back unchanged.
 */
export function prepareLazyIslandRuntime(html: string): string {
  const lazy = lazyIslandRuntime(html)
  if (!lazy.applied) return html
  let output = lazy.html
  for (const asset of lazy.assets)
    output = output.replaceAll(`/_stx/${asset.filename}`, registerServeModuleBundle(asset.contents))
  // An island's setup is as unused before its trigger as the runtime is:
  // serve it as a cached file the runtime fetches then, not as inline text
  // every visitor downloads with the page.
  const islands = extractIslandChunks(output, { minify: true })
  output = islands.html
  for (const chunk of islands.chunks)
    output = output.replaceAll(`/_stx/islands/${chunk.hash}.js`, registerServeModuleBundle(chunk.code))
  return output
}

export interface SplitServeRuntimeOptions {
  /** Extension groups to split out of the initial served runtime (default: `['data', 'overlays']`). */
  splitKinds?: readonly SignalsRuntimeExtensionKind[]
  /** Base site feature set (defaults to production runtime without devtools/audit/hmr). */
  features?: SignalsRuntimeFeatures
  /** Deferred request-fragment bodies extracted from this page that may require split extensions. */
  fragments?: ReadonlyArray<{ key: string, html: string }>
  /** Project root used to resolve local script refs during feature analysis. */
  projectRoot?: string
  /** Configured public asset directory used to resolve local script refs. */
  publicDir?: string
  /** Explicit CSP nonce to attach to rewritten runtime and extension script tags. */
  nonce?: string
  /**
   * True when analyzing a routed SPA fragment (`X-STX-Fragment: true`) that
   * omits `<script data-stx-runtime>` and needs required extensions prepended.
   */
  isFragment?: boolean
}

export interface SplitServeRuntimeResult {
  html: string
  fragments: Array<{ key: string, html: string }>
  runtimeUrl?: string
  extensionUrls: Partial<Record<SignalsRuntimeExtensionKind, string>>
}

const DEFAULT_SPLIT_KINDS: readonly SignalsRuntimeExtensionKind[] = ['data', 'overlays']
const DEFAULT_SERVE_RUNTIME_FEATURES: SignalsRuntimeFeatures = {
  devtools: false,
  hydrationAudit: false,
  hmr: false,
}

const serveRuntimeUrlMemo = new Map<string, string>()
const serveLeanRuntimeMemo = new Map<string, ServeClientAsset>()

function registerServeRuntimeBlob(key: string, build: () => string): string {
  const existing = serveRuntimeUrlMemo.get(key)
  if (existing) return existing
  const url = registerServeModuleBundle(build())
  serveRuntimeUrlMemo.set(key, url)
  return url
}

/**
 * Return (and register under `/_stx/runtime.<hash>.js`) the lean base signals
 * runtime with optional extension groups split out (#2316).
 */
export function getServeLeanRuntimeAsset(
  features: SignalsRuntimeFeatures = DEFAULT_SERVE_RUNTIME_FEATURES,
  splitKinds: readonly SignalsRuntimeExtensionKind[] = DEFAULT_SPLIT_KINDS,
): ServeClientAsset {
  const activeKinds = splitKinds.filter(kind => hasRuntimeExtensionFeatures(features, kind))
  const baseKey = `base:${activeKinds.join(',')}:${JSON.stringify(features)}`
  const existing = serveLeanRuntimeMemo.get(baseKey)
  if (existing) return existing
  const baseFeatures = withoutOptionalRuntimeExtensions(features, activeKinds)
  const asset = registerServeClientAsset('runtime', baseKey, generateSignalsRuntime({ features: baseFeatures }))
  serveLeanRuntimeMemo.set(baseKey, asset)
  return asset
}

/**
 * Replace a served page's full signals runtime reference with a lean base
 * runtime at `/_stx/runtime.<hash>.js` and register content-addressed
 * extension scripts for optional `data` and `overlays` APIs (#2316).
 *
 * Extensions are attached only to the document, routed SPA fragment, or
 * deferred request fragments whose markup/scripts actually reference them,
 * using the immutable `/_stx/modules.<hash>.js` registry so
 * `authorizeServeScripts()` adds SRI hashes for hash-only CSP automatically.
 */
export function splitServeRuntimeExtensions(
  html: string,
  options: SplitServeRuntimeOptions = {},
): SplitServeRuntimeResult {
  const splitKinds = options.splitKinds ?? DEFAULT_SPLIT_KINDS
  const inputFragments = (options.fragments ?? []).map(f => ({ ...f }))
  const isFragment = options.isFragment === true
  if (!splitKinds.length || (!isFragment && !html.includes('data-stx-runtime')))
    return { html, fragments: inputFragments, extensionUrls: {} }

  const siteFeatures: SignalsRuntimeFeatures = options.features ?? DEFAULT_SERVE_RUNTIME_FEATURES
  const activeKinds = splitKinds.filter(kind => hasRuntimeExtensionFeatures(siteFeatures, kind))
  if (!activeKinds.length)
    return { html, fragments: inputFragments, extensionUrls: {} }

  let runtimeScript: { start: number, end: number, attrs: Record<string, string | true> } | undefined
  if (!isFragment) {
    for (const script of scanHtmlScriptElements(html)) {
      if (!/\bdata-stx-runtime\b/i.test(script.attrs)) continue
      runtimeScript = { start: script.start, end: script.end, attrs: tagAttributes(script.attrs) }
      break
    }
    if (!runtimeScript)
      return { html, fragments: inputFragments, extensionUrls: {} }
  }

  const pageAnalysis = analyzeBuiltSiteFeatures({
    htmlContents: [html],
    scanOutDir: false,
    projectRoot: options.projectRoot,
    publicDir: options.publicDir,
  })
  const pageNeeds = new Set<SignalsRuntimeExtensionKind>()
  for (const kind of activeKinds) {
    if (!pageAnalysis.confident || hasRuntimeExtensionFeatures(pageAnalysis.signals, kind))
      pageNeeds.add(kind)
  }

  const featureSig = JSON.stringify(siteFeatures)
  const runtimeUrl = runtimeScript ? getServeLeanRuntimeAsset(siteFeatures, activeKinds).url : undefined
  const runtimeNonce = options.nonce
    ?? (runtimeScript && typeof runtimeScript.attrs.nonce === 'string' && runtimeScript.attrs.nonce
      ? runtimeScript.attrs.nonce
      : undefined)
  const nonceAttr = runtimeNonce ? ` nonce="${runtimeNonce}"` : ''

  const extensionUrls: Partial<Record<SignalsRuntimeExtensionKind, string>> = {}
  // A runtime waiting for the first island (`lazyIslandRuntime`) keeps waiting:
  // the loader runs these tags in their written order, the lean runtime, then
  // its extensions, then the bundles that read them.
  const waits = runtimeScript?.attrs.type === 'stx/lazy'
  const scriptTag = (marker: string, url: string, defer: boolean, waiting = false): string => waiting
    ? `<script type="stx/lazy" data-stx-lazy-src="${url}" ${marker}${nonceAttr}></script>`
    : `<script${defer ? ' defer' : ''} ${marker} src="${url}"${nonceAttr}></script>`
  const extTagFor = (kind: SignalsRuntimeExtensionKind, defer: boolean, waiting = false): string => {
    let url = extensionUrls[kind]
    if (!url) {
      url = registerServeRuntimeBlob(`ext:${kind}:${featureSig}`, () => generateSignalsRuntimeExtension(kind, { features: siteFeatures }))
      extensionUrls[kind] = url
    }
    return scriptTag(`data-stx-runtime-ext="${kind}"`, url, defer, waiting)
  }

  let nextHtml = html
  if (runtimeScript && runtimeUrl) {
    const hasDefer = 'defer' in runtimeScript.attrs
    const pageExtTags = activeKinds
      .filter(kind => pageNeeds.has(kind) && !html.includes(`data-stx-runtime-ext="${kind}"`))
      .map(kind => extTagFor(kind, hasDefer, waits))
    const replacement = scriptTag('data-stx-runtime', runtimeUrl, hasDefer, waits)
      + (pageExtTags.length ? `\n${pageExtTags.join('\n')}` : '')
    nextHtml = html.slice(0, runtimeScript.start) + replacement + html.slice(runtimeScript.end)
  }
  else if (isFragment) {
    const pageExtTags = activeKinds
      .filter(kind => pageNeeds.has(kind) && !html.includes(`data-stx-runtime-ext="${kind}"`))
      .map(kind => extTagFor(kind, true))
    if (pageExtTags.length)
      nextHtml = `${pageExtTags.join('\n')}\n${html}`
  }

  const nextFragments = inputFragments.map((frag) => {
    const fragAnalysis = analyzeBuiltSiteFeatures({
      htmlContents: [frag.html],
      scanOutDir: false,
      projectRoot: options.projectRoot,
      publicDir: options.publicDir,
    })
    const tags: string[] = []
    for (const kind of activeKinds) {
      if (frag.html.includes(`data-stx-runtime-ext="${kind}"`)) continue
      if (!fragAnalysis.confident || hasRuntimeExtensionFeatures(fragAnalysis.signals, kind))
        tags.push(extTagFor(kind, true))
    }
    return tags.length > 0
      ? { ...frag, html: `${tags.join('\n')}\n${frag.html}` }
      : frag
  })

  return {
    html: nextHtml,
    fragments: nextFragments,
    runtimeUrl,
    extensionUrls,
  }
}

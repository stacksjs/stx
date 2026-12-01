import { createHash } from 'node:crypto'
import { getServeModuleBundle, registerServeModuleBundle, servedClientAssetContent } from './caching'
import { deferScripts } from './build-defer-scripts'
import { registerCssServeAsset } from './dev-server/serve-css-assets'
import { tagAttributes } from './document-tags'
import { scanHtmlScriptElements, scanHtmlTags } from './html-masking'
import { extractIslandChunks, injectIslandChunkPrefetch } from './island-chunking'
import { lazyIslandRuntime } from './lazy-island-runtime'
import { canRelocateCss } from './relocate-css'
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
